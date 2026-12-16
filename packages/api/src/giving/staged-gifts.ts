import { createHash } from "node:crypto";

import { ApiHttpError, logApiError } from "../shared/http-errors";
import { asString, isRecord } from "../shared/json-coerce";

import type { getAdminClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";
import type { Json, JsonObject, TablesUpdate } from "@asym/database/types";

type SupabaseAdminClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

type JsonRecord = JsonObject;

export type StagedGiftStatus =
  | "received"
  | "needs_review"
  | "ready_to_post"
  | "posted"
  | "failed"
  | "refunded"
  | "voided";

export type StagedGiftReceiptStatus =
  | "not_required"
  | "pending"
  | "sent"
  | "failed"
  | "suppressed";

export type StagedGiftCrmPostStatus =
  | "not_required"
  | "queued"
  | "posted"
  | "failed"
  | "blocked";

export interface StagedGiftRow {
  id: string;
  intakeFormat?: string | null;
  tenantId: string;
  donationId: string;
  donorId: string | null;
  missionaryId: string | null;
  fundId: string | null;
  stripeRawEventId: string | null;
  stripeEventId: string | null;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  amount: number;
  currency: string;
  status: StagedGiftStatus;
  donorMatchStatus: string;
  allocationStatus: string;
  reviewReason: string | null;
  receiptStatus: StagedGiftReceiptStatus;
  crmPostStatus: StagedGiftCrmPostStatus;
  crmOutboundJobId: string | null;
  twentyRecordId: string | null;
  metadata: JsonRecord;
}

interface DonationForStaging {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number;
  currency: string | null;
  status: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
}

export interface StageGiftInput {
  supabaseAdmin: SupabaseAdminClient;
  donation: DonationForStaging;
  rawEventId: string | null;
  stripeEventId: string;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
}

export interface StagedGiftActionInput {
  supabaseAdmin: SupabaseAdminClient;
  stagedGiftId: string;
  tenantId: string;
  actorProfileId: string | null;
  note?: string | null;
}

const RETIRED_CRM_POSTING_MESSAGE =
  "Twenty CRM posting is retired. Staged gifts stay in Asym Postgres as finance records.";

export const LINE_BASED_READY_TO_POST_MESSAGE =
  "Line-based staged gifts are approved through posting.";

export function isLineBasedReadyToPostConstraintError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  return (
    error?.code === "23514" &&
    /staged_gifts_line_based_no_ready_to_post/i.test(error.message ?? "")
  );
}

const ALLOWED_TRANSITIONS: Record<
  StagedGiftStatus,
  readonly StagedGiftStatus[]
> = {
  received: ["needs_review", "ready_to_post", "failed", "refunded", "voided"],
  needs_review: ["ready_to_post", "failed", "refunded", "voided"],
  ready_to_post: ["posted", "failed", "needs_review", "voided"],
  posted: ["refunded"],
  failed: ["needs_review", "ready_to_post", "voided"],
  refunded: ["voided", "needs_review"],
  voided: ["refunded", "needs_review"],
};

