import { POSTED_GIFT_MUTATION_UNAVAILABLE_REASON } from "./action-availability";
import { isCorrectionAction, stableSerialize } from "./action-runtime";
import { correctionEffectiveValues } from "./correction-effective-values";
import {
  correctionRequestReferenceIds,
  describeCorrectionRequestChange,
} from "./correction-request-change";
import { mergeCrmPostLinksByAuthority } from "./crm-post-state";
import { buildContributionDetail } from "./detail-read-model";
import {
  buildReceiptSnapshotContent,
  computeReceiptAffectedFields,
  parseReceiptDeliverySelection,
  parseReceiptSnapshotContent,
  resolveTenantReceiptDeliveryPolicy,
  validateReceiptDeliverySelection,
} from "./receipt-delivery";
import { loadWorkerPublicNames } from "./worker-public-names";
import {
  receiptRecipientDonorId,
  sendUpdatedReceiptSnapshotEmail,
} from "../../giving/receipts";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";
import { isCountedIntake, loadGiftHolds } from "../../shared/line-based-gifts";
import { tenantMemberProfileIds } from "../../shared/tenant-members";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../contribution-shared/effective-values";
import { resolveContributionProfileLabel } from "../contribution-shared/profile-label";

import type { CrmPostLinkInput } from "./crm-post-state";
import type { ContributionDetail } from "./detail-read-model";
import type {
  ReceiptDeliveryOutcome,
  ReceiptDeliverySelection,
  ReceiptSnapshotContentV1,
  TenantReceiptDeliveryPolicyRow,
} from "./receipt-delivery";
import type {
  ContributionActionType,
  ContributionSourceSurface,
} from "./types";
import type {
  DesignationAllocationInput,
  DesignationFundInput,
} from "../contribution-shared/designation-set";
import type {
  ContributionAdjustmentEffectiveValues,
  ContributionAdjustmentRecord,
} from "../contribution-shared/effective-values";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

type SupabaseAdmin = AdminSupabaseClient;
type JsonRecord = Record<string, unknown>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (entry): entry is string => typeof entry === "string" && entry.length > 0,
  );
}

function assertNoError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) {
    throw new Error(error.message ?? fallback);
  }
}

function normalizeDonation(row: JsonRecord) {
  return {
    id: asString(row.id) ?? "",
    tenantId: asString(row.tenant_id) ?? "",
    donorId: asString(row.donor_id),
    missionaryId: asString(row.missionary_id),
    fundId: asString(row.fund_id),
    amount: asNumber(row.amount),
    currency: asString(row.currency) ?? "usd",
    status: asString(row.status),
    donationType: asString(row.donation_type),
    paymentMethod: asString(row.payment_method),
    isRecurring: row.is_recurring === true,
    recurringInterval: asString(row.recurring_interval),
    notes: asString(row.notes),
    stripePaymentIntentId: asString(row.stripe_payment_intent_id),
    stripeChargeId: asString(row.stripe_charge_id),
    stripeRefundIds: asStringArray(row.stripe_refund_ids),
    livemode: typeof row.livemode === "boolean" ? row.livemode : null,
    giftDate:
      asString(row.gift_date) ??
      asString(row.created_at) ??
      new Date(0).toISOString(),
    campaignId: asString(row.campaign_id),
    pledgeId: asString(row.pledge_id),
    processedAt: asString(row.processed_at),
    completedAt: asString(row.completed_at),
    failedAt: asString(row.failed_at),
    errorCode: asString(row.error_code),
    errorMessage: asString(row.error_message),
    refundedAt: asString(row.refunded_at),
    refundAmount: asNumber(row.refund_amount),
    source: asString(row.source),
    intakeFormat: asString(row.intake_format),
    createdAt: asString(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: asString(row.updated_at) ?? new Date(0).toISOString(),
  };
}

export function isActionBlockedOnPostedLineBasedGift(
  actionType: ContributionActionType,
): boolean {
  return (
    actionType === "refund" ||
    (isCorrectionAction(actionType) && actionType !== "stripe_replay")
  );
}

async function hasPostedGiftRecord(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
}): Promise<boolean> {
  const { data, error } = await input.supabaseAdmin
    .from("posted_gifts")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .maybeSingle();

  assertNoError(error, "Failed to verify posted gift status.");
  return isRecord(data) && Boolean(asString(data.id));
}

export async function assertNotPostedLineBasedGift(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
}): Promise<void> {
  const donationResult = await input.supabaseAdmin
    .from("donations")
    .select("intake_format")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.contributionId)
    .maybeSingle();

  if (donationResult.error || !isRecord(donationResult.data)) {
    return;
  }
  if (asString(donationResult.data.intake_format) !== "line_based") {
    return;
  }

  const stagedResult = await input.supabaseAdmin
    .from("staged_gifts")
    .select("status")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .maybeSingle();

  assertNoError(stagedResult.error, "Failed to verify staged gift status.");
  if (
    isRecord(stagedResult.data) &&
    asString(stagedResult.data.status) === "posted"
  ) {
    throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
  }

  if (await hasPostedGiftRecord(input)) {
    throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
  }
}

async function loadContributionAdjustments(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
}): Promise<ContributionAdjustmentRecord[]> {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_adjustments")
    .select(
      "id, adjustment_type, status, effective_values, reason, actor_profile_id, source_surface, created_at",
    )
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .order("created_at", { ascending: true });

  assertNoError(error, "Failed to load contribution adjustments.");

  return ((data ?? []) as JsonRecord[]).map(mapContributionAdjustmentRow);
}

async function maybeFetchTenantRow(input: {
  supabaseAdmin: SupabaseAdmin;
  table: string;
  tenantId: string;
  id: string | null;
  select: string;
}): Promise<JsonRecord | null> {
  if (!input.id) {
    return null;
  }

  const { data, error } = await input.supabaseAdmin
    .from(input.table)
    .select(input.select)
    .eq("tenant_id", input.tenantId)
    .eq("id", input.id)
    .maybeSingle();

  assertNoError(error, `Failed to load ${input.table}.`);
  return isRecord(data) ? data : null;
}

function uniqueReferenceIds(ids: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      ids.filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  );
}

