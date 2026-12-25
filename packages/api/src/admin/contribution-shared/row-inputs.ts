import { z } from "zod";

import { buildContributionDesignationSet } from "./designation-set";
import type {
  DesignationAllocationInput,
  DesignationFundInput,
} from "./designation-set";
import {
  deriveEffectiveContribution,
  effectiveDesignationAllocations,
  mapContributionAdjustmentRow,
} from "./effective-values";
import type {
  ContributionAdjustmentRowInput,
  EffectiveContributionResult,
} from "./effective-values";
import { loadStaffPostedContributionRows } from "./posted-rows";
import type {
  PostedContributionRowsSourceClient,
  StaffPostedContributionRow,
} from "./posted-rows";
import { SHARED_FEE_COVER_FUND_NAME } from "./row-contract";
import { ApiHttpError } from "../../shared/api-http-error";
import { loadCrmMissionaryLabels } from "../crm/member-labels";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ContributionDesignationSet } from "@asym/database/types";

/**
 * Shared contribution row input assembly (ADR-CD-032, issue #256).
 *
 * `buildSharedContributionRowFields` only guarantees display parity when both
 * surfaces feed it the same inputs. CRM donor gift history and the
 * Contributions Hub therefore assemble corrections, adjustment-derived
 * effective values, and designation sets through this one module instead of
 * re-implementing the load per surface.
 */

export interface SharedRowDonationSource {
  id: string;
  /** BIGINT cents; Postgres can deliver this as a string. */
  amount: number | string | null;
  currency: string | null;
  fund_id: string | null;
  missionary_id: string | null;
  status: string | null;
  intake_format?: string | null;
}

export interface SharedRowStagedGiftSource {
  id: string;
  donation_id: string;
  fund_id?: string | null;
  missionary_id?: string | null;
  status?: string | null;
}

export interface SharedRowCorrectionSource {
  donation_id: string;
  status: string;
}

export interface SharedRowAllocationSource {
  id: string;
  staged_gift_id: string;
  /** Allocation amount in cents (normalize with `toContributionCents` first). */
  amount: number;
  fund_id: string | null;
  missionary_id: string | null;
  memo: string | null;
  is_fee_cover?: boolean | null;
}

/**
 * Postgres BIGINT columns can arrive as strings; every shared row input must
 * normalize amounts through this before derivation.
 */
const nonEmptyStringSchema = z.string().min(1);

