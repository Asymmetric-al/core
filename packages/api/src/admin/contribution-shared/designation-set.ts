import {
  normalizeSharedCurrencyCode,
  resolveSharedGiftFundName,
  SHARED_FEE_COVER_FUND_NAME,
} from "./fund-display";

import type { LineBasedGiftLine } from "../../shared/line-based-gifts";
import type {
  ContributionDesignationLine,
  ContributionDesignationSet,
  ContributionDesignationFundType,
  OrganizationFundRestrictionClass,
  SharedContributionDesignationSummary,
} from "@asym/database/types";

export interface DesignationFundInput {
  id: string;
  name: string | null;
  missionary_id: string | null;
  goal_amount: number | null;
  start_date: string | null;
  end_date: string | null;
  system_purpose?: string | null;
  fund_kind?: string | null;
  restriction_class?: string | null;
}

export interface DesignationAllocationInput {
  id: string;
  line_number?: number | null;
  amount: number;
  fund_id: string | null;
  missionary_id: string | null;
  memo: string | null;
  is_fee_cover?: boolean | null;
}

export interface BuildContributionDesignationSetInput {
  donation: {
    id: string;
    amount: number;
    currency: string;
    fund_id: string | null;
    missionary_id: string | null;
  };
  /** Effective gift amount the set must reconcile to (original + adjustments). */
  effectiveAmountCents: number;
  allocations: DesignationAllocationInput[];
  funds: Map<string, DesignationFundInput>;
  /** Missionary id → display name. */
  missionaries: Map<string, string | null>;
}

/**
 * Fund subtype derivation per the designation language ADR: missionary funds
 * support a missionary, campaigns have a goal and a defined season, projects
 * have a goal without a season, and everything else is a general fund.
 */
export function deriveFundType(
  fund: DesignationFundInput | null,
): ContributionDesignationFundType {
  if (!fund) {
    return "general";
  }

  if (fund.fund_kind !== null && fund.fund_kind !== undefined) {
    switch (fund.fund_kind) {
      case "organization":
      case "other":
      case "system": {
        return "general";
      }

      case "missionary": {
        return "missionary";
      }

      case "campaign": {
        return "campaign";
      }

      case "project": {
        return "project";
      }

      default: {
        break;
      }
    }
  }

  if (fund.missionary_id) {
    return "missionary";
  }

  if (fund.start_date || fund.end_date) {
    return "campaign";
  }

  if ((fund.goal_amount ?? 0) > 0) {
    return "project";
  }

  return "general";
}

function organizationFundRestriction(
  fund: DesignationFundInput | null,
): OrganizationFundRestrictionClass | null {
  if (fund?.fund_kind !== "organization") {
    return null;
  }

  return fund.restriction_class === "purpose_restricted" ||
    fund.restriction_class === "unrestricted"
    ? fund.restriction_class
    : null;
}

function reservedFeeCoverFund(id: string): DesignationFundInput {
  return {
    id,
    name: SHARED_FEE_COVER_FUND_NAME,
    missionary_id: null,
    goal_amount: null,
    start_date: null,
    end_date: null,
    system_purpose: "fee_cover",
    fund_kind: "system",
  };
}

function allocationFund(
  allocation: DesignationAllocationInput,
  funds: Map<string, DesignationFundInput>,
): DesignationFundInput | null {
  if (!allocation.fund_id) {
    return null;
  }

  const fund = funds.get(allocation.fund_id);

  if (fund) {
    return fund;
  }

  return allocation.is_fee_cover === true
    ? reservedFeeCoverFund(allocation.fund_id)
    : null;
}

