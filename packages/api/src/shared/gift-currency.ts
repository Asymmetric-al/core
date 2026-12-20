import { isText } from "./json-coerce";
import { isSupportedCurrency } from "../money";

import type { ContributionAdjustmentRecord } from "../admin/contribution-shared/effective-values";

export function lineCurrency(value: string | null | undefined): string | null {
  const trimmed = value?.trim();

  if (!trimmed || !isSupportedCurrency(trimmed)) {
    return null;
  }

  return trimmed.toLowerCase();
}

export function adjustmentsCorrectCurrency(
  adjustments: ContributionAdjustmentRecord[],
): boolean {
  return adjustments.some(
    (adjustment) =>
      "currency" in adjustment.effectiveValues &&
      adjustment.effectiveValues.currency !== undefined,
  );
}

export function effectiveGiftCurrency(
  originalCurrency: string | null | undefined,
  adjustments: ContributionAdjustmentRecord[],
): string | null {
  let currency = originalCurrency;

  for (const adjustment of adjustments) {
    const values = adjustment.effectiveValues;

    if (!("currency" in values) || values.currency === undefined) {
      continue;
    }

    currency = isText(values.currency) ? values.currency : null;
  }

  return lineCurrency(currency);
}