export async function loadDesignationSetData(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  stagedGiftId: string | null;
  donationFundId: string | null;
  extraFundIds: Array<string | null | undefined>;
  extraMissionaryIds: Array<string | null | undefined>;
}): Promise<{
  allocations: DesignationAllocationInput[];
  funds: DesignationFundInput[];
  missionaries: Array<{ id: string; display_name: string | null }>;
}> {
  const allocationsResult = input.stagedGiftId
    ? await input.supabaseAdmin
        .from("staged_gift_allocations")
        .select("id, amount, fund_id, missionary_id, memo")
        .eq("tenant_id", input.tenantId)
        .eq("staged_gift_id", input.stagedGiftId)
        .order("created_at", { ascending: true })
    : { data: [], error: null };

  assertNoError(allocationsResult.error, "Failed to load designation lines.");

  const allocations = ((allocationsResult.data ?? []) as JsonRecord[]).map(
    (row) => ({
      id: asString(row.id) ?? "",
      amount: asNumber(row.amount),
      fund_id: asString(row.fund_id),
      missionary_id: asString(row.missionary_id),
      memo: asString(row.memo),
    }),
  );

  const fundIds = uniqueReferenceIds([
    input.donationFundId,
    ...input.extraFundIds,
    ...allocations.map((allocation) => allocation.fund_id),
  ]);
  const missionaryIds = uniqueReferenceIds([
    ...input.extraMissionaryIds,
    ...allocations.map((allocation) => allocation.missionary_id),
  ]);
  const queryableFundIds = fundIds.filter(isUuid);
  const queryableMissionaryIds = missionaryIds.filter(isUuid);

  const [fundsResult, missionariesResult] = await Promise.all([
    queryableFundIds.length > 0
      ? input.supabaseAdmin
          .from("funds")
          .select(
            "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose",
          )
          .eq("tenant_id", input.tenantId)
          .in("id", queryableFundIds)
      : Promise.resolve({ data: [], error: null }),
    queryableMissionaryIds.length > 0
      ? input.supabaseAdmin
          .from("missionaries")
          .select(
            "id, profile:profiles!missionaries_profile_id_fkey(display_name, full_name, first_name, last_name, email)",
          )
          .eq("tenant_id", input.tenantId)
          .in("id", queryableMissionaryIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  assertNoError(
    fundsResult.error,
    "Failed to load contribution fund metadata.",
  );
  assertNoError(
    missionariesResult.error,
    "Failed to load contribution missionary metadata.",
  );

  const funds = ((fundsResult.data ?? []) as JsonRecord[]).map((row) => ({
    id: asString(row.id) ?? "",
    name: asString(row.name),
    missionary_id: asString(row.missionary_id),
    goal_amount: asNullableNumber(row.goal_amount),
    start_date: asString(row.start_date),
    end_date: asString(row.end_date),
    system_purpose: asString(row.system_purpose),
  }));

  const missionaries = ((missionariesResult.data ?? []) as JsonRecord[]).map(
    (row) => ({
      id: asString(row.id) ?? "",
      display_name: resolveContributionProfileLabel(
        isRecord(row.profile) ? row.profile : null,
      ),
    }),
  );

  return { allocations, funds, missionaries };
}

type EffectiveContributionDesignationLines = NonNullable<
  ContributionAdjustmentEffectiveValues["designationLines"]
> | null;

function collectEffectiveReferenceIds(input: {
  effective: { fundId: string | null; missionaryId: string | null };
  effectiveDesignationLines: EffectiveContributionDesignationLines | null;
}): {
  fundIds: Array<string | null | undefined>;
  missionaryIds: Array<string | null | undefined>;
} {
  const fundIds: Array<string | null | undefined> = [input.effective.fundId];
  const missionaryIds: Array<string | null | undefined> = [
    input.effective.missionaryId,
  ];

  for (const line of input.effectiveDesignationLines ?? []) {
    fundIds.push(line.fundId);
    missionaryIds.push(line.missionaryId);
  }

  return { fundIds, missionaryIds };
}

function mapCrmLinks(rows: unknown): CrmPostLinkInput[] {
  const links: CrmPostLinkInput[] = ((rows ?? []) as JsonRecord[]).map(
    (link) => ({
      id: asString(link.id) ?? "",
      scope: link.scope === "designation" ? "designation" : "parent",
      allocationId: asString(link.allocation_id),
      linkStatus: asString(link.link_status),
      twentyRecordId: asString(link.twenty_record_id),
      lastError: asString(link.last_error),
    }),
  );

  return Array.from(new Map(links.map((link) => [link.id, link])).values());
}

/**
 * Which receipt fields a pending correction request would change (#263).
 * Stored payloads may be malformed or reference unadapted action types;
 * the detail payload degrades to "no receipt fields" instead of failing.
 */
function correctionRequestReceiptAffectedFields(
  actionType: string,
  payload: Record<string, unknown>,
): string[] {
  try {
    return computeReceiptAffectedFields(
      correctionEffectiveValues(actionType as ContributionActionType, payload),
    );
  } catch {
    return [];
  }
}

async function loadContributionOperationDetail(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  withHolds?: boolean;
}): Promise<ContributionDetail> {
  const donationResult = await input.supabaseAdmin
    .from("donations")
    .select(
      "id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, donation_type, payment_method, is_recurring, recurring_interval, notes, stripe_payment_intent_id, gift_date, campaign_id, pledge_id, processed_at, completed_at, failed_at, error_code, error_message, stripe_charge_id, stripe_refund_ids, refunded_at, refund_amount, source, created_at, updated_at, intake_format, livemode",
    )
    .eq("tenant_id", input.tenantId)
    .eq("id", input.contributionId)
    .single();

  if (
    donationResult.error ||
    !isRecord(donationResult.data) ||
    !isCountedIntake({
      intake_format: asString(donationResult.data.intake_format),
      status: asString(donationResult.data.status),
    })
  ) {
    throw new ApiHttpError(404, "Contribution not found.");
  }

  const donation = normalizeDonation(donationResult.data);
  const adjustments = await loadContributionAdjustments(input);
  const effectivePreview = deriveEffectiveContribution({
    original: {
      amountCents: donation.amount,
      fundId: donation.fundId,
      missionaryId: donation.missionaryId,
      paymentStatus: donation.status ?? "pending",
    },
    adjustments,
  });
  const effectiveReferences = collectEffectiveReferenceIds({
    effective: effectivePreview.effective,
    effectiveDesignationLines: effectivePreview.effectiveDesignationLines,
  });

  const [
    donorRow,
    stagedGiftResult,
    auditResult,
    correctionResult,
    correctionRequestResult,
    crmLinksResult,
    pledgeRow,
    pledgeGiftHistoryResult,
  ] = await Promise.all([
    maybeFetchTenantRow({
      supabaseAdmin: input.supabaseAdmin,
      table: "donors",
      tenantId: input.tenantId,
      id: donation.donorId,
      select:
        "id, profile_id, name, email, phone, mobile, location, organization",
    }),
    input.supabaseAdmin
      .from("staged_gifts")
      .select(
        "id, donation_id, status, review_reason, receipt_status, crm_post_status, twenty_record_id, updated_at",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .maybeSingle(),
    input.supabaseAdmin
      .from("contribution_operation_audit_events")
      .select("id, operation, source_surface, reason, created_at")
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    input.supabaseAdmin
      .from("contribution_corrections")
      .select("id, correction_type, status")
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    input.supabaseAdmin
      .from("contribution_correction_requests")
      .select(
        "id, action_type, status, reason, requested_by_profile_id, created_at, payload, receipt_delivery_proposal",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    input.supabaseAdmin
      .from("donation_crm_links")
      .select(
        "id, scope, allocation_id, link_status, twenty_record_id, last_error",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: true }),
    maybeFetchTenantRow({
      supabaseAdmin: input.supabaseAdmin,
      table: "donor_pledges",
      tenantId: input.tenantId,
      id: donation.pledgeId,
      select:
        "id, status, frequency, amount, currency, fund_id, missionary_id, next_payment_date, next_charge_at, stripe_subscription_id",
    }),
    // Gift-history context for the linked agreement (ADR-CD-007): the total
    // linked gift count plus the most recent gift date, without loading full
    // donation rows.
    donation.pledgeId
      ? input.supabaseAdmin
          .from("donations")
          .select("gift_date", { count: "exact" })
          .eq("tenant_id", input.tenantId)
          .eq("pledge_id", donation.pledgeId)
          .order("gift_date", { ascending: false, nullsFirst: false })
          .limit(1)
      : Promise.resolve({ data: [], error: null, count: 0 }),
  ]);

  assertNoError(stagedGiftResult.error, "Failed to load staged gift.");
  assertNoError(auditResult.error, "Failed to load contribution audit.");
  assertNoError(
    correctionResult.error,
    "Failed to load contribution corrections.",
  );
  assertNoError(
    correctionRequestResult.error,
    "Failed to load correction requests.",
  );
  const correctionRequestRows = (
    (correctionRequestResult.data ?? []) as JsonRecord[]
  ).map((request) => ({
    row: request,
    actionType: asString(request.action_type) ?? "unknown",
    payload: isRecord(request.payload) ? request.payload : {},
  }));
  // Names for each request's proposed change and its requester, so an
  // approver sees the change itself rather than only its reason.
  const correctionReferences = correctionRequestReferenceIds(
    correctionRequestRows,
  );
  const requesterProfileIds = uniqueReferenceIds(
    correctionRequestRows.map((request) =>
      asString(request.row.requested_by_profile_id),
    ),
  ).filter(isUuid);
  // A requester is named when their login holds a membership in this tenant,
  // revoked ones included: the request is history (AL-2675, NR-68).
  const requesterMemberIds = await tenantMemberProfileIds(
    input.supabaseAdmin,
    input.tenantId,
    requesterProfileIds,
    { includeRevoked: true },
  );
  const requesterProfilesResult =
    requesterMemberIds.length > 0
      ? await input.supabaseAdmin
          .from("profiles")
          .select("id, display_name, full_name, first_name, last_name, email")
          .in("id", requesterMemberIds)
      : { data: [], error: null };
  assertNoError(
    requesterProfilesResult.error,
    "Failed to load correction requesters.",
  );
  const relinkDonorIds = correctionReferences.donorIds.filter(isUuid);
  const relinkDonorsResult =
    relinkDonorIds.length > 0
      ? await input.supabaseAdmin
          .from("donors")
          .select("id, name")
          .eq("tenant_id", input.tenantId)
          .in("id", relinkDonorIds)
      : { data: [], error: null };
  assertNoError(
    relinkDonorsResult.error,
    "Failed to load correction request donors.",
  );
  const relinkDonorNames = new Map(
    ((relinkDonorsResult.data ?? []) as JsonRecord[]).flatMap((donor) => {
      const id = asString(donor.id);
      const name = asString(donor.name);
      return id && name ? [[id, name] as const] : [];
    }),
  );
  const requesterNames = new Map(
    ((requesterProfilesResult.data ?? []) as JsonRecord[]).flatMap(
      (profile) => {
        const id = asString(profile.id);
        const label = resolveContributionProfileLabel(profile);
        return id && label ? [[id, label] as const] : [];
      },
    ),
  );
  assertNoError(crmLinksResult.error, "Failed to load CRM record links.");
  assertNoError(
    pledgeGiftHistoryResult.error,
    "Failed to load recurring agreement gift history.",
  );

  const stagedGift = isRecord(stagedGiftResult.data)
    ? {
        id: asString(stagedGiftResult.data.id) ?? "",
        status: asString(stagedGiftResult.data.status),
        receiptStatus: asString(stagedGiftResult.data.receipt_status),
        crmPostStatus: asString(stagedGiftResult.data.crm_post_status),
        reviewReason: asString(stagedGiftResult.data.review_reason),
        twentyRecordId: asString(stagedGiftResult.data.twenty_record_id),
        updatedAt: asString(stagedGiftResult.data.updated_at),
        holds:
          input.withHolds === false
            ? []
            : await loadGiftHolds(
                input.supabaseAdmin,
                input.tenantId,
                asString(stagedGiftResult.data.id) ?? "",
              ),
      }
    : null;

  const isPostedLineBasedGift =
    donation.intakeFormat === "line_based" &&
    (stagedGift?.status === "posted" || (await hasPostedGiftRecord(input)));

  const pledgeFundId = pledgeRow ? asString(pledgeRow.fund_id) : null;
  const pledgeMissionaryId = pledgeRow
    ? asString(pledgeRow.missionary_id)
    : null;
  const [designationData, stagedGiftParentCrmLinksResult] = await Promise.all([
    loadDesignationSetData({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      stagedGiftId: stagedGift?.id ?? null,
      donationFundId: donation.fundId,
      extraFundIds: [
        ...effectiveReferences.fundIds,
        pledgeFundId,
        ...correctionReferences.fundIds,
      ],
      extraMissionaryIds: [
        ...effectiveReferences.missionaryIds,
        pledgeMissionaryId,
        ...correctionReferences.missionaryIds,
      ],
    }),
    stagedGift?.id
      ? input.supabaseAdmin
          .from("donation_crm_links")
          .select(
            "id, scope, allocation_id, link_status, twenty_record_id, last_error",
          )
          .eq("tenant_id", input.tenantId)
          .eq("scope", "parent")
          .eq("staged_gift_id", stagedGift.id)
          .order("created_at", { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ]);
  assertNoError(
    stagedGiftParentCrmLinksResult.error,
    "Failed to load staged gift CRM record links.",
  );
  const allocationIds = uniqueReferenceIds(
    designationData.allocations.map((allocation) => allocation.id),
  );
  const designationCrmLinksResult =
    allocationIds.length > 0
      ? await input.supabaseAdmin
          .from("donation_crm_links")
          .select(
            "id, scope, allocation_id, link_status, twenty_record_id, last_error",
          )
          .eq("tenant_id", input.tenantId)
          .eq("scope", "designation")
          .in("allocation_id", allocationIds)
          .order("created_at", { ascending: true })
      : { data: [], error: null };
  assertNoError(
    designationCrmLinksResult.error,
    "Failed to load designation CRM record links.",
  );
  const crmLinks = mergeCrmPostLinksByAuthority({
    // A staged gift is the current parent authority. Keep it ahead of a
    // donation-keyed legacy parent so the detail model cannot surface stale
    // CRM status, record IDs, or errors.
    stagedGiftParentLinks: mapCrmLinks(stagedGiftParentCrmLinksResult.data),
    donationLinks: mapCrmLinks(crmLinksResult.data),
    designationLinks: mapCrmLinks(designationCrmLinksResult.data),
  });
  const pledgeFund = pledgeFundId
    ? (designationData.funds.find((fund) => fund.id === pledgeFundId) ?? null)
    : null;
  const pledgeMissionary = pledgeMissionaryId
    ? (designationData.missionaries.find(
        (missionary) => missionary.id === pledgeMissionaryId,
      ) ?? null)
    : null;
  const pledgeGiftHistoryRows = Array.isArray(pledgeGiftHistoryResult.data)
    ? (pledgeGiftHistoryResult.data as JsonRecord[])
    : [];
  const latestPledgeGiftRow = pledgeGiftHistoryRows[0];
  // The query is limited to 1 row, so row length can never stand in for the
  // exact count; treat a missing count as zero rather than undercounting.
  const pledgeLinkedGiftCount = pledgeGiftHistoryResult.count ?? 0;
  const pledgeLastLinkedGiftAt =
    latestPledgeGiftRow !== undefined && isRecord(latestPledgeGiftRow)
      ? asString(latestPledgeGiftRow.gift_date)
      : null;
  const primaryFund =
    donation.fundId !== null
      ? (designationData.funds.find((fund) => fund.id === donation.fundId) ?? {
          id: donation.fundId,
          name: null,
        })
      : null;
  const primaryMissionary = effectivePreview.effective.missionaryId
    ? (designationData.missionaries.find(
        (missionary) =>
          missionary.id === effectivePreview.effective.missionaryId,
      ) ?? null)
    : null;

  const correctionNames = {
    funds: new Map(
      designationData.funds.flatMap((fund) =>
        fund.name ? [[fund.id, fund.name] as const] : [],
      ),
    ),
    missionaries: new Map(
      designationData.missionaries.flatMap((missionary) =>
        missionary.display_name
          ? [[missionary.id, missionary.display_name] as const]
          : [],
      ),
    ),
    donors: relinkDonorNames,
  };
  const effectiveFundId = effectivePreview.effective.fundId ?? null;
  const effectiveMissionaryId = effectivePreview.effective.missionaryId ?? null;
  const correctionCurrent = {
    amountCents: effectivePreview.effective.amountCents ?? donation.amount,
    currencyCode: (donation.currency ?? "usd").toUpperCase(),
    fundId: effectiveFundId,
    fundName: effectiveFundId
      ? (correctionNames.funds.get(effectiveFundId) ?? null)
      : null,
    missionaryId: effectiveMissionaryId,
    missionaryName: effectiveMissionaryId
      ? (correctionNames.missionaries.get(effectiveMissionaryId) ?? null)
      : null,
    paymentStatus: effectivePreview.effective.paymentStatus ?? null,
    designationLineCount:
      effectivePreview.effectiveDesignationLines?.length ??
      designationData.allocations.length,
    donorId: donation.donorId,
    donorName: donorRow ? asString(donorRow.name) : null,
  };

  return buildContributionDetail({
    donation,
    donor: donorRow
      ? {
          id: asString(donorRow.id) ?? donation.donorId ?? "",
          profileId: asString(donorRow.profile_id),
          name: asString(donorRow.name),
          email: asString(donorRow.email),
          phone: asString(donorRow.phone),
          mobile: asString(donorRow.mobile),
          location: asString(donorRow.location),
          organization: asString(donorRow.organization),
        }
      : donation.donorId
        ? {
            id: donation.donorId,
            profileId: null,
            name: null,
            email: null,
            phone: null,
            mobile: null,
            location: null,
            organization: null,
          }
        : null,
    fund: primaryFund,
    missionary: primaryMissionary
      ? { id: primaryMissionary.id, name: primaryMissionary.display_name }
      : null,
    stagedGift,
    auditEvents: ((auditResult.data ?? []) as JsonRecord[]).map((event) => ({
      id: asString(event.id) ?? "",
      actionType: asString(event.operation) ?? "unknown",
      sourceSurface: asString(event.source_surface) ?? "api",
      reason: asString(event.reason),
      createdAt: asString(event.created_at) ?? new Date(0).toISOString(),
    })),
    corrections: ((correctionResult.data ?? []) as JsonRecord[]).map(
      (correction) => ({
        id: asString(correction.id) ?? "",
        correctionType: asString(correction.correction_type) ?? "unknown",
        status: asString(correction.status) ?? "pending",
      }),
    ),
    correctionRequests: correctionRequestRows.map(
      ({ row: request, actionType, payload }) => {
        const requestedByProfileId = asString(request.requested_by_profile_id);
        return {
          id: asString(request.id) ?? "",
          actionType,
          status: asString(request.status) ?? "pending",
          reason: asString(request.reason) ?? "",
          requestedByProfileId,
          requestedByName: requestedByProfileId
            ? (requesterNames.get(requestedByProfileId) ?? null)
            : null,
          createdAt: asString(request.created_at) ?? new Date(0).toISOString(),
          receiptDeliveryProposal: parseReceiptDeliverySelection(
            request.receipt_delivery_proposal,
          ),
          receiptAffectedFields: correctionRequestReceiptAffectedFields(
            actionType,
            payload,
          ),
          proposedChange: describeCorrectionRequestChange({
            actionType,
            payload,
            current: correctionCurrent,
            names: correctionNames,
          }),
        };
      },
    ),
    adjustments,
    allocations: designationData.allocations,
    allocationFunds: designationData.funds,
    allocationMissionaries: designationData.missionaries,
    crmLinks,
    recurringAgreement: pledgeRow
      ? {
          id: asString(pledgeRow.id) ?? donation.pledgeId ?? "",
          status: asString(pledgeRow.status),
          frequency: asString(pledgeRow.frequency),
          amountCents: asNumber(pledgeRow.amount),
          currencyCode: (asString(pledgeRow.currency) ?? "usd").toUpperCase(),
          fundId: asString(pledgeRow.fund_id),
          fundName: pledgeFund ? asString(pledgeFund.name) : null,
          missionaryId: pledgeMissionaryId,
          missionaryName: pledgeMissionary?.display_name ?? null,
          nextExpectedGiftAt:
            asString(pledgeRow.next_charge_at) ??
            asString(pledgeRow.next_payment_date),
          stripeSubscriptionId: asString(pledgeRow.stripe_subscription_id),
          linkedGiftCount: pledgeLinkedGiftCount,
          lastLinkedGiftAt: pledgeLastLinkedGiftAt,
        }
      : null,
    isPostedLineBasedGift,
  });
}

export async function loadContributionDetailFromSupabase(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
}): Promise<ContributionDetail> {
  return loadContributionOperationDetail(input);
}

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function collectCorrectionReferenceIds(
  effectiveValues: ContributionAdjustmentEffectiveValues,
): {
  fundIds: string[];
  missionaryIds: string[];
} {
  const fundIds = new Set<string>();
  const missionaryIds = new Set<string>();
  const addFund = (value: unknown) => {
    if (typeof value === "string" && value.length > 0) {
      fundIds.add(value);
    }
  };
  const addMissionary = (value: unknown) => {
    if (typeof value === "string" && value.length > 0) {
      missionaryIds.add(value);
    }
  };

  addFund(effectiveValues.fundId);
  addMissionary(effectiveValues.missionaryId);

  const lines = effectiveValues.designationLines;
  if (Array.isArray(lines)) {
    for (const line of lines) {
      addFund(line.fundId);
      addMissionary(line.missionaryId);
    }
  }

  return { fundIds: [...fundIds], missionaryIds: [...missionaryIds] };
}

async function findMissingReferenceIds(input: {
  supabaseAdmin: SupabaseAdmin;
  table: "funds" | "missionaries";
  tenantId: string;
  ids: string[];
}): Promise<string[]> {
  const queryableIds = input.ids.filter(isUuid);
  if (!queryableIds.length) return input.ids;
  const query = input.supabaseAdmin
    .from(input.table)
    .select("id")
    .eq("tenant_id", input.tenantId)
    .in("id", queryableIds);
  const { data, error } = await (input.table === "funds"
    ? query.is("system_purpose", null)
    : query);
  if (error) {
    throw new Error(error.message);
  }

  const found = new Set(
    ((data ?? []) as Array<{ id: string }>).map((row) => row.id),
  );
  return input.ids.filter((id) => !found.has(id));
}

async function assertCorrectionReferencesExist(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  effectiveValues: ContributionAdjustmentEffectiveValues;
}): Promise<void> {
  const { fundIds, missionaryIds } = collectCorrectionReferenceIds(
    input.effectiveValues,
  );

  if (fundIds.length > 0) {
    const missing = await findMissingReferenceIds({
      supabaseAdmin: input.supabaseAdmin,
      table: "funds",
      tenantId: input.tenantId,
      ids: fundIds,
    });
    if (missing.length > 0) {
      throw new ApiHttpError(
        400,
        `Unknown fund for this organization: ${missing.join(", ")}.`,
      );
    }
  }

  if (missionaryIds.length > 0) {
    const missing = await findMissingReferenceIds({
      supabaseAdmin: input.supabaseAdmin,
      table: "missionaries",
      tenantId: input.tenantId,
      ids: missionaryIds,
    });
    if (missing.length > 0) {
      throw new ApiHttpError(
        400,
        `Unknown missionary for this organization: ${missing.join(", ")}.`,
      );
    }
  }
}

async function loadReceiptWorkerPublicNames(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  before: ContributionDetail;
  effectiveValues: ContributionAdjustmentEffectiveValues;
}): Promise<ReadonlyMap<string, string | null>> {
  const corrected = input.effectiveValues.designationLines ?? [];
  const fundIds = uniqueReferenceIds([
    input.before.effective.fundId,
    ...input.before.designations.lines.map((line) => line.fundId),
    input.effectiveValues.fundId,
    ...corrected.map((line) => line.fundId),
  ]).filter(isUuid);
  const fundsResult =
    fundIds.length > 0
      ? await input.supabaseAdmin
          .from("funds")
          .select("id, missionary_id")
          .eq("tenant_id", input.tenantId)
          .in("id", fundIds)
      : { data: [], error: null };
  assertNoError(
    fundsResult.error,
    "Failed to load the funds an updated receipt can name.",
  );

  return loadWorkerPublicNames(input.supabaseAdmin, input.tenantId, [
    input.before.effective.missionaryId,
    ...input.before.designations.lines.map((line) => line.missionaryId),
    input.effectiveValues.missionaryId,
    ...corrected.map((line) => line.missionaryId),
    ...((fundsResult.data ?? []) as JsonRecord[]).map((row) =>
      asString(row.missionary_id),
    ),
  ]);
}

function summarizeEffectiveDetail(detail: ContributionDetail) {
  return {
    amount: detail.effective.amountCents,
    donorId: detail.donor?.id ?? null,
    fundId: detail.effective.fundId,
    designationName: detail.shared.designationSummary.fundName,
    missionaryId: detail.effective.missionaryId,
    status: detail.effective.paymentStatus,
  };
}

export async function loadReceiptDeliveryContext(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  donorId: string | null;
}) {
  const [policyResult, donorResult] = await Promise.all([
    input.supabaseAdmin
      .from("contribution_receipt_delivery_policies")
      .select(
        "default_choice, allow_defer, defer_reason_required, require_delivery_action, email_capability, pdf_capability",
      )
      .eq("tenant_id", input.tenantId)
      .maybeSingle(),
    input.donorId
      ? input.supabaseAdmin
          .from("donors")
          .select("email, do_not_email")
          .eq("tenant_id", input.tenantId)
          .eq("id", input.donorId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  assertNoError(policyResult.error, "Failed to load receipt delivery policy.");
  assertNoError(donorResult.error, "Failed to load donor receipt context.");

  const donorRow = donorResult.data as {
    email?: string | null;
    do_not_email?: boolean | null;
  } | null;

  return {
    policy: resolveTenantReceiptDeliveryPolicy(
      (policyResult.data as TenantReceiptDeliveryPolicyRow | null) ?? null,
    ),
    donor: {
      email: donorRow?.email ?? null,
      doNotEmail: donorRow?.do_not_email === true,
    },
  };
}

type ReceiptSnapshotRef = {
  id: string;
  createdAt: string | null;
  content: ReceiptSnapshotContentV1 | null;
};

const RECEIPT_SEND_IN_FLIGHT_MS = 5 * 60 * 1000;

async function findReceiptSnapshot(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  adjustmentId: string;
  kind: "email" | "pdf";
}): Promise<ReceiptSnapshotRef | null> {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_receipt_snapshots")
    .select("id, created_at, content")
    .eq("tenant_id", input.tenantId)
    .eq("adjustment_id", input.adjustmentId)
    .eq("kind", input.kind)
    .limit(1);
  if (error) {
    throw new Error(error.message);
  }
  const row = (Array.isArray(data) ? data[0] : null) as
    Record<string, unknown> | null | undefined;
  return row && typeof row.id === "string"
    ? {
        id: row.id,
        createdAt: typeof row.created_at === "string" ? row.created_at : null,
        content: parseReceiptSnapshotContent(row.content),
      }
    : null;
}

async function lastReceiptSend(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  snapshotId: string;
}): Promise<string | null> {
  const { data, error } = await input.supabaseAdmin
    .from("email_send_logs")
    .select("status, requested_at")
    .eq("tenant_id", input.tenantId)
    .eq("metadata->>receiptSnapshotId", input.snapshotId)
    .order("requested_at", { ascending: false })
    .limit(1);
  if (error) {
    throw new Error(error.message);
  }
  const row = (Array.isArray(data) ? data[0] : null) as
    Record<string, unknown> | null | undefined;
  return row && typeof row.status === "string" ? row.status : null;
}

async function insertReceiptSnapshot(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
  kind: "email" | "pdf";
  content: ReceiptSnapshotContentV1;
}): Promise<{ snapshot: ReceiptSnapshotRef | null; existing: boolean }> {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_receipt_snapshots")
    .insert({
      tenant_id: input.tenantId,
      donation_id: input.contributionId,
      adjustment_id: input.adjustmentId,
      kind: input.kind,
      content: input.content,
    })
    .select("id")
    .single();

  if (error?.code === "23505" && input.adjustmentId) {
    const existing = await findReceiptSnapshot({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      adjustmentId: input.adjustmentId,
      kind: input.kind,
    });
    if (!existing) {
      throw new Error(error.message);
    }
    return { snapshot: existing, existing: true };
  }
  if (error) {
    throw new Error(error.message);
  }

  const id = (data as Record<string, unknown> | null)?.id;
  return {
    snapshot:
      typeof id === "string"
        ? { id, createdAt: null, content: input.content }
        : null,
    existing: false,
  };
}

const RECEIPT_NOT_DELIVERED =
  "The updated receipt email was not delivered: it bounced, was reported as spam, or the mail provider is blocking this address. Check the donor's email address.";

const RECEIPT_STATE_UNRECOGNIZED =
  "This receipt's delivery is recorded in a state this screen does not know, so this action sent nothing. Check the email send log for this correction before you try again.";

function emailReceiptOutcome(
  base: Pick<
    ReceiptDeliveryOutcome,
    "affectedFields" | "requested" | "confirmed"
  >,
  status: string,
  snapshotId: string,
): ReceiptDeliveryOutcome {
  if (status === "bounced") {
    return {
      ...base,
      status: "bounced",
      reason: RECEIPT_NOT_DELIVERED,
      snapshotId,
    };
  }
  if (status === "suppressed") {
    return {
      ...base,
      status: "blocked",
      reason:
        "The donor has opted out of contact or the recipient address is on the suppression list, so the updated receipt email was not sent.",
      snapshotId,
    };
  }
  if (status === "failed") {
    return {
      ...base,
      status: "failed",
      reason:
        "The updated receipt email could not be sent. Check email send logs for provider details.",
      snapshotId,
    };
  }
  return { ...base, status: "emailed", reason: null, snapshotId };
}

type ReceiptReplayStop = {
  status: "superseded" | "blocked";
  reason: string;
};

const SUPERSEDED_RECEIPT_REASON =
  "A newer correction has replaced this one; its receipt was sent, so this correction's receipt was not sent.";

const STORED_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

function parseStoredTimestampNs(value: string): bigint | null {
  const match = STORED_TIMESTAMP_RE.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, frac = "", tz = "Z"] = match;
  const baseMs = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
  );
  if (Number.isNaN(baseMs)) return null;
  let offsetMinutes = 0;
  if (tz !== "Z" && tz !== "z") {
    const sign = tz[0] === "-" ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    const tzHours = Number(digits.slice(0, 2));
    const tzMinutes = digits.length >= 4 ? Number(digits.slice(2, 4)) : 0;
    offsetMinutes = sign * (tzHours * 60 + tzMinutes);
  }
  const utcMs = BigInt(baseMs) - BigInt(offsetMinutes) * 60_000n;
  const fracNs = BigInt(frac.slice(0, 9).padEnd(9, "0"));
  return utcMs * 1_000_000n + fracNs;
}

