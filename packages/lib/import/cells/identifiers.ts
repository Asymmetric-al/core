import { refusedHeader } from "./headers";

export type IdentifierValue = "card_number" | "ssn";

export const VALUES_THAT_HOLD_A_COLUMN = 1;

const CARD_DIGITS = { fewest: 13, most: 19 };

const LONGEST_PHONE = 15;

const PLAIN = /^[\s -~]*$/u;

const DIGITS_IN_A_ROW = /\d{3}/u;

const NUMBER_RUN = /\d+(?:[\s\p{Pd}\u2212]{1,3}\d+)*/gu;

const SSN =
  /(?<!\d|\d[\p{Pd}\u2212])\d{3}[\p{Pd}\u2212]\d{2}[\p{Pd}\u2212]\d{4}(?!\d|[\p{Pd}\u2212]\d)/u;

const CARD_GROUPS = /^(?:444[1-4]|4444[1-3]|46[45])$/u;

const CODE_BEFORE = /[\d-][a-f]{1,6}$/iu;
const CODE_AFTER = /^[a-f]{1,6}[\d-]/iu;

const between = (first: number, last: number) => (prefix: number) =>
  prefix >= first && prefix <= last;

const ISSUERS: readonly {
  readonly digits: number;
  readonly holds: (prefix: number) => boolean;
  readonly lengths: readonly number[];
}[] = [
  { digits: 1, holds: between(4, 4), lengths: [13, 16, 19] },
  { digits: 2, holds: between(51, 55), lengths: [16] },
  { digits: 4, holds: between(2221, 2720), lengths: [16] },
  { digits: 2, holds: (prefix) => [34, 37].includes(prefix), lengths: [15] },
  { digits: 4, holds: between(6011, 6011), lengths: [16, 17, 18, 19] },
  { digits: 3, holds: between(644, 659), lengths: [16, 17, 18, 19] },
  { digits: 2, holds: between(62, 62), lengths: [16, 17, 18, 19] },
  { digits: 3, holds: between(300, 305), lengths: [14, 16, 17, 18, 19] },
  {
    digits: 2,
    holds: (prefix) => [36, 38, 39].includes(prefix),
    lengths: [14, 16, 17, 18, 19],
  },
  { digits: 4, holds: between(3528, 3589), lengths: [16, 17, 18, 19] },
  {
    digits: 4,
    holds: (prefix) =>
      [5018, 5020, 5038, 5893, 6304, 6759, 6761, 6762, 6763].includes(prefix),
    lengths: [13, 14, 15, 16, 17, 18, 19],
  },
];

function hasCheckDigit(digits: string): boolean {
  let sum = 0;

  for (let place = 0; place < digits.length; place += 1) {
    const digit = Number(digits[digits.length - 1 - place]);
    const counted = place % 2 === 0 ? digit : digit * 2;
    sum += counted > 9 ? counted - 9 : counted;
  }

  return sum % 10 === 0;
}

const isCardNumber = (digits: string) =>
  digits.length >= CARD_DIGITS.fewest &&
  digits.length <= CARD_DIGITS.most &&
  ISSUERS.some(
    ({ digits: taken, holds, lengths }) =>
      lengths.includes(digits.length) && holds(Number(digits.slice(0, taken))),
  ) &&
  hasCheckDigit(digits);

function holdsCard(groups: readonly string[]): boolean {
  if (groups.length < CARD_DIGITS.most && isCardNumber(groups.join(""))) {
    return true;
  }

  return groups.some((group, start) => {
    if (isCardNumber(group)) {
      return true;
    }

    let sizes = "";
    let digits = "";

    for (
      let next = start;
      next < groups.length && digits.length < CARD_DIGITS.most;
      next += 1
    ) {
      const part = groups[next] ?? "";
      sizes += part.length > 9 ? "x" : `${part.length}`;
      digits += part;

      if (CARD_GROUPS.test(sizes) && isCardNumber(digits)) {
        return true;
      }
    }

    return false;
  });
}

function isPartOfSomethingElse(
  text: string,
  start: number,
  end: number,
  length: number,
): boolean {
  const before = text.slice(Math.max(0, start - 8), start);
  const after = text.slice(end, end + 8);

  return (
    /\d[.,]$/u.test(before) ||
    CODE_BEFORE.test(before) ||
    CODE_AFTER.test(after) ||
    (before.endsWith("+") && length <= LONGEST_PHONE)
  );
}

export function holdsIdentifier(value: string): IdentifierValue | undefined {
  const text = PLAIN.test(value)
    ? value
    : value.normalize("NFKC").replaceAll(/\p{Cf}/gu, "");

  if (!DIGITS_IN_A_ROW.test(text)) {
    return undefined;
  }

  if (SSN.test(text)) {
    return "ssn";
  }

  for (const { 0: run, index } of text.matchAll(NUMBER_RUN)) {
    if (run.length >= CARD_DIGITS.fewest) {
      const groups = run.match(/\d+/gu) ?? [];

      if (
        holdsCard(groups) &&
        !isPartOfSomethingElse(
          text,
          index,
          index + run.length,
          groups.join("").length,
        )
      ) {
        return "card_number";
      }
    }
  }

  return undefined;
}

export function withheldCells(
  rows: readonly (readonly string[])[],
): readonly (readonly boolean[])[] {
  const refused = new Set<number>();

  return rows.map((cells) => {
    const withheld = cells.map(
      (cell, index) =>
        refused.has(index) || holdsIdentifier(cell) !== undefined,
    );

    for (const [index, cell] of cells.entries()) {
      if (refusedHeader(cell) !== undefined) {
        refused.add(index);
      }
    }

    return withheld;
  });
}
