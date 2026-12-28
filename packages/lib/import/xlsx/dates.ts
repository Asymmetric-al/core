const SECONDS_IN_DAY = 86_400;
const DAYS_IN_ERA = 146_097;
const LAST_DAY_1900 = 2_958_465;
const DAYS_BETWEEN_SYSTEMS = 1462;
const MISSING_LEAP_DAY = 60;
const DAYS_FROM_YEAR_ZERO = 693_899;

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
  const numeric = Number(value);

  if (!Number.isFinite(numeric) || numeric < 0) {
    return null;
  }

  const total = Math.round(numeric * SECONDS_IN_DAY);
  const whole = Math.floor(total / SECONDS_IN_DAY);
  const seconds = total - whole * SECONDS_IN_DAY;
  let serial = from1904 ? whole + DAYS_BETWEEN_SYSTEMS : whole;

  if (!from1904 && numeric < MISSING_LEAP_DAY && serial === MISSING_LEAP_DAY) {
    serial = MISSING_LEAP_DAY + 1;
  }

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