function compareStoredTimestamps(left: string, right: string): number | null {
  const leftNs = parseStoredTimestampNs(left);
  const rightNs = parseStoredTimestampNs(right);
  if (leftNs === null || rightNs === null) return null;
  if (leftNs < rightNs) return -1;
  if (leftNs > rightNs) return 1;
  return 0;
}

function isAdjustmentSuperseded(
  adjustments: ReadonlyArray<{ id: string; status: string; createdAt: string }>,
  ownAdjustmentId: string,
): boolean {
  const own = adjustments.find((item) => item.id === ownAdjustmentId);
  if (!own) return false;
  return adjustments.some(
    (item) =>
      item.id !== ownAdjustmentId &&
      item.status === "applied" &&
      (compareStoredTimestamps(item.createdAt, own.createdAt) ?? 0) > 0,
  );
}

async function hasLaterAppliedAdjustment(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
}): Promise<boolean> {
  if (!input.adjustmentId) return false;
  const { data, error } = await input.supabaseAdmin
    .from("contribution_adjustments")
    .select("id, status, created_at")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .eq("status", "applied");
  if (error) {
    throw new Error(error.message);
  }
  const rows = (Array.isArray(data) ? data : []).map((row) => {
    const record = row as Record<string, unknown>;
    return {
      id: String(record.id ?? ""),
      status: String(record.status ?? ""),
      createdAt: String(record.created_at ?? ""),
    };
  });
  return isAdjustmentSuperseded(rows, input.adjustmentId);
}

