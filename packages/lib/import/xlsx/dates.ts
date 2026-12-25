export type DateStyle = "none" | "day" | "clock";

const LITERAL_TEXT = /"[^"]*"|\\.|[_*]./gsu;
const BRACKETS = /\[([^\]]*)\]/gu;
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

const SECONDS_IN_DAY = 86_400;
const DAYS_IN_ERA = 146_097;
const LAST_DAY_1900 = 2_958_465;
const DAYS_BETWEEN_SYSTEMS = 1462;
const MISSING_LEAP_DAY = 60;
const DAYS_FROM_YEAR_ZERO = 693_899;

const holds = (
  ranges: readonly (readonly [number, number])[],
  format: number,
) => ranges.some(([first, last]) => format >= first && format <= last);

export function styleOfFormat(
  format: number,
  code: string | undefined,
): DateStyle {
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

const padded = (value: number, length: number) =>
  String(value).padStart(length, "0");

function calendarDay(serial: number): string {
  const day = serial + DAYS_FROM_YEAR_ZERO;
  const era = Math.floor(day / DAYS_IN_ERA);
  const inEra = day - era * DAYS_IN_ERA;

  const yearInEra = Math.floor(
    (inEra -
      Math.floor(inEra / 1460) +
      Math.floor(inEra / 36_524) -
      Math.floor(inEra / 146_096)) /
      365,
  );

  const dayInYear =
    inEra -
    (365 * yearInEra + Math.floor(yearInEra / 4) - Math.floor(yearInEra / 100));

  const shifted = Math.floor((5 * dayInYear + 2) / 153);
  const dayInMonth = dayInYear - Math.floor((153 * shifted + 2) / 5) + 1;
  const month = shifted < 10 ? shifted + 3 : shifted - 9;
  const year = yearInEra + era * 400 + (month <= 2 ? 1 : 0);

  return `${padded(year, 4)}-${padded(month, 2)}-${padded(dayInMonth, 2)}`;
}

function clockTime(seconds: number): string {
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => padded(part, 2))
    .join(":");
}

export function readDate(value: string, from1904: boolean): string | null {
  const total = Math.round(Number(value) * SECONDS_IN_DAY);
  const whole = Math.floor(total / SECONDS_IN_DAY);
  const seconds = total - whole * SECONDS_IN_DAY;
  const serial = from1904 ? whole + DAYS_BETWEEN_SYSTEMS : whole;

  if (
    total < 0 ||
    serial < 1 ||
    serial > LAST_DAY_1900 ||
    serial === MISSING_LEAP_DAY
  ) {
    return null;
  }

  const day = calendarDay(serial < MISSING_LEAP_DAY ? serial + 1 : serial);

  return seconds === 0 ? day : `${day}T${clockTime(seconds)}`;
}
