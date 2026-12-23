import type { SharedContributionDesignationSummary } from "@asym/database/types";

export const SHARED_GENERAL_FUND_NAME = "General Fund";
export const SHARED_FEE_COVER_FUND_NAME = "Fee cover";
export const SHARED_UNNAMED_WORKER_NAME = "Unnamed missionary";

export function resolveSharedFundDisplayName(
  fund: { name: string | null; system_purpose?: string | null } | null,
): string {
  if (fund?.system_purpose === "fee_cover") {
    return SHARED_FEE_COVER_FUND_NAME;
  }

  return fund?.name?.trim() || SHARED_GENERAL_FUND_NAME;
}

export function resolveSharedDesignationLabel(
  summary: Pick<
    SharedContributionDesignationSummary,
    "fundId" | "fundName" | "missionaryId" | "missionaryName" | "lineCount"
  >,
): string {
  if (
    summary.lineCount === 1 &&
    summary.fundId === null &&
    summary.missionaryId !== null
  ) {
    return summary.missionaryName?.trim() || SHARED_UNNAMED_WORKER_NAME;
  }

  return summary.fundName;
}

export function normalizeSharedCurrencyCode(
  currency: string | null | undefined,
): string {
  return (currency ?? "usd").trim().toUpperCase();
}
