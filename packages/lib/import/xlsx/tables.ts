import { createBudget } from "./bounds";
import type { Budget, WorkbookBounds } from "./bounds";
import { PLAIN_STYLE, styleOfFormat } from "./formats";
import type { CellStyle } from "./formats";
import { createAreas, readRange } from "./references";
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
const BUILT_IN_FORMATS = 164;

const BUILT_IN_STYLES = Array.from(
  { length: BUILT_IN_FORMATS },
  (_none, format) => styleOfFormat(format, undefined),
);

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
    const piece = { text: text.add, close: text.endElement };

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

export type CellStyles = readonly CellStyle[] | null;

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

  const styles = new Map<number, CellStyle>();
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
                    if (formatCode.length > bounds.workbook.maxFormatLength) {
                      throw new WorkbookStopError("xml_unsafe");
                    }

                    const format = formatNumber(numFmtId);

                    const style = styleOfFormat(format, formatCode);

                    budget.take(RANGE_BYTES);

                    if (style.padding && "rules" in style.padding) {
                      budget.take(
                        RANGE_BYTES * (1 + style.padding.rules.length),
                      );
                    }

                    styles.set(format, style);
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

  return formats.map(
    (format) => styles.get(format) ?? BUILT_IN_STYLES[format] ?? PLAIN_STYLE,
  );
}

async function mentionsMerges(member: ZipMember): Promise<boolean> {
  const words = [
    Buffer.from(MERGE_WORD),
    Buffer.from(MERGE_WORD, "utf16le").subarray(0, -1),
  ];

  const longest = Math.max(...words.map(({ length }) => length)) - 1;
  let before = Buffer.alloc(0);

  for await (const chunk of contentOf(member)) {
    const places = [Buffer.concat([before, chunk.subarray(0, longest)]), chunk];

    if (words.some((word) => places.some((bytes) => bytes.includes(word)))) {
      return true;
    }

    before = Buffer.concat([before, chunk.subarray(-longest)]).subarray(
      -longest,
    );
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

  const areas = createAreas();
  let started = 0;

  return {
    covers(place) {
      let next = inOrder[started];

      while (next !== undefined && next.first.row <= place.row) {
        areas.start(next, started);
        started += 1;
        next = inOrder[started];
      }

      const first = inOrder[areas.nameAt(place) ?? -1]?.first;

      return (
        first !== undefined &&
        (first.row !== place.row || first.column !== place.column)
      );
    },
  };
}

export async function readMergedCells(
  member: ZipMember,
  bounds: WorkbookBounds,
  budget: Budget,
): Promise<MergedCells> {
  const ranges: CellRange[] = [];

  const areas = createBudget(bounds.workbook.maxMergedAreas, "tables_exceeded");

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
                      areas.take(1);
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
