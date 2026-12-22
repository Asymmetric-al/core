import { z } from "zod";

import { isSupportedCurrency } from "../../../money";

import type { AdminCrmReportParams } from "./query";
import type { CrmReportRow } from "@asym/database/types";

export function summarizeRowCurrencies(
  currencies: Iterable<string>,
  hasUnknownCurrency: boolean,
) {
  const sortedKnown = [...currencies].sort();

  const rowCurrencies = hasUnknownCurrency
    ? [...sortedKnown, "unknown"]
    : sortedKnown;

  const [singleKnown] = sortedKnown;

  const currency =
    !hasUnknownCurrency && sortedKnown.length === 1 && singleKnown !== undefined
      ? singleKnown.toUpperCase()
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
): ReturnType<typeof summarizeRowCurrencies> {
  if (slice === "sync-failures" || rows.length === 0) {
    return {
      currency: null,
      currencies: [],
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
      const parsedEntry = z.string().safeParse(entry);

      if (!parsedEntry.success) {
        continue;
      }

      const trimmed = parsedEntry.data.trim();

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

  const [singleKnown] = sortedKnown;

  const currency =
    !hasUnknownCurrency && sortedKnown.length === 1 && singleKnown !== undefined
      ? singleKnown
      : null;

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
