import {
  POSTED_GIFT_MUTATION_UNAVAILABLE_REASON,
  type LineBasedRefundApprovalBlock,
} from "./action-availability";
import { loadContributionDetailFromSupabase } from "./operations";
import { isFailedProviderOutcomeStatus } from "./types";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";

import type {
  ContributionCorrectionRecordInput,
  ContributionOperationAuditEventInput,
  ContributionProviderOutcome,
  CorrectionRequestApprovalContext,
} from "./types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

type SupabaseAdmin = AdminSupabaseClient;

const CONTRIBUTION_REFUND_ATTEMPTS_TABLE = "contribution_refund_attempts";
export const REFUND_RECONCILIATION_BATCH_SIZE = 25;
export const REFUND_RECONCILIATION_MIN_AGE_MS = 5 * 60 * 1000;
const REFUND_ATTEMPT_CONFLICT_MESSAGE =
  "This idempotency key is already assigned to another refund request.";
const REDACTED_PROVIDER_ERROR_MESSAGE =
  "Provider action failed. Check provider logs for details.";
const PLATFORM_GENERATED_ERROR_CODES: ReadonlySet<string> = new Set([
  "local_update_failed",
  "refund_exceeds_provider_remaining",
]);

interface ContributionRefundAttemptRow {
  id: string;
  tenant_id: string;
  donation_id: string;
  idempotency_key: string;
  requested_amount: number;
  state: "claimed" | "finalized";
  provider_outcome: unknown;
  provider_reference_id: string | null;
  correction_id: string | null;
  claimed_at: string;
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContributionRefundAttempt {
  id: string;
  tenantId: string;
  donationId: string;
  idempotencyKey: string;
  requestedAmount: number;
  state: "claimed" | "finalized";
  providerOutcome: ContributionProviderOutcome | null;
  providerReferenceId: string | null;
  correctionId: string | null;
  claimedAt: string;
  finalizedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function mapStoredProviderOutcome(
  value: unknown,
): ContributionProviderOutcome | null {
  if (!isRecord(value)) {
    return null;
  }

  const provider = asString(value.provider);
  const status = asString(value.status);
  if (
    !provider ||
    !status ||
    !["stripe", "resend", "twenty", "platform"].includes(provider)
  ) {
    return null;
  }

  const outcome: ContributionProviderOutcome = {
    provider: provider as ContributionProviderOutcome["provider"],
    status,
  };
  if (hasOwn(value, "referenceId")) {
    outcome.referenceId = asNullableString(value.referenceId);
  }
  if (hasOwn(value, "errorCode")) {
    outcome.errorCode = asNullableString(value.errorCode);
  }
  if (hasOwn(value, "errorMessage")) {
    outcome.errorMessage = asNullableString(value.errorMessage);
  }
  return outcome;
}

function sanitizeProviderOutcome(
  outcome: ContributionProviderOutcome,
): ContributionProviderOutcome {
  const sanitized: ContributionProviderOutcome = {
    provider: outcome.provider,
    status: outcome.status,
  };
  if (hasOwn(outcome, "referenceId")) {
    sanitized.referenceId = outcome.referenceId ?? null;
  }
  if (hasOwn(outcome, "errorCode")) {
    sanitized.errorCode = outcome.errorCode ?? null;
  }
  if (hasOwn(outcome, "errorMessage")) {
    const isFailedOutcome = isFailedProviderOutcomeStatus(outcome.status);
    const hasPlatformGeneratedMessage =
      outcome.status === "local_update_failed" ||
      (outcome.errorCode != null &&
        PLATFORM_GENERATED_ERROR_CODES.has(outcome.errorCode));

    if (outcome.errorMessage && isFailedOutcome) {
      sanitized.errorMessage = hasPlatformGeneratedMessage
        ? outcome.errorMessage
        : REDACTED_PROVIDER_ERROR_MESSAGE;
    } else {
      sanitized.errorMessage = null;
    }
  }
  return sanitized;
}

function mapContributionRefundAttempt(
  row: ContributionRefundAttemptRow,
): ContributionRefundAttempt {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    donationId: row.donation_id,
    idempotencyKey: row.idempotency_key,
    requestedAmount: row.requested_amount,
    state: row.state,
    providerOutcome: mapStoredProviderOutcome(row.provider_outcome),
    providerReferenceId: row.provider_reference_id,
    correctionId: row.correction_id ?? null,
    claimedAt: row.claimed_at,
    finalizedAt: row.finalized_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertRefundAttemptMatches(
  attempt: ContributionRefundAttempt,
  input: { donationId: string; requestedAmount: number },
): void {
  if (
    attempt.donationId !== input.donationId ||
    attempt.requestedAmount !== input.requestedAmount
  ) {
    throw new ApiHttpError(409, REFUND_ATTEMPT_CONFLICT_MESSAGE);
  }
}

export { loadContributionDetailFromSupabase };

export async function loadContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  idempotencyKey: string;
  donationId: string;
  requestedAmount: number;
}): Promise<ContributionRefundAttempt | null> {
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();

  if (error) {
    throw new Error(
      `contribution_refund_attempt_load_failed: ${error.message}`,
    );
  }
  if (!data) {
    return null;
  }

  const attempt = mapContributionRefundAttempt(
    data as ContributionRefundAttemptRow,
  );
  assertRefundAttemptMatches(attempt, input);
  return attempt;
}

type ClaimRefundAttemptLockedRow = ContributionRefundAttemptRow & {
  reused?: boolean;
  decision_recorded?: boolean;
};

type LockedRefundRpcClient = {
  rpc(
    fn: "claim_contribution_refund_attempt_locked",
    args: {
      p_tenant_id: string;
      p_donation_id: string;
      p_requested_amount: number;
      p_idempotency_key: string;
      p_correction_request_id: string | null;
      p_decider_profile_id: string | null;
      p_decision_reason: string | null;
    },
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export async function claimContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  donationId: string;
  requestedAmount: number;
  idempotencyKey: string;
  correctionRequestApproval?: CorrectionRequestApprovalContext | null;
}): Promise<{
  attempt: ContributionRefundAttempt;
  reused: boolean;
  decisionRecorded: boolean;
}> {
  const { data, error } = await (
    input.supabaseAdmin as unknown as LockedRefundRpcClient
  ).rpc("claim_contribution_refund_attempt_locked", {
    p_tenant_id: input.tenantId,
    p_donation_id: input.donationId,
    p_requested_amount: input.requestedAmount,
    p_idempotency_key: input.idempotencyKey,
    p_correction_request_id: input.correctionRequestApproval?.requestId ?? null,
    p_decider_profile_id:
      input.correctionRequestApproval?.deciderProfileId ?? null,
    p_decision_reason: input.correctionRequestApproval?.decisionReason ?? null,
  });

  if (error) {
    const raw = (error.message ?? "").trim();
    if (raw === "posted_gift_mutation_refused") {
      throw new ApiHttpError(409, POSTED_GIFT_MUTATION_UNAVAILABLE_REASON);
    }
    if (raw === "refund_attempt_conflict") {
      throw new ApiHttpError(409, REFUND_ATTEMPT_CONFLICT_MESSAGE);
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
      `contribution_refund_attempt_claim_failed: ${error.message ?? "rpc error"}`,
    );
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    ClaimRefundAttemptLockedRow | null | undefined;
  if (!row || !isRecord(row)) {
    throw new Error(
      "contribution_refund_attempt_claim_failed: claimed row was not returned",
    );
  }

  return {
    attempt: mapContributionRefundAttempt(row),
    reused: row.reused === true,
    decisionRecorded: row.decision_recorded === true,
  };
}

export async function loadLineBasedRefundApprovalBlock(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  donationId: string;
}): Promise<LineBasedRefundApprovalBlock> {
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("state, provider_outcome")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.donationId);