function buildLine(input: {
  id: string;
  amountCents: number;
  currencyCode: string;
  fund: DesignationFundInput | null;
  fundId: string | null;
  missionaryId: string | null;
  missionaryName: string | null;
  memo: string | null;
  issues: string[];
}): ContributionDesignationLine {
  const { fund, issues } = input;
  const restrictionClass = organizationFundRestriction(fund);

  if (!fund && input.fundId) {
    issues.push(
      `Designation line ${input.id} references a fund that could not be found.`,
    );
  }

  return {
    id: input.id,
    amountCents: input.amountCents,
    currencyCode: input.currencyCode,
    fundId: fund?.id ?? input.fundId,
    fundName: resolveSharedGiftFundName(input.fundId, fund),
    fundType: deriveFundType(fund),
    ...(restrictionClass && { restrictionClass }),
    missionaryId: input.missionaryId,
    missionaryName: input.missionaryName,
    memo: input.memo,
    restriction: null,
    correctionState: "none",
  };
}

export function buildContributionDesignationSet(
  input: BuildContributionDesignationSetInput,
): ContributionDesignationSet {
  const currencyCode = normalizeSharedCurrencyCode(input.donation.currency);
  const issues: string[] = [];

  const resolveMissionaryName = (missionaryId: string | null) =>
    missionaryId ? (input.missionaries.get(missionaryId) ?? null) : null;

  let lines: ContributionDesignationLine[];

  if (input.allocations.length > 0) {
    lines = input.allocations.map((allocation) => {
      const fund = allocationFund(allocation, input.funds);

      // Preserve missionary identity: prefer the allocation's own missionary, but a
      // missionary fund already carries its missionary relationship, so fall back to it
      // when the allocation leaves missionary_id null.
      const missionaryId =
        allocation.missionary_id ?? fund?.missionary_id ?? null;

      if (!allocation.fund_id && !missionaryId) {
        issues.push(
          `Designation line ${allocation.id} has no fund and no worker.`,
        );
      }

      return buildLine({
        id: allocation.id,
        amountCents: allocation.amount,
        currencyCode,
        fund,
        fundId: allocation.fund_id,
        missionaryId,
        missionaryName: resolveMissionaryName(missionaryId),
        memo: allocation.memo,
        issues,
      });
    });
  } else {
    const fund = input.donation.fund_id
      ? (input.funds.get(input.donation.fund_id) ?? null)
      : null;

    const missionaryId =
      input.donation.missionary_id ?? fund?.missionary_id ?? null;

    lines = [
      buildLine({
        id: `donation:${input.donation.id}`,
        amountCents: input.effectiveAmountCents,
        currencyCode,
        fund,
        fundId: input.donation.fund_id,
        missionaryId,
        missionaryName: resolveMissionaryName(missionaryId),
        memo: null,
        issues,
      }),
    ];
  }

  const totalAmountCents = lines.reduce(
    (total, line) => total + line.amountCents,
    0,
  );

  const reconcilesToGiftAmount =
    totalAmountCents === input.effectiveAmountCents;

  if (!reconcilesToGiftAmount) {
    issues.push(
      `Designation lines total ${totalAmountCents} and do not reconcile to the effective gift amount ${input.effectiveAmountCents}.`,
    );
  }

  return {
    lines,
    totalAmountCents,
    reconcilesToGiftAmount,
    issues,
  };
}

export function namePostedDesignationLines(
  set: ContributionDesignationSet,
  postedLines: readonly LineBasedGiftLine[] | undefined,
): void {
  for (const [index, posted] of (postedLines ?? []).entries()) {
    const line = set.lines[index];

    if (line) {
      line.fundName = posted.fund_name ?? line.fundName;
      line.missionaryName = posted.worker_public_name;
    }
  }
}

/**
 * The one shared derivation for compact designation summaries (CRM rows, Hub
 * rows, chips). Split gifts summarize as a count so no line reads as primary.
 */
export function summarizeContributionDesignationSet(
  set: ContributionDesignationSet,
): SharedContributionDesignationSummary {
  const [line] = set.lines;

  if (set.lines.length === 1 && line !== undefined) {
    return {
      fundId: line.fundId,
      fundName: line.fundName,
      missionaryId: line.missionaryId,
      missionaryName: line.missionaryName,
      lineCount: 1,
    };
  }

  return {
    fundId: null,
    fundName: `${set.lines.length} designations`,
    missionaryId: null,
    missionaryName: null,
    lineCount: set.lines.length,
  };
}
