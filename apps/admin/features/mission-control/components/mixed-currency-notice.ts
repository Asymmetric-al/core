import type { GivingTrend } from "@asym/api/reads/dashboard-stats";

function joinNames(names: string[]): string {
  if (names.length <= 2) {
    return names.join(" and ");
  }

  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function mixedCurrencyNotice(
  trend: Pick<GivingTrend, "currency" | "currencies">,
  totals: string,
): string | null {
  if (trend.currency || trend.currencies.length === 0) {
    return null;
  }

  return trend.currencies.some((code) => code.toLowerCase() === "unknown")
    ? `Some gifts in this period have no currency recorded, so ${totals} can't be added together.`
    : `Gifts in this period are in more than one currency (${joinNames(trend.currencies)}), so ${totals} can't be added together.`;
}