async function sendExistingEmailReceipt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  stagedGiftId: string | null;
  snapshot: ReceiptSnapshotRef;
  base: Pick<
    ReceiptDeliveryOutcome,
    "affectedFields" | "requested" | "confirmed"
  >;
  mayResend: boolean;
  gate?: () => Promise<ReceiptReplayStop | null>;
}): Promise<ReceiptDeliveryOutcome> {
  const last = await lastReceiptSend({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    snapshotId: input.snapshot.id,
  });
  if (last === "sent" || last === "suppressed") {
    return emailReceiptOutcome(input.base, last, input.snapshot.id);
  }
  if (last === "bounced" || last === "complained") {
    return emailReceiptOutcome(input.base, "bounced", input.snapshot.id);
  }
  if (last !== null && last !== "pending" && last !== "failed") {
    return {
      ...input.base,
      status: "unrecognized",
      reason: RECEIPT_STATE_UNRECOGNIZED,
      snapshotId: input.snapshot.id,
    };
  }
  const createdAt = input.snapshot.createdAt
    ? Date.parse(input.snapshot.createdAt)
    : Number.NaN;
  const inFlight =
    (last === null || last === "pending") &&
    (Number.isNaN(createdAt) ||
      Date.now() - createdAt < RECEIPT_SEND_IN_FLIGHT_MS);
  if (inFlight) {
    return {
      ...input.base,
      status: "pending",
      reason:
        "The updated receipt email for this correction is being sent; reload to see whether it went out.",
      snapshotId: input.snapshot.id,
    };
  }
  if (!input.mayResend) {
    return last === "failed"
      ? emailReceiptOutcome(input.base, "failed", input.snapshot.id)
      : {
          ...input.base,
          status: "failed",
          reason:
            "The updated receipt email for this correction was not sent. Retry with email to send it.",
          snapshotId: input.snapshot.id,
        };
  }
  const stop = await input.gate?.();
  if (stop) {
    return { ...input.base, ...stop, snapshotId: null };
  }
  if (!input.stagedGiftId) {
    return {
      ...input.base,
      status: "blocked",
      reason:
        "This gift has no staged gift workflow record, so an updated receipt email cannot be sent.",
      snapshotId: null,
    };
  }
  if (!input.snapshot.content) {
    throw new Error(
      "The stored receipt snapshot of this correction cannot be read, so it was not sent again.",
    );
  }
  const receipt = await sendUpdatedReceiptSnapshotEmail({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    stagedGiftId: input.stagedGiftId,
    snapshotId: input.snapshot.id,
    content: input.snapshot.content,
  });
  return emailReceiptOutcome(input.base, receipt.status, input.snapshot.id);
}