function isFiniteNumber(value: Json | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function asNumber(value: Json | undefined): number {
  return isFiniteNumber(value) ? value : 0;
}

function isJsonRecord(value: Json | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowRecord(row: JsonRecord, key: string): JsonRecord {
  const value = row[key];

  return isJsonRecord(value) ? value : {};
}

function parseStagedGiftStatus(value: string | null): StagedGiftStatus {
  if (value === null) {
    return "received";
  }

  switch (value) {
    case "received":
    case "needs_review":
    case "ready_to_post":
    case "posted":
    case "failed":
    case "refunded":
    case "voided": {
      return value;
    }

    default: {
      return "received";
    }
  }
}

function parseStagedGiftReceiptStatus(
  value: string | null,
): StagedGiftReceiptStatus {
  if (value === null) {
    return "pending";
  }

  switch (value) {
    case "not_required":
    case "pending":
    case "sent":
    case "failed":
    case "suppressed": {
      return value;
    }

    default: {
      return "pending";
    }
  }
}

function parseStagedGiftCrmPostStatus(
  value: string | null,
): StagedGiftCrmPostStatus {
  if (value === null) {
    return "not_required";
  }

  switch (value) {
    case "not_required":
    case "queued":
    case "posted":
    case "failed":
    case "blocked": {
      return value;
    }

    default: {
      return "not_required";
    }
  }
}

function requireNoError(error: { message?: string } | null, fallback: string) {
  if (error) {
    throw new Error(error.message ?? fallback);
  }
}

function toStagedGiftRow(row: JsonRecord): StagedGiftRow {
  const mapped: StagedGiftRow = {
    allocationStatus: asString(row.allocation_status) ?? "single_allocation",
    amount: asNumber(row.amount),
    crmOutboundJobId: asString(row.crm_outbound_job_id),
    crmPostStatus: parseStagedGiftCrmPostStatus(asString(row.crm_post_status)),
    currency: asString(row.currency) ?? "usd",
    donationId: asString(row.donation_id) ?? "",
    donorId: asString(row.donor_id),
    donorMatchStatus: asString(row.donor_match_status) ?? "matched",
    fundId: asString(row.fund_id),
    id: asString(row.id) ?? "",
    metadata: rowRecord(row, "metadata"),
    missionaryId: asString(row.missionary_id),
    receiptStatus: parseStagedGiftReceiptStatus(asString(row.receipt_status)),
    reviewReason: asString(row.review_reason),
    status: parseStagedGiftStatus(asString(row.status)),
    stripeChargeId: asString(row.stripe_charge_id),
    stripeEventId: asString(row.stripe_event_id),
    stripePaymentIntentId: asString(row.stripe_payment_intent_id),
    stripeRawEventId: asString(row.stripe_raw_event_id),
    tenantId: asString(row.tenant_id) ?? "",
    twentyRecordId: asString(row.twenty_record_id),
  };

  const intakeFormat = asString(row.intake_format);

  if (intakeFormat) {
    mapped.intakeFormat = intakeFormat;
  }

  return mapped;
}

function determineInitialReview(input: DonationForStaging) {
  if (!input.tenant_id) {
    throw new Error("Cannot stage a gift without tenant_id.");
  }

  const needsDonorReview = !input.donor_id;
  const needsAllocationReview = !input.fund_id && !input.missionary_id;

  const reviewReasons = [
    needsDonorReview ? "donor_match_missing" : null,
    needsAllocationReview ? "allocation_missing" : null,
  ].filter(Boolean);

  return {
    allocationStatus: needsAllocationReview
      ? "needs_review"
      : "single_allocation",
    donorMatchStatus: needsDonorReview ? "needs_review" : "matched",
    reviewReason: reviewReasons.join(",") || null,
    status:
      needsDonorReview || needsAllocationReview
        ? ("needs_review" as const)
        : ("received" as const),
  };
}

export function canTransitionStagedGift(
  from: StagedGiftStatus,
  to: StagedGiftStatus,
): boolean {
  if (from === to) {
    return true;
  }

  return ALLOWED_TRANSITIONS[from].includes(to);
}

async function appendGiftAuditEvent(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  actorProfileId?: string | null;
  action: string;
  note?: string | null;
  details?: JsonRecord;
}) {
  const { error } = await input.supabaseAdmin
    .from("staged_gift_audit_events")
    .insert({
      tenant_id: input.tenantId,
      staged_gift_id: input.stagedGiftId,
      actor_profile_id: input.actorProfileId ?? null,
      action: input.action,
      note: input.note ?? null,
      details: toJsonObject(input.details ?? {}),
    });

  requireNoError(error, "Failed to write staged gift audit event.");
}

export async function loadStagedGiftById(input: {
  supabaseAdmin: SupabaseAdminClient;
  stagedGiftId: string;
  tenantId: string;
}): Promise<StagedGiftRow> {
  const { data, error } = await input.supabaseAdmin
    .from("staged_gifts")
    .select("*")
    .eq("id", input.stagedGiftId)
    .eq("tenant_id", input.tenantId)
    .single();

  if (error || !isRecord(data)) {
    throw new ApiHttpError(404, "Staged gift not found.");
  }

  return toStagedGiftRow(data);
}

type StagedGiftAllocationSnapshot = {
  amount: number;
  fundId: string | null;
  missionaryId: string | null;
};

function allocationFromDonation(
  donation: DonationForStaging,
): StagedGiftAllocationSnapshot {
  return {
    amount: donation.amount,
    fundId: donation.fund_id,
    missionaryId: donation.missionary_id,
  };
}

function allocationFromStagedGift(
  gift: StagedGiftRow,
): StagedGiftAllocationSnapshot {
  return {
    amount: gift.amount,
    fundId: gift.fundId,
    missionaryId: gift.missionaryId,
  };
}

async function ensureInitialAllocation(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  allocation: StagedGiftAllocationSnapshot;
}) {
  if (!(input.allocation.amount > 0)) {
    return;
  }

  const existing = await input.supabaseAdmin
    .from("staged_gift_allocations")
    .select("id")
    .eq("staged_gift_id", input.stagedGiftId)
    .limit(1)
    .maybeSingle();

  requireNoError(existing.error, "Failed to read staged gift allocations.");

  if (isRecord(existing.data)) {
    // Any allocation row (initial or reviewed admin split) blocks stale full re-insert on webhook replay.
    return;
  }

  const { error } = await input.supabaseAdmin
    .from("staged_gift_allocations")
    .insert({
      tenant_id: input.tenantId,
      staged_gift_id: input.stagedGiftId,
      intake_format: "legacy_header",
      fund_id: input.allocation.fundId,
      missionary_id: input.allocation.missionaryId,
      amount: input.allocation.amount,
      memo: "Initial allocation from Stripe payment intent.",
      is_initial: true,
    });

  if (error?.code === "23505") {
    // A concurrent webhook delivery already inserted the initial allocation.
    return;
  }

  requireNoError(error, "Failed to stage gift allocation.");
}

