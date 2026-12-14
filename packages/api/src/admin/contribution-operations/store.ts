import { POSTED_GIFT_MUTATION_UNAVAILABLE_REASON } from "./action-availability";
import type { LineBasedRefundApprovalBlock } from "./action-availability";
import "./operations";
import { isFailedProviderOutcomeStatus } from "./types";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";

import type {
  ContributionCorrectionRecordInput,
  ContributionOperationAuditEventInput,
  ContributionProviderOutcome,
  RefundRecordContext,
  CorrectionRequestApprovalContext,
} from "./types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";
import type Stripe from "stripe";

type SupabaseAdmin = AdminSupabaseClient;

const LEGACY_REFUND_REVIEW_STATUSES = [
  "pending",
  "requires_action",
  "unknown",
  "local_update_failed",
];

const CONTRIBUTION_REFUND_ATTEMPTS_TABLE = "contribution_refund_attempts";
export const REFUND_RECONCILIATION_BATCH_SIZE = 25;
export const REFUND_CLAIM_SWEEP_MIN_AGE_MS = 15 * 60 * 1000;

const REFUND_ATTEMPT_CONFLICT_MESSAGE =
  "This idempotency key is already assigned to another refund request.";

const REDACTED_PROVIDER_ERROR_MESSAGE =
  "Provider action failed. Check provider logs for details.";

const PLATFORM_GENERATED_ERROR_CODES: ReadonlySet<string> = new Set([
  "local_update_failed",
  "refund_exceeds_provider_remaining",
  "refund_claim_expired_uncreated",
]);

type RefundRecoveryContext = {
  executionAuditId?: string;
  legacy?: boolean;
  charge?: { id: string; amountRefunded: number } | null;
  needsPerson?: boolean;
  auditPending?: boolean;
  reason?: string;
  approvalId: string | null;
  parameters?: Stripe.RefundCreateParams;
};

interface ContributionRefundAttemptRow {
  id: string;
  tenant_id: string;
  donation_id: string;
  idempotency_key: string;
  requested_amount: number;
  state: "claimed" | "finalized";
  provider_outcome: unknown;
  recovery_context?: RefundRecoveryContext | null;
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
  recoveryContext?: RefundRecoveryContext | null;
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
  return Object.hasOwn(value, key);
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
    recoveryContext: row.recovery_context ?? null,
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

export { loadContributionDetailFromSupabase } from "./operations";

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
    error: { code?: string; message?: string; details?: string } | null;
  }>;
};

export function refundInProgress(context?: RefundRecoveryContext | null) {
  if (context?.needsPerson) {
    return new ApiHttpError(
      409,
      `This refund needs staff review. ${context.reason ?? "Posting remains blocked."}`,
    );
  }

  return new ApiHttpError(
    409,
    "This refund is in progress. Its provider outcome will be checked automatically.",
  );
}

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

    if (
      error.code === "23514" &&
      raw === "Refund exceeds the unreserved balance."
    ) {
      throw new ApiHttpError(409, raw);
    }

    if (raw === "gift_refund_needs_review") {
      throw refundInProgress({
        approvalId: null,
        needsPerson: true,
        reason: error.details,
      });
    }

    if (raw === "gift_refund_still_unresolved") {
      throw new ApiHttpError(
        409,
        "A refund of this gift is still being confirmed.",
      );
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
    | ClaimRefundAttemptLockedRow
    | null
    | undefined;

  if (!row || !isRecord(row)) {
    throw new Error(
      "contribution_refund_attempt_claim_failed: claimed row was not returned",
    );
  }

  if (row.reused && row.state === "claimed") {
    throw refundInProgress(row.recovery_context);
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
  recentAuditEvents?: {
    operation?: unknown;
    reason?: unknown;
    downstream_effects?: unknown;
  }[];
}): Promise<LineBasedRefundApprovalBlock> {
  const { data, error } = await input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("id, state, provider_outcome, recovery_context")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.donationId);

  if (error) {
    throw new Error(
      `contribution_refund_attempt_load_failed: ${error.message}`,
    );
  }

  let hasReservedOrPending = false;
  const claimedIds = new Set<string>();
  let recoveryReason: string | undefined;

  const rows = Array.isArray(data) ? data : [];

  for (const row of rows) {
    const state = asString(row.state);

    const outcomeStatus = isRecord(row.provider_outcome)
      ? asString(row.provider_outcome.status)
      : null;

    const recoveryContext = isRecord(row.recovery_context)
      ? row.recovery_context
      : null;

    const recoveryNeedsPerson = Boolean(recoveryContext?.needsPerson);
    const recoveryReasonValue = asString(recoveryContext?.reason);

    if (
      recoveryNeedsPerson &&
      recoveryReasonValue &&
      (state === "claimed" ||
        (outcomeStatus &&
          LEGACY_REFUND_REVIEW_STATUSES.includes(outcomeStatus)))
    ) {
      return { recoveryReason: recoveryReasonValue };
    }

    if (
      state === "claimed" ||
      (state === "finalized" &&
        (outcomeStatus === "pending" || outcomeStatus === "requires_action"))
    ) {
      hasReservedOrPending = true;

      if (state === "claimed" && row.id) {
        claimedIds.add(row.id);

        if (recoveryReasonValue) {
          recoveryReason = recoveryReasonValue;
        }
      }
    } else if (
      state === "finalized" &&
      outcomeStatus !== "failed" &&
      outcomeStatus !== "canceled"
    ) {
      return "refunded";
    }
  }

  if (recoveryReason) {
    return { recoveryReason };
  }

  for (const event of input.recentAuditEvents ?? []) {
    if (
      event.operation !== "refund" ||
      typeof event.reason !== "string" ||
      !isRecord(event.downstream_effects)
    ) {
      continue;
    }

    const id = event.downstream_effects.refundAttemptId;

    if (typeof id === "string" && claimedIds.has(id)) {
      return { recoveryReason: event.reason };
    }
  }

  return hasReservedOrPending ? "reserved_or_pending" : null;
}