async function runReceiptDelivery(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
  stagedGiftId: string | null;
  selection: ReceiptDeliverySelection;
  affectedFields: string[];
  requested: ReceiptDeliverySelection | null;
  snapshotContent: ReceiptSnapshotContentV1;
}): Promise<ReceiptDeliveryOutcome> {
  const base = {
    affectedFields: input.affectedFields,
    requested: input.requested,
    confirmed: input.selection,
  };

  if (input.selection.choice === "defer") {
    return {
      ...base,
      status: "deferred",
      reason: input.selection.deferReason ?? null,
      snapshotId: null,
    };
  }

  if (input.selection.choice === "pdf") {
    if (
      await hasLaterAppliedAdjustment({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
        contributionId: input.contributionId,
        adjustmentId: input.adjustmentId,
      })
    ) {
      return {
        ...base,
        status: "superseded",
        reason: SUPERSEDED_RECEIPT_REASON,
        snapshotId: null,
      };
    }
    const inserted = await insertReceiptSnapshot({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
      kind: "pdf",
      content: input.snapshotContent,
    });
    return {
      ...base,
      status: "pdf_generated",
      reason: null,
      snapshotId: inserted.snapshot?.id ?? null,
    };
  }

  if (!input.stagedGiftId) {
    return {
      ...base,
      status: "blocked",
      reason:
        "This gift has no staged gift workflow record, so an updated receipt email cannot be sent.",
      snapshotId: null,
    };
  }

  if (
    await hasLaterAppliedAdjustment({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
    })
  ) {
    return {
      ...base,
      status: "superseded",
      reason: SUPERSEDED_RECEIPT_REASON,
      snapshotId: null,
    };
  }

  const inserted = await insertReceiptSnapshot({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    adjustmentId: input.adjustmentId,
    kind: "email",
    content: input.snapshotContent,
  });

  if (!inserted.snapshot) {
    throw new Error("Updated receipt email snapshot was not created.");
  }

  if (inserted.existing) {
    return sendExistingEmailReceipt({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      stagedGiftId: input.stagedGiftId,
      snapshot: inserted.snapshot,
      base,
      mayResend: true,
      gate: async () =>
        (await hasLaterAppliedAdjustment({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          contributionId: input.contributionId,
          adjustmentId: input.adjustmentId,
        }))
          ? { status: "superseded", reason: SUPERSEDED_RECEIPT_REASON }
          : null,
    });
  }

  if (
    await hasLaterAppliedAdjustment({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
    })
  ) {
    return {
      ...base,
      status: "superseded",
      reason: SUPERSEDED_RECEIPT_REASON,
      snapshotId: null,
    };
  }

  const receipt = await sendUpdatedReceiptSnapshotEmail({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    stagedGiftId: input.stagedGiftId,
    snapshotId: inserted.snapshot.id,
    content: input.snapshotContent,
  });

  return emailReceiptOutcome(base, receipt.status, inserted.snapshot.id);
}

