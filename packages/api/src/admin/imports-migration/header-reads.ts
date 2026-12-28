import { createHash } from "node:crypto";

import {
  createCellReading,
  createColumnReader,
  createColumnsReader,
  createNumberTest,
  DATE_FORMATS,
  filledCells,
  HEADER_ROWS_OFFERED,
  hideLongNumbers,
  holdsIdentifier,
  keptHeadings,
  refusedColumns,
  withoutExamples,
} from "@asym/lib/import/cells";
import type {
  ColumnFindings,
  DateFormat,
  FoundRows,
  RefusedColumn,
} from "@asym/lib/import/cells";
import type { ImportFileAccepted } from "@asym/lib/import/profiles";
import { headedColumns } from "@asym/lib/import/text";
import type { ImportTextRow } from "@asym/lib/import/text";

import { columnName } from "./import-words";
import type { OutcomeCode } from "./outcome-codes";

export interface ReadColumn {
  readonly column: number;
  readonly header: string;
  readonly headingDigest?: string | undefined;
  readonly empty: boolean;
  readonly refused?: RefusedColumn | undefined;
  readonly found: ColumnFindings;
  readonly examples?: readonly string[] | undefined;
}

export type HeaderRead = {
  readonly row: number;
  readonly cells?: readonly string[] | undefined;
} & (
  | { readonly code: OutcomeCode }
  | { readonly rowCount: number; readonly columns: readonly ReadColumn[] }
);

type DateFit = NonNullable<ColumnFindings["dates"]["fits"][DateFormat]>;

type Rows = readonly ImportTextRow[];

const EXAMPLES = 3;
const LONG_EXAMPLE = /^.{60}(?=.)/su;
export const MAX_HEADER_READS_BYTES = 4_000_000;
const MIN_COLUMN_JSON_BYTES = 190;
const EMPTY_FINDINGS: ColumnFindings = createColumnReader().found();

const isExample = (cell: string) =>
  cell.trim() !== "" && holdsIdentifier(cell) === undefined;

const asExample = (cell: string) => {
  const text = cell.trim().replaceAll(/\s+/gu, " ");
  const start = LONG_EXAMPLE.exec(text)?.[0];

  return start === undefined ? text : `${start.trimEnd()}…`;
};

type NumberTest = ReturnType<typeof createNumberTest>;

interface KeptExamples {
  readonly all: string[];
  readonly besideProtected: string[];
}

const NO_EXAMPLES: KeptExamples = { all: [], besideProtected: [] };

function createExamples() {
  const columns = new Map<number, KeptExamples>();

  const record = (
    ordinal: number,
    cell: string,
    mayBeProtected: NumberTest,
  ): void => {
    if (cell.trim() === "") {
      return;
    }

    let kept = columns.get(ordinal);

    if (kept === undefined) {
      kept = { all: [], besideProtected: [] };
      columns.set(ordinal, kept);
    }

    if (kept.besideProtected.length < EXAMPLES && isExample(cell)) {
      const example = asExample(cell);

      if (kept.all.length < EXAMPLES) {
        kept.all.push(example);
      }

      if (!mayBeProtected(cell)) {
        kept.besideProtected.push(example);
      }
    }
  };

  return {
    add(rows: Rows, mayBeProtected: NumberTest): void {
      for (const { cells } of rows) {
        for (const [index, cell] of cells.entries()) {
          record(index + 1, cell, mayBeProtected);
        }
      }
    },
    addActive(
      rows: Rows,
      activeIndices: readonly number[],
      mayBeProtected: NumberTest,
    ): void {
      for (const { cells } of rows) {
        for (const index of activeIndices) {
          if (index >= cells.length) {
            break;
          }

          record(index + 1, cells[index] ?? "", mayBeProtected);
        }
      }
    },
    of: (column: number): KeptExamples => columns.get(column) ?? NO_EXAMPLES,
  };
}

