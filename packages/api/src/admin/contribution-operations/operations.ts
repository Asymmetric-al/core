import {
  POSTED_GIFT_MUTATION_UNAVAILABLE_REASON,
  UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON,
} from "./action-availability";
import { isCorrectionAction, stableSerialize } from "./action-runtime";
import {
  FIRST_RECEIPT_NOT_GONE_REASON,
  correctionReplacesReceipt,
  firstReceiptNotGone,
  isCompletedContributionPaymentStatus,
  giftTakesCorrectedReceipt,
} from "./catalog";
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
import { loadLineBasedRefundApprovalBlock } from "./store";
import {
  loadFundPublicNames,
  loadWorkerPublicNames,
} from "./worker-public-names";
import { mailClient, repairMailGift } from "../../email/gateway";
import { readGiftReceiptAttempt } from "../../giving/receipt-attempt";
import {
  receiptRecipientDonorId,
  receiptTimestampKey,
  type LinkedReceiptAuthorization,
  reviewReceiptResend,
  sendUpdatedReceiptSnapshotEmail,
} from "../../giving/receipts";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";
import {
  isCountedIntake,
  loadGiftHolds,
  loadLineBasedGiftLines,
} from "../../shared/line-based-gifts";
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
  ReceiptPublicNames,
  ReceiptSnapshotContentV1,
  TenantReceiptDeliveryPolicyRow,
} from "./receipt-delivery";
import type {
  ContributionActionType,
  ContributionSourceSurface,
  CorrectionRequestApprovalContext,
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
    providerAccountRef: asString(row.provider_account_ref),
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

export async function findPostedGiftId(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
}): Promise<string | null> {
  const { data, error } = await input.supabaseAdmin
    .from("posted_gifts")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .maybeSingle();

  assertNoError(error, "Failed to verify posted gift status.");
  if (data === null || (Array.isArray(data) && data.length === 0)) return null;
  const id = isRecord(data) ? asString(data.id) : null;
  if (!id)
    throw new ApiHttpError(500, "Could not confirm the posted gift identity.");
  return id;
}

