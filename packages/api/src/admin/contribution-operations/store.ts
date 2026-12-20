import "./operations";
import { z } from "zod";

import { isFailedProviderOutcomeStatus } from "./types";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";

import type {
  ContributionCorrectionRecordInput,
  ContributionOperationAuditEventInput,
  ContributionProviderOutcome,
  RefundRecordContext,
} from "./types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { Json, Tables } from "@asym/database/types";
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
  approvalId?: string | null;
  parameters?: Stripe.RefundCreateParams;
};

const refundParametersSchema = z.looseObject({
  amount: z.number().optional(),
  charge: z.string().optional(),
  currency: z.string().optional(),
  customer: z.string().optional(),
  expand: z.array(z.string()).optional(),
  instructions_email: z.string().optional(),
  metadata: z
    .union([
      z.literal(""),
      z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
    ])
    .nullable()
    .optional(),
  origin: z.literal("customer_balance").optional(),
  payment_intent: z.string().optional(),
  reason: z
    .enum(["duplicate", "fraudulent", "requested_by_customer"])
    .optional(),
  refund_application_fee: z.boolean().optional(),
  reverse_transfer: z.boolean().optional(),
}) satisfies z.ZodType<Stripe.RefundCreateParams>;

const refundRecoveryContextSchema = z.looseObject({
  executionAuditId: z.string().optional(),
  legacy: z.boolean().optional(),
  charge: z
    .looseObject({ id: z.string(), amountRefunded: z.number() })
    .nullable()
    .optional(),
  needsPerson: z.boolean().optional(),
  auditPending: z.boolean().optional(),
  reason: z.string().optional(),
  approvalId: z.string().nullable().optional(),
  parameters: refundParametersSchema.optional(),
}) satisfies z.ZodType<RefundRecoveryContext>;

const refundAttemptKey = z.object({ id: z.string().min(1) });

const storedRefundAttemptSchema = refundAttemptKey.extend({
  requested_amount: z.int(),
  state: z.enum(["claimed", "finalized"]),
  recovery_context: refundRecoveryContextSchema.nullable().optional(),
});

const PROVIDERS = [
  "stripe",
  "resend",
  "twenty",
  "platform",
] as const satisfies readonly ContributionProviderOutcome["provider"][];

const textSchema = z.string();
const refundConfirmed = z.literal(true);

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

function textOrNull(value: Json | undefined): string | null {
  const text = textSchema.safeParse(value);

  return text.success ? text.data : null;
}