function mergeUniqueIds(ids: (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

export function toContributionCents(
  value: number | string | null | undefined,
): number {
  if (value === null || value === undefined) {
    return 0;
  }

  const numberValue = Number(value);

  return Number.isFinite(numberValue) ? Math.round(numberValue) : 0;
}

export interface SharedContributionEffectiveState {
  correctionsByDonationId: Map<string, { status: string }[]>;
  effectiveByDonationId: Map<string, EffectiveContributionResult>;
}

/**
 * Groups correction records and derives adjustment-based effective values per
 * donation. Corrections and pending correction requests share one correction
 * list because `deriveSharedCorrectionState` treats them identically.
 */
export function assembleSharedContributionEffectiveState(input: {
  donations: SharedRowDonationSource[];
  corrections: SharedRowCorrectionSource[];
  correctionRequests: SharedRowCorrectionSource[];
  adjustments: ContributionAdjustmentRowInput[];
  postedRowsByDonationId?: Map<string, StaffPostedContributionRow>;
}): SharedContributionEffectiveState {
  const correctionsByDonationId = new Map<string, { status: string }[]>();

  for (const correction of [
    ...input.corrections,
    ...input.correctionRequests,
  ]) {
    const existing = correctionsByDonationId.get(correction.donation_id) ?? [];
    existing.push({ status: correction.status });
    correctionsByDonationId.set(correction.donation_id, existing);
  }

  if (input.postedRowsByDonationId) {
    for (const [donationId, postedRow] of input.postedRowsByDonationId) {
      if (postedRow.correctionState !== "none") {
        const existing = correctionsByDonationId.get(donationId) ?? [];
        existing.push({ status: postedRow.correctionState });
        correctionsByDonationId.set(donationId, existing);
      }
    }
  }

  const adjustmentsByDonationId = new Map<
    string,
    ReturnType<typeof mapContributionAdjustmentRow>[]
  >();

  for (const row of input.adjustments) {
    const parsedDonationId = z.string().safeParse(row.donation_id);
    const donationId = parsedDonationId.success ? parsedDonationId.data : "";

    const existing = adjustmentsByDonationId.get(donationId) ?? [];
    existing.push(mapContributionAdjustmentRow(row));
    adjustmentsByDonationId.set(donationId, existing);
  }

  const effectiveByDonationId = new Map<string, EffectiveContributionResult>(
    input.donations.map((donation) => [
      donation.id,
      deriveEffectiveContribution({
        original: {
          amountCents: toContributionCents(donation.amount),
          fundId: donation.fund_id,
          missionaryId: donation.missionary_id,
          paymentStatus: donation.status ?? "pending",
        },
        adjustments: adjustmentsByDonationId.get(donation.id) ?? [],
        postedLines: input.postedRowsByDonationId?.get(donation.id)?.lines,
      }),
    ]),
  );

  return { correctionsByDonationId, effectiveByDonationId };
}

/**
 * Collects every fund and missionary id a page of shared rows can reference:
 * original donation targets, staged gift targets, allocation lines, and
 * adjustment-derived effective targets (including replacement designation
 * lines). Surfaces append their own extra ids (pledges, donor context).
 */
export interface SharedContributionLookupIds {
  fundIds: string[];
  missionaryIds: string[];
}

export function collectSharedContributionLookupIds(input: {
  donations: SharedRowDonationSource[];
  stagedGifts: SharedRowStagedGiftSource[];
  allocations: SharedRowAllocationSource[];
  effectiveByDonationId: Map<string, EffectiveContributionResult>;
  extraFundIds?: (string | null | undefined)[];
  extraMissionaryIds?: (string | null | undefined)[];
}): SharedContributionLookupIds {
  const effectiveResults = [...input.effectiveByDonationId.values()];

  const fundIds = mergeUniqueIds([
    ...input.donations.map((donation) => donation.fund_id),
    ...input.stagedGifts.map((gift) => gift.fund_id),
    ...input.allocations.map((allocation) => allocation.fund_id),
    ...effectiveResults.map((result) => result.effective.fundId),
    ...effectiveResults.flatMap(
      (result) =>
        result.effectiveDesignationLines?.map((line) => line.fundId) ?? [],
    ),
    ...(input.extraFundIds ?? []),
  ]);

  const missionaryIds = mergeUniqueIds([
    ...input.donations.map((donation) => donation.missionary_id),
    ...input.stagedGifts.map((gift) => gift.missionary_id),
    ...input.allocations.map((allocation) => allocation.missionary_id),
    ...effectiveResults.map((result) => result.effective.missionaryId),
    ...effectiveResults.flatMap(
      (result) =>
        result.effectiveDesignationLines?.map((line) => line.missionaryId) ??
        [],
    ),
    ...(input.extraMissionaryIds ?? []),
  ]);

  return { fundIds, missionaryIds };
}

/**
 * Builds the designation set for every donation from the same precedence CRM
 * detail established: replacement lines from the latest applied allocation
 * adjustment win, then staged gift allocation lines, then the single-line
 * donation fallback — always reconciled against the effective gift amount.
 */
export function buildSharedContributionDesignationSets(input: {
  donations: SharedRowDonationSource[];
  stagedGifts: SharedRowStagedGiftSource[];
  allocationsByStagedGiftId: Map<string, DesignationAllocationInput[]>;
  effectiveByDonationId: Map<string, EffectiveContributionResult>;
  funds: Map<string, DesignationFundInput>;
  missionaries: Map<string, string | null>;
  postedRowsByDonationId?: Map<string, StaffPostedContributionRow>;
}): Map<string, ContributionDesignationSet> {
  const stagedGiftIdByDonationId = new Map(
    input.stagedGifts.map((gift) => [gift.donation_id, gift.id]),
  );

  const sets = new Map<string, ContributionDesignationSet>();

  for (const donation of input.donations) {
    const effectiveResult = input.effectiveByDonationId.get(donation.id);

    const effective = effectiveResult?.effective ?? {
      amountCents: toContributionCents(donation.amount),
      fundId: donation.fund_id,
      missionaryId: donation.missionary_id,
      paymentStatus: donation.status ?? "pending",
    };

    const stagedGiftId = stagedGiftIdByDonationId.get(donation.id);
    const postedRow = input.postedRowsByDonationId?.get(donation.id);

    const stagedAllocations = stagedGiftId
      ? (input.allocationsByStagedGiftId.get(stagedGiftId) ?? [])
      : [];

    let allocations: DesignationAllocationInput[];

    if (effectiveResult?.effectiveDesignationLines) {
      allocations = effectiveDesignationAllocations(
        effectiveResult.effectiveDesignationLines,
        postedRow?.lines,
      );
    } else if (
      donation.intake_format !== "line_based" &&
      stagedAllocations.length === 1 &&
      effectiveResult
    ) {
      allocations = stagedAllocations.map((allocation) => ({
        ...allocation,
        fund_id: effectiveResult.changedFields.includes("fundId")
          ? effective.fundId
          : allocation.fund_id,
        missionary_id: effectiveResult.changedFields.includes("missionaryId")
          ? effective.missionaryId
          : allocation.missionary_id,
      }));
    } else {
      allocations = stagedAllocations;
    }

    const designationSet = buildContributionDesignationSet({
      donation: {
        id: donation.id,
        amount: effective.amountCents,
        currency: donation.currency ?? "usd",
        fund_id: effective.fundId,
        missionary_id: effective.missionaryId,
      },
      effectiveAmountCents: effective.amountCents,
      allocations,
      funds: input.funds,
      missionaries: input.missionaries,
    });

    if (postedRow) {
      for (const [index, posted] of postedRow.lines.entries()) {
        const line = designationSet.lines[index];

        if (line) {
          line.fundName = posted.fund_name ?? line.fundName;
          line.missionaryName = posted.worker_public_name;
        }
      }
    }

    sets.set(donation.id, designationSet);
  }

  return sets;
}

/**
 * Applies adjustment-derived effective values onto a donation row so shared
 * row derivation (amount, designation target, payment status) reads corrected
 * financial truth on every surface.
 */
export function applyEffectiveContributionToDonation<
  T extends SharedRowDonationSource,
>(
  donation: T,
  effectiveByDonationId: Map<string, EffectiveContributionResult>,
): T {
  const effectiveResult = effectiveByDonationId.get(donation.id);

  if (!effectiveResult) {
    return donation;
  }

  const withEffectiveValues = {
    ...donation,
    amount: effectiveResult.effective.amountCents,
    fund_id: effectiveResult.effective.fundId,
    missionary_id: effectiveResult.effective.missionaryId,
    status: effectiveResult.effective.paymentStatus,
  };

  return withEffectiveValues;
}

export interface SharedContributionRowInputs extends SharedContributionEffectiveState {
  designationSetByDonationId: Map<string, ContributionDesignationSet>;
  allocationsByStagedGiftId: Map<string, DesignationAllocationInput[]>;
  fundsById: Map<string, DesignationFundInput>;
  fundNamesById: Map<string, string | null>;
  missionaryLabelsById: Map<string, string | null>;
  postedDonationIds: Set<string>;
  correctionCentsByDonationId: Map<string, number>;
}

export function lineBasedDonationIds(
  donations: readonly SharedRowDonationSource[],
): string[] {
  return mergeUniqueIds(
    donations.flatMap((donation) =>
      donation.intake_format === "line_based" ? [donation.id] : [],
    ),
  );
}

export function postedLineBasedDonationIds(input: {
  donations: readonly SharedRowDonationSource[];
  stagedGifts: readonly SharedRowStagedGiftSource[];
  postedDonationIds: ReadonlySet<string>;
}): string[] {
  const lineBasedIds = lineBasedDonationIds(input.donations);
  const lineBasedIdSet = new Set(lineBasedIds);

  for (const staged of input.stagedGifts) {
    if (
      staged.status === "posted" &&
      lineBasedIdSet.has(staged.donation_id) &&
      !input.postedDonationIds.has(staged.donation_id)
    ) {
      throw new ApiHttpError(
        500,
        "Posted gift header missing for posted line-based donation.",
      );
    }
  }

  return lineBasedIds.filter((id) => input.postedDonationIds.has(id));
}

export function assembleSharedContributionRowInputs(input: {
  donations: SharedRowDonationSource[];
  stagedGifts: SharedRowStagedGiftSource[];
  allocations: SharedRowAllocationSource[];
  state: SharedContributionEffectiveState;
  funds: DesignationFundInput[];
  missionaryLabelsById: Map<string, string | null>;
  postedRowsByDonationId: Map<string, StaffPostedContributionRow>;
}): SharedContributionRowInputs {
  const fundsById = new Map(input.funds.map((fund) => [fund.id, fund]));

  const fundNamesById = new Map<string, string | null>(
    input.funds.map((fund) => [
      fund.id,
      fund.system_purpose === "fee_cover"
        ? SHARED_FEE_COVER_FUND_NAME
        : fund.name,
    ]),
  );

  const allocationsByStagedGiftId = new Map<
    string,
    DesignationAllocationInput[]
  >();

  for (const allocation of input.allocations) {
    const existing =
      allocationsByStagedGiftId.get(allocation.staged_gift_id) ?? [];

    existing.push({
      id: allocation.id,
      amount: allocation.amount,
      fund_id: allocation.fund_id,
      missionary_id: allocation.missionary_id,
      memo: allocation.memo,
      is_fee_cover: allocation.is_fee_cover,
    });
    allocationsByStagedGiftId.set(allocation.staged_gift_id, existing);
  }

  const designationSetByDonationId = buildSharedContributionDesignationSets({
    donations: input.donations,
    stagedGifts: input.stagedGifts,
    allocationsByStagedGiftId,
    effectiveByDonationId: input.state.effectiveByDonationId,
    funds: fundsById,
    missionaries: input.missionaryLabelsById,
    postedRowsByDonationId: input.postedRowsByDonationId,
  });

  return {
    ...input.state,
    designationSetByDonationId,
    allocationsByStagedGiftId,
    fundsById,
    fundNamesById,
    missionaryLabelsById: input.missionaryLabelsById,
    postedDonationIds: new Set(
      input.donations.flatMap(({ id }) =>
        input.postedRowsByDonationId.has(id) ? [id] : [],
      ),
    ),
    correctionCentsByDonationId: new Map(
      [...input.postedRowsByDonationId].map(([id, row]) => [
        id,
        row.correctionCents,
      ]),
    ),
  };
}

type RowInputQueryError = { message?: string | null } | null;

function assertNoRowInputError(
  error: RowInputQueryError,
  fallback: string,
): void {
  if (error) {
    throw new ApiHttpError(500, error.message ?? fallback);
  }
}

export async function loadSharedContributionRowInputs(
  client: AdminSupabaseClient | Pick<AdminSupabaseClient, "from">,
  input: {
    tenantId: string;
    donations: SharedRowDonationSource[];
    stagedGifts: SharedRowStagedGiftSource[];
    readMissionaryLabels?: (
      ids: string[],
    ) => Promise<Map<string, string | null>>;
    postedClient?: PostedContributionRowsSourceClient;
    extraFundIds?: (string | null | undefined)[];
    extraMissionaryIds?: (string | null | undefined)[];
  },
): Promise<SharedContributionRowInputs> {
  const donationIds = mergeUniqueIds(
    input.donations.map((donation) => donation.id),
  );

  const lineBasedIds = lineBasedDonationIds(input.donations);

  const stagedGiftIds = mergeUniqueIds(
    input.stagedGifts.map((gift) => gift.id),
  );

  const [
    correctionsResult,
    correctionRequestsResult,
    adjustmentsResult,
    allocationsResult,
    postedGiftsResult,
  ] = await Promise.all([
    donationIds.length > 0
      ? client
          .from("contribution_corrections")
          .select("donation_id, status")
          .eq("tenant_id", input.tenantId)
          .in("donation_id", donationIds)
      : Promise.resolve({ data: [], error: null }),
    donationIds.length > 0
      ? client
          .from("contribution_correction_requests")
          .select("donation_id, status")
          .eq("tenant_id", input.tenantId)
          .in("donation_id", donationIds)
          .eq("status", "pending")
      : Promise.resolve({ data: [], error: null }),
    donationIds.length > 0
      ? client
          .from("contribution_adjustments")
          .select("id, donation_id, status, effective_values, created_at")
          .eq("tenant_id", input.tenantId)
          .in("donation_id", donationIds)
          .order("created_at", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    stagedGiftIds.length > 0
      ? client
          .from("staged_gift_allocations")
          .select(
            "id, staged_gift_id, amount, fund_id, missionary_id, memo, is_fee_cover",
          )
          .eq("tenant_id", input.tenantId)
          .in("staged_gift_id", stagedGiftIds)
          .order("created_at", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    lineBasedIds.length > 0
      ? client
          .from("posted_gifts")
          .select("donation_id, id")
          .eq("tenant_id", input.tenantId)
          .in("donation_id", lineBasedIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  assertNoRowInputError(
    correctionsResult.error,
    "Failed to load gift corrections.",
  );
  assertNoRowInputError(
    correctionRequestsResult.error,
    "Failed to load correction requests.",
  );
  assertNoRowInputError(
    adjustmentsResult.error,
    "Failed to load gift adjustments.",
  );
  assertNoRowInputError(
    allocationsResult.error,
    "Failed to load designation lines.",
  );
  assertNoRowInputError(
    postedGiftsResult.error,
    "Failed to load posted gift headers.",
  );

  const postedHeaderDonationIds = new Set<string>(
    (postedGiftsResult.data ?? []).flatMap((row) => {
      const parsedId = nonEmptyStringSchema.safeParse(row.donation_id);

      return parsedId.success ? [parsedId.data] : [];
    }),
  );

  const postedDonationIdList = postedLineBasedDonationIds({
    donations: input.donations,
    stagedGifts: input.stagedGifts,
    postedDonationIds: postedHeaderDonationIds,
  });

  const fallbackPostedClient = "rpc" in client ? client : undefined;

  const postedRowsByDonationId =
    postedDonationIdList.length > 0
      ? await loadStaffPostedContributionRows(
          input.postedClient ?? fallbackPostedClient,
          input.tenantId,
          postedDonationIdList,
        )
      : new Map<string, StaffPostedContributionRow>();

  const allocations: SharedRowAllocationSource[] = (
    allocationsResult.data ?? []
  ).map((allocation) => ({
    id: allocation.id,
    staged_gift_id: allocation.staged_gift_id,
    amount: toContributionCents(allocation.amount),
    fund_id: allocation.fund_id,
    missionary_id: allocation.missionary_id,
    memo: allocation.memo,
    is_fee_cover: allocation.is_fee_cover ?? null,
  }));

  const state = assembleSharedContributionEffectiveState({
    donations: input.donations,
    corrections: correctionsResult.data ?? [],
    correctionRequests: (correctionRequestsResult.data ?? []).flatMap((row) =>
      row.donation_id === null
        ? []
        : [{ donation_id: row.donation_id, status: row.status }],
    ),
    adjustments: adjustmentsResult.data ?? [],
    postedRowsByDonationId,
  });

  const { fundIds, missionaryIds } = collectSharedContributionLookupIds({
    donations: input.donations,
    stagedGifts: input.stagedGifts,
    allocations,
    effectiveByDonationId: state.effectiveByDonationId,
    extraFundIds: input.extraFundIds,
    extraMissionaryIds: input.extraMissionaryIds,
  });

  const fundsResult =
    fundIds.length > 0
      ? await client
          .from("funds")
          .select(
            "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind, restriction_class",
          )
          .eq("tenant_id", input.tenantId)
          .in("id", fundIds)
      : { data: [], error: null };

  assertNoRowInputError(fundsResult.error, "Failed to load fund metadata.");

  const funds: DesignationFundInput[] = (fundsResult.data ?? []).map(
    (fund) => ({
      id: fund.id,
      name: fund.name,
      missionary_id: fund.missionary_id,
      goal_amount:
        fund.goal_amount === null || fund.goal_amount === undefined
          ? null
          : toContributionCents(fund.goal_amount),
      start_date: fund.start_date,
      end_date: fund.end_date,
      system_purpose: fund.system_purpose ?? null,
      fund_kind: fund.fund_kind ?? null,
      restriction_class: fund.restriction_class ?? null,
    }),
  );

  // Designation lines fall back to fund.missionary_id when an allocation
  // leaves missionary_id null, so missionaries owned by looked-up funds need
  // labels too — the funds fetch must complete before this lookup.
  const missionaryLookupIds = mergeUniqueIds([
    ...missionaryIds,
    ...funds.map((fund) => fund.missionary_id),
  ]);

  const missionaryLabelsById = input.readMissionaryLabels
    ? await input.readMissionaryLabels(missionaryLookupIds)
    : await loadCrmMissionaryLabels(
        client,
        input.tenantId,
        missionaryLookupIds,
      );

  return assembleSharedContributionRowInputs({
    donations: input.donations,
    stagedGifts: input.stagedGifts,
    allocations,
    state,
    funds,
    missionaryLabelsById,
    postedRowsByDonationId,
  });
}