export async function stageGiftFromStripeDonation(
  input: StageGiftInput,
): Promise<StagedGiftRow> {
  const existing = await input.supabaseAdmin
    .from("staged_gifts")
    .select("*")
    .eq("donation_id", input.donation.id)
    .maybeSingle();

  requireNoError(existing.error, "Failed to read staged gift.");

  if (isRecord(existing.data)) {
    const existingGift = toStagedGiftRow(existing.data);
    await ensureInitialAllocation({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: existingGift.tenantId,
      stagedGiftId: existingGift.id,
      allocation: allocationFromStagedGift(existingGift),
    });

    return existingGift;
  }

  const initialReview = determineInitialReview(input.donation);
  const tenantId = input.donation.tenant_id;

  if (!tenantId) {
    throw new Error("Cannot stage a gift without tenant_id.");
  }

  const inserted = await input.supabaseAdmin
    .from("staged_gifts")
    .insert({
      tenant_id: tenantId,
      donation_id: input.donation.id,
      intake_format: "legacy_header",
      donor_id: input.donation.donor_id,
      missionary_id: input.donation.missionary_id,
      fund_id: input.donation.fund_id,
      stripe_raw_event_id: input.rawEventId,
      stripe_event_id: input.stripeEventId,
      stripe_payment_intent_id:
        input.stripePaymentIntentId ?? input.donation.stripe_payment_intent_id,
      stripe_charge_id: input.stripeChargeId ?? input.donation.stripe_charge_id,
      amount: input.donation.amount,
      currency: (input.donation.currency ?? "usd").toLowerCase(),
      status: initialReview.status,
      donor_match_status: initialReview.donorMatchStatus,
      allocation_status: initialReview.allocationStatus,
      review_reason: initialReview.reviewReason,
      receipt_status: "pending",
      crm_post_status: "not_required",
      metadata: {
        source: "stripe_webhook",
      },
    })
    .select("*")
    .single();

  if (inserted.error?.code === "23505") {
    const duplicate = await input.supabaseAdmin
      .from("staged_gifts")
      .select("*")
      .eq("donation_id", input.donation.id)
      .single();

    requireNoError(duplicate.error, "Failed to read duplicate staged gift.");

    if (!isRecord(duplicate.data)) {
      throw new Error("Staged gift insert returned no row.");
    }

    const duplicateGift = toStagedGiftRow(duplicate.data);
    await ensureInitialAllocation({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: duplicateGift.tenantId,
      stagedGiftId: duplicateGift.id,
      allocation: allocationFromStagedGift(duplicateGift),
    });

    return duplicateGift;
  }

  requireNoError(inserted.error, "Failed to stage gift.");

  if (!isRecord(inserted.data)) {
    throw new Error("Staged gift insert returned no row.");
  }

  const stagedGift = toStagedGiftRow(inserted.data);

  await ensureInitialAllocation({
    supabaseAdmin: input.supabaseAdmin,
    tenantId,
    stagedGiftId: stagedGift.id,
    allocation: allocationFromDonation(input.donation),
  });

  try {
    await appendGiftAuditEvent({
      supabaseAdmin: input.supabaseAdmin,
      tenantId,
      stagedGiftId: stagedGift.id,
      action: "staged_gift_created",
      details: {
        donationId: input.donation.id,
        stripeEventId: input.stripeEventId,
        status: stagedGift.status,
      },
    });
  } catch (error) {
    logApiError("giving.staged_gift_audit", error);
  }

  return stagedGift;
}