export async function assertNotPostedLineBasedGift(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  actionType?: ContributionActionType;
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

  if (await findPostedGiftId(input)) {
    throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
  }

  if (
    input.actionType &&
    isCorrectionAction(input.actionType) &&
    input.actionType !== "stripe_replay"
  ) {
    throw new ApiHttpError(
      409,
      UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON,
    );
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
        .select("id, line_number, amount, fund_id, missionary_id, memo")
        .eq("tenant_id", input.tenantId)
        .eq("staged_gift_id", input.stagedGiftId)
        .order("created_at", { ascending: true })
    : { data: [], error: null };

  assertNoError(allocationsResult.error, "Failed to load designation lines.");

  const allocations = ((allocationsResult.data ?? []) as JsonRecord[]).map(
    (row) => ({
      id: asString(row.id) ?? "",
      line_number: typeof row.line_number === "number" ? row.line_number : null,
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
            "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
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
    fund_kind: asString(row.fund_kind),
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
      "id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, donation_type, payment_method, is_recurring, recurring_interval, notes, stripe_payment_intent_id, gift_date, campaign_id, pledge_id, processed_at, completed_at, failed_at, error_code, error_message, stripe_charge_id, stripe_refund_ids, refunded_at, refund_amount, source, created_at, updated_at, intake_format, provider_account_ref, livemode",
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
      .select(
        "id, operation, source_surface, reason, downstream_effects, created_at",
      )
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

  const isLineBasedGift = donation.intakeFormat === "line_based";
  const isPostedLineBasedGift =
    isLineBasedGift &&
    (stagedGift?.status === "posted" || Boolean(await findPostedGiftId(input)));
  const postedLines = isPostedLineBasedGift
    ? ((
        await loadLineBasedGiftLines(input.supabaseAdmin, input.tenantId, [
          input.contributionId,
        ])
      ).get(input.contributionId) ?? [])
    : undefined;
  const effectivePreview = deriveEffectiveContribution({
    original: {
      amountCents: donation.amount,
      fundId: donation.fundId,
      missionaryId: donation.missionaryId,
      paymentStatus: donation.status ?? "pending",
    },
    adjustments,
    postedLines,
  });
  const effectiveReferences = collectEffectiveReferenceIds({
    effective: effectivePreview.effective,
    effectiveDesignationLines: effectivePreview.effectiveDesignationLines,
  });

  const lineBasedRefundApprovalBlock =
    isLineBasedGift && !isPostedLineBasedGift
      ? await loadLineBasedRefundApprovalBlock({
          recentAuditEvents: auditResult.data ?? [],
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          donationId: input.contributionId,
        })
      : null;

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
    postedLines,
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
    isLineBasedGift,
    isPostedLineBasedGift,
    lineBasedRefundApprovalBlock,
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

async function findUnavailableNewFundIds(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  ids: string[];
}): Promise<string[]> {
  const ids = input.ids.filter(isUuid);
  if (ids.length === 0) return [];
  const { data, error } = await input.supabaseAdmin
    .from("funds")
    .select("id, is_active, public_visibility")
    .eq("tenant_id", input.tenantId)
    .in("id", ids);
  if (error) {
    throw new Error(error.message);
  }
  return (
    (data ?? []) as Array<{
      id: string;
      is_active: boolean | null;
      public_visibility: string | null;
    }>
  )
    .filter(
      (fund) => fund.is_active === false || fund.public_visibility === "hidden",
    )
    .map((fund) => fund.id);
}

async function assertCorrectionReferencesExist(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  effectiveValues: ContributionAdjustmentEffectiveValues;
  keptFundIds: ReadonlySet<string>;
  fundWhenNoLines: string | null;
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

  const unavailable = await findUnavailableNewFundIds({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    ids: uniqueReferenceIds([...fundIds, input.fundWhenNoLines]).filter(
      (id) => !input.keptFundIds.has(id),
    ),
  });
  if (unavailable.length > 0) {
    throw new ApiHttpError(
      400,
      `A closed or hidden fund can't be chosen as a new destination: ${unavailable.join(", ")}. Keep the gift's own fund or choose an open one.`,
    );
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
}): Promise<ReceiptPublicNames> {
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
          .select("id, name, system_purpose, missionary_id")
          .eq("tenant_id", input.tenantId)
          .in("id", fundIds)
      : { data: [], error: null };
  assertNoError(
    fundsResult.error,
    "Failed to load the funds an updated receipt can name.",
  );
  const funds = ((fundsResult.data ?? []) as JsonRecord[]).flatMap((row) => {
    const id = asString(row.id);
    return id
      ? [
          {
            id,
            name: asString(row.name),
            systemPurpose: asString(row.system_purpose),
            missionaryId: asString(row.missionary_id),
          },
        ]
      : [];
  });

  const workers = await loadWorkerPublicNames(
    input.supabaseAdmin,
    input.tenantId,
    [
      input.before.effective.missionaryId,
      ...input.before.designations.lines.map((line) => line.missionaryId),
      input.effectiveValues.missionaryId,
      ...corrected.map((line) => line.missionaryId),
      ...funds.map((fund) => fund.missionaryId),
    ],
  );
  return {
    workers,
    funds: await loadFundPublicNames(
      input.supabaseAdmin,
      input.tenantId,
      funds,
      workers,
    ),
  };
}

const NO_PUBLIC_NAMES: ReceiptPublicNames = {
  workers: new Map(),
  funds: new Map(),
};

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
          .select("email, do_not_email, do_not_contact")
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
    do_not_contact?: boolean | null;
  } | null;

  return {
    policy: resolveTenantReceiptDeliveryPolicy(
      (policyResult.data as TenantReceiptDeliveryPolicyRow | null) ?? null,
    ),
    donor: {
      email: donorRow?.email ?? null,
      doNotEmail: donorRow?.do_not_email === true,
      doNotContact: donorRow?.do_not_contact === true,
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

const RECEIPT_NOT_DELIVERED =
  "The updated receipt email was not delivered: it bounced, was reported as spam, or the mail provider is blocking this address. Check the donor's email address.";

const RECEIPT_STATE_UNRECOGNIZED =
  "This receipt's delivery is recorded in a state this screen does not know, so this action sent nothing. Check the email send log for this correction before you try again.";

const NO_STAGED_GIFT_RECEIPT_REASON =
  "This gift has no staged gift workflow record, so an updated receipt email cannot be sent.";

const SUPERSEDED_RECEIPT_REASON =
  "A newer correction has replaced this one; its receipt was sent, so this correction's receipt was not sent.";

function emailReceiptOutcome(
  base: Pick<
    ReceiptDeliveryOutcome,
    "affectedFields" | "requested" | "confirmed"
  >,
  status: string,
  snapshotId: string,
): ReceiptDeliveryOutcome {
  if (status === "superseded") {
    return {
      ...base,
      status: "superseded",
      reason: SUPERSEDED_RECEIPT_REASON,
      snapshotId: null,
    };
  }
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
  if (status === "in_progress") {
    return {
      ...base,
      status: "pending",
      reason:
        "The updated receipt email for this correction is being sent; reload to see whether it went out.",
      snapshotId,
    };
  }
  if (status === "unknown") {
    return {
      ...base,
      status: "unrecognized",
      reason: RECEIPT_STATE_UNRECOGNIZED,
      snapshotId,
    };
  }
  if (status === "not_sent") {
    return {
      ...base,
      status: "failed",
      reason:
        "The updated receipt email for this correction was not sent. Retry with email to send it.",
      snapshotId,
    };
  }
  if (status === "withheld") {
    return {
      ...base,
      status: "not_required",
      reason:
        "The gift was refunded before its first receipt went out, so no receipt is sent for it.",
      snapshotId,
    };
  }
  return { ...base, status: "emailed", reason: null, snapshotId };
}

type ReceiptClaimOutcome =
  | "proceed"
  | "superseded"
  | "existing_pdf"
  | "existing_terminal"
  | "existing_in_flight"
  | "existing_unrecognized"
  | "existing_not_sent";

type ReceiptClaimResult = {
  outcome: ReceiptClaimOutcome;
  snapshot: ReceiptSnapshotRef | null;
  lastSendStatus: string | null;
  isSuperseded: boolean;
};

async function claimCorrectionReceiptSnapshot(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
  kind: "email" | "pdf";
  content: ReceiptSnapshotContentV1;
  allowResend: boolean;
}): Promise<ReceiptClaimResult> {
  const { data, error } = await (
    input.supabaseAdmin as unknown as {
      rpc: (
        fn: "claim_correction_receipt_snapshot",
        args: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
    }
  ).rpc("claim_correction_receipt_snapshot", {
    p_tenant_id: input.tenantId,
    p_donation_id: input.contributionId,
    p_adjustment_id: input.adjustmentId,
    p_kind: input.kind,
    p_content: input.content,
    p_allow_resend: input.allowResend,
    p_in_flight_ms: RECEIPT_SEND_IN_FLIGHT_MS,
  });
  if (error) {
    throw new Error(error.message);
  }
  const row = (Array.isArray(data) ? data[0] : data) as
    Record<string, unknown> | null | undefined;
  if (!row || typeof row.outcome !== "string") {
    throw new Error("Updated receipt snapshot claim returned no outcome.");
  }
  const snapshotId =
    typeof row.snapshot_id === "string" ? row.snapshot_id : null;
  return {
    outcome: row.outcome as ReceiptClaimOutcome,
    snapshot: snapshotId
      ? {
          id: snapshotId,
          createdAt:
            typeof row.snapshot_created_at === "string"
              ? row.snapshot_created_at
              : null,
          content: parseReceiptSnapshotContent(row.snapshot_content),
        }
      : null,
    lastSendStatus:
      typeof row.last_send_status === "string" ? row.last_send_status : null,
    isSuperseded: row.is_superseded === true,
  };
}

async function checkCorrectionReceiptClaimCurrent(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
  snapshotId: string;
}): Promise<boolean> {
  const { data, error } = await (
    input.supabaseAdmin as unknown as {
      rpc: (
        fn: "check_correction_receipt_claim_current",
        args: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
    }
  ).rpc("check_correction_receipt_claim_current", {
    p_tenant_id: input.tenantId,
    p_donation_id: input.contributionId,
    p_adjustment_id: input.adjustmentId,
    p_snapshot_id: input.snapshotId,
  });
  if (error) {
    throw new Error(error.message);
  }
  return data === true;
}

async function deliverClaimedEmailReceipt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  adjustmentId: string | null;
  stagedGiftId: string | null;
  base: Pick<
    ReceiptDeliveryOutcome,
    "affectedFields" | "requested" | "confirmed"
  >;
  claim: ReceiptClaimResult;
  mayResend: boolean;
  blockedReason: string | null;
}): Promise<ReceiptDeliveryOutcome> {
  const { claim, base } = input;
  if (
    claim.outcome === "existing_not_sent" &&
    claim.lastSendStatus === "withheld" &&
    claim.snapshot
  ) {
    return emailReceiptOutcome(base, "withheld", claim.snapshot.id);
  }
  if (claim.outcome === "superseded") {
    return {
      ...base,
      status: "superseded",
      reason: SUPERSEDED_RECEIPT_REASON,
      snapshotId: null,
    };
  }
  if (claim.outcome === "existing_terminal" && claim.snapshot) {
    const status =
      claim.lastSendStatus === "complained"
        ? "bounced"
        : (claim.lastSendStatus ?? "sent");
    if (input.stagedGiftId && (status === "sent" || status === "bounced")) {
      await repairMailGift(mailClient(input.supabaseAdmin), {
        tenantId: input.tenantId,
        purpose: "updated_receipt",
        stagedGiftId: input.stagedGiftId,
        sourceId: claim.snapshot.id,
      });
    }
    return emailReceiptOutcome(base, status, claim.snapshot.id);
  }
  if (
    claim.outcome === "existing_unrecognized" &&
    claim.snapshot &&
    claim.lastSendStatus !== "submitting"
  ) {
    return {
      ...base,
      status: "unrecognized",
      reason: RECEIPT_STATE_UNRECOGNIZED,
      snapshotId: claim.snapshot.id,
    };
  }
  const retryOfSubmitting =
    input.mayResend &&
    !input.blockedReason &&
    claim.outcome === "existing_unrecognized" &&
    claim.lastSendStatus === "submitting";
  if (
    !retryOfSubmitting &&
    (claim.outcome === "existing_in_flight" ||
      claim.outcome === "existing_unrecognized") &&
    claim.snapshot
  ) {
    return {
      ...base,
      status: "pending",
      reason:
        "The updated receipt email for this correction is being sent; reload to see whether it went out.",
      snapshotId: claim.snapshot.id,
    };
  }
  if (claim.outcome === "existing_not_sent" && claim.snapshot) {
    if (input.mayResend) {
      if (claim.isSuperseded) {
        return {
          ...base,
          status: "superseded",
          reason: SUPERSEDED_RECEIPT_REASON,
          snapshotId: null,
        };
      }
      if (input.blockedReason) {
        return {
          ...base,
          status: "blocked",
          reason: input.blockedReason,
          snapshotId: null,
        };
      }
      if (!input.stagedGiftId) {
        return {
          ...base,
          status: "blocked",
          reason: NO_STAGED_GIFT_RECEIPT_REASON,
          snapshotId: null,
        };
      }
    }
    return claim.lastSendStatus === "failed"
      ? emailReceiptOutcome(base, "failed", claim.snapshot.id)
      : {
          ...base,
          status: "failed",
          reason:
            "The updated receipt email for this correction was not sent. Retry with email to send it.",
          snapshotId: claim.snapshot.id,
        };
  }
  if (!claim.snapshot) {
    throw new Error("Updated receipt email snapshot was not created.");
  }
  if (!input.stagedGiftId) {
    return {
      ...base,
      status: "blocked",
      reason: NO_STAGED_GIFT_RECEIPT_REASON,
      snapshotId: null,
    };
  }
  if (!claim.snapshot.content) {
    throw new Error(
      "The stored receipt snapshot of this correction cannot be read, so it was not sent again.",
    );
  }
  const snapshotId = claim.snapshot.id;
  try {
    const receipt = await sendUpdatedReceiptSnapshotEmail({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      stagedGiftId: input.stagedGiftId,
      snapshotId,
      content: claim.snapshot.content,
      beforeSend: () =>
        checkCorrectionReceiptClaimCurrent({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          contributionId: input.contributionId,
          adjustmentId: input.adjustmentId,
          snapshotId,
        }),
    });
    return emailReceiptOutcome(base, receipt.status, snapshotId);
  } catch (error) {
    if (!(error instanceof ApiHttpError)) throw error;
    if (
      error.code !== "receipt_sender_missing" &&
      error.code !== "corrected_receipt_file_unavailable"
    )
      throw error;
    return {
      ...base,
      status: "blocked",
      reason:
        error.code === "receipt_sender_missing"
          ? "The correction was applied. Connect a verified sender before emailing the updated receipt."
          : error.message,
      snapshotId,
    };
  }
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
  currentOnly?: boolean;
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
    const claim = await claimCorrectionReceiptSnapshot({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
      kind: "pdf",
      content: input.snapshotContent,
      allowResend: false,
    });
    if (
      claim.outcome === "superseded" ||
      (input.currentOnly && claim.isSuperseded)
    ) {
      return {
        ...base,
        status: "superseded",
        reason: SUPERSEDED_RECEIPT_REASON,
        snapshotId: null,
      };
    }
    return {
      ...base,
      status: "pdf_generated",
      reason: null,
      snapshotId: claim.snapshot?.id ?? null,
    };
  }

  if (!input.stagedGiftId) {
    return {
      ...base,
      status: "blocked",
      reason: NO_STAGED_GIFT_RECEIPT_REASON,
      snapshotId: null,
    };
  }

  const claim = await claimCorrectionReceiptSnapshot({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    adjustmentId: input.adjustmentId,
    kind: "email",
    content: input.snapshotContent,
    allowResend: true,
  });

  return deliverClaimedEmailReceipt({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    adjustmentId: input.adjustmentId,
    stagedGiftId: input.stagedGiftId,
    base,
    claim,
    mayResend: true,
    blockedReason: null,
  });
}

export function currentLegacyReceiptAdjustment(detail: ContributionDetail) {
  if (
    detail.isLineBasedGift ||
    !detail.stagedGift ||
    !detail.adjustments.some(
      (row) =>
        row.status === "applied" &&
        computeReceiptAffectedFields(row.effectiveValues).length > 0,
    )
  )
    return null;
  const applied = detail.adjustments.filter((row) => row.status === "applied");
  return (
    applied.sort(
      (a, b) =>
        receiptTimestampKey(b.createdAt).localeCompare(
          receiptTimestampKey(a.createdAt),
        ) || b.id.localeCompare(a.id),
    )[0] ?? null
  );
}

export function currentLegacyReceiptEligible(detail: ContributionDetail) {
  return (
    detail.shared.receiptStatus === "sent" ||
    (isCompletedContributionPaymentStatus(detail.effective.paymentStatus) &&
      detail.stagedGift?.status !== "refunded" &&
      detail.original.paymentStatus !== "refunded" &&
      !(
        detail.shared.refundedAmountCents > 0 &&
        detail.shared.refundedAmountCents >= detail.original.amountCents
      ))
  );
}

export async function deliverCurrentLegacyReceipt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  stagedGiftId: string;
  adjustmentId: string;
  choice: "email" | "pdf";
  resendOf?: string;
  authorization?: LinkedReceiptAuthorization;
  actorCapabilities: readonly string[];
}): Promise<ReceiptDeliveryOutcome> {
  const detail = await loadContributionOperationDetail({
    ...input,
    withHolds: false,
  });
  const current = currentLegacyReceiptAdjustment(detail);
  if (
    !current ||
    current.id !== input.adjustmentId ||
    detail.stagedGift?.id !== input.stagedGiftId
  ) {
    throw new ApiHttpError(
      409,
      "The gift changed. Reload its current receipt before continuing.",
    );
  }
  if (!currentLegacyReceiptEligible(detail)) {
    throw new ApiHttpError(
      409,
      "The current receipt is unavailable until the gift is completed and eligible.",
    );
  }
  const { policy } = await loadReceiptDeliveryContext({
    ...input,
    donorId: null,
  });
  const capability =
    input.choice === "pdf" ? policy.pdfCapability : policy.emailCapability;
  if (!input.actorCapabilities.includes(capability))
    throw new ApiHttpError(403, `Forbidden: requires ${capability}`);
  const selection = { choice: input.choice };
  const affectedFields = [
    ...new Set(
      detail.adjustments
        .filter((a) => a.status === "applied")
        .flatMap((a) => computeReceiptAffectedFields(a.effectiveValues)),
    ),
  ];
  const names = await loadReceiptWorkerPublicNames({
    ...input,
    before: detail,
    effectiveValues: {},
  });
  const snapshotContent = buildReceiptSnapshotContent({
    detail,
    publicNames: names,
    affectedFields,
    adjustmentId: current.id,
  });
  const delivery = {
    ...input,
    selection,
    requested: selection,
    affectedFields,
    snapshotContent,
    currentOnly: true,
  };
  if (input.choice === "pdf") return runReceiptDelivery(delivery);
  const latest = await readGiftReceiptAttempt(
    input.supabaseAdmin,
    input.tenantId,
    input.stagedGiftId,
  );
  const currentSnapshot = await findReceiptSnapshot({
    ...input,
    kind: "email",
  });
  const reviewed = input.resendOf
    ? await reviewReceiptResend({
        ...input,
        latest,
        expectedSource: {
          purpose: "updated_receipt",
          id: currentSnapshot?.content ? currentSnapshot.id : null,
        },
        resendOf: input.resendOf,
        donorId: await receiptRecipientDonorId(input),
      })
    : null;
  if (latest && !reviewed)
    throw new ApiHttpError(
      409,
      "Review the current delivery and its provider outcome before sending another receipt.",
    );
  if (
    reviewed?.reconciled &&
    (reviewed.parent.purpose !== "updated_receipt" ||
      reviewed.parent.source_id !== currentSnapshot?.id)
  )
    throw new ApiHttpError(
      409,
      "The reviewed delivery does not belong to the current correction.",
    );
  if (reviewed?.replay && currentSnapshot)
    return emailReceiptOutcome(
      { affectedFields, requested: selection, confirmed: selection },
      reviewed.replay,
      currentSnapshot.id,
    );
  if (reviewed?.inProgress && currentSnapshot)
    return emailReceiptOutcome(
      { affectedFields, requested: selection, confirmed: selection },
      "in_progress",
      currentSnapshot.id,
    );
  const reviewedCurrent =
    latest?.purpose === "updated_receipt" &&
    latest.source_id === currentSnapshot?.id;
  if (currentSnapshot && (!reviewedCurrent || input.resendOf)) {
    if (!currentSnapshot.content)
      throw new ApiHttpError(
        409,
        "The stored correction receipt is unavailable.",
      );
    const sent = await sendUpdatedReceiptSnapshotEmail({
      ...input,
      snapshotId: currentSnapshot.id,
      content: currentSnapshot.content,
      resumeReservation: !reviewedCurrent,
      resendOf: reviewedCurrent ? input.resendOf : undefined,
      reconciled: reviewed?.reconciled,
      requestKey: input.authorization?.requestKey,
      existingSubmissionKey:
        reviewedCurrent && latest && latest.resend_of === input.resendOf
          ? latest.idempotency_key
          : undefined,
      beforeSend: () =>
        checkCorrectionReceiptClaimCurrent({
          ...input,
          snapshotId: currentSnapshot.id,
        }),
    });
    return emailReceiptOutcome(
      { affectedFields, requested: selection, confirmed: selection },
      sent.status,
      currentSnapshot.id,
    );
  }
  return runReceiptDelivery(delivery);
}
type ReceiptDecision = "not_due" | "replace_first" | "follow_up";
function storedReceiptDecision(value: unknown): ReceiptDecision | null {
  return value === "not_due" ||
    value === "replace_first" ||
    value === "follow_up"
    ? value
    : null;
}