  if (error) {
    throw new Error(
      `contribution_refund_attempt_load_failed: ${error.message}`,
    );
  }

  let hasReservedOrPending = false;
  const rows = (Array.isArray(data) ? data : []) as Array<{
    state?: unknown;
    provider_outcome?: unknown;
  }>;
  for (const row of rows) {
    const state = asString(row.state);
    const outcomeStatus = isRecord(row.provider_outcome)
      ? asString(row.provider_outcome.status)
      : null;
    if (
      state === "claimed" ||
      (state === "finalized" && outcomeStatus === "pending")
    ) {
      hasReservedOrPending = true;
    } else if (
      state === "finalized" &&
      outcomeStatus !== "failed" &&
      outcomeStatus !== "canceled"
    ) {
      return "refunded";
    }
  }

  return hasReservedOrPending ? "reserved_or_pending" : null;
}

export async function finalizeContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  providerOutcome: ContributionProviderOutcome;
}): Promise<ContributionRefundAttempt> {
  const timestamp = new Date().toISOString();
  const providerOutcome = sanitizeProviderOutcome(input.providerOutcome);
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .update({
      state: "finalized",
      provider_outcome: providerOutcome,
      provider_reference_id: providerOutcome.referenceId ?? null,
      finalized_at: timestamp,
      updated_at: timestamp,
    })
    .eq("tenant_id", input.attempt.tenantId)
    .eq("idempotency_key", input.attempt.idempotencyKey)
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(
      `contribution_refund_attempt_finalize_failed: ${error?.message ?? "missing row"}`,
    );
  }

  return mapContributionRefundAttempt(data as ContributionRefundAttemptRow);
}

