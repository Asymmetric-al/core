import { differenceInCalendarDays, formatDistance, startOfDay } from "date-fns";

const LOCAL_CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isDateString(value: string | number | Date): value is string {
  return typeof value === "string";
}

export function parseDisplayDate(value: string | number | Date): Date {
  if (value instanceof Date) {
    return new globalThis.Date(value.getTime());
  }

  if (isDateString(value)) {
    const match = LOCAL_CALENDAR_DATE.exec(value);

    if (match) {
      const year = Number(match[1]);
      const monthIndex = Number(match[2]) - 1;
      const day = Number(match[3]);

      return new globalThis.Date(year, monthIndex, day);
    }
  }

  return new globalThis.Date(value);
}

export function giftDayDistance(value: string): string {
  const moment = new globalThis.Date(value);

  const day = new globalThis.Date(
    moment.getUTCFullYear(),
    moment.getUTCMonth(),
    moment.getUTCDate(),
  );

  const today = new globalThis.Date();

  return differenceInCalendarDays(today, day) < 1
    ? "today"
    : formatDistance(day, startOfDay(today), { addSuffix: true });
}
