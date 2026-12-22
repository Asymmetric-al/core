const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatPledgeDate(
  value: string | null,
  locale?: Intl.LocalesArgument,
): string {
  if (!value) {
    return "—";
  }

  const dateOnlyMatch = DATE_ONLY_PATTERN.exec(value);

  const date = dateOnlyMatch
    ? new Date(
        Date.UTC(
          Number(dateOnlyMatch[1]),
          Number(dateOnlyMatch[2]) - 1,
          Number(dateOnlyMatch[3]),
        ),
      )
    : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
  };

  if (dateOnlyMatch) {
    options.timeZone = "UTC";
  }

  return date.toLocaleDateString(locale, options);
}