export async function loadContributionRefundAttemptByProviderReference(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  providerReferenceId: string;
}): Promise<ContributionRefundAttempt | null> {
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("provider_reference_id", input.providerReferenceId)
    .maybeSingle();

  if (error) {
    throw new Error(
      `contribution_refund_attempt_provider_load_failed: ${error.message}`,
    );
  }

  return data
    ? mapContributionRefundAttempt(data as ContributionRefundAttemptRow)
    : null;
}

export async function linkPendingContributionRefundAttemptToCorrection(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  providerReferenceId: string;
  correctionId: string;
}): Promise<ContributionRefundAttempt> {
  const attempt = await loadContributionRefundAttemptByProviderReference(input);
  if (
    !attempt ||
    attempt.state !== "finalized" ||
    attempt.providerOutcome?.status !== "pending"
  ) {
    throw new Error("pending_contribution_refund_attempt_not_found");
  }

  if (attempt.correctionId === input.correctionId) {
    return attempt;
  }
  if (attempt.correctionId) {
    throw new Error("contribution_refund_attempt_correction_conflict");
  }

  const timestamp = new Date().toISOString();
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .update({ correction_id: input.correctionId, updated_at: timestamp })
    .eq("id", attempt.id)
    .eq("tenant_id", input.tenantId)
    .is("correction_id", null)
    .select("*")
    .maybeSingle();

  if (error || !data) {
    throw new Error(
      `contribution_refund_attempt_link_failed: ${error?.message ?? "missing row"}`,
    );
  }

  return mapContributionRefundAttempt(data as ContributionRefundAttemptRow);
}

export async function listAgedPendingContributionRefundAttempts(input: {
  supabaseAdmin: SupabaseAdmin;
  now?: Date;
}): Promise<ContributionRefundAttempt[]> {
  const now = input.now ?? new Date();
  const cutoff = new Date(
    now.getTime() - REFUND_RECONCILIATION_MIN_AGE_MS,
  ).toISOString();
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("*")
    .eq("state", "finalized")
    .eq("provider_outcome->>status", "pending")
    .not("provider_reference_id", "is", null)
    .lte("finalized_at", cutoff)
    .order("finalized_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(REFUND_RECONCILIATION_BATCH_SIZE);

  if (error) {
    throw new Error(
      `contribution_refund_attempt_pending_scan_failed: ${error.message}`,
    );
  }

  return ((data ?? []) as ContributionRefundAttemptRow[]).map(
    mapContributionRefundAttempt,
  );
}

export async function convergePendingContributionRefundWorkflow(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  providerOutcome: ContributionProviderOutcome & {
    status: "succeeded" | "failed";
  };
}): Promise<{ converged: boolean }> {
  // Terminal attempt outcomes are immutable. Duplicate or out-of-order
  // provider events may observe them again, but must never try to rewrite the
  // linked correction or fail because the pending compare-and-set matches no
  // row.
  if (
    !input.attempt.correctionId ||
    input.attempt.state !== "finalized" ||
    input.attempt.providerOutcome?.status !== "pending"
  ) {
    return { converged: false };
  }

  const correctionStatus =
    input.providerOutcome.status === "succeeded" ? "applied" : "failed";
  const { data: existingCorrection, error: correctionLoadError } =
    await input.supabaseAdmin
      .from("contribution_corrections")
      .select("id, status")
      .eq("id", input.attempt.correctionId)
      .eq("tenant_id", input.attempt.tenantId)
      .eq("donation_id", input.attempt.donationId)
      .maybeSingle();

  if (correctionLoadError || !isRecord(existingCorrection)) {
    throw new Error(
      `contribution_refund_correction_load_failed: ${correctionLoadError?.message ?? "missing row"}`,
    );
  }

  const existingStatus = asString(existingCorrection.status);
  if (existingStatus !== "pending" && existingStatus !== correctionStatus) {
    return { converged: false };
  }

  const timestamp = new Date().toISOString();
  const providerOutcome = sanitizeProviderOutcome(input.providerOutcome);

  if (existingStatus === "pending") {
    const correctionValues = {
      status: correctionStatus,
      provider_outcome: providerOutcome,
      applied_at: correctionStatus === "applied" ? timestamp : null,
      failed_at: correctionStatus === "failed" ? timestamp : null,
      updated_at: timestamp,
    };
    const { data: updatedCorrection, error: correctionUpdateError } =
      await input.supabaseAdmin
        .from("contribution_corrections")
        .update(correctionValues)
        .eq("id", input.attempt.correctionId)
        .eq("tenant_id", input.attempt.tenantId)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();

    if (correctionUpdateError || !updatedCorrection) {
      throw new Error(
        `contribution_refund_correction_converge_failed: ${correctionUpdateError?.message ?? "missing row"}`,
      );
    }
  }

  // Deliberately update the attempt second. If this write fails, its pending
  // provider outcome keeps the row in the recovery scan and the already-
  // terminal correction can be recognized on retry without being overwritten.
  const { data: updatedAttempt, error: attemptUpdateError } =
    await input.supabaseAdmin
      .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
      .update({ provider_outcome: providerOutcome, updated_at: timestamp })
      .eq("id", input.attempt.id)
      .eq("tenant_id", input.attempt.tenantId)
      .eq("correction_id", input.attempt.correctionId)
      .eq("provider_outcome->>status", "pending")
      .select("id")
      .maybeSingle();

  if (attemptUpdateError || !updatedAttempt) {
    throw new Error(
      `contribution_refund_attempt_converge_failed: ${attemptUpdateError?.message ?? "missing row"}`,
    );
  }

  return { converged: true };
}