type FinalizeRefundAttemptLockedRow = ContributionRefundAttemptRow & {
  applied?: boolean;
  reason?: string;
};

type RefundAttemptMutationRpcClient = {
  rpc(
    fn:
      | "contribution_refund_replay_current"
      | "note_contribution_refund_recovery"
      | "advance_contribution_refund_attempt"
      | "finalize_contribution_refund_attempt_locked"
      | "release_contribution_refund_claim_locked"
      | "converge_contribution_refund_attempt_locked",
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export async function noteContributionRefundRecovery(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  reason: string;
  needsPerson: boolean;
}) {
  const { data, error } = await (
    input.supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("note_contribution_refund_recovery", {
    p_tenant_id: input.attempt.tenantId,
    p_attempt_id: input.attempt.id,
    p_expected_updated_at: input.attempt.updatedAt,
    p_reason: input.reason,
    p_needs_person: input.needsPerson,
  });

  if (error) {
    throw new Error(error.message ?? "Could not record refund recovery.");
  }

  return data === true;
}

export async function isContributionRefundReplayCurrent(
  supabaseAdmin: SupabaseAdmin,
  attempt: ContributionRefundAttempt,
) {
  const { data, error } = await (
    supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("contribution_refund_replay_current", {
    p_tenant_id: attempt.tenantId,
    p_attempt_id: attempt.id,
    p_expected_updated_at: attempt.updatedAt,
  });

  if (error) {
    throw new Error(error.message ?? "Could not confirm the refund decision.");
  }

  return data === true;
}

export async function advanceContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  parameters?: Stripe.RefundCreateParams;
  charge?: RefundRecoveryContext["charge"];
}): Promise<ContributionRefundAttempt | null> {
  const { data, error } = await (
    input.supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("advance_contribution_refund_attempt", {
    p_tenant_id: input.attempt.tenantId,
    p_attempt_id: input.attempt.id,
    p_expected_updated_at: input.attempt.updatedAt,
    p_parameters: input.parameters ?? null,
    p_charge_snapshot: input.charge ?? null,
  });

  if (error) {
    throw new Error(error.message ?? "Refund ownership check failed.");
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | ContributionRefundAttemptRow
    | undefined;

  return row ? mapContributionRefundAttempt(row) : null;
}

export async function finalizeContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  providerOutcome: ContributionProviderOutcome;
  recovered?: boolean;
  holderContext?: RefundRecordContext;
}): Promise<{
  attempt: ContributionRefundAttempt;
  applied: boolean;
  reason: "finalized" | "already_finalized" | "claim_superseded";
}> {
  const providerOutcome = sanitizeProviderOutcome(input.providerOutcome);

  const { data, error } = await (
    input.supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("finalize_contribution_refund_attempt_locked", {
    p_tenant_id: input.attempt.tenantId,
    p_idempotency_key: input.attempt.idempotencyKey,
    p_expected_updated_at: input.attempt.updatedAt,
    p_provider_outcome: providerOutcome,
    p_recovered: input.recovered ?? false,
    p_holder_context: input.holderContext ?? null,
    p_provider_reference_id: providerOutcome.referenceId ?? null,
  });

  if (error) {
    throw new Error(
      `contribution_refund_attempt_finalize_failed: ${error.message ?? "rpc error"}`,
    );
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | FinalizeRefundAttemptLockedRow
    | null
    | undefined;

  if (!row || !isRecord(row)) {
    throw new Error("contribution_refund_attempt_finalize_failed: missing row");
  }

  return {
    attempt: mapContributionRefundAttempt(row),
    applied: row.applied === true,
    reason:
      row.reason === "already_finalized" || row.reason === "claim_superseded"
        ? row.reason
        : "finalized",
  };
}

export async function releaseContributionRefundClaim(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  correctionRequestId?: string | null;
}): Promise<boolean> {
  const { data, error } = await (
    input.supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("release_contribution_refund_claim_locked", {
    p_tenant_id: input.attempt.tenantId,
    p_idempotency_key: input.attempt.idempotencyKey,
    p_expected_updated_at: input.attempt.updatedAt,
    p_correction_request_id: input.correctionRequestId ?? null,
  });

  if (error) {
    throw new Error(
      `contribution_refund_attempt_release_failed: ${error.message ?? "rpc error"}`,
    );
  }

  return data === true;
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

  if (attempt?.correctionId === input.correctionId) {
    return attempt;
  }

  const outcomeStatus = attempt?.providerOutcome?.status;

  if (
    !attempt ||
    attempt.state !== "finalized" ||
    (outcomeStatus !== "pending" && outcomeStatus !== "requires_action")
  ) {
    throw new Error("pending_contribution_refund_attempt_not_found");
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

export async function listLegacyRefundsForReview(input: {
  supabaseAdmin: SupabaseAdmin;
  afterId: string | null;
  cutoff: string;
}): Promise<ContributionRefundAttempt[]> {
  let query = input.supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .select("*")
    .or(
      `state.eq.claimed,and(state.eq.finalized,provider_outcome->>status.in.(${LEGACY_REFUND_REVIEW_STATUSES.join(",")}))`,
    )
    .or(
      "recovery_context->>needsPerson.is.null,recovery_context->>auditPending.eq.true",
    )
    .lte("updated_at", input.cutoff)
    .order("id", { ascending: true })
    .limit(REFUND_RECONCILIATION_BATCH_SIZE);

  if (input.afterId) {
    query = query.gt("id", input.afterId);
  }

  const { data, error } = await query;

  if (error) {
    throw new Error("Could not read legacy refunds for review.");
  }

  return ((data ?? []) as ContributionRefundAttemptRow[]).map(
    mapContributionRefundAttempt,
  );
}

type MarkedLegacyRefund = {
  id: string;
  tenant_id: string;
  donation_id: string;
  updated_at: string;
  recovery_context: Record<string, unknown> | null;
};

const MARKED_LEGACY_REFUND_COLUMNS =
  "id, tenant_id, donation_id, updated_at, recovery_context";

async function finishLegacyRefundReviewAudit(
  supabaseAdmin: SupabaseAdmin,
  marked: MarkedLegacyRefund,
  reason: string,
): Promise<boolean> {
  const eventKind = "legacy_refund_review_handoff";

  const inserted = await supabaseAdmin
    .from("contribution_operation_audit_events")
    .insert({
      id: marked.id,
      tenant_id: marked.tenant_id,
      donation_id: marked.donation_id,
      resource_id: marked.donation_id,
      resource_type: "donation",
      operation: "refund",
      source_surface: "automation",
      actor_profile_id: null,
      reason,
      downstream_effects: {
        eventKind,
        refundAttemptId: marked.id,
        needsPerson: true,
      },
    });

  if (inserted.error) {
    if (inserted.error.code !== "23505") {
      throw new Error("Could not record the legacy refund review.");
    }

    const existing = await supabaseAdmin
      .from("contribution_operation_audit_events")
      .select("id")
      .eq("id", marked.id)
      .eq("tenant_id", marked.tenant_id)
      .eq("donation_id", marked.donation_id)
      .eq("operation", "refund")
      .eq("source_surface", "automation")
      .eq("downstream_effects->>eventKind", eventKind)
      .eq("downstream_effects->>refundAttemptId", marked.id)
      .maybeSingle();

    if (existing.error || !existing.data) {
      throw new Error("Could not verify the legacy refund review.");
    }
  }

  const context = Object.fromEntries(
    Object.entries(marked.recovery_context ?? {}).filter(
      ([key]) => key !== "auditPending",
    ),
  );

  const { error } = await supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .update({
      recovery_context: toJsonObject(context),
      updated_at: new Date().toISOString(),
    })
    .eq("tenant_id", marked.tenant_id)
    .eq("id", marked.id)
    .eq("updated_at", marked.updated_at)
    .select("id")
    .maybeSingle();

  if (error) {
    throw new Error("Could not finish the legacy refund review.");
  }

  return true;
}

export async function adoptLegacyRefundForReview(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
}): Promise<boolean> {
  const { attempt, supabaseAdmin } = input;

  const reason =
    "Legacy refund requires staff reconciliation against the original payment. Do not resend.";

  if (attempt.state === "claimed") {
    return await noteContributionRefundRecovery({
      ...input,
      reason,
      needsPerson: true,
    });
  }

  const pending = attempt.recoveryContext?.auditPending === true;

  let claim = supabaseAdmin
    .from(CONTRIBUTION_REFUND_ATTEMPTS_TABLE)
    .update(
      pending
        ? { updated_at: new Date().toISOString() }
        : {
            recovery_context: toJsonObject({
              ...attempt.recoveryContext,
              needsPerson: true,
              reason,
              auditPending: true,
            }),
            updated_at: new Date().toISOString(),
          },
    )
    .eq("tenant_id", attempt.tenantId)
    .eq("id", attempt.id)
    .eq("state", "finalized")
    .eq("updated_at", attempt.updatedAt);

  claim = pending
    ? claim.eq("recovery_context->>auditPending", "true")
    : claim
        .in("provider_outcome->>status", LEGACY_REFUND_REVIEW_STATUSES)
        .is("recovery_context->>needsPerson", null);

  const { data, error } = await claim
    .select(MARKED_LEGACY_REFUND_COLUMNS)
    .maybeSingle();

  if (error) {
    throw new Error("Could not preserve the legacy refund for review.");
  }

  if (data === null) {
    return false;
  }

  const marked = data as unknown as MarkedLegacyRefund;
  const recordedReason = marked.recovery_context?.reason;

  return await finishLegacyRefundReviewAudit(
    supabaseAdmin,
    marked,
    typeof recordedReason === "string" ? recordedReason : reason,
  );
}

export async function convergePendingContributionRefundWorkflow(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  providerOutcome: ContributionProviderOutcome & {
    status:
      | "succeeded"
      | "local_update_failed"
      | "failed"
      | "canceled"
      | "requires_action";
  };
}): Promise<{ converged: boolean }> {
  // Terminal attempt outcomes are immutable. Duplicate or out-of-order
  // provider events may observe them again, but must never try to rewrite the
  // linked correction or fail because the pending compare-and-set matches no
  // row.
  const currentStatus = input.attempt.providerOutcome?.status;

  if (
    input.attempt.state !== "finalized" ||
    (currentStatus !== "pending" && currentStatus !== "requires_action")
  ) {
    return { converged: false };
  }

  const providerOutcome = sanitizeProviderOutcome(input.providerOutcome);

  const { data, error } = await (
    input.supabaseAdmin as unknown as RefundAttemptMutationRpcClient
  ).rpc("converge_contribution_refund_attempt_locked", {
    p_tenant_id: input.attempt.tenantId,
    p_attempt_id: input.attempt.id,
    p_provider_outcome: providerOutcome,
    p_correction_id: input.attempt.correctionId ?? null,
  });

  if (error) {
    throw new Error(
      `contribution_refund_attempt_converge_failed: ${error.message ?? "rpc error"}`,
    );
  }

  return { converged: data === true };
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
      before_snapshot: toJsonObject(input.event.beforeSummary ?? {}),
      after_snapshot: toJsonObject(input.event.afterSummary ?? {}),
      provider_outcome: toJsonObject(input.event.providerOutcome ?? {}),
      downstream_effects: toJsonObject(input.event.downstreamEffects ?? {}),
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
      before_summary: toJsonObject(input.correction.beforeSummary ?? {}),
      after_summary: toJsonObject(input.correction.afterSummary ?? {}),
      provider_outcome: toJsonObject(input.correction.providerOutcome ?? {}),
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
