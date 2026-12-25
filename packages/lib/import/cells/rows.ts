import { refusedHeader } from "./headers";
import type { IdentifierHeader } from "./headers";
import { holdsIdentifier } from "./identifiers";
import { couldHold, traitsOf } from "./traits";

export interface NameNearby {
  readonly identifier: IdentifierHeader;
  readonly name: string | null;
  readonly side: "above" | "below";
}

export const HEADER_ROWS_OFFERED = 10;

const LONGEST_NAME = 100;

const DIGITS_OF_A_VALUE = 4;

const SEPARATORS = [",", ";", "\t", "|"];

const isBlank = (cell: string) => cell.trim() === "";

export const mayHoldValue = (name: string): boolean =>
  name.normalize("NFKC").replaceAll(/\P{Nd}/gu, "").length >=
    DIGITS_OF_A_VALUE || holdsIdentifier(name) !== undefined;

const isSpeakable = (name: string) =>
  name.length <= LONGEST_NAME && !mayHoldValue(name);

const isRefused = (cell: string) => refusedHeader(cell) !== undefined;

export interface NamesNearby {
  readonly columns: readonly (NameNearby | undefined)[];
  readonly headingsWithheld: boolean;
  readonly nameOutside: boolean;
}

export function createNamesNearby() {
  const rows: Record<NameNearby["side"], (readonly string[])[]> = {
    above: [],
    below: [],
  };

  const nearby = (
    side: NameNearby["side"],
    name: string,
    identifier: IdentifierHeader,
  ): NameNearby => ({
    identifier,
    name: isSpeakable(name) ? name : null,
    side,
  });

  const namesOf = (side: NameNearby["side"], column: number) =>
    rows[side]
      .map((cells) => cells[column]?.trim() ?? "")
      .filter((cell) => cell !== "");

  const joinedAbove = (header: string, column: number) => {
    const name = namesOf("above", column).at(-1);

    const identifier =
      name === undefined ? undefined : refusedHeader(`${name} ${header}`);

    return name === undefined || identifier === undefined
      ? undefined
      : nearby("above", name, identifier);
  };

  const nameFor = (header: string, column: number): NameNearby | undefined => {
    if (isRefused(header)) {
      return undefined;
    }

    for (const [side, names] of [
      ["above", namesOf("above", column).reverse()],
      ["below", namesOf("below", column)],
    ] as const) {
      for (const name of names) {
        const identifier = refusedHeader(name);

        if (identifier !== undefined) {
          return nearby(side, name, identifier);
        }
      }
    }

    return joinedAbove(header, column);
  };

  return {
    add(side: NameNearby["side"], cells: readonly string[]): void {
      if (
        rows[side].length < HEADER_ROWS_OFFERED &&
        !cells.every((cell) => isBlank(cell))
      ) {
        rows[side].push(cells);
      }
    },

    found(headers: readonly string[]): NamesNearby {
      const columns = headers.map(nameFor);

      const isOutside = (cells: readonly string[]) =>
        cells.slice(headers.length).some(isRefused);

      return {
        columns,
        headingsWithheld: rows.above.some(
          (cells) => cells.length !== headers.length && cells.some(isRefused),
        ),
        nameOutside: [...rows.above, ...rows.below].some(isOutside),
      };
    },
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
        cell.split(separator).some(isRefused) &&
        below.some((row) => row.some((other) => other.includes(separator))),
    ),
  );

function rowsOfNames(rows: readonly (readonly string[])[]): readonly number[] {
  const naming = rows.flatMap((cells, place) =>
    cells.some(isRefused) ? [place] : [],
  );

  const plain = naming.filter((place) =>
    rows[place]?.every((cell) => isRefused(cell) || !mayHoldValue(cell)),
  );

  return plain.length > 0 ? plain : naming.slice(0, 1);
}

export function withheldCells(
  rows: readonly (readonly string[])[],
): readonly (readonly boolean[])[] {
  const names = new Map<
    number,
    { readonly from: number; readonly kind: IdentifierHeader }[]
  >();

  const doubtful = new Set<number>();

  const joinedRow = rows.findIndex((cells, place) =>
    namesJoined(cells, rows.slice(place + 1)),
  );

  for (const [place, cells] of rows.entries()) {
    for (const [index, cell] of cells.entries()) {
      if (holdsIdentifier(cell) !== undefined) {
        doubtful.add(index);
      }

      const kind = refusedHeader(cell);

      if (kind !== undefined) {
        names.set(index, [...(names.get(index) ?? []), { from: place, kind }]);
      }
    }
  }

  const named = rowsOfNames(rows);

  const width = rows[named.at(-1) ?? -1]?.length ?? mostCommonWidth(rows);
  const isProtected = names.size > 0 || doubtful.size > 0;

  const kindsAbove = (index: number, place: number) =>
    (names.get(index) ?? []).flatMap(({ from, kind }) =>
      from < place ? [kind] : [],
    );

  const isShifted = (cells: readonly string[], place: number) =>
    isProtected &&
    !named.includes(place) &&
    (cells.length !== width ||
      (cells.some(mayHoldValue) &&
        cells.some(
          (cell, index) => !couldHold(kindsAbove(index, place), traitsOf(cell)),
        )));

  return rows.map((cells, place) => {
    const isWithheld =
      isShifted(cells, place) || (joinedRow !== -1 && place > joinedRow);

    return cells.map(
      (cell, index) =>
        isWithheld ||
        doubtful.has(index) ||
        kindsAbove(index, place).length > 0 ||
        (isRefused(cell) && mayHoldValue(cell)),
    );
  });
}
