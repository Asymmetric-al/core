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
import type { EffectiveContributionResult } from "./effective-values";
import { loadStaffPostedContributionRows } from "./posted-rows";
import type {
  PostedContributionRowsSourceClient,
  StaffPostedContributionRow,
} from "./posted-rows";
import { resolveContributionProfileLabel } from "./profile-label";
import { SHARED_FEE_COVER_FUND_NAME } from "./row-contract";
import { ApiHttpError } from "../../shared/api-http-error";
import { missionariesWithLoginProfiles } from "../../shared/queries";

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
export function toContributionCents(
  value: number | string | null | undefined,
): number {
  if (value == null) {
    return 0;
  }

  const numberValue = typeof value === "number" ? value : Number(value);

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
  adjustments: Record<string, unknown>[];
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
    const donationId =
      typeof row.donation_id === "string" ? row.donation_id : "";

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
export function collectSharedContributionLookupIds(input: {
  donations: SharedRowDonationSource[];
  stagedGifts: SharedRowStagedGiftSource[];
  allocations: SharedRowAllocationSource[];
  effectiveByDonationId: Map<string, EffectiveContributionResult>;
  extraFundIds?: (string | null | undefined)[];
  extraMissionaryIds?: (string | null | undefined)[];
}): { fundIds: string[]; missionaryIds: string[] } {
  const effectiveResults = Array.from(input.effectiveByDonationId.values());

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

    const allocations = effectiveResult?.effectiveDesignationLines
      ? effectiveDesignationAllocations(
          effectiveResult.effectiveDesignationLines,
          postedRow?.lines,
        )
      : donation.intake_format !== "line_based" &&
          stagedAllocations.length === 1 &&
          effectiveResult
        ? stagedAllocations.map((allocation) => ({
            ...allocation,
            fund_id: effectiveResult.changedFields.includes("fundId")
              ? effective.fundId
              : allocation.fund_id,
            missionary_id: effectiveResult.changedFields.includes(
              "missionaryId",
            )
              ? effective.missionaryId
              : allocation.missionary_id,
          }))
        : stagedAllocations;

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

  return withEffectiveValues as T;
}

export interface SharedContributionRowInputs extends SharedContributionEffectiveState {
  designationSetByDonationId: Map<string, ContributionDesignationSet>;
  allocationsByStagedGiftId: Map<string, DesignationAllocationInput[]>;
  fundsById: Map<string, DesignationFundInput>;
  fundNamesById: Map<string, string | null>;
  missionaryLabelsById: Map<string, string | null>;
  postedDonationIds: Set<string>;
}

type SupabaseErrorShape = { message?: string | null } | null;

function assertNoRowInputError(
  error: SupabaseErrorShape,
  fallback: string,
): void {
  if (error) {
    throw new ApiHttpError(500, error.message ?? fallback);
  }
}

function mergeUniqueIds(ids: (string | null | undefined)[]): string[] {
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
}

type MissionaryLabelRow = {
  id: string;
  profile: {
    display_name: string | null;
    full_name: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
  } | null;
};

type FundMetaRow = {
  id: string;
  name: string | null;
  missionary_id: string | null;
  goal_amount: number | string | null;
  start_date: string | null;
  end_date: string | null;
  system_purpose?: string | null;
  fund_kind?: string | null;
};

type AllocationRow = {
  id: string;
  staged_gift_id: string;
  amount: number | string | null;
  fund_id: string | null;
  missionary_id: string | null;
  memo: string | null;
  is_fee_cover?: boolean | null;
};

async function loadContributionMissionaryLabels(
  client: Pick<AdminSupabaseClient, "from">,
  tenantId: string,
  missionaryLookupIds: string[],
) {
  const missionariesResult =
    missionaryLookupIds.length > 0
      ? await missionariesWithLoginProfiles(
          client,
          tenantId,
          missionaryLookupIds,
        )
      : { data: [], error: null };

  assertNoRowInputError(
    missionariesResult.error,
    "Failed to load missionary labels.",
  );

  return new Map<string, string | null>(
    ((missionariesResult.data ?? []) as unknown as MissionaryLabelRow[]).map(
      (row) => [row.id, resolveContributionProfileLabel(row.profile, null)],
    ),
  );
}

/**
 * Loads and assembles every shared row input for one page of donations. Both
 * the Contributions Hub list and CRM donor gift history call this, so the
 * same gift always derives the same shared fields regardless of surface.
 */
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

  const lineBasedDonationIds = mergeUniqueIds(
    input.donations
      .filter((donation) => donation.intake_format === "line_based")
      .map((donation) => donation.id),
  );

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
    lineBasedDonationIds.length > 0
      ? client
          .from("posted_gifts")
          .select("donation_id, id")
          .eq("tenant_id", input.tenantId)
          .in("donation_id", lineBasedDonationIds)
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
    ((postedGiftsResult.data ?? []) as { donation_id?: unknown }[])
      .map((row) =>
        typeof row.donation_id === "string" ? row.donation_id : null,
      )
      .filter((id): id is string => Boolean(id)),
  );

  const lineBasedDonationIdSet = new Set(lineBasedDonationIds);

  for (const staged of input.stagedGifts) {
    if (
      staged.status === "posted" &&
      lineBasedDonationIdSet.has(staged.donation_id) &&
      !postedHeaderDonationIds.has(staged.donation_id)
    ) {
      throw new ApiHttpError(
        500,
        "Posted gift header missing for posted line-based donation.",
      );
    }
  }

  const postedDonationIdList = lineBasedDonationIds.filter((id) =>
    postedHeaderDonationIds.has(id),
  );

  const fallbackPostedClient =
    "from" in client && "rpc" in client && typeof client.rpc === "function"
      ? client
      : undefined;

  const postedRowsByDonationId =
    postedDonationIdList.length > 0
      ? await loadStaffPostedContributionRows(
          input.postedClient ?? fallbackPostedClient,
          input.tenantId,
          postedDonationIdList,
        )
      : new Map<string, StaffPostedContributionRow>();

  const allocations: SharedRowAllocationSource[] = (
    (allocationsResult.data ?? []) as AllocationRow[]
  ).map((allocation) => ({
    id: allocation.id,
    staged_gift_id: allocation.staged_gift_id,
    amount: toContributionCents(allocation.amount),
    fund_id: allocation.fund_id,
    missionary_id: allocation.missionary_id,
    memo: allocation.memo,
    is_fee_cover: allocation.is_fee_cover ?? null,
  }));

  const { correctionsByDonationId, effectiveByDonationId } =
    assembleSharedContributionEffectiveState({
      donations: input.donations,
      corrections: (correctionsResult.data ??
        []) as SharedRowCorrectionSource[],
      correctionRequests: (correctionRequestsResult.data ??
        []) as SharedRowCorrectionSource[],
      adjustments: (adjustmentsResult.data ?? []) as Record<string, unknown>[],
      postedRowsByDonationId,
    });

  const { fundIds, missionaryIds } = collectSharedContributionLookupIds({
    donations: input.donations,
    stagedGifts: input.stagedGifts,
    allocations,
    effectiveByDonationId,
    extraFundIds: input.extraFundIds,
    extraMissionaryIds: input.extraMissionaryIds,
  });

  const fundsResult =
    fundIds.length > 0
      ? await client
          .from("funds")
          .select(
            "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
          )
          .eq("tenant_id", input.tenantId)
          .in("id", fundIds)
      : { data: [], error: null };

  assertNoRowInputError(fundsResult.error, "Failed to load fund metadata.");

  const fundsById = new Map<string, DesignationFundInput>(
    ((fundsResult.data ?? []) as FundMetaRow[]).map((fund) => [
      fund.id,
      {
        id: fund.id,
        name: fund.name,
        missionary_id: fund.missionary_id,
        goal_amount:
          fund.goal_amount == null
            ? null
            : toContributionCents(fund.goal_amount),
        start_date: fund.start_date,
        end_date: fund.end_date,
        system_purpose: fund.system_purpose ?? null,
        fund_kind: fund.fund_kind ?? null,
      },
    ]),
  );

  const fundNamesById = new Map<string, string | null>(
    Array.from(fundsById.values()).map((fund) => [
      fund.id,
      fund.system_purpose === "fee_cover"
        ? SHARED_FEE_COVER_FUND_NAME
        : fund.name,
    ]),
  );

  // Designation lines fall back to fund.missionary_id when an allocation
  // leaves missionary_id null, so missionaries owned by looked-up funds need
  // labels too — the funds fetch must complete before this lookup.
  const missionaryLookupIds = mergeUniqueIds([
    ...missionaryIds,
    ...Array.from(fundsById.values()).map((fund) => fund.missionary_id),
  ]);

  const missionaryLabelsById = input.readMissionaryLabels
    ? await input.readMissionaryLabels(missionaryLookupIds)
    : await loadContributionMissionaryLabels(
        client,
        input.tenantId,
        missionaryLookupIds,
      );

  const allocationsByStagedGiftId = new Map<
    string,
    DesignationAllocationInput[]
  >();

  for (const allocation of allocations) {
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
    effectiveByDonationId,
    funds: fundsById,
    missionaries: missionaryLabelsById,
    postedRowsByDonationId,
  });

  return {
    correctionsByDonationId,
    effectiveByDonationId,
    designationSetByDonationId,
    allocationsByStagedGiftId,
    fundsById,
    fundNamesById,
    missionaryLabelsById,
    postedDonationIds: new Set(postedDonationIdList),
  };
}
