import { WorkbookStopError } from "./stop";

export interface CellPlace {
  readonly row: number;
  readonly column: number;
}

export interface CellRange {
  readonly first: CellPlace;
  readonly last: CellPlace;
}

const PLACE = /^([A-Z]{1,3})([1-9]\d{0,6})$/u;

const LETTERS = 26;
const BEFORE_A = 64;

function placeOf(reference: string): CellPlace {
  const [, letters, digits] = PLACE.exec(reference) ?? [];

  if (letters === undefined || digits === undefined) {
    throw new WorkbookStopError("workbook_damaged");
  }

  let column = 0;

  for (let index = 0; index < letters.length; index += 1) {
    column = column * LETTERS + (letters.codePointAt(index) ?? 0) - BEFORE_A;
  }

  return { row: Number(digits), column };
}

const LAST = placeOf("XFD1048576");

export const LAST_ROW = LAST.row;
export const LAST_COLUMN = LAST.column;

export const readPlace = placeOf;

export function readRange(reference: string): CellRange {
  const [from = "", to = from, ...rest] = reference.split(":");
  const first = placeOf(from);
  const last = placeOf(to);

  if (
    rest.length > 0 ||
    first.row > last.row ||
    first.column > last.column ||
    last.row > LAST_ROW ||
    last.column > LAST_COLUMN
  ) {
    throw new WorkbookStopError("workbook_damaged");
  }

  return { first, last };
}
