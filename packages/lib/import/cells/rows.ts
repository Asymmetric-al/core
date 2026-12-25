import { refusedHeader } from "./headers";
import type { IdentifierHeader } from "./headers";
import { holdsIdentifier } from "./identifiers";

export interface NameAbove {
  readonly identifier: IdentifierHeader;
  readonly name: string | null;
}

const ROWS_ABOVE = 50;

const LONGEST_NAME = 100;

const SEPARATORS = [",", ";", "\t", "|"];

const isBlank = (cell: string) => cell.trim() === "";

const isSpeakable = (name: string) =>
  name.length <= LONGEST_NAME &&
  !/\d{4}/u.test(name) &&
  holdsIdentifier(name) === undefined;

export function createNamesAbove() {
  const rows: (readonly string[])[] = [];

  const nameAbove = (header: string, column: number): NameAbove | undefined => {
    if (refusedHeader(header) !== undefined) {
      return undefined;
    }

    const above = rows
      .flatMap((cells) => cells[column]?.trim() ?? [])
      .filter((cell) => cell !== "")
      .reverse();

    const found = above.find((cell) => refusedHeader(cell) !== undefined);
    const name = found ?? above[0];

    const identifier =
      name === undefined
        ? undefined
        : refusedHeader(found ?? `${name} ${header}`);

    return name === undefined || identifier === undefined
      ? undefined
      : { identifier, name: isSpeakable(name) ? name : null };
  };

  return {
    add(cells: readonly string[]): void {
      rows.push(cells);

      if (rows.length > ROWS_ABOVE) {
        rows.shift();
      }
    },
    found: (headers: readonly string[]): readonly (NameAbove | undefined)[] =>
      headers.map(nameAbove),
  };
}

export function createRowWidths() {
  const widths = new Set<number>();
  const withoutDigits = new Set<number>();
  let isMalformed = false;

  const expected = (header: number, refused: readonly number[]): number => {
    const [shared = header, ...others] = widths;

    return others.length === 0 &&
      refused.every((column) => !withoutDigits.has(column))
      ? shared
      : header;
  };

  return {
    add(
      rows: readonly {
        readonly cells: readonly string[];
        readonly malformedColumns: readonly number[];
      }[],
    ): void {
      for (const { cells, malformedColumns } of rows) {
        if (malformedColumns.length > 0) {
          isMalformed = true;
          continue;
        }

        widths.add(cells.length);

        for (const [index, cell] of cells.entries()) {
          if (
            !withoutDigits.has(index + 1) &&
            !isBlank(cell) &&
            !/\d/u.test(cell)
          ) {
            withoutDigits.add(index + 1);
          }
        }
      }
    },

    expected,

    areAligned: (header: number, refused: readonly number[]): boolean =>
      !isMalformed &&
      [...widths].every((width) => width === expected(header, refused)),
  };
}

function mostCommonWidth(rows: readonly (readonly string[])[]): number {
  const counts = new Map<number, number>();

  for (const { length } of rows) {
    counts.set(length, (counts.get(length) ?? 0) + 1);
  }

  const most = Math.max(0, ...counts.values());

  return Math.max(
    0,
    ...[...counts].flatMap(([width, count]) => (count === most ? [width] : [])),
  );
}

const namesJoined = (
  cells: readonly string[],
  below: readonly (readonly string[])[],
) =>
  cells.some((cell) =>
    SEPARATORS.some(
      (separator) =>
        cell.includes(separator) &&
        cell
          .split(separator)
          .some((part) => refusedHeader(part) !== undefined) &&
        below.some((row) => row.some((other) => other.includes(separator))),
    ),
  );

export function withheldCells(
  rows: readonly (readonly string[])[],
): readonly (readonly boolean[])[] {
  const refusedFrom = new Map<number, number>();
  const namesIn = new Set<number>();
  const doubtful = new Set<number>();

  const joinedRow = rows.findIndex((cells, place) =>
    namesJoined(cells, rows.slice(place + 1)),
  );

  for (const [place, cells] of rows.entries()) {
    for (const [index, cell] of cells.entries()) {
      if (holdsIdentifier(cell) !== undefined) {
        doubtful.add(index);
      }

      if (refusedHeader(cell) !== undefined) {
        namesIn.add(place);
        refusedFrom.set(
          index,
          Math.min(place, refusedFrom.get(index) ?? place),
        );
      }
    }
  }

  const width = mostCommonWidth(rows);
  const isProtected = refusedFrom.size > 0 || doubtful.size > 0;

  return rows.map((cells, place) => {
    const isShifted =
      isProtected && cells.length !== width && !namesIn.has(place);

    const isBelowJoined = joinedRow !== -1 && place > joinedRow;

    return cells.map(
      (_, index) =>
        isShifted ||
        isBelowJoined ||
        doubtful.has(index) ||
        place > (refusedFrom.get(index) ?? place),
    );
  });
}
