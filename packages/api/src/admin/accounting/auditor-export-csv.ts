import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";

import { minorUnitsToDecimal } from "../../money";

interface Column<Row> {
  readonly name: string;
  readonly cell: (row: Row) => string;
  readonly cents?: (row: Row) => number;
}

export interface CsvPage {
  readonly bytes: Uint8Array;
  readonly rows: number;
  readonly cents: readonly number[];
}

export interface ExportFile {
  readonly name: string;
  readonly holds: string;
  readonly columns: readonly string[];
  readonly amounts: readonly string[];
  readonly pages: () => AsyncGenerator<CsvPage>;
}

export const dollars = (cents: number) => minorUnitsToDecimal(cents, "usd");

export const text = <Row>(
  name: string,
  of: (row: Row) => string | null | undefined,
): Column<Row> => ({
  name,
  cell: (row) => {
    const said = of(row);

    return said === null || said === undefined ? "" : csvSafeCell(said);
  },
});

export const amount = <Row>(
  name: string,
  of: (row: Row) => number | null,
): Column<Row> => ({
  name,
  cell: (row) => {
    const cents = of(row);

    return cents === null ? "" : dollars(cents);
  },
  cents: (row) => of(row) ?? 0,
});

export const count = <Row>(
  name: string,
  of: (row: Row) => number | null,
): Column<Row> => ({ name, cell: (row) => String(of(row) ?? "") });

export const flag = <Row>(
  name: string,
  of: (row: Row) => boolean | null,
): Column<Row> => ({
  name,
  cell: (row) => {
    const said = of(row);

    return said === null ? "" : csvSafeCell(said ? "yes" : "no");
  },
});

const recordOf = (cells: readonly string[]) =>
  cells.join(",") + CSV_RECORD_SEPARATOR;

export const csvFile = <Row>(
  name: string,
  holds: string,
  columns: readonly Column<Row>[],
  read: () => AsyncIterable<readonly Row[]> | Iterable<readonly Row[]>,
): ExportFile => {
  const names = columns.map((column) => column.name);
  const encoder = new TextEncoder();
  const summed = columns.flatMap(({ cents }) => cents ?? []);

  return {
    name,
    holds,
    columns: names,
    amounts: columns.flatMap((column) => (column.cents ? column.name : [])),
    pages: async function* pages() {
      yield {
        bytes: encoder.encode(
          CSV_UTF8_BOM + recordOf(names.map((one) => csvSafeCell(one))),
        ),
        rows: 0,
        cents: summed.map(() => 0),
      };

      for await (const rows of read()) {
        yield {
          bytes: encoder.encode(
            rows
              .map((row) => recordOf(columns.map(({ cell }) => cell(row))))
              .join(""),
          ),
          rows: rows.length,
          cents: summed.map((centsOf) => {
            let sum = 0;

            for (const row of rows) {
              sum += centsOf(row);
            }

            return sum;
          }),
        };
      }
    },
  };
};