export async function markStagedGiftRefunded(input: {
  supabaseAdmin: SupabaseAdminClient;
  donationId: string;
  tenantId: string | null;
  stripeChargeId: string;
  fullRefund: boolean;
  refundAmount: number;
  refundIds: readonly string[];
}) {
  if (!input.tenantId) {
    return null;
  }

  const existing = await input.supabaseAdmin
    .from("staged_gifts")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.donationId)
    .maybeSingle();

  requireNoError(existing.error, "Failed to read staged gift for refund.");

  if (!isRecord(existing.data)) {
    return null;
  }

  const gift = toStagedGiftRow(existing.data);

  const hex = createHash("sha256")
    .update(
      JSON.stringify([
        "staged-gift-refund",
        input.tenantId,
        gift.id,
        input.stripeChargeId,
        input.fullRefund,
        input.refundAmount,
        [...input.refundIds].sort(),
      ]),
    )
    .digest("hex");

  const auditId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const latest = rowRecord(gift.metadata, "latestRefund");

  const sameRefund =
    latest.auditId === auditId &&
    gift.stripeChargeId === input.stripeChargeId &&
    (!input.fullRefund || gift.status === "refunded");

  let result = gift;

  if (!sameRefund) {
    const updatePayload: TablesUpdate<"staged_gifts"> = {
      stripe_charge_id: input.stripeChargeId,
      metadata: {
        ...gift.metadata,
        latestRefund: {
          fullRefund: input.fullRefund,
          stripeChargeId: input.stripeChargeId,
          refundAmount: input.refundAmount,
          auditId,
        },
      },
      updated_at: new Date().toISOString(),
    };

    if (input.fullRefund) {
      updatePayload.status = "refunded";
    }

    const { data, error } = await input.supabaseAdmin
      .from("staged_gifts")
      .update(updatePayload)
      .eq("tenant_id", input.tenantId)
      .eq("id", gift.id)
      .select("*")
      .single();

    requireNoError(error, "Failed to update staged gift refund state.");
    result = toStagedGiftRow(data ?? {});
  }

  const { error } = await input.supabaseAdmin
    .from("staged_gift_audit_events")
    .upsert(
      {
        id: auditId,
        tenant_id: input.tenantId,
        staged_gift_id: gift.id,
        action: input.fullRefund
          ? "staged_gift_refunded"
          : "staged_gift_partially_refunded",
        details: { stripeChargeId: input.stripeChargeId },
      },
      { onConflict: "id", ignoreDuplicates: true },
    );

  requireNoError(error, "Failed to write staged gift audit event.");

  return result;
}

export function rejectRetiredCrmPostingRetry(): never {
  throw new ApiHttpError(410, RETIRED_CRM_POSTING_MESSAGE);
}