const firstOf = <Found extends FoundRows>(
  whole: Found | null,
  first: readonly number[] = [],
): Found | null =>
  whole && {
    ...whole,
    rows: [...new Set([...first, ...whole.rows])]
      .sort((left, right) => left - right)
      .slice(0, whole.rows.length),
  };

function withFirstRows(
  whole: ColumnFindings,
  rows: Rows,
  column: number,
): ColumnFindings {
  const reader = createColumnReader();
  const readId = createCellReading("source_id", {}, whole);
  const lostZeros: number[] = [];

  for (const { ordinal, cells, partialDates, paddedColumns } of rows) {
    const cell = cells[column - 1] ?? "";

    const padded = paddedColumns?.includes(column);

    reader.add(cell, ordinal, partialDates?.includes(column), padded);

    if (
      !padded &&
      readId(cell).problem === "lost_zeros" &&
      holdsIdentifier(cell) === undefined
    ) {
      lostZeros.push(ordinal);
    }
  }

  const first = reader.found();
  const { dates, ids } = whole;
  const fits: Partial<Record<DateFormat, DateFit>> = {};

  for (const format of DATE_FORMATS) {
    const fit = dates.fits[format];

    if (fit !== undefined) {
      fits[format] = {
        count: fit.count,
        example: first.dates.fits[format]?.example ?? fit.example,
      };
    }
  }

  const doubt = firstOf(whole.doubt, first.doubt?.rows);
  const padded = firstOf(ids.padded ?? null, first.ids.padded?.rows);

  return {
    dates: {
      ...dates,
      fits,
      differing: first.dates.differing ?? dates.differing,
    },
    ids: {
      ...(padded && { padded }),
      scientific: firstOf(ids.scientific, first.ids.scientific?.rows),
      decimal: firstOf(ids.decimal, first.ids.decimal?.rows),
      lostZeros: firstOf(ids.lostZeros, lostZeros),
    },
    doubt: doubt && {
      ...doubt,
      kinds: [...new Set([...(first.doubt?.kinds ?? []), ...doubt.kinds])],
    },
  };
}

const LONGEST_SHOWN = 200;

function shortened(cell: string): string {
  if (cell.length <= LONGEST_SHOWN) {
    return cell;
  }

  const end =
    (cell.codePointAt(LONGEST_SHOWN - 1) ?? 0) > 0xff_ff
      ? LONGEST_SHOWN - 1
      : LONGEST_SHOWN;

  return `${cell.slice(0, end)}…`;
}

function filledWidth(cells: readonly string[]): number {
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    if ((cells[index] ?? "").trim() !== "") {
      return index + 1;
    }
  }

  return 0;
}

function activeIndicesOf(columnEnds: readonly number[]): readonly number[] {
  const active: number[] = [];

  for (const [index, end] of columnEnds.entries()) {
    if (end > 0) {
      active.push(index);
    }
  }

  return active;
}

function projectRow(
  cells: readonly string[],
  activeIndices: readonly number[],
): readonly string[] {
  const kept: string[] = [];

  for (const index of activeIndices) {
    if (index >= cells.length) {
      break;
    }

    kept.push(cells[index] ?? "");
  }

  return kept;
}

const isProtectedColumn = ({ refused, found }: ReadColumn) =>
  refused !== undefined || found.doubt !== null;

function withShownCells(
  reads: readonly HeaderRead[],
  offered: Rows,
  activeIndices: readonly number[],
): readonly HeaderRead[] {
  const hidden = new Set<number>();

  const shown = hideLongNumbers(
    offered.map(({ cells }) => projectRow(cells, activeIndices)),
  );

  return reads.map((read, place) => {
    const cells = (shown[place] ?? []).map((cell, position) => {
      const ordinal = (activeIndices[position] ?? 0) + 1;

      return shortened(
        hidden.has(ordinal) && /\d/u.test(cell)
          ? cell.replaceAll(/[\p{L}\d]/gu, "•")
          : cell,
      );
    });

    if ("columns" in read) {
      for (const column of read.columns) {
        if (isProtectedColumn(column)) {
          hidden.add(column.column);
        }
      }
    }

    return { ...read, cells };
  });
}

