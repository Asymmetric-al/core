import {
  createCellReading,
  createColumnReader,
  createColumnsReader,
  createNumberTest,
  DATE_FORMATS,
  filledCells,
  HEADER_ROWS_OFFERED,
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
import { headedColumns } from "@asym/lib/import/text";
import type { ImportTextRow } from "@asym/lib/import/text";

import { columnName } from "./import-words";
import type { OutcomeCode } from "./outcome-codes";

export interface ReadColumn {
  readonly column: number;
  readonly header: string;
  readonly empty: boolean;
  readonly refused?: RefusedColumn | undefined;
  readonly found: ColumnFindings;
  readonly examples?: readonly string[] | undefined;
}

export type HeaderRead = { readonly row: number } & (
  | { readonly code: OutcomeCode }
  | { readonly rowCount: number; readonly columns: readonly ReadColumn[] }
);

type DateFit = NonNullable<ColumnFindings["dates"]["fits"][DateFormat]>;

type Rows = readonly ImportTextRow[];

const EXAMPLES = 3;
const LONG_EXAMPLE = /^.{60}(?=.)/su;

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
  const columns: KeptExamples[] = [];

  return {
    add(rows: Rows, mayBeProtected: NumberTest): void {
      for (const { cells } of rows) {
        for (const [index, cell] of cells.entries()) {
          columns[index] ??= { all: [], besideProtected: [] };
          const { all, besideProtected } = columns[index];

          if (besideProtected.length < EXAMPLES && isExample(cell)) {
            const example = asExample(cell);

            if (all.length < EXAMPLES) {
              all.push(example);
            }

            if (!mayBeProtected(cell)) {
              besideProtected.push(example);
            }
          }
        }
      }
    },
    of: (column: number): KeptExamples => columns[column - 1] ?? NO_EXAMPLES,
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

  for (const { ordinal, cells } of rows) {
    const cell = cells[column - 1] ?? "";

    reader.add(cell, ordinal);

    if (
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

  return {
    dates: {
      ...dates,
      fits,
      differing: first.dates.differing ?? dates.differing,
    },
    ids: {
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

export function createHeaderReads(maxRows: number) {
  const offered: ImportTextRow[] = [];
  const findings = createColumnsReader(() => ({}));
  const examplesBelow = createExamples();
  const widths = new Set<number>();
  let isMalformed = false;
  let testBelow: NumberTest | undefined;

  const numberTestAt = (place: number): NumberTest =>
    createNumberTest(
      new Set(
        refusedColumns(
          offered[place]?.cells ?? [],
          offered.slice(0, place).map(({ cells }) => cells),
        ).map((refused) => refused?.kind),
      ),
    );

  const besideAnyHeader = (): NumberTest => {
    const tests = offered.map((_, place) => numberTestAt(place));

    return (cell) => tests.some((mayBeProtected) => mayBeProtected(cell));
  };

  const addBelow = (rows: Rows): void => {
    findings.add(rows);

    for (const { cells, malformedColumns } of rows) {
      widths.add(cells.length);
      isMalformed ||= malformedColumns.length > 0;
    }
  };

  const columnsBelow = (
    names: readonly string[],
    place: number,
    isFilled: (column: number) => boolean,
  ): readonly ReadColumn[] => {
    const above = offered.slice(0, place).map(({ cells }) => cells);
    const kept = keptHeadings(names, above);
    const examples = createExamples();

    examples.add(offered.slice(place + 1), numberTestAt(place));

    const columns = headedColumns(names, above, isFilled).map((column) => {
      const found = withFirstRows(
        findings.found(column.ordinal),
        offered.slice(place + 1),
        column.ordinal,
      );

      return {
        column,
        found,
        isProtected: column.refused !== undefined || found.doubt !== null,
      };
    });

    const isShifted =
      (isMalformed || [...widths].some((width) => width !== names.length)) &&
      columns.some(({ isProtected }) => isProtected);

    const kind = columns.some(({ isProtected }) => isProtected)
      ? "besideProtected"
      : "all";

    return columns.map(
      ({ column: { ordinal, empty, refused }, found, isProtected }, index) => ({
        column: ordinal,
        header: kept[index] ?? columnName(ordinal),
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

  const readBelow = (
    { ordinal: row, cells: names, malformedColumns }: ImportTextRow,
    place: number,
    rowCount: number,
    columnEnds: readonly number[],
  ): HeaderRead => {
    if (rowCount - place - 1 > maxRows) {
      return { row, code: "file_over_limits" };
    }

    if (
      filledCells(names) === 1 &&
      offered.slice(place + 1).some(({ cells }) => filledCells(cells) > 1)
    ) {
      return { row, code: "header_row_names_one_column" };
    }

    if (
      malformedColumns.length > 0 ||
      names.some((name) => holdsIdentifier(name) !== undefined)
    ) {
      return { row, code: "header_row_not_usable" };
    }

    return {
      row,
      rowCount: rowCount - place - 1,
      columns: columnsBelow(
        names,
        place,
        (column) => (columnEnds[column - 1] ?? 0) > row,
      ),
    };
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
    ): Promise<readonly HeaderRead[]> {
      const reads: HeaderRead[] = [];

      for (const [index, header] of [...offered].reverse().entries()) {
        reads.unshift(
          readBelow(header, offered.length - index - 1, rowCount, columnEnds),
        );
        addBelow([header]);
        await keep?.();
      }

      return reads;
    },
  };
}
