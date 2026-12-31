import type { SharedContributionDesignationSummary } from "@asym/database/types";

export const SHARED_NO_FUND_LABEL = "No fund";
export const SHARED_UNNAMED_FUND_NAME = "Unnamed fund";
export const SHARED_FEE_COVER_FUND_NAME = "Processing Fee Fund";
export const SHARED_UNNAMED_WORKER_NAME = "Unnamed missionary";

type SharedFundNameInput = {
  name: string | null;
  system_purpose?: string | null;
};

export function resolveSharedFundDisplayName(
  fund: SharedFundNameInput,
): string {
  if (fund.system_purpose === "fee_cover") {
    return SHARED_FEE_COVER_FUND_NAME;
  }

  return fund.name?.trim() || SHARED_UNNAMED_FUND_NAME;
}

export function resolveSharedGiftFundName(
  fundId: string | null,
  fund: SharedFundNameInput | null,
): string {
  if (fund) {
    return resolveSharedFundDisplayName(fund);
  }

  return fundId ? SHARED_UNNAMED_FUND_NAME : SHARED_NO_FUND_LABEL;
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