export const plainHeading = (text: string) =>
  text.normalize("NFKC").trim().replaceAll(/\s+/gu, " ").toLowerCase();

export const digestHeading = (uploadId: string, text: string) =>
  createHash("sha256")
    .update(uploadId)
    .update(plainHeading(text))
    .digest("hex");

export function createHeaderReads(
  accepted: ImportFileAccepted,
  uploadId?: string,
) {
  const isSheet = accepted.type === "xlsx";
  const { maxRows } = accepted.target.bounds;
  const offered: ImportTextRow[] = [];
  const findings = createColumnsReader(() => ({}));
  const examplesBelow = createExamples();
  const widths = new Set<number>();
  let isMalformed = false;
  let testBelow: NumberTest | undefined;

  const numberTestFor = (
    names: readonly string[],
    above: readonly (readonly string[])[],
  ): NumberTest =>
    createNumberTest(
      new Set(refusedColumns(names, above).map((refused) => refused?.kind)),
    );

  const besideAnyHeader = (): NumberTest => {
    const seen = new Set<number>();

    for (const { cells } of offered) {
      for (const [index, cell] of cells.entries()) {
        if (cell.trim() !== "") {
          seen.add(index);
        }
      }
    }

    const active = [...seen].sort((left, right) => left - right);

    const projected = offered.map(({ cells }) =>
      active.map((index) => cells[index] ?? ""),
    );

    const tests = projected.map((cells, place) =>
      numberTestFor(cells, projected.slice(0, place)),
    );

    return (cell) => tests.some((mayBeProtected) => mayBeProtected(cell));
  };

  const addBelow = (rows: Rows): void => {
    findings.add(rows);

    for (const { cells, malformedColumns } of rows) {
      widths.add(isSheet ? filledWidth(cells) : cells.length);
      isMalformed ||= malformedColumns.length > 0;
    }
  };

  const columnsBelow = (
    names: readonly string[],
    active: readonly number[],
    activeNames: readonly string[],
    activeAbove: readonly (readonly string[])[],
    activeIndices: readonly number[],
    place: number,
    isFilled: (column: number) => boolean,
  ): readonly ReadColumn[] => {
    const kept = keptHeadings(activeNames, activeAbove);
    const examples = createExamples();

    examples.addActive(
      offered.slice(place + 1),
      activeIndices,
      numberTestFor(activeNames, activeAbove),
    );

    const columns = headedColumns(activeNames, activeAbove, (position) =>
      isFilled((active[position - 1] ?? 0) + 1),
    ).map((headed, position) => {
      const ordinal = (active[position] ?? 0) + 1;
      const column = { ...headed, ordinal };

      const found = column.empty
        ? EMPTY_FINDINGS
        : withFirstRows(
            findings.found(ordinal),
            offered.slice(place + 1),
            ordinal,
          );

      return {
        column,
        found,
        isProtected: column.refused !== undefined || found.doubt !== null,
      };
    });

    const isShifted =
      (isMalformed ||
        [...widths].some((width) =>
          isSheet ? width > names.length : width !== names.length,
        )) &&
      columns.some(({ isProtected }) => isProtected);

    const kind = columns.some(({ isProtected }) => isProtected)
      ? "besideProtected"
      : "all";

    return columns.map(
      ({ column: { ordinal, empty, refused }, found, isProtected }, index) => ({
        column: ordinal,
        header: kept[index] ?? columnName(ordinal),
        ...(uploadId !== undefined &&
          refused === undefined &&
          (kept[index] === null || kept[index] === columnName(ordinal)) && {
            headingDigest: digestHeading(uploadId, activeNames[index] ?? ""),
          }),
        empty,
        ...(refused && { refused }),
        found: isShifted || isProtected ? withoutExamples(found) : found,
        examples:
          isShifted || isProtected
            ? []
            : [
                ...examples.of(ordinal)[kind],
                ...examplesBelow.of(ordinal)[kind],
              ].slice(0, EXAMPLES),
      }),
    );
  };

  return {
    add(rows: Rows): void {
      const missing = HEADER_ROWS_OFFERED - offered.length;

      const below = rows.slice(missing);

      offered.push(...rows.slice(0, missing));

      if (below.length > 0) {
        addBelow(below);
        testBelow ??= besideAnyHeader();
        examplesBelow.add(below, testBelow);
      }
    },

    offered: (): readonly (readonly string[])[] =>
      offered.map(({ cells }) => cells),

    async found(
      rowCount: number,
      columnEnds: readonly number[],
      keep?: () => Promise<void>,
    ): Promise<
      | { readonly ok: true; readonly value: readonly HeaderRead[] }
      | { readonly ok: false; readonly code: "first_rows_too_large" }
    > {
      const activeIndices = activeIndicesOf(columnEnds);

      const projectedOffered = offered.map(({ cells }) =>
        activeIndices.map((index) => cells[index] ?? ""),
      );

      const filledCounts = projectedOffered.map(filledCells);

      type Candidate =
        | {
            readonly header: ImportTextRow;
            readonly place: number;
            readonly read: HeaderRead;
          }
        | {
            readonly header: ImportTextRow;
            readonly place: number;
            readonly read?: undefined;
            readonly active: readonly number[];
            readonly activeNames: readonly string[];
          };

      const candidates: readonly Candidate[] = offered.map((header, place) => {
        const { ordinal: row, cells: names, malformedColumns } = header;
        const active = activeIndices.filter((col) => col < names.length);
        const activeNames = active.map((col) => names[col] ?? "");

        if (rowCount - place - 1 > maxRows) {
          return {
            header,
            place,
            read: { row, code: "file_over_limits" },
          };
        }

        if (
          filledCounts[place] === 1 &&
          filledCounts.slice(place + 1).some((count) => count > 1)
        ) {
          return {
            header,
            place,
            read: { row, code: "header_row_names_one_column" },
          };
        }

        if (
          malformedColumns.length > 0 ||
          activeNames.some((name) => holdsIdentifier(name) !== undefined)
        ) {
          return {
            header,
            place,
            read: { row, code: "header_row_not_usable" },
          };
        }

        return { header, place, active, activeNames };
      });

      const minimumBytes = candidates.reduce(
        (sum, candidate) =>
          sum +
          (candidate.read === undefined
            ? candidate.active.length * MIN_COLUMN_JSON_BYTES
            : 40),
        2,
      );

      if (minimumBytes > MAX_HEADER_READS_BYTES) {
        return { ok: false, code: "first_rows_too_large" };
      }

      const reads: HeaderRead[] = [];
      let storedBytes = 2;

      for (const candidate of [...candidates].reverse()) {
        const { header, place } = candidate;

        const read: HeaderRead =
          candidate.read === undefined
            ? {
                row: header.ordinal,
                rowCount: rowCount - place - 1,
                columns: columnsBelow(
                  header.cells,
                  candidate.active,
                  candidate.activeNames,
                  projectedOffered.slice(0, place),
                  activeIndices,
                  place,
                  (column) => (columnEnds[column - 1] ?? 0) > header.ordinal,
                ),
              }
            : candidate.read;

        storedBytes += Buffer.byteLength(JSON.stringify(read)) + 1;

        if (storedBytes > MAX_HEADER_READS_BYTES) {
          return { ok: false, code: "first_rows_too_large" };
        }

        reads.unshift(read);
        addBelow([header]);
        await keep?.();
      }

      const result = isSheet
        ? withShownCells(reads, offered, activeIndices)
        : reads;

      return Buffer.byteLength(JSON.stringify(result)) > MAX_HEADER_READS_BYTES
        ? { ok: false, code: "first_rows_too_large" }
        : { ok: true, value: result };
    },
  };
}