type StoredCorrection = {
  id: string;
  donationId: string;
  actionType: string;
  effectiveValues: unknown;
};

async function findCorrectionByKey(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  idempotencyKey: string;
}): Promise<StoredCorrection | null> {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_adjustments")
    .select("id, donation_id, adjustment_type, effective_values")
    .eq("tenant_id", input.tenantId)
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  const row = data as Record<string, unknown> | null;
  return row && typeof row.id === "string"
    ? {
        id: row.id,
        donationId: String(row.donation_id ?? ""),
        actionType: String(row.adjustment_type ?? ""),
        effectiveValues: row.effective_values ?? null,
      }
    : null;
}

function refuseKeyOfAnotherGift(): never {
  throw new ApiHttpError(
    409,
    "This request key was already used for another gift. Start the correction again from this gift.",
  );
}

function assertSameCorrection(
  stored: StoredCorrection,
  actionType: ContributionActionType,
  effectiveValues: unknown,
) {
  if (
    stored.actionType !== actionType ||
    stableSerialize(stored.effectiveValues) !== stableSerialize(effectiveValues)
  ) {
    throw new ApiHttpError(
      409,
      "This request key was already used for a different correction of this gift. Reload the gift to see what was applied, then submit the change again.",
    );
  }
}

async function findCorrectionSnapshots(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  adjustmentId: string;
}): Promise<{
  email: ReceiptSnapshotRef | null;
  pdf: ReceiptSnapshotRef | null;
}> {
  const [email, pdf] = await Promise.all(
    (["email", "pdf"] as const).map((kind) =>
      findReceiptSnapshot({ ...input, kind }),
    ),
  );
  return { email: email ?? null, pdf: pdf ?? null };
}

