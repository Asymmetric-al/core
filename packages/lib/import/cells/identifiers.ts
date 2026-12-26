export type IdentifierValue = "card_number" | "ssn";

export const VALUES_THAT_HOLD_A_COLUMN = 1;

const CARD_DIGITS = { fewest: 14, most: 19 };

const LONGEST_PHONE = 15;

const PLAIN = /^[\s -~]*$/u;

const DIGITS_IN_A_ROW = /\d{3}/u;

const DIGIT_GROUP = /\d+/gu;

const CLOSE_GAP = /^(?:[^\S\r\n]|[\p{Pd}\u2212]){1,4}$/u;

const OTHER_GAP = /^[^\p{L}\p{N}]{1,4}$/u;

const LETTER_GAP = /^\s{0,2}x\s{0,2}$/iu;

const LIST_GAP = /[,;/|&]/u;

const SSN =
  /(?<!\d|\d[\p{Pd}\u2212])\d{3}[\p{Pd}\u2212]\d{2}[\p{Pd}\u2212]\d{4}(?!\d|[\p{Pd}\u2212]\d)/u;

const SPACED_SSN =
  /(?<![\d+]|[\d+][\s\p{Pd}\u2212]{1,3})\d{3}(?:\s|\s?[\p{Pd}\u2212]\s?)\d{2}(?:\s|\s?[\p{Pd}\u2212]\s?)\d{4}(?!\d|[\p{Pd}\u2212]\d)/u;

