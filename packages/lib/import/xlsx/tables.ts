import type { Budget, WorkbookBounds } from "./bounds";
import { styleOfFormat } from "./dates";
import type { DateStyle } from "./dates";
import { LAST_COLUMN, readRange } from "./references";
import type { CellPlace, CellRange } from "./references";
import { WorkbookStopError } from "./stop";
import { createTextReader } from "./text";
import { readXml } from "./xml";
import { contentOf } from "./zip";
import type { ZipMember } from "./zip";

export const MAIN_NAMESPACE =
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

const PAGE = 65_536;
const ENTRY_BYTES = 8;
const RANGE_BYTES = 128;
const MERGE_WORD = "mergeCell";

export interface SharedStrings {
  readonly bytesOf: (index: number) => number | undefined;
  readonly read: (index: number) => string;
}

function createStringTable(budget: Budget) {
  const pages: Buffer[] = [];
  const ends: number[] = [];
  let length = 0;

  const startOf = (index: number) => ends[index - 1] ?? 0;

  return {
    add(text: string) {
      const bytes = Buffer.from(text);
      let copied = 0;

      budget.take(bytes.length + ENTRY_BYTES);

      while (copied < bytes.length) {
        const inPage = length % PAGE;

        if (inPage === 0) {
          pages.push(Buffer.alloc(PAGE));
        }

        const taken =
          pages
            .at(-1)
            ?.set(bytes.subarray(copied, copied + PAGE - inPage), inPage) ??
          Math.min(bytes.length - copied, PAGE - inPage);

        copied += taken;
        length += taken;
      }

      ends.push(length);
    },
    bytesOf(index: number) {
      const end = ends[index];

      return end === undefined ? undefined : end - startOf(index);
    },
    read(index: number): string {
      const end = ends[index] ?? 0;
      const pieces: Buffer[] = [];
      let at = startOf(index);

      while (at < end) {
        const inPage = at % PAGE;
        const taken = Math.min(end - at, PAGE - inPage);
        const page = pages[Math.floor(at / PAGE)];

        if (page !== undefined) {
          pieces.push(page.subarray(inPage, inPage + taken));
        }

        at += taken;
      }

      return pieces.length === 1
        ? (pieces[0]?.toString() ?? "")
        : Buffer.concat(pieces).toString();
    },
  };
}

export async function readSharedStrings(
  member: ZipMember | undefined,
  bounds: WorkbookBounds,
  budget: Budget,
): Promise<SharedStrings> {
  const table = createStringTable(budget);

  if (member !== undefined) {
    const text = createTextReader(bounds);
    const piece = { text: text.add };

    await readXml(
      member,
      {
        namespace: MAIN_NAMESPACE,
        root: {
          sst: {
            children: {
              si: {
                open: text.start,
                close: () => {
                  table.add(text.take());
                },
                children: { t: piece, r: { children: { t: piece } } },
              },
            },
          },
        },
      },
      bounds,
    );
  }

  return table;
}

export type CellStyles = readonly DateStyle[] | null;

function formatNumber(value: string | undefined): number {
  if (value === undefined || !/^\d{1,9}$/u.test(value)) {
    throw new WorkbookStopError("workbook_damaged");
  }

  return Number(value);
}

export async function readStyles(
  member: ZipMember | undefined,
  bounds: WorkbookBounds,
  budget: Budget,
): Promise<CellStyles> {
  if (member === undefined) {
    return null;
  }

  const codes = new Map<number, string>();
  const formats: number[] = [];

  await readXml(
    member,
    {
      namespace: MAIN_NAMESPACE,
      root: {
        styleSheet: {
          children: {
            numFmts: {
              children: {
                numFmt: {
                  open: ({ numFmtId, formatCode = "" }) => {
                    budget.take(RANGE_BYTES + formatCode.length * 2);
                    codes.set(formatNumber(numFmtId), formatCode);
                  },
                },
              },
            },
            cellXfs: {
              children: {
                xf: {
                  open: ({ numFmtId = "0" }) => {
                    budget.take(ENTRY_BYTES * 2);
                    formats.push(formatNumber(numFmtId));
                  },
                },
              },
            },
          },
        },
      },
    },
    bounds,
  );

  const styles = new Map(
    [...new Set(formats)].map((format) => [
      format,
      styleOfFormat(format, codes.get(format)),
    ]),
  );

  return formats.map((format) => styles.get(format) ?? "none");
}

async function mentionsMerges(member: ZipMember): Promise<boolean> {
  const words = [
    Buffer.from(MERGE_WORD),
    Buffer.from(MERGE_WORD, "utf16le").subarray(0, -1),
  ];

  for await (const chunk of contentOf(member)) {
    if (words.some((word) => chunk.includes(word))) {
      return true;
    }
  }

  return false;
}

export interface MergedCells {
  readonly covers: (place: CellPlace) => boolean;
}

function createMergedCells(ranges: readonly CellRange[]): MergedCells {
  const inOrder = [...ranges].sort(
    (left, right) => left.first.row - right.first.row,
  );

  const until = new Uint32Array(LAST_COLUMN + 1);
  const owner = new Uint32Array(LAST_COLUMN + 1);
  let started = 0;

  const start = (index: number, { first, last }: CellRange) => {
    for (let column = first.column; column <= last.column; column += 1) {
      if ((until[column] ?? 0) >= first.row) {
        throw new WorkbookStopError("workbook_damaged");
      }
    }

    until.fill(last.row, first.column, last.column + 1);
    owner.fill(index, first.column, last.column + 1);
  };

  return {
    covers({ row, column }) {
      let next = inOrder[started];

      while (next !== undefined && next.first.row <= row) {
        start(started, next);
        started += 1;
        next = inOrder[started];
      }

      if ((until[column] ?? 0) < row) {
        return false;
      }

      const first = inOrder[owner[column] ?? 0]?.first;

      return first?.row !== row || first.column !== column;
    },
  };
}

export async function readMergedCells(
  member: ZipMember,
  bounds: WorkbookBounds,
  budget: Budget,
): Promise<MergedCells> {
  const ranges: CellRange[] = [];

  if (await mentionsMerges(member)) {
    await readXml(
      member,
      {
        namespace: MAIN_NAMESPACE,
        root: {
          worksheet: {
            children: {
              mergeCells: {
                children: {
                  mergeCell: {
                    open: ({ ref = "" }) => {
                      budget.take(RANGE_BYTES);
                      ranges.push(readRange(ref));
                    },
                  },
                },
              },
            },
          },
        },
      },
      bounds,
    );
  }

  return createMergedCells(ranges);
}
