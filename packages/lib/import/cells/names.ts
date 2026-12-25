import { readHeading } from "./headers";
import type { Heading, IdentifierHeader } from "./headers";
import { isWrittenDate } from "./dates";
import { digitsIn, plainText } from "./identifiers";

export interface RefusedColumn {
  readonly kind: IdentifierHeader;
  readonly because: "above" | "around" | "name";
}

type Rows = readonly (readonly string[])[];

export const HEADER_ROWS_OFFERED = 10;

const LONG_NUMBER = 5;

const LONG_NUMBER_NEAR_A_NAME = 3;

const NAMES_IN_A_ROW = 2;

const LONGEST_NAME_ABOVE = 500;

const PASSPORT_NUMBERS = [
  /^[a-z]{1,2}\d{6,8}$/iu,
  /^(?=\D*\d)[cfghjk][\db-df-hj-np-tv-z]{8}$/iu,
];

const isPassportNumber = (cell: string) => {
  const text = plainText(cell).trim();

  return PASSPORT_NUMBERS.some((written) => written.test(text));
};

export function createNumberTest(
  kinds: ReadonlySet<IdentifierHeader | undefined>,
): (cell: string) => boolean {
  const fewest = kinds.has("card_security_code")
    ? LONG_NUMBER_NEAR_A_NAME
    : LONG_NUMBER;

  return (cell) => {
    const text = plainText(cell);

    return (
      (digitsIn(text) >= fewest &&
        !/\p{L}/u.test(text) &&
        !isWrittenDate(text)) ||
      (kinds.has("passport") && isPassportNumber(text))
    );
  };
}

export const filledCells = (cells: readonly string[]): number =>
  cells.filter((cell) => cell.trim() !== "").length;

const GIVES: Readonly<
  Record<
    NonNullable<Heading["bare"]>,
    (heading: Heading) => IdentifierHeader | undefined
  >
> = {
  account: ({ isBankName }) => (isBankName ? "bank_account" : undefined),
  card_code: ({ isCardName }) =>
    isCardName ? "card_security_code" : undefined,
  other: ({ kind, isBankName }) =>
    kind ?? (isBankName ? "bank_account" : undefined),
};

export function refusedColumns(
  header: readonly string[],
  above: Rows,
): readonly (RefusedColumn | undefined)[] {
  const names = header.map(readHeading);

  const rows = [...above].reverse().map((cells) => ({
    headings: cells.map((cell) =>
      readHeading(cell.length > LONGEST_NAME_ABOVE ? "" : cell),
    ),
    isNames: filledCells(cells) >= NAMES_IN_A_ROW,
  }));

  const around = [...names, ...rows.flatMap(({ headings }) => headings)];

  const firstIn = (
    headings: readonly Heading[],
    bare: NonNullable<Heading["bare"]>,
  ) => headings.map(GIVES[bare]).find((kind) => kind !== undefined);

  const nearest = {
    account: firstIn(around, "account"),
    card_code: firstIn(around, "card_code"),
    other: firstIn(around, "other"),
  };

  return names.map(({ kind, bare }, index) => {
    if (kind !== undefined) {
      return { kind, because: "name" };
    }

    const straight = rows.find(
      ({ headings, isNames }) => isNames && headings[index]?.kind !== undefined,
    )?.headings[index]?.kind;

    if (straight !== undefined) {
      return { kind: straight, because: "above" };
    }

    const isLong = digitsIn(header[index] ?? "") >= LONG_NUMBER;

    const taken = bare ?? (isLong ? "other" : undefined);
    const own = rows.flatMap(({ headings }) => headings[index] ?? []);
    const found = taken && (firstIn(own, taken) ?? nearest[taken]);

    return found && { kind: found, because: "around" };
  });
}

type Hide = (cell: string) => string;

function createHide(rows: Rows): Hide {
  const headings = rows.flatMap((cells) => cells.map(readHeading));
  const hasPassport = headings.some(({ kind }) => kind === "passport");

  const isNamed = headings.some(
    ({ kind, isBankName }) => kind !== undefined || isBankName,
  );

  const fewest = isNamed ? LONG_NUMBER_NEAR_A_NAME : LONG_NUMBER;

  return (cell) => {
    if (hasPassport && isPassportNumber(cell)) {
      return plainText(cell).replaceAll(/[\p{L}\d]/gu, "•");
    }

    return digitsIn(cell) >= fewest
      ? plainText(cell).replaceAll(/\d/gu, "•")
      : cell;
  };
}

export function keptHeadings(
  header: readonly string[],
  above: Rows,
): readonly (string | null)[] {
  const hide = createHide([header, ...above]);

  return header.map((cell) => (hide(cell) === cell ? cell : null));
}

export function hideLongNumbers(rows: Rows): Rows {
  const hide = createHide(rows);

  return rows.map((cells) => cells.map(hide));
}