async function replayReceipt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string;
  detail: ContributionDetail;
  stagedGiftId: string | null;
  selection: ReceiptDeliverySelection | null;
  receiptAffected: boolean;
  affectedFields: string[];
  requested: ReceiptDeliverySelection | null;
  snapshotContent: ReceiptSnapshotContentV1;
  check: (selection: ReceiptDeliverySelection) => Promise<string | null>;
}): Promise<ReceiptDeliveryOutcome | null> {
  const base = {
    affectedFields: input.affectedFields,
    requested: input.requested,
    confirmed: input.selection,
  };
  const superseded = isAdjustmentSuperseded(
    input.detail.adjustments,
    input.adjustmentId,
  );
  const supersededStop: ReceiptReplayStop = {
    status: "superseded",
    reason: SUPERSEDED_RECEIPT_REASON,
  };
  const snapshots = await findCorrectionSnapshots({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    adjustmentId: input.adjustmentId,
  });
  if (snapshots.email) {
    const selection = input.selection;
    return sendExistingEmailReceipt({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      stagedGiftId: input.stagedGiftId,
      snapshot: snapshots.email,
      base,
      mayResend: selection?.choice === "email",
      gate: async () => {
        if (superseded) return supersededStop;
        const blocked = selection ? await input.check(selection) : null;
        return blocked ? { status: "blocked", reason: blocked } : null;
      },
    });
  }
  if (snapshots.pdf) {
    return {
      ...base,
      status: "pdf_generated",
      reason: null,
      snapshotId: snapshots.pdf.id,
    };
  }
  if (!input.receiptAffected) return null;
  if (!input.selection) {
    return {
      ...base,
      status: "deferred",
      reason:
        "No updated receipt action was selected; the receipt remains as originally sent.",
      snapshotId: null,
    };
  }
  if (input.selection.choice === "defer") {
    return runReceiptDelivery({ ...input, selection: input.selection });
  }
  if (superseded) {
    return { ...base, ...supersededStop, snapshotId: null };
  }
  const blocked = await input.check(input.selection);
  if (blocked) {
    return { ...base, status: "blocked", reason: blocked, snapshotId: null };
  }
  return runReceiptDelivery({ ...input, selection: input.selection });
}