type StoredCorrection = {
  receiptDecision: ReceiptDecision | null;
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
    .select(
      "id, donation_id, adjustment_type, effective_values, receipt_decision",
    )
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
        receiptDecision: storedReceiptDecision(row.receipt_decision),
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
  stagedGiftId: string | null;
  selection: ReceiptDeliverySelection | null;
  decision: ReceiptDecision | null;
  affectedFields: string[];
  requested: ReceiptDeliverySelection | null;
  snapshotContent: ReceiptSnapshotContentV1;
  check: (selection: ReceiptDeliverySelection) => Promise<string | null>;
  validateDefer: (selection: ReceiptDeliverySelection) => Promise<void>;
  missingChoice: () => Promise<string | null>;
}): Promise<ReceiptDeliveryOutcome | null> {
  const base = {
    affectedFields: input.affectedFields,
    requested: input.requested,
    confirmed: input.selection,
  };
  const snapshots = await findCorrectionSnapshots({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    adjustmentId: input.adjustmentId,
  });
  if (snapshots.email) {
    const selection = input.selection;
    const mayResend = selection?.choice === "email";
    const blockedReason =
      mayResend && selection ? await input.check(selection) : null;
    const claim = await claimCorrectionReceiptSnapshot({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
      kind: "email",
      content: input.snapshotContent,
      allowResend: Boolean(mayResend && !blockedReason && input.stagedGiftId),
    });
    return deliverClaimedEmailReceipt({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      contributionId: input.contributionId,
      adjustmentId: input.adjustmentId,
      stagedGiftId: input.stagedGiftId,
      base,
      claim,
      mayResend,
      blockedReason,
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
  if (input.decision === null) {
    return {
      ...base,
      status: "unrecognized",
      reason:
        "The original receipt decision cannot be established. Review the delivery history.",
      snapshotId: null,
    };
  }
  if (input.decision === "not_due") return null;
  if (!input.selection) {
    const refusal = await input.missingChoice();
    if (refusal) throw new ApiHttpError(400, refusal);
    return {
      ...base,
      status: "deferred",
      reason:
        "No updated receipt action was selected; the receipt remains as originally sent.",
      snapshotId: null,
    };
  }
  if (input.selection.choice === "defer") {
    await input.validateDefer(input.selection);
    return runReceiptDelivery({ ...input, selection: input.selection });
  }
  const blocked = await input.check(input.selection);
  if (blocked) {
    return { ...base, status: "blocked", reason: blocked, snapshotId: null };
  }
  return runReceiptDelivery({ ...input, selection: input.selection });
}

function missingChoiceRefusal(input: {
  affectedFields: string[];
  receiptNotGone: boolean;
  policyRequires: boolean;
}): string | null {
  const fields = input.affectedFields.join(", ");
  if (input.receiptNotGone) {
    return `This correction changes receipt fields (${fields}). ${FIRST_RECEIPT_NOT_GONE_REASON}`;
  }
  if (input.policyRequires) {
    return `This correction changes receipt fields (${fields}) and your organization requires choosing an updated receipt action (email or PDF) before completing it.`;
  }
  return null;
}

type ApplyAdjustmentLockedRow = {
  adjustment_id: string;
  reused: boolean;
  existing_donation_id: string;
  existing_adjustment_type: string;
  existing_effective_values: unknown;
  decision_recorded: boolean;
  stored_receipt_decision: ReceiptDecision | null;
};

type LockedAdjustmentRpcClient = {
  rpc(
    fn: "apply_contribution_adjustment_locked",
    args: {
      p_tenant_id: string;
      p_donation_id: string;
      p_adjustment_type: string;
      p_effective_values: unknown;
      p_reason: string;
      p_actor_profile_id: string | null;
      p_source_surface: string;
      p_base_revision: string;
      p_idempotency_key: string | null;
      p_correction_request_id: string | null;
      p_decider_profile_id: string | null;
      p_decision_reason: string | null;
      p_confirmed_receipt_delivery: ReceiptDeliverySelection | null;
      p_expected_receipt_decision: ReceiptDecision | null;
    },
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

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
  correctionRequestApproval?: CorrectionRequestApprovalContext | null;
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
  if (before.isLineBasedGift) {
    throw new ApiHttpError(
      409,
      UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON,
    );
  }

  const revisionChanged = Boolean(
    input.expectedRevision && input.expectedRevision !== before.revision,
  );
  if (
    !keyed &&
    input.idempotencyKey &&
    (revisionChanged || before.adjustments.length > 0)
  ) {
    keyed = await findCorrectionByKey({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
    });
    if (keyed && keyed.donationId !== input.contributionId)
      refuseKeyOfAnotherGift();
  }
  if (!keyed && revisionChanged) {
    throw new ApiHttpError(
      409,
      "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the correction again.",
    );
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
    keptFundIds: new Set(
      uniqueReferenceIds(
        before.designations.lines.length > 0
          ? before.designations.lines.map((line) => line.fundId)
          : [before.effective.fundId],
      ),
    ),
    fundWhenNoLines:
      effectiveValues.designationLines?.length === 0
        ? before.effective.fundId
        : null,
  });

  const affectedFields = computeReceiptAffectedFields(effectiveValues);
  const dueBeforeAndAfter =
    correctionReplacesReceipt(before.shared.receiptStatus) &&
    giftTakesCorrectedReceipt(before) &&
    giftTakesCorrectedReceipt(before, effectiveValues) &&
    affectedFields.length > 0;
  const decision = keyed
    ? keyed.receiptDecision
    : !dueBeforeAndAfter
      ? "not_due"
      : firstReceiptNotGone(before.shared.receiptStatus)
        ? "replace_first"
        : "follow_up";
  const receiptAffected =
    decision === "replace_first" || decision === "follow_up";
  const receiptNotGone = decision === "replace_first";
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

    const refusal = deliverySelection
      ? null
      : missingChoiceRefusal({
          affectedFields,
          receiptNotGone,
          policyRequires: receiptContext.policy.requireDeliveryAction,
        });
    if (refusal) throw new ApiHttpError(400, refusal);

    if (deliverySelection) {
      validateReceiptDeliverySelection({
        policy: receiptContext.policy,
        donor: receiptContext.donor,
        actorCapabilities: input.actorCapabilities ?? [],
        selection: deliverySelection,
        firstReceiptNotGone: receiptNotGone,
      });
    }
  }

  const publicNames =
    receiptAffected && deliverySelection && deliverySelection.choice !== "defer"
      ? await loadReceiptWorkerPublicNames({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: input.tenantId,
          before,
          effectiveValues,
        })
      : NO_PUBLIC_NAMES;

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
    names: ReceiptPublicNames = publicNames,
    savedDecision: ReceiptDecision | null = decision,
  ) => {
    let detail = current;
    let detailNames = names;
    if (
      !detail.adjustments.some((adjustment) => adjustment.id === adjustmentId)
    ) {
      detail = await loadContributionOperationDetail(detailInput);
      if (
        (savedDecision === "replace_first" || savedDecision === "follow_up") &&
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
              stagedGiftId: detail.stagedGift?.id ?? null,
              selection: deliverySelection,
              decision: savedDecision,
              affectedFields,
              requested: requestedDelivery ?? deliverySelection,
              snapshotContent: buildReceiptSnapshotContent({
                detail,
                publicNames: detailNames,
                affectedFields,
                adjustmentId,
              }),
              check: (selection) =>
                deliveryBlock(selection, detail.stagedGift?.id ?? null),
              validateDefer: async (selection) => {
                const context = await loadReceiptDeliveryContext({
                  supabaseAdmin: input.supabaseAdmin,
                  tenantId: input.tenantId,
                  donorId: await receiptRecipientDonorId({
                    supabaseAdmin: input.supabaseAdmin,
                    tenantId: input.tenantId,
                    stagedGiftId: detail.stagedGift?.id ?? null,
                  }),
                });
                validateReceiptDeliverySelection({
                  policy: context.policy,
                  donor: context.donor,
                  actorCapabilities: input.actorCapabilities ?? [],
                  selection,
                  firstReceiptNotGone: savedDecision === "replace_first",
                });
              },
              missingChoice: async () =>
                missingChoiceRefusal({
                  affectedFields,
                  receiptNotGone: savedDecision === "replace_first",
                  policyRequires: (
                    await loadReceiptDeliveryContext({
                      supabaseAdmin: input.supabaseAdmin,
                      tenantId: input.tenantId,
                      donorId: await receiptRecipientDonorId({
                        supabaseAdmin: input.supabaseAdmin,
                        tenantId: input.tenantId,
                        stagedGiftId: detail.stagedGift?.id ?? null,
                      }),
                    })
                  ).policy.requireDeliveryAction,
                }),
            })
          : null,
    };
  };

  if (keyed && !input.correctionRequestApproval) {
    return replay(keyed.id);
  }

  const rpcResult = await (
    input.supabaseAdmin as unknown as LockedAdjustmentRpcClient
  ).rpc("apply_contribution_adjustment_locked", {
    p_tenant_id: input.tenantId,
    p_donation_id: input.contributionId,
    p_adjustment_type: input.actionType,
    p_effective_values: effectiveValues,
    p_reason: input.reason,
    p_actor_profile_id: input.actorProfileId,
    p_source_surface: input.sourceSurface,
    p_base_revision: before.revision,
    p_idempotency_key: input.idempotencyKey ?? null,
    p_correction_request_id: input.correctionRequestApproval?.requestId ?? null,
    p_decider_profile_id:
      input.correctionRequestApproval?.deciderProfileId ?? null,
    p_decision_reason: input.correctionRequestApproval?.decisionReason ?? null,
    p_confirmed_receipt_delivery: deliverySelection,
    p_expected_receipt_decision: decision,
  });

  if (rpcResult.error) {
    const raw = (rpcResult.error.message ?? "").trim();
    if (raw === "receipt_decision_changed") {
      throw new ApiHttpError(
        409,
        "The receipt changed while applying this correction. Reload the gift and review its receipt choice.",
      );
    }
    if (raw === "posted_gift_mutation_refused") {
      throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
    }
    if (raw === "line_based_unposted_correction_refused") {
      throw new ApiHttpError(
        409,
        UNPOSTED_LINE_BASED_CORRECTION_UNAVAILABLE_REASON,
      );
    }
    if (raw === "correction_request_already_decided") {
      throw new ApiHttpError(
        409,
        "This correction request was decided concurrently. Reload to see the outcome.",
      );
    }
    if (raw === "correction_request_mismatch") {
      throw new ApiHttpError(
        409,
        "Approved correction request does not match this contribution action.",
      );
    }
    if (raw === "correction_request_not_found") {
      throw new ApiHttpError(404, "Correction request not found.");
    }
    if (raw === "contribution_not_found") {
      throw new ApiHttpError(404, "Contribution not found.");
    }
    throw new Error(
      rpcResult.error.message ?? "Failed to apply contribution adjustment.",
    );
  }

  const lockedRow = (
    Array.isArray(rpcResult.data) ? rpcResult.data[0] : rpcResult.data
  ) as ApplyAdjustmentLockedRow | null | undefined;
  if (
    !lockedRow ||
    !isRecord(lockedRow) ||
    typeof lockedRow.adjustment_id !== "string"
  ) {
    throw new Error("Failed to apply contribution adjustment.");
  }

  const decisionRecorded = lockedRow.decision_recorded === true;

  if (lockedRow.reused) {
    const raced: StoredCorrection = {
      id: lockedRow.adjustment_id,
      donationId: String(lockedRow.existing_donation_id ?? ""),
      actionType: String(lockedRow.existing_adjustment_type ?? ""),
      effectiveValues: lockedRow.existing_effective_values ?? null,
      receiptDecision: storedReceiptDecision(lockedRow.stored_receipt_decision),
    };
    if (raced.donationId !== input.contributionId) {
      refuseKeyOfAnotherGift();
    }
    assertSameCorrection(raced, input.actionType, effectiveValues);
    const current = await loadContributionOperationDetail(detailInput);
    const currentNames =
      (raced.receiptDecision === "replace_first" ||
        raced.receiptDecision === "follow_up") &&
      deliverySelection &&
      deliverySelection.choice !== "defer"
        ? await loadReceiptWorkerPublicNames({
            supabaseAdmin: input.supabaseAdmin,
            tenantId: input.tenantId,
            before: current,
            effectiveValues,
          })
        : publicNames;
    const replayed = await replay(
      raced.id,
      current,
      currentNames,
      raced.receiptDecision,
    );
    return {
      ...replayed,
      ...(decisionRecorded ? { decisionRecorded: true } : {}),
    };
  }

  const adjustmentId = lockedRow.adjustment_id;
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
          publicNames,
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
    ...(decisionRecorded ? { decisionRecorded: true } : {}),
    receiptOutcome,
  };
}
