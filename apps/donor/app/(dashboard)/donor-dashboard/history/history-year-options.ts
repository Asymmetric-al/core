/** Evaluate on demand so long-lived server modules do not freeze the calendar year. */
export function getHistoryYearOptions(now = new Date()): string[] {
  const year = now.getFullYear();

  return Array.from({ length: 5 }, (_, index) => String(year - index));
}

export function mergeHistoryYearOptions(input: {
  now?: Date;
  loadedYears?: readonly number[];
  statementYears?: readonly number[];
}): string[] {
  const years = new Set(
    getHistoryYearOptions(input.now).map((year) => Number(year)),
  );

  for (const year of [
    ...(input.loadedYears ?? []),
    ...(input.statementYears ?? []),
  ]) {
    if (Number.isInteger(year)) {
      years.add(year);
    }
  }

  return [...years].sort((left, right) => right - left).map(String);
}