export async function applyContributionCorrection(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  actionType: ContributionActionType;
  payload: Record<string, unknown>;
  reason: string;
  actorProfileId: string | null;
  sourceSurface: ContributionSourceSurface;
  actorCapabilities?: string[];
  expectedRevision?: string | null;
  idempotencyKey?: string | null;
}) {
  const detailInput = {
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    withHolds: false,
  };
  let keyed = input.idempotencyKey
    ? await findCorrectionByKey({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
      })
    : null;
  if (keyed && keyed.donationId !== input.contributionId) {
    refuseKeyOfAnotherGift();
  }
  const before = await loadContributionOperationDetail(detailInput);

  if (before.isPostedLineBasedGift) {
    throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
  }

  if (
    !keyed &&
    input.expectedRevision &&
    input.expectedRevision !== before.revision
  ) {
    const late = input.idempotencyKey
      ? await findCorrectionByKey({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          idempotencyKey: input.idempotencyKey,
        })
      : null;
    if (!late) {
      throw new ApiHttpError(
        409,
        "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the correction again.",
      );
    }
    if (late.donationId !== input.contributionId) {
      refuseKeyOfAnotherGift();
    }
    keyed = late;
  }

  const effectiveValues = correctionEffectiveValues(
    input.actionType,
    input.payload,
  );
  if (keyed) {
    assertSameCorrection(keyed, input.actionType, effectiveValues);
  }

  await assertCorrectionReferencesExist({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    effectiveValues,
  });

  const affectedFields = computeReceiptAffectedFields(effectiveValues);
  const receiptAffected =
    before.shared.receiptStatus === "sent" && affectedFields.length > 0;
  const deliverySelection = parseReceiptDeliverySelection(
    input.payload.receiptDelivery,
  );
  const requestedDelivery = parseReceiptDeliverySelection(
    input.payload.requestedReceiptDelivery,
  );

  let receiptContext: Awaited<
    ReturnType<typeof loadReceiptDeliveryContext>
  > | null = null;
  if (receiptAffected && !keyed) {
    receiptContext = await loadReceiptDeliveryContext({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      donorId: await receiptRecipientDonorId({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
        stagedGiftId: before.stagedGift?.id ?? null,
      }),
    });

    if (!deliverySelection && receiptContext.policy.requireDeliveryAction) {
      throw new ApiHttpError(
        400,
        `This correction changes receipt fields (${affectedFields.join(", ")}) and your organization requires choosing an updated receipt action (email or PDF) before completing it.`,
      );
    }

    if (deliverySelection) {
      validateReceiptDeliverySelection({
        policy: receiptContext.policy,
        donor: receiptContext.donor,
        actorCapabilities: input.actorCapabilities ?? [],
        selection: deliverySelection,
      });
    }
  }

  const workerPublicNames =
    receiptAffected && deliverySelection && deliverySelection.choice !== "defer"
      ? await loadReceiptWorkerPublicNames({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          before,
          effectiveValues,
        })
      : new Map<string, string | null>();

  const deliveryBlock = async (
    selection: ReceiptDeliverySelection,
    stagedGiftId: string | null,
  ): Promise<string | null> => {
    const context = await loadReceiptDeliveryContext({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      donorId: await receiptRecipientDonorId({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
        stagedGiftId,
      }),
    });
    try {
      validateReceiptDeliverySelection({
        policy: context.policy,
        donor: context.donor,
        actorCapabilities: input.actorCapabilities ?? [],
        selection,
      });
      return null;
    } catch (error) {
      if (error instanceof ApiHttpError) return error.message;
      throw error;
    }
  };

  const replay = async (
    adjustmentId: string,
    current: ContributionDetail = before,
    names: ReadonlyMap<string, string | null> = workerPublicNames,
  ) => {
    let detail = current;
    let detailNames = names;
    if (
      !detail.adjustments.some((adjustment) => adjustment.id === adjustmentId)
    ) {
      detail = await loadContributionOperationDetail(detailInput);
      if (
        receiptAffected &&
        deliverySelection &&
        deliverySelection.choice !== "defer"
      ) {
        detailNames = await loadReceiptWorkerPublicNames({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          before: detail,
          effectiveValues,
        });
      }
    }
    return {
      before: summarizeEffectiveDetail(before),
      after: summarizeEffectiveDetail(detail),
      status: "applied" as const,
      adjustmentId,
      idempotentReplay: true,
      receiptOutcome:
        affectedFields.length > 0
          ? await replayReceipt({
              supabaseAdmin: input.supabaseAdmin,
              tenantId: input.tenantId,
              contributionId: input.contributionId,
              adjustmentId,
              detail,
              stagedGiftId: detail.stagedGift?.id ?? null,
              selection: deliverySelection,
              receiptAffected,
              affectedFields,
              requested: requestedDelivery ?? deliverySelection,
              snapshotContent: buildReceiptSnapshotContent({
                detail,
                workerPublicNames: detailNames,
                affectedFields,
                adjustmentId,
              }),
              check: (selection) =>
                deliveryBlock(selection, detail.stagedGift?.id ?? null),
            })
          : null,
    };
  };

  if (keyed) {
    return replay(keyed.id);
  }

  const insertResult = await input.supabaseAdmin
    .from("contribution_adjustments")
    .insert({
      tenant_id: input.tenantId,
      donation_id: input.contributionId,
      adjustment_type: input.actionType,
      status: "applied",
      effective_values: effectiveValues,
      reason: input.reason,
      actor_profile_id: input.actorProfileId,
      source_surface: input.sourceSurface,
      base_revision: before.revision,
      idempotency_key: input.idempotencyKey ?? null,
    })
    .select("id")
    .single();

  if (insertResult.error) {
    const isDuplicateKey =
      insertResult.error.code === "23505" && Boolean(input.idempotencyKey);
    if (!isDuplicateKey) {
      throw new Error(insertResult.error.message);
    }

    const raced = await findCorrectionByKey({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey!,
    });
    if (!raced) {
      throw new Error(
        "Adjustment already exists but could not be loaded for replay.",
      );
    }
    if (raced.donationId !== input.contributionId) {
      refuseKeyOfAnotherGift();
    }
    assertSameCorrection(raced, input.actionType, effectiveValues);
    const current = await loadContributionOperationDetail(detailInput);
    const currentNames =
      receiptAffected &&
      deliverySelection &&
      deliverySelection.choice !== "defer"
        ? await loadReceiptWorkerPublicNames({
            supabaseAdmin: input.supabaseAdmin,
            tenantId: input.tenantId,
            before: current,
            effectiveValues,
          })
        : workerPublicNames;
    return replay(raced.id, current, currentNames);
  }

  const adjustmentId = String(
    ((insertResult.data ?? {}) as Record<string, unknown>).id ?? "",
  );
  const after = await loadContributionOperationDetail(detailInput);

  let receiptOutcome: ReceiptDeliveryOutcome | null = null;
  if (receiptAffected) {
    if (deliverySelection) {
      receiptOutcome = await runReceiptDelivery({
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
        contributionId: input.contributionId,
        adjustmentId,
        stagedGiftId: before.stagedGift?.id ?? null,
        selection: deliverySelection,
        affectedFields,
        requested: requestedDelivery ?? deliverySelection,
        snapshotContent: buildReceiptSnapshotContent({
          detail: after,
          workerPublicNames,
          affectedFields,
          adjustmentId,
        }),
      });
    } else {
      receiptOutcome = {
        status: "deferred",
        reason:
          "No updated receipt action was selected; the receipt remains as originally sent.",
        snapshotId: null,
        affectedFields,
        requested: requestedDelivery,
        confirmed: null,
      };
    }
  }

  return {
    before: summarizeEffectiveDetail(before),
    after: summarizeEffectiveDetail(after),
    status: "applied" as const,
    adjustmentId,
    idempotentReplay: false,
    receiptOutcome,
  };
}
