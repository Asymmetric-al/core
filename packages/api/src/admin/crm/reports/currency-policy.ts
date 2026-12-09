import { isSupportedCurrency } from "../../../money";

import type { AdminCrmReportParams } from "./query";
import type { ContributionAdjustmentRecord } from "../../contribution-shared/effective-values";
import type { CrmReportRow } from "@asym/database/types";

export function lineCurrency(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !isSupportedCurrency(trimmed)) {
    return null;
  }
  return trimmed.toLowerCase();
}

export function effectiveGiftCurrency(
  originalCurrency: string | null | undefined,
  adjustments: ContributionAdjustmentRecord[],
): string | null {
  let currency = originalCurrency;
  for (const adjustment of adjustments) {
    const values = adjustment.effectiveValues;
    if (!("currency" in values) || values.currency === undefined) continue;
    currency = typeof values.currency === "string" ? values.currency : null;
  }
  return lineCurrency(currency);
}

export function summarizeRowCurrencies(
  currencies: Iterable<string>,
  hasUnknownCurrency: boolean,
) {
  const sortedKnown = [...currencies].sort();
  const rowCurrencies = hasUnknownCurrency
    ? [...sortedKnown, "unknown"]
    : sortedKnown;
  const currency =
    !hasUnknownCurrency && sortedKnown.length === 1
      ? sortedKnown[0]!.toUpperCase()
      : null;
  return {
    currencies: rowCurrencies,
    currency,
    hasMixedCurrencies: sortedKnown.length > 1,
    hasUnknownCurrency,
  };
}

export function summarizeReportCurrencies(
  slice: AdminCrmReportParams["slice"],
  rows: CrmReportRow[],
) {
  if (slice === "sync-failures" || rows.length === 0) {
    return {
      currency: null,
      currencies: [] as string[],
      hasMixedCurrencies: false,
      hasUnknownCurrency: false,
    };
  }
  const known = new Set<string>();
  let hasUnknownCurrency = false;
  for (const row of rows) {
    const metadata = row.metadata ?? {};
    if (metadata.hasUnknownCurrency === true) {
      hasUnknownCurrency = true;
    }
    const rawList = Array.isArray(metadata.currencies)
      ? metadata.currencies
      : [];
    for (const entry of rawList) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (!trimmed || trimmed.toLowerCase() === "unknown") {
        hasUnknownCurrency = true;
      } else if (isSupportedCurrency(trimmed)) {
        known.add(trimmed.toUpperCase());
      } else {
        hasUnknownCurrency = true;
      }
    }
  }
  const sortedKnown = [...known].sort();
  const hasMixedCurrencies = sortedKnown.length > 1;
  const currency =
    !hasUnknownCurrency && sortedKnown.length === 1 ? sortedKnown[0]! : null;
  const currencies = hasUnknownCurrency
    ? [...sortedKnown, "unknown"]
    : sortedKnown;
  return {
    currency,
    currencies,
    hasMixedCurrencies,
    hasUnknownCurrency,
  };
}
