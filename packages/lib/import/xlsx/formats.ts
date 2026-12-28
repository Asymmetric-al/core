type DateStyle = "none" | "day" | "part of a day" | "clock";

type SectionStyle = DateStyle | "number";

const LITERAL_TEXT = /"[^"]*"|\\.|[_*]./gsu;
const BRACKETS = /\[([^[\]]*)\]/gu;
const ELAPSED = /^(?:h+|m+|s+)$/iu;
const HALF_OF_DAY = /AM\/PM|A\/P/giu;
const DATE_LETTERS = /y+|m+|d+|h+|s+|e+|b+/giu;

const WHOLE_DATE_FORMATS = [
  [14, 15],
  [22, 22],
  [30, 31],
  [71, 72],
  [77, 77],
  [81, 81],
] as const;

const PARTIAL_DATE_FORMATS = [
  [16, 17],
  [27, 29],
  [34, 36],
  [50, 58],
  [73, 74],
] as const;

const CLOCK_FORMATS = [
  [18, 21],
  [32, 33],
  [45, 47],
  [75, 76],
  [78, 80],
] as const;

const ALTERING_FORMATS = [
  [9, 10],
  [12, 13],
  [67, 70],
] as const;

const DIGITS = /[0#?]+/u;
const NOT_DIGITS = /[^0#?]/gu;
const EXPONENT = /E[+-]/iu;
const GROUPING = /^[\s.,'’]*$/u;
const LITERAL_MARK = "|";
const LITERAL_COMMA = "~";
const FIXED_FRACTION = /[0#?] ?\/ ?\d/u;
const DIGITS_IN_GROUP = 3;
const CONDITION = /\[[<>=]/u;

type Comparison = (value: number, limit: number) => boolean;

interface WidthRule {
  readonly compare: Comparison | undefined;
  readonly limit: number;
  readonly width: number;
}

interface ConditionalWidth {
  readonly rules: readonly WidthRule[];
  readonly fallback: number;
}

export interface CellStyle {
  readonly date: DateStyle;
  readonly altersDigits: boolean;
  readonly shownDigits: number;
  readonly padding?:
    | { readonly positive: number; readonly zero: number }
    | ConditionalWidth;
}

export const PLAIN_STYLE: CellStyle = {
  date: "none",
  altersDigits: false,
  shownDigits: 0,
};

const holds = (
  ranges: readonly (readonly [number, number])[],
  format: number,
) => ranges.some(([first, last]) => format >= first && format <= last);

function builtInDateStyle(format: number): DateStyle {
  if (holds(WHOLE_DATE_FORMATS, format)) {
    return "day";
  }

  if (holds(PARTIAL_DATE_FORMATS, format)) {
    return "part of a day";
  }

  return holds(CLOCK_FORMATS, format) ? "clock" : "none";
}

function sectionStyle(section: string): SectionStyle {
  if (/general/iu.test(section)) {
    return "number";
  }

  const letters = section.toLowerCase().match(DATE_LETTERS) ?? [];

  const isMinute = (index: number) =>
    (letters[index] ?? "").length < 3 &&
    (letters[index - 1]?.startsWith("h") === true ||
      letters[index + 1]?.startsWith("s") === true);

  const month = letters.some(
    (letter, index) => letter.startsWith("m") && !isMinute(index),
  );

  const starts = (first: string) =>
    letters.some((letter) => letter.startsWith(first));

  if (month || starts("d") || starts("y")) {
    return month &&
      letters.some((letter) => /^d{1,2}$/u.test(letter)) &&
      (starts("y") || starts("e") || starts("b"))
      ? "day"
      : "part of a day";
  }

  if (starts("h") || starts("s") || starts("m")) {
    return "clock";
  }

  return DIGITS.test(section) ? "number" : "none";
}

function dateStyleOf(code: string): DateStyle {
  const styles = new Set(
    code
      .replaceAll(LITERAL_TEXT, "")
      .replaceAll(BRACKETS, (_bracket, inside: string) =>
        ELAPSED.test(inside) ? "h" : "",
      )
      .replaceAll(HALF_OF_DAY, "")
      .split(";")
      .map(sectionStyle),
  );

  if (styles.has("part of a day")) {
    return "part of a day";
  }

  if (styles.has("day")) {
    return styles.has("clock") || styles.has("number")
      ? "part of a day"
      : "day";
  }

  return styles.has("clock") ? "clock" : "none";
}

function literalShown(literal: string): string {
  if (/^[_*]/u.test(literal)) {
    return "";
  }

  const shown = literal.startsWith("\\")
    ? literal.slice(1)
    : literal.slice(1, -1);

  if (shown === ",") {
    return LITERAL_COMMA;
  }

  return GROUPING.test(shown) && !/[.,]/u.test(shown) ? " " : LITERAL_MARK;
}

function withGroupingCommas(number: string): string {
  const [rest = ""] = number.split(LITERAL_COMMA).slice(-1);
  const [places = ""] = /^[0#?]*/u.exec(rest) ?? [];

  return places.length === DIGITS_IN_GROUP
    ? number.replaceAll(LITERAL_COMMA, ",")
    : number;
}

function minimumDigits(section: string): number {
  const [whole = ""] = section.split(".");

  if (/[%/]|E[+-]/iu.test(section) || /,\s*$/u.test(whole)) {
    return 0;
  }

  return whole.match(/0/gu)?.length ?? 0;
}

function selectedWidth(widths: ConditionalWidth, value: number) {
  let possible = Number.POSITIVE_INFINITY;

  for (const rule of widths.rules) {
    if (!rule.compare || !Number.isSafeInteger(value)) {
      possible = Math.min(possible, rule.width);
    } else if (rule.compare(value, rule.limit)) {
      return Math.min(possible, rule.width);
    }
  }

  return Math.min(possible, widths.fallback);
}

export function hasLeadingPadding(
  { padding }: CellStyle,
  stored: string,
): boolean {
  if (padding === undefined || !/^\+?\d+(?:\.0+)?$/u.test(stored)) {
    return false;
  }

  const [whole = ""] = stored.replace(/^\+/u, "").split(".");

  if ("rules" in padding) {
    return whole.length < selectedWidth(padding, Number(whole));
  }

  const digits = /^0+$/u.test(whole) ? padding.zero : padding.positive;

  return whole.length < digits;
}

const COMPARISONS = new Map<string, Comparison>([
  ["<", (value, limit) => value < limit],
  ["<=", (value, limit) => value <= limit],
  ["=", (value, limit) => value === limit],
  ["<>", (value, limit) => value !== limit],
  [">=", (value, limit) => value >= limit],
  [">", (value, limit) => value > limit],
]);

function integerPadding(pattern: string, sections: readonly string[]) {
  if (!CONDITION.test(pattern)) {
    const [positive = "", , zero = positive] = sections;

    return { positive: minimumDigits(positive), zero: minimumDigits(zero) };
  }

  const numeric = pattern.split(";").slice(0, 3);
  const widths = sections.slice(0, 3).map(minimumDigits);
  const rules: WidthRule[] = [];

  for (const [index, part] of numeric.entries()) {
    if (!CONDITION.test(part)) {
      const remaining = numeric
        .slice(index)
        .map((sectionPart, offset) => ({
          part: sectionPart,
          section: sections[index + offset] ?? "",
          width: widths[index + offset] ?? 0,
        }))
        .filter(({ section }) => !section.includes("@"));

      const fallback =
        remaining.length === 0 ||
        remaining.some(({ part: sectionPart }) => CONDITION.test(sectionPart))
          ? 0
          : Math.min(...remaining.map(({ width }) => width));

      return { rules, fallback };
    }

    const [, operator = "", bound] =
      /\[([<>=]{1,2})([+-]?\d+)\]/u.exec(part) ?? [];

    const limit = Number(bound);

    rules.push({
      compare: Number.isSafeInteger(limit)
        ? COMPARISONS.get(operator)
        : undefined,
      limit,
      width: widths[index] ?? 0,
    });
  }

  return { rules, fallback: 0 };
}

function numberStyleOf(code: string): Omit<CellStyle, "date"> {
  const pattern = code.replaceAll(LITERAL_TEXT, literalShown);
  const sections = pattern.replaceAll(BRACKETS, "").split(";");

  let altersDigits = false;
  let shownDigits = 0;

  for (const section of sections) {
    const [number = ""] = section.split(EXPONENT);
    const [whole = ""] = number.split(".");
    const digits = whole.replaceAll(NOT_DIGITS, "");
    const firstZero = digits.indexOf("0");

    altersDigits ||=
      section.includes("%") ||
      FIXED_FRACTION.test(number) ||
      withGroupingCommas(number)
        .split(DIGITS)
        .slice(1, -1)
        .some((between) => !GROUPING.test(between));

    if (firstZero !== -1) {
      shownDigits = Math.max(shownDigits, digits.length - firstZero);
    }
  }

  return {
    altersDigits,
    shownDigits,
    ...(shownDigits > 1 && { padding: integerPadding(pattern, sections) }),
  };
}

export function styleOfFormat(
  format: number,
  code: string | undefined,
): CellStyle {
  const date =
    code === undefined ? builtInDateStyle(format) : dateStyleOf(code);

  if (date !== "none") {
    return { ...PLAIN_STYLE, date };
  }

  return code === undefined
    ? { ...PLAIN_STYLE, altersDigits: holds(ALTERING_FORMATS, format) }
    : { date, ...numberStyleOf(code) };
}

export const changesDigits = (
  { altersDigits, shownDigits }: CellStyle,
  stored: string,
): boolean =>
  altersDigits ||
  (shownDigits > 1 &&
    Math.trunc(Math.abs(Number(stored))) < 10 ** (shownDigits - 1));

const SIGNIFICANT = 15;

export function shorterText(stored: string): string | null {
  const [mantissa = ""] = stored.split(/e/iu);

  const digits = mantissa.replaceAll(/[+.-]/gu, "").replace(/^0+/u, "");

  let { length } = digits;

  while (digits[length - 1] === "0") {
    length -= 1;
  }

  if (length <= SIGNIFICANT) {
    return null;
  }

  const value = Number(stored);

  if (!Number.isFinite(value)) {
    return null;
  }

  const short = Number(value.toPrecision(SIGNIFICANT));

  return short === value ? String(short) : null;
}
