type DateStyle = "none" | "day" | "clock";

const LITERAL_TEXT = /"[^"]*"|\\.|[_*]./gsu;
const BRACKETS = /\[([^[\]]*)\]/gu;
const ELAPSED = /^(?:h+|m+|s+)$/iu;

const DAY_FORMATS = [
  [14, 17],
  [22, 22],
  [27, 31],
  [34, 36],
  [50, 58],
] as const;

const CLOCK_FORMATS = [
  [18, 21],
  [32, 33],
  [45, 47],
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

export interface CellStyle {
  readonly date: DateStyle;
  readonly altersDigits: boolean;
  readonly shownDigits: number;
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

function dateStyleOf(format: number, code: string | undefined): DateStyle {
  if (code === undefined) {
    if (holds(DAY_FORMATS, format)) {
      return "day";
    }

    return holds(CLOCK_FORMATS, format) ? "clock" : "none";
  }

  const [shown = ""] = code
    .replaceAll(LITERAL_TEXT, "")
    .replaceAll(BRACKETS, (_bracket, inside: string) =>
      ELAPSED.test(inside) ? "s" : "",
    )
    .split(";");

  if (/general/iu.test(shown)) {
    return "none";
  }

  if (/[dy]/iu.test(shown) || (/m/iu.test(shown) && !/[hs]/iu.test(shown))) {
    return "day";
  }

  return /[hms]/iu.test(shown) ? "clock" : "none";
}

function literalShown(literal: string): string {
  if (/^[_*]/u.test(literal)) {
    return "";
  }

  const shown = literal.startsWith("\\")
    ? literal.slice(1)
    : literal.slice(1, -1);

  return GROUPING.test(shown) && !/[.,]/u.test(shown) ? " " : LITERAL_MARK;
}

function numberStyleOf(code: string): Omit<CellStyle, "date"> {
  const sections = code
    .replaceAll(LITERAL_TEXT, literalShown)
    .replaceAll(BRACKETS, "")
    .split(";");

  let altersDigits = false;
  let shownDigits = 0;

  for (const section of sections) {
    const [number = ""] = section.split(EXPONENT);
    const [whole = ""] = number.split(".");
    const digits = whole.replaceAll(NOT_DIGITS, "");
    const firstZero = digits.indexOf("0");

    altersDigits ||=
      section.includes("%") ||
      number
        .split(DIGITS)
        .slice(1, -1)
        .some((between) => !GROUPING.test(between));

    if (firstZero !== -1) {
      shownDigits = Math.max(shownDigits, digits.length - firstZero);
    }
  }

  return { altersDigits, shownDigits };
}

export function styleOfFormat(
  format: number,
  code: string | undefined,
): CellStyle {
  const date = dateStyleOf(format, code);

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
