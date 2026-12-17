export function previewMonthlySchedule(
  givingTz: string,
  now: Date,
  amountCents: number,
) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 1) {
    throw new RangeError(
      "The monthly amount must be a positive whole number of cents.",
    );
  }

  const local = new Intl.DateTimeFormat("en-US", {
    timeZone: givingTz,
    era: "short",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);

  const part = (type: "year" | "month" | "day") =>
    Number(local.find((p) => p.type === type)?.value);

  const year = local.some((p) => p.type === "era" && p.value === "BC")
    ? 1 - part("year")
    : part("year");

  const month = part("month");
  const day = part("day");

  function dateAt(offset: number) {
    const end = new Date(0);

    end.setUTCFullYear(year, month + offset, 0);
    end.setUTCDate(Math.min(day, end.getUTCDate()));

    if (end.getUTCFullYear() < 0 || end.getUTCFullYear() > 9999) {
      throw new RangeError("Monthly gift dates need a four-digit year.");
    }

    return end.toISOString().slice(0, 10);
  }

  const thenDates: [string, string] = [dateAt(2), dateAt(3)];

  return { todayDate: dateAt(0), nextDate: dateAt(1), thenDates, amountCents };
}
