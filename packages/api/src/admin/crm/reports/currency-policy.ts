import type { CrmReportAmount } from "@asym/database/types";

export function summarizeCurrencies(amounts: CrmReportAmount[]) {
  const known = amounts.flatMap(({ currency }) => currency ?? []).sort();
  const hasUnknownCurrency = known.length < amounts.length;
  const [first] = known;

  return {
    currencies: hasUnknownCurrency ? [...known, "unknown"] : known,
    currency: !hasUnknownCurrency && known.length === 1 && first ? first : null,
    hasMixedCurrencies: known.length > 1,
    hasUnknownCurrency,
  };
}

export function singleCurrencyAmount(
  amounts: CrmReportAmount[],
): number | null {
  const [only, ...others] = amounts;

  if (!only) {
    return 0;
  }

  return others.length > 0 || only.currency === null ? null : only.amountCents;
}
