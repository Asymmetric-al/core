import { resolveCorrectionApprovalPolicy } from "./approval-policy";
import type {
  CorrectionApprovalPolicy,
  CorrectionApprovalPolicyRow,
} from "./approval-policy";
import { isCompletedContributionPaymentStatus } from "./catalog";
import { mergeCrmPostLinksByAuthority } from "./crm-post-state";
import { buildContributionDetail } from "./detail-read-model";
import {
  parseReceiptDeliverySelection,
  resolveTenantReceiptDeliveryPolicy,
} from "./receipt-delivery";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";
import {
  isCountedIntake,
  loadGiftHolds,
  loadLineBasedGiftLines,
} from "../../shared/line-based-gifts";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";
import { missionariesWithLoginProfiles } from "../../shared/queries";
import { tenantMemberProfileIds } from "../../shared/tenant-members";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../contribution-shared/effective-values";
import { loadStaffPostedContributionRows } from "../contribution-shared/posted-rows";
import type { PostedContributionRowsSourceClient } from "../contribution-shared/posted-rows";
import { resolveContributionProfileLabel } from "../contribution-shared/profile-label";

import type { CrmPostLinkInput } from "./crm-post-state";
import type { ContributionDetail } from "./detail-read-model";
import type { TenantReceiptDeliveryPolicyRow } from "./receipt-delivery";
import type {
  DesignationAllocationInput,
  DesignationFundInput,
} from "../contribution-shared/designation-set";
import type {
  ContributionAdjustmentEffectiveValues,
  ContributionAdjustmentRecord,
} from "../contribution-shared/effective-values";
import type { SharedContributionCorrectionState } from "../contribution-shared/row-contract";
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

  if (data === null || (Array.isArray(data) && data.length === 0)) {
    return null;
  }

  const id = isRecord(data) ? asString(data.id) : null;

  if (!id) {
    throw new ApiHttpError(500, "Could not confirm the posted gift identity.");
  }

  return id;
}

export async function loadCorrectionApprovalPolicy(
  client: Pick<SupabaseAdmin, "from">,
  tenantId: string,
  purpose: "operations" | "crm" = "operations",
): Promise<CorrectionApprovalPolicy> {
  const { data, error } = await client
    .from("contribution_approval_policies")
    .select(
      purpose === "crm"
        ? "ownership_mode, suppressed_gates, stronger_approval_categories"
        : "ownership_mode, suppressed_gates, stronger_approval_categories, reminder_hours, escalation_hours",
    )
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return resolveCorrectionApprovalPolicy(
    (data as CorrectionApprovalPolicyRow | null) ?? null,
  );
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
  table: "donors" | "donor_pledges";
  tenantId: string;
  id: string | null;
  select: string;
}): Promise<JsonRecord | null> {
  if (!input.id) {
    return null;
  }

  const { data, error } = await (input.table === "donors"
    ? input.supabaseAdmin
        .from("donors")
        .select(input.select)
        .eq("tenant_id", input.tenantId)
        .eq("id", input.id)
        .maybeSingle()
    : input.supabaseAdmin
        .from("donor_pledges")
        .select(input.select)
        .eq("tenant_id", input.tenantId)
        .eq("id", input.id)
        .maybeSingle());

  assertNoError(error, `Failed to load ${input.table}.`);

  return isRecord(data) ? data : null;
}

function uniqueReferenceIds(ids: (string | null | undefined)[]): string[] {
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
  extraFundIds: (string | null | undefined)[];
  extraMissionaryIds: (string | null | undefined)[];
}): Promise<{
  allocations: DesignationAllocationInput[];
  funds: DesignationFundInput[];
  missionaries: { id: string; display_name: string | null }[];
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
      ? missionariesWithLoginProfiles(
          input.supabaseAdmin,
          input.tenantId,
          queryableMissionaryIds,
        )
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
  fundIds: (string | null | undefined)[];
  missionaryIds: (string | null | undefined)[];
} {
  const fundIds: (string | null | undefined)[] = [input.effective.fundId];

  const missionaryIds: (string | null | undefined)[] = [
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

async function loadContributionOperationDetail(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  withHolds?: boolean;
  postedClient?: PostedContributionRowsSourceClient;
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
  }));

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

  let postedLines: LineBasedGiftLine[] | undefined;
  let postedCorrectionState: SharedContributionCorrectionState | undefined;

  if (isPostedLineBasedGift) {
    if (input.postedClient) {
      const postedRows = await loadStaffPostedContributionRows(
        input.postedClient,
        input.tenantId,
        [input.contributionId],
      );

      const postedRow = postedRows.get(input.contributionId);

      if (!postedRow) {
        throw new ApiHttpError(500, "Posted contribution row missing.");
      }

      postedLines = postedRow.lines;
      postedCorrectionState = postedRow.correctionState;
    } else {
      postedLines =
        (
          await loadLineBasedGiftLines(input.supabaseAdmin, input.tenantId, [
            input.contributionId,
          ])
        ).get(input.contributionId) ?? [];
    }
  }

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
      extraFundIds: [...effectiveReferences.fundIds, pledgeFundId],
      extraMissionaryIds: [
        ...effectiveReferences.missionaryIds,
        pledgeMissionaryId,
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
    donation.fundId === null
      ? null
      : (designationData.funds.find((fund) => fund.id === donation.fundId) ?? {
          id: donation.fundId,
          name: null,
        });

  const primaryMissionary = effectivePreview.effective.missionaryId
    ? (designationData.missionaries.find(
        (missionary) =>
          missionary.id === effectivePreview.effective.missionaryId,
      ) ?? null)
    : null;

  return buildContributionDetail({
    postedLines,
    postedCorrectionState,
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
      ({ row: request, actionType }) => {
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
          receiptAffectedFields: [],
          proposedChange: null,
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
  });
}

export async function loadContributionDetailFromSupabase(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  contributionId: string;
  postedClient?: PostedContributionRowsSourceClient;
}): Promise<ContributionDetail> {
  return await loadContributionOperationDetail(input);
}

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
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