function mapStoredProviderOutcome(
  value: Json,
): ContributionProviderOutcome | null {
  if (!isRecord(value)) {
    return null;
  }

  const storedProvider = asString(value.provider);
  const provider = PROVIDERS.find((known) => known === storedProvider);
  const status = asString(value.status);

  if (provider === undefined || status === null) {
    return null;
  }

  const outcome: ContributionProviderOutcome = { provider, status };

  if (Object.hasOwn(value, "referenceId")) {
    outcome.referenceId = textOrNull(value.referenceId);
  }

  if (Object.hasOwn(value, "errorCode")) {
    outcome.errorCode = textOrNull(value.errorCode);
  }

  if (Object.hasOwn(value, "errorMessage")) {
    outcome.errorMessage = textOrNull(value.errorMessage);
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

  if (Object.hasOwn(outcome, "referenceId")) {
    sanitized.referenceId = outcome.referenceId ?? null;
  }

  if (Object.hasOwn(outcome, "errorCode")) {
    sanitized.errorCode = outcome.errorCode ?? null;
  }

  if (Object.hasOwn(outcome, "errorMessage")) {
    const isFailedOutcome = isFailedProviderOutcomeStatus(outcome.status);

    const hasPlatformGeneratedMessage =
      outcome.status === "local_update_failed" ||
      (outcome.errorCode !== null &&
        outcome.errorCode !== undefined &&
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

type LegacyRefundReviewItem =
  | ContributionRefundAttempt
  | { id: string | null; error: Error };

function readContributionRefundAttempt(
  row: Tables<"contribution_refund_attempts">,
): LegacyRefundReviewItem {
  const stored = storedRefundAttemptSchema.safeParse(row);

  if (!stored.success) {
    const key = refundAttemptKey.safeParse(row);

    return {
      id: key.success ? key.data.id : null,
      error: new Error("contribution_refund_attempt_row_invalid"),
    };
  }

  return {
    id: row.id,
    tenantId: row.tenant_id,
    donationId: row.donation_id,
    idempotencyKey: row.idempotency_key,
    requestedAmount: stored.data.requested_amount,
    state: stored.data.state,
    providerOutcome: mapStoredProviderOutcome(row.provider_outcome),
    recoveryContext: stored.data.recovery_context ?? null,
    providerReferenceId: row.provider_reference_id,
    correctionId: row.correction_id ?? null,
    claimedAt: row.claimed_at,
    finalizedAt: row.finalized_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function requireRefundAttempt(
  item: LegacyRefundReviewItem,
): ContributionRefundAttempt {
  if ("error" in item) {
    throw item.error;
  }

  return item;
}

function mapContributionRefundAttempt(
  row: Tables<"contribution_refund_attempts">,
): ContributionRefundAttempt {
  return requireRefundAttempt(readContributionRefundAttempt(row));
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

  const attempt = mapContributionRefundAttempt(data);

  assertRefundAttemptMatches(attempt, input);

  return attempt;
}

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

export async function noteContributionRefundRecovery(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  reason: string;
  needsPerson: boolean;
}) {
  const { data, error } = await input.supabaseAdmin.rpc(
    "note_contribution_refund_recovery",
    {
      p_tenant_id: input.attempt.tenantId,
      p_attempt_id: input.attempt.id,
      p_expected_updated_at: input.attempt.updatedAt,
      p_reason: input.reason,
      p_needs_person: input.needsPerson,
    },
  );

  if (error) {
    throw new Error(error.message ?? "Could not record refund recovery.");
  }

  return refundConfirmed.safeParse(data).success;
}

export async function isContributionRefundReplayCurrent(
  supabaseAdmin: SupabaseAdmin,
  attempt: ContributionRefundAttempt,
) {
  const { data, error } = await supabaseAdmin.rpc(
    "contribution_refund_replay_current",
    {
      p_tenant_id: attempt.tenantId,
      p_attempt_id: attempt.id,
      p_expected_updated_at: attempt.updatedAt,
    },
  );

  if (error) {
    throw new Error(error.message ?? "Could not confirm the refund decision.");
  }

  return refundConfirmed.safeParse(data).success;
}

export async function advanceContributionRefundAttempt(input: {
  supabaseAdmin: SupabaseAdmin;
  attempt: ContributionRefundAttempt;
  parameters?: Stripe.RefundCreateParams;
  charge?: RefundRecoveryContext["charge"];
}): Promise<ContributionRefundAttempt | null> {
  const parameters = input.parameters ?? null;
  const charge = input.charge ?? null;

  const { data, error } = await input.supabaseAdmin.rpc(
    "advance_contribution_refund_attempt",
    rpcArgs("advance_contribution_refund_attempt", {
      p_tenant_id: input.attempt.tenantId,
      p_attempt_id: input.attempt.id,
      p_expected_updated_at: input.attempt.updatedAt,
      p_parameters: parameters === null ? null : toJsonObject(parameters),
      p_charge_snapshot: charge === null ? null : toJsonObject(charge),
    }),
  );

  if (error) {
    throw new Error(error.message ?? "Refund ownership check failed.");
  }

  const row = Array.isArray(data) ? data[0] : data;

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
  const holderContext = input.holderContext ?? null;

  const { data, error } = await input.supabaseAdmin.rpc(
    "finalize_contribution_refund_attempt_locked",
    rpcArgs("finalize_contribution_refund_attempt_locked", {
      p_tenant_id: input.attempt.tenantId,
      p_idempotency_key: input.attempt.idempotencyKey,
      p_expected_updated_at: input.attempt.updatedAt,
      p_provider_outcome: toJsonObject(providerOutcome),
      p_recovered: input.recovered ?? false,
      p_holder_context:
        holderContext === null ? null : toJsonObject(holderContext),
      p_provider_reference_id: providerOutcome.referenceId ?? null,
    }),
  );

  if (error) {
    throw new Error(
      `contribution_refund_attempt_finalize_failed: ${error.message ?? "rpc error"}`,
    );
  }

  const row = Array.isArray(data) ? data[0] : data;

  if (!row || !isRecord(row)) {
    throw new Error("contribution_refund_attempt_finalize_failed: missing row");
  }

  return {
    attempt: mapContributionRefundAttempt(row),
    applied: refundConfirmed.safeParse(row.applied).success,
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
  const { data, error } = await input.supabaseAdmin.rpc(
    "release_contribution_refund_claim_locked",
    rpcArgs("release_contribution_refund_claim_locked", {
      p_tenant_id: input.attempt.tenantId,
      p_idempotency_key: input.attempt.idempotencyKey,
      p_expected_updated_at: input.attempt.updatedAt,
      p_correction_request_id: input.correctionRequestId ?? null,
    }),
  );

  if (error) {
    throw new Error(
      `contribution_refund_attempt_release_failed: ${error.message ?? "rpc error"}`,
    );
  }

  return refundConfirmed.safeParse(data).success;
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

  return data ? mapContributionRefundAttempt(data) : null;
}

export async function listLegacyRefundsForReview(input: {
  supabaseAdmin: SupabaseAdmin;
  afterId: string | null;
  cutoff: string;
}): Promise<LegacyRefundReviewItem[]> {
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

  return (data ?? []).map(readContributionRefundAttempt);
}

type MarkedLegacyRefund = Pick<
  Tables<"contribution_refund_attempts">,
  "id" | "tenant_id" | "donation_id" | "updated_at" | "recovery_context"
>;

const MARKED_LEGACY_REFUND_COLUMNS =
  "id, tenant_id, donation_id, updated_at, recovery_context";

async function finishLegacyRefundReviewAudit(
  supabaseAdmin: SupabaseAdmin,
  marked: MarkedLegacyRefund,
  fallbackReason: string,
): Promise<boolean> {
  const stored = marked.recovery_context;

  if (!isRecord(stored) || stored.auditPending !== true) {
    throw new Error("Could not preserve the legacy refund for review.");
  }

  const reason = textOrNull(stored.reason) ?? fallbackReason;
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
    Object.entries(stored).filter(([key]) => key !== "auditPending"),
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
  attempt: LegacyRefundReviewItem;
}): Promise<boolean> {
  const { supabaseAdmin } = input;
  const attempt = requireRefundAttempt(input.attempt);

  const reason =
    "Legacy refund requires staff reconciliation against the original payment. Do not resend.";

  if (attempt.state === "claimed") {
    return await noteContributionRefundRecovery({
      supabaseAdmin,
      attempt,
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

  return await finishLegacyRefundReviewAudit(supabaseAdmin, data, reason);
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

  const { data, error } = await input.supabaseAdmin.rpc(
    "converge_contribution_refund_attempt_locked",
    rpcArgs("converge_contribution_refund_attempt_locked", {
      p_tenant_id: input.attempt.tenantId,
      p_attempt_id: input.attempt.id,
      p_provider_outcome: toJsonObject(providerOutcome),
      p_correction_id: input.attempt.correctionId ?? null,
    }),
  );

  if (error) {
    throw new Error(
      `contribution_refund_attempt_converge_failed: ${error.message ?? "rpc error"}`,
    );
  }

  return { converged: refundConfirmed.safeParse(data).success };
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