export async function appendContributionOperationAuditEvent(input: {
  supabaseAdmin: SupabaseAdmin;
  event: ContributionOperationAuditEventInput;
}): Promise<string> {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_operation_audit_events")
    .insert({
      tenant_id: input.event.tenantId,
      actor_profile_id: input.event.actorProfileId,
      donation_id: input.event.contributionId,
      staged_gift_id: input.event.stagedGiftId ?? null,
      donor_id: input.event.donorId ?? null,
      correction_id: input.event.correctionId ?? null,
      operation: input.event.actionType,
      resource_type: "donation",
      resource_id: input.event.contributionId,
      source_surface: input.event.sourceSurface,
      reason: input.event.reason ?? null,
      before_snapshot: input.event.beforeSummary ?? {},
      after_snapshot: input.event.afterSummary ?? {},
      provider_outcome: input.event.providerOutcome ?? {},
      downstream_effects: input.event.downstreamEffects ?? {},
    })
    .select("id")
    .single();

  if (error || !isRecord(data)) {
    throw new Error(
      error?.message ?? "Failed to write contribution audit event.",
    );
  }

  return asString(data.id) ?? "";
}

export async function createContributionCorrectionRecord(input: {
  supabaseAdmin: SupabaseAdmin;
  correction: ContributionCorrectionRecordInput;
}): Promise<string> {
  const correctionStatus = input.correction.status ?? "applied";
  const { data, error } = await input.supabaseAdmin
    .from("contribution_corrections")
    .insert({
      tenant_id: input.correction.tenantId,
      donation_id: input.correction.contributionId,
      staged_gift_id: input.correction.stagedGiftId ?? null,
      correction_type: input.correction.correctionType,
      status: correctionStatus,
      reason: input.correction.reason,
      source_surface: input.correction.sourceSurface,
      actor_profile_id: input.correction.actorProfileId,
      before_summary: input.correction.beforeSummary ?? {},
      after_summary: input.correction.afterSummary ?? {},
      provider_outcome: input.correction.providerOutcome ?? {},
      // Only applied corrections carry an applied timestamp; pending and
      // failed records must not imply the change took effect (#265).
      applied_at:
        correctionStatus === "applied" ? new Date().toISOString() : null,
    })
    .select("id")
    .single();

  if (error || !isRecord(data)) {
    throw new Error(
      error?.message ?? "Failed to write contribution correction.",
    );
  }

  return asString(data.id) ?? "";
}