const NAMED_SSN =
  /(?:ssns?|social\s?security)(?:\s?(?:numbers?|nums?|no|nr|is)){0,2}[\s.:#=\p{Pd}]{0,4}\d{9}(?!\d)/iu;

const CARD_GROUPS = /^(?:444[2-4]|4444[1-3]|46[45]|448|484|844|88)$/u;

const START_OF_CARD_GROUPS = /^(?:4{1,4}|46|48|84?)$/u;

const FEWEST_GROUPS = { close: 2, other: 3 };

const ONE_DECIMAL = /^[+-]?\d{1,3}\.\d+$/u;

const CODE_LETTERS = { before: /[\da-f-]*$/iu, after: /^[\da-f-]*/iu };

const LONG_CODE = 32;

const between = (first: number, last: number) => (prefix: number) =>
  prefix >= first && prefix <= last;

const ISSUERS: readonly {
  readonly digits: number;
  readonly holds: (prefix: number) => boolean;
  readonly lengths: readonly number[];
}[] = [
  { digits: 1, holds: between(4, 4), lengths: [16, 19] },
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
    lengths: [14, 15, 16, 17, 18, 19],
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

interface DigitGroup {
  readonly digits: string;
  readonly start: number;
  readonly end: number;
}

function* digitGroups(text: string): Generator<DigitGroup> {
  for (const { 0: digits, index } of text.matchAll(DIGIT_GROUP)) {
    yield { digits, start: index, end: index + digits.length };
  }
}

function* touchingGroups(
  text: string,
): Generator<{ readonly close: boolean; readonly groups: DigitGroup[] }> {
  let groups: DigitGroup[] = [];
  let kind: string | undefined;

  for (const group of digitGroups(text)) {
    const previous = groups.at(-1);

    const gap =
      previous === undefined ? "" : text.slice(previous.end, group.start);

    const isClose = CLOSE_GAP.test(gap);
    const found = isClose || !OTHER_GAP.test(gap) ? "" : gap.trim();
    const isTouching = isClose || found !== "";

    if (previous !== undefined && (!isTouching || (kind ?? found) !== found)) {
      yield { close: kind === "" || kind === undefined, groups };

      groups = isTouching ? [previous] : [];
    }

    kind = isTouching ? found : undefined;
    groups.push(group);
  }

  yield { close: kind === "" || kind === undefined, groups };
}

const joined = (groups: readonly DigitGroup[]) =>
  groups.map(({ digits }) => digits).join("");

const isTouchingGap = (gap: string) =>
  OTHER_GAP.test(gap) || LETTER_GAP.test(gap);

function isPairOfPhones(gaps: readonly string[]): boolean {
  const [first = "", middle = "", last] = gaps;

  return (
    gaps.length === 3 &&
    first === last &&
    LIST_GAP.test(first) !== LIST_GAP.test(middle)
  );
}

const canJoin = (gaps: readonly string[]) =>
  !isPairOfPhones(gaps) &&
  gaps.length + 1 >=
    (gaps.every((gap) => CLOSE_GAP.test(gap))
      ? FEWEST_GROUPS.close
      : FEWEST_GROUPS.other);

function cardAt(
  text: string,
  groups: readonly DigitGroup[],
  first: number,
): readonly DigitGroup[] | undefined {
  const gaps: string[] = [];
  let sizes = "";
  let digits = "";

  for (let next = first; next < groups.length; next += 1) {
    const { digits: part = "", start = 0 } = groups[next] ?? {};

    if (next > first) {
      gaps.push(text.slice(groups[next - 1]?.end, start));
    }

    digits += part;

    if (
      digits.length > CARD_DIGITS.most ||
      !gaps.slice(-1).every(isTouchingGap)
    ) {
      return undefined;
    }

    sizes += `${part.length}`;

    if (CARD_GROUPS.test(sizes) && isCardNumber(digits) && canJoin(gaps)) {
      return groups.slice(first, next + 1);
    }

    if (!START_OF_CARD_GROUPS.test(sizes)) {
      return undefined;
    }
  }

  return undefined;
}

function isPartOfSomethingElse(
  text: string,
  groups: readonly DigitGroup[],
): boolean {
  const start = groups[0]?.start ?? 0;
  const end = groups.at(-1)?.end ?? 0;

  if (text[start - 1] === "+" && joined(groups).length <= LONGEST_PHONE) {
    return true;
  }

  if (groups.length > 1) {
    return false;
  }

  const before =
    CODE_LETTERS.before.exec(text.slice(Math.max(0, start - 64), start)) ?? [];

  const after = CODE_LETTERS.after.exec(text.slice(end, end + 64)) ?? [];
  const around = `${before[0] ?? ""}${after[0] ?? ""}`.replaceAll("-", "");

  return (
    ONE_DECIMAL.test(text.trim()) ||
    (/[a-f]/iu.test(around) && around.length + end - start >= LONG_CODE)
  );
}

function holdsCard(text: string): boolean {
  const counts = (groups: readonly DigitGroup[] | undefined) =>
    groups !== undefined && !isPartOfSomethingElse(text, groups);

  for (const { close, groups } of touchingGroups(text)) {
    const fewest = close ? FEWEST_GROUPS.close : FEWEST_GROUPS.other;

    const isWhole =
      groups.length >= fewest &&
      groups.length <= CARD_DIGITS.most &&
      isCardNumber(joined(groups));

    if (
      (isWhole && counts(groups)) ||
      groups.some((group) => isCardNumber(group.digits) && counts([group]))
    ) {
      return true;
    }
  }

  const all = [...digitGroups(text)];

  return all.some((_, index) => counts(cardAt(text, all, index)));
}

const OTHER_DIGIT = /(?!\d)\p{Nd}/gu;

function asciiDigit(digit: string): string {
  const point = digit.codePointAt(0) ?? 0;
  let value = 0;

  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(point - value - 1))) {
    value += 1;
  }

  return `${value}`;
}

export const plainText = (value: string): string =>
  PLAIN.test(value)
    ? value
    : value
        .normalize("NFKC")
        .replaceAll(/\p{Cf}/gu, "")
        .replaceAll(OTHER_DIGIT, asciiDigit);

export const digitsIn = (value: string): number =>
  plainText(value).replaceAll(/\D/gu, "").length;

export function holdsIdentifier(value: string): IdentifierValue | undefined {
  const text = plainText(value);

  if (!DIGITS_IN_A_ROW.test(text)) {
    return undefined;
  }

  if ([SSN, SPACED_SSN, NAMED_SSN].some((written) => written.test(text))) {
    return "ssn";
  }

  return holdsCard(text) ? "card_number" : undefined;
}
