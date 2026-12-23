import { z } from "zod";
import { resolveCorrectionApprovalPolicy } from "./approval-policy";
import type { CorrectionApprovalPolicy } from "./approval-policy";
import { isCompletedContributionPaymentStatus } from "./catalog";
import { mergeCrmPostLinksByAuthority } from "./crm-post-state";
import { buildContributionDetail } from "./detail-read-model";
import { resolveTenantReceiptDeliveryPolicy } from "./receipt-delivery";
import type { ContributionActionType } from "./types";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord, isText } from "../../shared/json-coerce";
import {
  isCountedIntake,
  loadGiftHolds,
  loadLineBasedGiftLines,
  loadStaffGiftHolds,
} from "../../shared/line-based-gifts";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";
import { missionariesWithLoginProfiles } from "../../shared/queries";
import type { RequestSessionClient } from "../../shared/request-session-client";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../contribution-shared/effective-values";
import {
  CONTRIBUTION_GIVER_COLUMNS,
  contributionGiverColumnsSchema,
  contributionGiverFromColumns,
} from "../contribution-shared/giver-visibility";
import { loadStaffPostedContributionRows } from "../contribution-shared/posted-rows";
import type { PostedContributionRowsSourceClient } from "../contribution-shared/posted-rows";
import { resolveContributionProfileLabel } from "../contribution-shared/profile-label";
import { loadCrmMissionaryLabels } from "../crm/member-labels";

import type { CrmPostLinkInput } from "./crm-post-state";
import type { ContributionDetail } from "./detail-read-model";
import type {
  DesignationAllocationInput,
  DesignationFundInput,
} from "../contribution-shared/designation-set";
import type {
  ContributionAdjustmentEffectiveValues,
  ContributionAdjustmentRecord,
} from "../contribution-shared/effective-values";
import type {
  SharedContributionCorrectionState,
  SharedContributionGiverInput,
} from "../contribution-shared/row-contract";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json, JsonObject, Tables } from "@asym/database/types";

type SupabaseAdmin = AdminSupabaseClient;

type TableReader = Pick<SupabaseAdmin, "from">;

export type ContributionDetailReader =
  | { sessionClient: RequestSessionClient; supabaseAdmin?: undefined }
  | { supabaseAdmin: SupabaseAdmin; sessionClient?: undefined };

function tableReaderOf(input: ContributionDetailReader): TableReader {
  return input.sessionClient ?? input.supabaseAdmin;
}

