export const SHARED_GENERAL_FUND_NAME = "General Fund";
export const SHARED_FEE_COVER_FUND_NAME = "Fee cover";

export function resolveSharedFundDisplayName(
  fund: { name: string | null; system_purpose?: string | null } | null,
): string {
  if (fund?.system_purpose === "fee_cover") {
    return SHARED_FEE_COVER_FUND_NAME;
  }

  return fund?.name?.trim() || SHARED_GENERAL_FUND_NAME;
}

export function normalizeSharedCurrencyCode(
  currency: string | null | undefined,
): string {
  return (currency ?? "usd").trim().toUpperCase();
}