function detailReaderOf(
  input: ContributionDetailReader,
): ContributionDetailReader {
  return input.sessionClient
    ? { sessionClient: input.sessionClient }
    : { supabaseAdmin: input.supabaseAdmin };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function isNumber(value: Json | undefined): value is number {
  return typeof value === "number";
}

function asNullableNumber(value: Json | undefined): number | null {
  return isNumber(value) && Number.isFinite(value) ? value : null;
}

function asNullableBoolean(value: Json | undefined): boolean | null {
  return value === true || value === false ? value : null;
}

function asStringArray(value: Json | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (entry): entry is string => isText(entry) && entry.length > 0,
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

function normalizeDonation(row: Partial<Tables<"donations">>) {
  return {
    id: asString(row.id) ?? "",
    tenantId: asString(row.tenant_id) ?? "",
    donorId: asString(row.donor_id),
    missionaryId: asString(row.missionary_id),
    fundId: asString(row.fund_id),
    amount: asNullableNumber(row.amount) ?? 0,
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
    livemode: asNullableBoolean(row.livemode),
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
    refundAmount: asNullableNumber(row.refund_amount) ?? 0,
    source: asString(row.source),
    intakeFormat: asString(row.intake_format),
    createdAt: asString(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: asString(row.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function findPostedGiftId(input: {
  supabaseAdmin: TableReader;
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
  const { data, error } =
    purpose === "crm"
      ? await client
          .from("contribution_approval_policies")
          .select(
            "ownership_mode, suppressed_gates, stronger_approval_categories",
          )
          .eq("tenant_id", tenantId)
          .maybeSingle()
      : await client
          .from("contribution_approval_policies")
          .select(
            "ownership_mode, suppressed_gates, stronger_approval_categories, reminder_hours, escalation_hours",
          )
          .eq("tenant_id", tenantId)
          .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return resolveCorrectionApprovalPolicy(data);
}

async function loadContributionAdjustments(input: {
  reader: TableReader;
  tenantId: string;
  contributionId: string;
}): Promise<ContributionAdjustmentRecord[]> {
  const { data, error } = await input.reader
    .from("contribution_adjustments")
    .select(
      "id, adjustment_type, status, effective_values, reason, actor_profile_id, source_surface, created_at",
    )
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId)
    .order("created_at", { ascending: true });

  assertNoError(error, "Failed to load contribution adjustments.");

  return (data ?? []).map(mapContributionAdjustmentRow);
}

async function maybeFetchTenantRow(input: {
  reader: TableReader;
  table: "donors" | "donor_pledges";
  tenantId: string;
  id: string | null;
}): Promise<JsonObject | null> {
  if (!input.id) {
    return null;
  }

  if (input.table === "donors") {
    const { data, error } = await input.reader
      .from("donors")
      .select("id, name, email, phone, mobile, location, organization")
      .eq("tenant_id", input.tenantId)
      .eq("id", input.id)
      .maybeSingle();

    assertNoError(error, "Failed to load donors.");

    return isRecord(data) ? data : null;
  }

  const { data, error } = await input.reader
    .from("donor_pledges")
    .select(
      "id, status, frequency, amount, currency, fund_id, missionary_id, next_payment_date, next_charge_at, stripe_subscription_id",
    )
    .eq("tenant_id", input.tenantId)
    .eq("id", input.id)
    .maybeSingle();

  assertNoError(error, "Failed to load donor_pledges.");

  return isRecord(data) ? data : null;
}

function uniqueReferenceIds(ids: (string | null | undefined)[]): string[] {
  return [
    ...new Set(ids.filter((id): id is string => isText(id) && id !== "")),
  ];
}

async function loadDesignationMissionaries(
  input: ContributionDetailReader & { tenantId: string },
  missionaryIds: string[],
): Promise<{ id: string; display_name: string | null }[]> {
  if (missionaryIds.length === 0) {
    return [];
  }

  if (input.sessionClient) {
    const labels = await loadCrmMissionaryLabels(
      input.sessionClient,
      input.tenantId,
      missionaryIds,
    );

    return Array.from(labels, ([id, display_name]) => ({ id, display_name }));
  }

  const missionariesResult = await missionariesWithLoginProfiles(
    input.supabaseAdmin,
    input.tenantId,
    missionaryIds,
  );

  assertNoError(
    missionariesResult.error,
    "Failed to load contribution missionary metadata.",
  );

  return (missionariesResult.data ?? []).map((row) => ({
    id: asString(row.id) ?? "",
    display_name: resolveContributionProfileLabel(
      isRecord(row.profile) ? row.profile : null,
    ),
  }));
}

export function readDesignationAllocation(
  row: JsonObject,
): DesignationAllocationInput {
  return {
    id: asString(row.id) ?? "",
    line_number: isNumber(row.line_number) ? row.line_number : null,
    amount: asNullableNumber(row.amount) ?? 0,
    fund_id: asString(row.fund_id),
    missionary_id: asString(row.missionary_id),
    memo: asString(row.memo),
    is_fee_cover: asNullableBoolean(row.is_fee_cover),
  };
}

export function readDesignationFund(row: JsonObject): DesignationFundInput {
  return {
    id: asString(row.id) ?? "",
    name: asString(row.name),
    missionary_id: asString(row.missionary_id),
    goal_amount: asNullableNumber(row.goal_amount),
    start_date: asString(row.start_date),
    end_date: asString(row.end_date),
    system_purpose: asString(row.system_purpose),
    fund_kind: asString(row.fund_kind),
    restriction_class: asString(row.restriction_class),
  };
}

export async function loadDesignationSetData(
  input: ContributionDetailReader & {
    tenantId: string;
    stagedGiftId: string | null;
    donationFundId: string | null;
    extraFundIds: (string | null | undefined)[];
    extraMissionaryIds: (string | null | undefined)[];
  },
): Promise<{
  allocations: DesignationAllocationInput[];
  funds: DesignationFundInput[];
  missionaries: { id: string; display_name: string | null }[];
}> {
  const reader = tableReaderOf(input);

  const allocationsResult = input.stagedGiftId
    ? await reader
        .from("staged_gift_allocations")
        .select(
          "id, line_number, amount, fund_id, missionary_id, memo, is_fee_cover",
        )
        .eq("tenant_id", input.tenantId)
        .eq("staged_gift_id", input.stagedGiftId)
        .order("created_at", { ascending: true })
    : { data: [], error: null };

  assertNoError(allocationsResult.error, "Failed to load designation lines.");

  const allocations = (allocationsResult.data ?? []).map(
    readDesignationAllocation,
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

  const [fundsResult, missionaries] = await Promise.all([
    queryableFundIds.length > 0
      ? reader
          .from("funds")
          .select(
            "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind, restriction_class",
          )
          .eq("tenant_id", input.tenantId)
          .in("id", queryableFundIds)
      : Promise.resolve({ data: [], error: null }),
    loadDesignationMissionaries(input, queryableMissionaryIds),
  ]);

  assertNoError(
    fundsResult.error,
    "Failed to load contribution fund metadata.",
  );

  const funds = (fundsResult.data ?? []).map(readDesignationFund);

  return { allocations, funds, missionaries };
}

type EffectiveContributionDesignationLines = NonNullable<
  ContributionAdjustmentEffectiveValues["designationLines"]
> | null;

function collectEffectiveReferenceIds(input: {
  effective: { fundId: string | null; missionaryId: string | null };
  effectiveDesignationLines: EffectiveContributionDesignationLines | null;
}) {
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

type CrmLinkRow = Pick<
  Tables<"donation_crm_links">,
  | "id"
  | "scope"
  | "allocation_id"
  | "link_status"
  | "twenty_record_id"
  | "last_error"
>;

function mapCrmLinks(rows: CrmLinkRow[] | null): CrmPostLinkInput[] {
  const links: CrmPostLinkInput[] = (rows ?? []).map((link) => ({
    id: asString(link.id) ?? "",
    scope: link.scope === "designation" ? "designation" : "parent",
    allocationId: asString(link.allocation_id),
    linkStatus: asString(link.link_status),
    twentyRecordId: asString(link.twenty_record_id),
    lastError: asString(link.last_error),
  }));

  return [...new Map(links.map((link) => [link.id, link])).values()];
}

const HISTORY_LIMIT = 50;

function compareHistoryEventsNewestFirst(
  left: { id: string; createdAt: string },
  right: { id: string; createdAt: string },
): number {
  const leftTime = Date.parse(left.createdAt);
  const rightTime = Date.parse(right.createdAt);
  const leftValid = Number.isFinite(leftTime);
  const rightValid = Number.isFinite(rightTime);

  if (leftValid !== rightValid) {
    return leftValid ? -1 : 1;
  }

  if (leftValid && rightValid && leftTime !== rightTime) {
    return rightTime - leftTime;
  }

  return left.id.localeCompare(right.id);
}

const COMMAND_HISTORY_ACTIONS = new Map<string, ContributionActionType>([
  ["staged_gift_posted", "approve_staged_gift"],
  ["staged_gift_donor_relinked", "donor_relink"],
  ["receipt_resend_requested", "resend_receipt"],
]);

async function loadCommandHistory(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  contributionId: string;
  stagedGiftId: string;
}): Promise<ContributionDetail["auditEvents"]> {
  const postedGiftId = await findPostedGiftId({
    supabaseAdmin: input.sessionClient,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
  });

  const { data, error } = await input.sessionClient
    .from("audit_logs")
    .select("id, action, details, created_at")
    .eq("tenant_id", input.tenantId)
    .in(
      "resource_id",
      postedGiftId ? [input.stagedGiftId, postedGiftId] : [input.stagedGiftId],
    )
    .in("action", [...COMMAND_HISTORY_ACTIONS.keys()])
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);

  assertNoError(error, "Failed to load contribution history.");

  return (data ?? []).flatMap((row) => {
    const details = isRecord(row.details) ? row.details : {};

    return row.created_at
      ? [
          {
            id: row.id,
            actionType: COMMAND_HISTORY_ACTIONS.get(row.action) ?? row.action,
            sourceSurface: asString(details.source_surface) ?? "api",
            reason: null,
            createdAt: row.created_at,
          },
        ]
      : [];
  });
}

type ContributionDetailReadInput = ContributionDetailReader & {
  tenantId: string;
  contributionId: string;
  withHolds?: boolean;
  postedClient?: PostedContributionRowsSourceClient;
};

async function loadContributionHolds(
  input: ContributionDetailReadInput,
  stagedGiftId: string,
) {
  if (input.sessionClient) {
    return await loadStaffGiftHolds(input.sessionClient, stagedGiftId);
  }

  return await loadGiftHolds(input.supabaseAdmin, input.tenantId, stagedGiftId);
}

const DETAIL_DONATION_COLUMNS =
  "id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, donation_type, payment_method, is_recurring, recurring_interval, notes, stripe_payment_intent_id, gift_date, campaign_id, pledge_id, processed_at, completed_at, failed_at, error_code, error_message, stripe_charge_id, stripe_refund_ids, refunded_at, refund_amount, source, created_at, updated_at, intake_format, provider_account_ref, livemode";

async function readDetailDonation(
  input: ContributionDetailReadInput,
  reader: TableReader,
) {
  if (input.sessionClient) {
    return await input.sessionClient
      .rpc("staff_contribution_list", {
        p_donation_ids: [input.contributionId],
      })
      .select(`${DETAIL_DONATION_COLUMNS}, ${CONTRIBUTION_GIVER_COLUMNS}`)
      .eq("tenant_id", input.tenantId)
      .eq("id", input.contributionId)
      .single();
  }

  return await reader
    .from("donations")
    .select(`${DETAIL_DONATION_COLUMNS}, is_anonymous`)
    .eq("tenant_id", input.tenantId)
    .eq("id", input.contributionId)
    .single();
}

const detailGiverColumnsSchema = contributionGiverColumnsSchema.extend({
  pledge_id: z.string().nullish(),
});

function detailGiverOf(
  input: ContributionDetailReadInput,
  row: z.infer<typeof detailGiverColumnsSchema>,
): SharedContributionGiverInput {
  if (input.sessionClient) {
    return contributionGiverFromColumns(row);
  }

  return {
    isAnonymous: row.is_anonymous === true,
    withheld: false,
    pledgeLinked: (row.pledge_id ?? null) !== null,
    intakeContact: null,
  };
}

async function loadContributionOperationDetail(
  input: ContributionDetailReadInput,
): Promise<ContributionDetail> {
  const reader = tableReaderOf(input);
  const donationResult = await readDetailDonation(input, reader);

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

  const giver = detailGiverOf(
    input,
    detailGiverColumnsSchema.parse(donationResult.data),
  );

  const adjustments = await loadContributionAdjustments({
    reader,
    tenantId: input.tenantId,
    contributionId: input.contributionId,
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
      reader,
      table: "donors",
      tenantId: input.tenantId,
      id: donation.donorId,
    }),
    reader
      .from("staged_gifts")
      .select(
        "id, donation_id, status, review_reason, receipt_status, crm_post_status, twenty_record_id, updated_at, gift_date, paid_at",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .maybeSingle(),
    reader
      .from("contribution_operation_audit_events")
      .select(
        "id, operation, source_surface, reason, downstream_effects, created_at",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    reader
      .from("contribution_corrections")
      .select("id, correction_type, status")
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    reader
      .from("contribution_correction_requests")
      .select(
        "id, action_type, status, reason, requested_by_profile_id, created_at",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: false })
      .limit(50),
    reader
      .from("donation_crm_links")
      .select(
        "id, scope, allocation_id, link_status, twenty_record_id, last_error",
      )
      .eq("tenant_id", input.tenantId)
      .eq("donation_id", input.contributionId)
      .order("created_at", { ascending: true }),
    maybeFetchTenantRow({
      reader,
      table: "donor_pledges",
      tenantId: input.tenantId,
      id: donation.pledgeId,
    }),
    // Gift-history context for the linked agreement (ADR-CD-007): the total
    // linked gift count plus the most recent gift date, without loading full
    // donation rows.
    donation.pledgeId
      ? reader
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
        giftDate: asString(stagedGiftResult.data.gift_date),
        paidAt: asString(stagedGiftResult.data.paid_at),
        holds:
          input.withHolds === false
            ? []
            : await loadContributionHolds(
                input,
                asString(stagedGiftResult.data.id) ?? "",
              ),
      }
    : null;

  const isLineBasedGift = donation.intakeFormat === "line_based";

  const isPostedLineBasedGift =
    isLineBasedGift &&
    (stagedGift?.status === "posted" ||
      Boolean(
        await findPostedGiftId({
          supabaseAdmin: reader,
          tenantId: input.tenantId,
          contributionId: input.contributionId,
        }),
      ));

  let postedLines: LineBasedGiftLine[] | undefined;
  let postedCorrectionState: SharedContributionCorrectionState | undefined;

  if (isPostedLineBasedGift) {
    const postedClient = input.sessionClient ?? input.postedClient;

    if (postedClient) {
      const postedRows = await loadStaffPostedContributionRows(
        postedClient,
        input.tenantId,
        [input.contributionId],
      );

      const postedRow = postedRows.get(input.contributionId);

      if (!postedRow) {
        throw new ApiHttpError(500, "Posted contribution row missing.");
      }

      postedLines = postedRow.lines;
      postedCorrectionState = postedRow.correctionState;
    } else if (input.supabaseAdmin) {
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
      ...detailReaderOf(input),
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
      ? reader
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
      ? await reader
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
    ? pledgeGiftHistoryResult.data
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

  const operationEvents = (auditResult.data ?? []).map((event) => ({
    id: asString(event.id) ?? "",
    actionType: asString(event.operation) ?? "unknown",
    sourceSurface: asString(event.source_surface) ?? "api",
    reason: asString(event.reason),
    createdAt: asString(event.created_at) ?? new Date(0).toISOString(),
  }));

  const commandEvents =
    input.sessionClient && stagedGift?.id
      ? await loadCommandHistory({
          sessionClient: input.sessionClient,
          tenantId: input.tenantId,
          contributionId: input.contributionId,
          stagedGiftId: stagedGift.id,
        })
      : [];

  const auditEvents = [...commandEvents, ...operationEvents]
    .sort(compareHistoryEventsNewestFirst)
    .slice(0, HISTORY_LIMIT);

  return buildContributionDetail({
    postedLines,
    postedCorrectionState,
    donation,
    giver,
    donor:
      donorRow || donation.donorId
        ? {
            id: asString(donorRow?.id) ?? donation.donorId ?? "",
            profileId: null,
            name: asString(donorRow?.name),
            email: asString(donorRow?.email),
            phone: asString(donorRow?.phone),
            mobile: asString(donorRow?.mobile),
            location: asString(donorRow?.location),
            organization: asString(donorRow?.organization),
          }
        : null,
    fund: primaryFund,
    missionary: primaryMissionary
      ? { id: primaryMissionary.id, name: primaryMissionary.display_name }
      : null,
    stagedGift,
    auditEvents,
    revisionAuditEvents: operationEvents,
    corrections: (correctionResult.data ?? []).map((correction) => ({
      id: asString(correction.id) ?? "",
      correctionType: asString(correction.correction_type) ?? "unknown",
      status: asString(correction.status) ?? "pending",
    })),
    correctionRequests: (correctionRequestResult.data ?? []).map((request) => ({
      id: asString(request.id) ?? "",
      actionType: asString(request.action_type) ?? "unknown",
      status: asString(request.status) ?? "pending",
      reason: asString(request.reason) ?? "",
      requestedByProfileId: asString(request.requested_by_profile_id),
      createdAt: asString(request.created_at) ?? new Date(0).toISOString(),
    })),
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
          amountCents: asNullableNumber(pledgeRow.amount) ?? 0,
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

export async function loadContributionDetailFromSupabase(
  input: ContributionDetailReadInput,
): Promise<ContributionDetail> {
  return await loadContributionOperationDetail(input);
}

export async function loadReceiptDeliveryContext(
  input: ContributionDetailReader & {
    tenantId: string;
    donorId: string | null;
  },
) {
  const reader = tableReaderOf(input);

  const [policyResult, donorResult] = await Promise.all([
    reader
      .from("contribution_receipt_delivery_policies")
      .select(
        "default_choice, allow_defer, defer_reason_required, require_delivery_action, email_capability, pdf_capability",
      )
      .eq("tenant_id", input.tenantId)
      .maybeSingle(),
    input.donorId
      ? reader
          .from("donors")
          .select("email, do_not_email, do_not_contact")
          .eq("tenant_id", input.tenantId)
          .eq("id", input.donorId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  assertNoError(policyResult.error, "Failed to load receipt delivery policy.");
  assertNoError(donorResult.error, "Failed to load donor receipt context.");

  const donorRow = donorResult.data;

  return {
    policy: resolveTenantReceiptDeliveryPolicy(policyResult.data ?? null),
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
