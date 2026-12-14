import {
  chargeRefundEvidence,
  getStripeObjectId,
} from "./charge-refund-evidence";
import type { ChargeRefundReader } from "./charge-refund-evidence";
import {
  adoptLegacyRefundForReview,
  advanceContributionRefundAttempt,
  noteContributionRefundRecovery,
  isContributionRefundReplayCurrent,
  releaseContributionRefundClaim,
  convergePendingContributionRefundWorkflow,
  finalizeContributionRefundAttempt,
  loadContributionRefundAttemptByProviderReference,
} from "../admin/contribution-operations/store";
import type { ContributionRefundAttempt } from "../admin/contribution-operations/store";
import { markStagedGiftRefunded } from "../giving/staged-gifts";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { TablesUpdate } from "@asym/database/types";
import type Stripe from "stripe";

export { getStripeObjectId } from "./charge-refund-evidence";

export const REFUND_LOCAL_MATCH_FAILED =
  "The Stripe refund succeeded but no local donation record matched the refunded charge. Reconcile the gift against the provider reference.";

export interface StripeRefundOutcome {
  action: string;
  donationId?: string;
  handled: boolean;
  mutated?: boolean;
  paymentIntentId?: string;
  providerRefundId?: string;
  reason?: string;
  stagedGiftId?: string | null;
  tenantId?: string | null;
}

interface LegacyDonationRow {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number;
  currency: string | null;
  status: string;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  stripe_refund_ids: string[] | null;
  refund_amount: number | null;
  refunded_at: string | null;
}

async function findDonationByPaymentIntentId(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  paymentIntentId: string,
) {
  const { data, error } = await supabaseAdmin
    .from("donations")
    .select(
      "id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, stripe_payment_intent_id, stripe_charge_id, stripe_refund_ids, refund_amount, refunded_at",
    )
    .eq("tenant_id", tenantId)
    .eq("intake_format", "legacy_header")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? null) as LegacyDonationRow | null;
}

async function updateDonation(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  donationId: string,
  values: TablesUpdate<"donations">,
) {
  const { error } = await supabaseAdmin
    .from("donations")
    .update(values)
    .eq("id", donationId)
    .eq("tenant_id", tenantId);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Refund IDs are provider proof pointers. If pagination cannot establish coverage,
 * retain the stored IDs, the original charge's embedded IDs and the caller's
 * known refund. The charge supplies the absolute refunded amount in either case.
 */
export function mergeStripeRefundIds(input: {
  existingIds: readonly string[] | null | undefined;
  charge: Stripe.Charge;
  knownRefundIds?: readonly string[];
  verifiedIds?: readonly string[] | null;
}): string[] {
  const reported =
    input.verifiedIds ??
    (input.charge.refunds?.data ?? []).map(getStripeObjectId);

  return [
    ...new Set(
      [
        ...(input.existingIds ?? []),
        ...reported,
        ...(input.knownRefundIds ?? []),
      ].filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
}

export async function applyRefundedChargeToDonation(
  supabaseAdmin: AdminSupabaseClient,
  charge: Stripe.Charge,
  options: {
    tenantId: string;
    knownRefundIds?: readonly string[];
    stripe?: ChargeRefundReader;
  },
): Promise<StripeRefundOutcome> {
  const paymentIntentId = getStripeObjectId(charge.payment_intent);

  if (!paymentIntentId) {
    return {
      action: "charge_refund_missing_payment_intent",
      handled: true,
      reason: "Stripe charge did not include a payment intent.",
    } satisfies StripeRefundOutcome;
  }

  const donation = await findDonationByPaymentIntentId(
    supabaseAdmin,
    options.tenantId,
    paymentIntentId,
  );

  if (!donation) {
    return {
      action: "charge_refund_not_matched",
      handled: true,
      paymentIntentId,
      reason: "No donation matched the refunded Stripe charge.",
    } satisfies StripeRefundOutcome;
  }

  const evidence = await chargeRefundEvidence(
    charge,
    options.knownRefundIds ?? [],
    async () => {
      if (!options.stripe) {
        throw new Error("No Stripe client supplied.");
      }

      return options.stripe;
    },
  );

  const refundAmount = evidence.amount;
  const isFullRefund = refundAmount >= donation.amount;
  const status = isFullRefund ? "refunded" : donation.status;
  const previousIds = donation.stripe_refund_ids ?? [];

  const ids = mergeStripeRefundIds({
    existingIds: previousIds,
    charge,
    knownRefundIds: options.knownRefundIds,
    verifiedIds: evidence.ids,
  });

  const changed =
    donation.refund_amount !== refundAmount ||
    donation.status !== status ||
    donation.stripe_charge_id !== charge.id ||
    (refundAmount > 0 ? !donation.refunded_at : !!donation.refunded_at) ||
    ids.length !== previousIds.length ||
    ids.some((id, index) => id !== previousIds[index]);

  if (changed) {
    const timestamp = new Date().toISOString();
    await updateDonation(supabaseAdmin, options.tenantId, donation.id, {
      refund_amount: refundAmount,
      refunded_at:
        refundAmount > 0
          ? donation.refund_amount === refundAmount
            ? (donation.refunded_at ?? timestamp)
            : timestamp
          : null,
      status,
      stripe_charge_id: charge.id,
      stripe_refund_ids: ids,
      updated_at: timestamp,
    });
  }

  const stagedGift = await markStagedGiftRefunded({
    supabaseAdmin,
    donationId: donation.id,
    tenantId: options.tenantId,
    stripeChargeId: charge.id,
    fullRefund: isFullRefund,
    refundAmount,
    refundIds: ids,
  });

  return {
    action: isFullRefund ? "charge_refunded" : "charge_partially_refunded",
    donationId: donation.id,
    handled: true,
    mutated: changed,
    paymentIntentId,
    stagedGiftId: stagedGift?.id ?? null,
    tenantId: options.tenantId,
  } satisfies StripeRefundOutcome;
}

interface StripeRefundReconciliationApi {
  events?: Pick<Stripe["events"], "list">;
  refunds: {
    create?: StripeRefundsApi["refunds"]["create"];
    retrieve(
      id: string,
      params?: Stripe.RefundRetrieveParams,
    ): Promise<Stripe.Refund>;
    list?: (
      params?: Stripe.RefundListParams,
    ) => Promise<Stripe.ApiList<Stripe.Refund>>;
  };
  charges: {
    retrieve(id: string): Promise<Stripe.Charge>;
  };
}

const IN_PROGRESS_REFUND_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "requires_action",
]);

export async function reconcileStripeRefundLifecycle(params: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  refund: Stripe.Refund;
  stripe?: StripeRefundReconciliationApi;
}): Promise<StripeRefundOutcome> {
  const { supabaseAdmin, tenantId, refund } = params;

  const attempt = await loadContributionRefundAttemptByProviderReference({
    supabaseAdmin,
    tenantId,
    providerReferenceId: refund.id,
  });

  if (!attempt) {
    return {
      action: "refund_attempt_not_matched",
      handled: true,
      providerRefundId: refund.id,
      reason: "No pending contribution refund matched the Stripe refund.",
    };
  }

  if (
    attempt.providerOutcome &&
    !IN_PROGRESS_REFUND_STATUSES.has(attempt.providerOutcome.status)
  ) {
    return {
      action: "refund_already_reconciled",
      donationId: attempt.donationId,
      handled: true,
      providerRefundId: refund.id,
    };
  }

  if (
    refund.status !== "succeeded" &&
    refund.status !== "failed" &&
    refund.status !== "canceled"
  ) {
    if (
      attempt.providerOutcome?.status === "pending" &&
      refund.status === "requires_action"
    ) {
      await convergePendingContributionRefundWorkflow({
        supabaseAdmin,
        attempt,
        providerOutcome: {
          provider: "stripe",
          status: "requires_action",
          referenceId: refund.id,
        },
      });
    }

    return {
      action: "refund_pending",
      donationId: attempt.donationId,
      handled: true,
      providerRefundId: refund.id,
    };
  }

  if (refund.status !== "succeeded") {
    const terminalStatus = refund.status === "canceled" ? "canceled" : "failed";
    await convergePendingContributionRefundWorkflow({
      supabaseAdmin,
      attempt,
      providerOutcome: {
        provider: "stripe",
        status: terminalStatus,
        referenceId: refund.id,
        errorCode: refund.failure_reason ?? refund.status ?? "refund_failed",
        errorMessage: `Stripe reported refund status ${refund.status ?? "failed"}.`,
      },
    });

    return {
      action:
        terminalStatus === "canceled" ? "refund_canceled" : "refund_failed",
      donationId: attempt.donationId,
      handled: true,
      providerRefundId: refund.id,
    };
  }

  let localOutcome: StripeRefundOutcome | undefined;
  let localFailure: string | undefined;

  try {
    const stripe = params.stripe;
    let charge = typeof refund.charge === "object" ? refund.charge : null;

    if (!charge) {
      const chargeId = getStripeObjectId(refund.charge);

      if (!chargeId) {
        throw new Error(
          "Stripe refund did not identify a charge to reconcile.",
        );
      }

      if (!stripe) {
        throw new Error("No charge evidence supplied.");
      }

      charge = await stripe.charges.retrieve(chargeId);
    }

    localOutcome = await applyRefundedChargeToDonation(supabaseAdmin, charge, {
      tenantId,
      knownRefundIds: [refund.id],
      stripe,
    });

    if (
      localOutcome.action === "charge_refund_missing_payment_intent" ||
      localOutcome.action === "charge_refund_not_matched"
    ) {
      localFailure = REFUND_LOCAL_MATCH_FAILED;
    }
  } catch {
    localFailure =
      "The provider refund succeeded but the local update failed. Reconcile this gift against the provider reference.";
  }

  const { converged } = await convergePendingContributionRefundWorkflow({
    supabaseAdmin,
    attempt,
    providerOutcome: {
      provider: "stripe",
      status: localFailure ? "local_update_failed" : "succeeded",
      referenceId: refund.id,
      ...(localFailure
        ? { errorCode: "local_update_failed", errorMessage: localFailure }
        : {}),
    },
  });

  if (localFailure) {
    return {
      action: converged
        ? "refund_local_update_failed"
        : "refund_already_reconciled",
      handled: true,
      donationId: attempt.donationId,
      providerRefundId: refund.id,
    };
  }

  return {
    ...localOutcome,
    handled: true,
    action: "refund_succeeded",
    providerRefundId: refund.id,
  };
}

export async function reconcileStripeRefundByProviderId(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  providerRefundId: string;
}) {
  const attempt = await loadContributionRefundAttemptByProviderReference({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    providerReferenceId: input.providerRefundId,
  });

  if (
    attempt?.state === "finalized" &&
    attempt.providerOutcome &&
    ["pending", "requires_action"].includes(attempt.providerOutcome.status)
  ) {
    await adoptLegacyRefundForReview({
      supabaseAdmin: input.supabaseAdmin,
      attempt,
    });
  }
}

async function findProviderRefundForClaimedAttempt(params: {
  stripe: StripeRefundReconciliationApi;
  paymentIntentId: string | null;
  chargeId: string | null;
  attempt: ContributionRefundAttempt;
}): Promise<Stripe.Refund | null> {
  if (!params.stripe.refunds.list) {
    throw new Error("Stripe client cannot list refunds for claim recovery.");
  }

  const target: Pick<Stripe.RefundListParams, "payment_intent" | "charge"> =
    params.paymentIntentId
      ? { payment_intent: params.paymentIntentId }
      : { charge: params.chargeId ?? undefined };

  const candidates = new Set<string>();
  let startingAfter: string | undefined;

  for (;;) {
    const page = await params.stripe.refunds.list({
      ...target,
      limit: 100,
      expand: ["data.charge"],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });

    for (const refund of page.data) {
      candidates.add(refund.id);
      const meta = refund.metadata ?? {};

      if (
        meta.refund_attempt_id === params.attempt.id ||
        meta.refund_idempotency_key === params.attempt.idempotencyKey
      ) {
        return refund;
      }
    }

    if (!page.has_more) {
      break;
    }

    const next = page.data.at(-1)?.id;

    if (!next || next === startingAfter) {
      throw new Error("Incomplete refund list.");
    }

    startingAfter = next;
  }

  if (
    (!params.attempt.recoveryContext ||
      params.attempt.recoveryContext.legacy) &&
    candidates.size &&
    params.stripe.events
  ) {
    let cursor: string | undefined;

    for (;;) {
      const events: Stripe.ApiList<Stripe.Event> =
        await params.stripe.events.list({
          type: "refund.created",
          created: {
            gte: Math.floor(Date.parse(params.attempt.claimedAt) / 1000) - 60,
          },
          limit: 100,
          ...(cursor ? { starting_after: cursor } : {}),
        });

      for (const event of events.data) {
        if (
          event.type === "refund.created" &&
          event.request?.idempotency_key ===
            `${params.attempt.idempotencyKey}:refund` &&
          candidates.has(event.data.object.id)
        ) {
          return await params.stripe.refunds.retrieve(event.data.object.id, {
            expand: ["charge"],
          });
        }
      }

      if (!events.has_more) {
        break;
      }

      const next = events.data.at(-1)?.id;

      if (!next || next === cursor) {
        throw new Error("Incomplete refund event list.");
      }

      cursor = next;
    }
  }

  return null;
}

export async function reconcileAgedClaimedContributionRefundAttempt(params: {
  supabaseAdmin: AdminSupabaseClient;
  attempt: ContributionRefundAttempt;
  stripe?: StripeRefundReconciliationApi;
}): Promise<StripeRefundOutcome> {
  const { supabaseAdmin } = params;
  const attempt = await advanceContributionRefundAttempt(params);

  if (!attempt) {
    return { action: "refund_claim_already_resolved", handled: true };
  }

  const waiting = async (reason: string, needsPerson = true) => {
    await noteContributionRefundRecovery({
      supabaseAdmin,
      attempt,
      reason,
      needsPerson,
    });

    return {
      action: "refund_claim_needs_review",
      donationId: attempt.donationId,
      handled: true,
      reason,
    };
  };

  let matchedRefund: Stripe.Refund | null;
  const stripe = params.stripe;

  try {
    if (!stripe) {
      return await waiting(
        "Verify the legacy refund against the original payment. Do not resend.",
      );
    }

    const parameters = attempt.recoveryContext?.parameters;

    if (attempt.providerReferenceId) {
      matchedRefund = await stripe.refunds.retrieve(
        attempt.providerReferenceId,
        { expand: ["charge"] },
      );
    } else {
      const { data: donation, error } = await supabaseAdmin
        .from("donations")
        .select("stripe_payment_intent_id, stripe_charge_id")
        .eq("tenant_id", attempt.tenantId)
        .eq("id", attempt.donationId)
        .maybeSingle();

      if (error) {
        throw new Error("Could not read refund target.");
      }

      const paymentIntentId =
        parameters?.payment_intent ??
        donation?.stripe_payment_intent_id ??
        null;

      const chargeId = parameters?.charge ?? donation?.stripe_charge_id ?? null;

      if (!paymentIntentId && !chargeId) {
        return waiting(
          "The original payment cannot be identified. Posting remains blocked.",
        );
      }

      matchedRefund = await findProviderRefundForClaimedAttempt({
        stripe,
        paymentIntentId,
        chargeId,
        attempt,
      });
    }

    if (
      !matchedRefund &&
      attempt.recoveryContext &&
      !attempt.recoveryContext.legacy &&
      !parameters
    ) {
      const released = await releaseContributionRefundClaim({
        supabaseAdmin,
        attempt,
        correctionRequestId: attempt.recoveryContext.approvalId,
      });

      return {
        action: released
          ? "refund_claim_expired_uncreated"
          : "refund_claim_already_resolved",
        handled: true,
        donationId: attempt.donationId,
      };
    }

    if (
      !matchedRefund &&
      parameters &&
      stripe.refunds.create &&
      Date.now() - Date.parse(attempt.claimedAt) < REFUND_REPLAY_WINDOW_MS
    ) {
      if (!(await isContributionRefundReplayCurrent(supabaseAdmin, attempt))) {
        return waiting(
          "The original refund decision is no longer current. Posting remains blocked.",
        );
      }

      const frozen = attempt.recoveryContext?.charge;

      if (!frozen?.id || !Number.isSafeInteger(frozen.amountRefunded)) {
        return waiting(
          "The original charge balance was not recorded. Posting remains blocked.",
        );
      }

      const charge = await stripe.charges.retrieve(frozen.id);

      if (
        charge.id !== frozen.id ||
        charge.amount_refunded !== frozen.amountRefunded
      ) {
        return waiting(
          "The charge or its refunded amount has changed. Posting remains blocked.",
        );
      }

      try {
        matchedRefund = (
          await submitRefundParameters(
            { create: stripe.refunds.create.bind(stripe.refunds) },
            parameters,
            attempt,
          )
        ).refund;
      } catch (error) {
        const rejection = describeStripeRefundError(error);

        if (!rejection || rejection.ambiguous) {
          throw error;
        }

        const result = await finalizeContributionRefundAttempt({
          recovered: true,
          supabaseAdmin,
          attempt,
          providerOutcome: {
            provider: "stripe",
            status: "failed",
            errorCode: rejection.errorCode,
            errorMessage: rejection.errorMessage,
          },
        });

        return {
          action: result.applied
            ? "refund_failed"
            : "refund_claim_already_resolved",
          handled: true,
          donationId: attempt.donationId,
        };
      }
    }

    if (!matchedRefund) {
      return waiting(
        "The provider has no refund that can be matched to this attempt. Finance must reconcile the original payment. Posting remains blocked.",
      );
    }
  } catch {
    return await waiting(
      "The provider outcome could not be confirmed. Recovery will check again. Posting remains blocked.",
      false,
    );
  }

  const providerStatus = matchedRefund.status ?? "pending";

  if (providerStatus === "succeeded") {
    let outcomeStatus: "succeeded" | "local_update_failed" = "succeeded";
    let errorCode: string | null = null;
    let errorMessage: string | null = null;

    const charge =
      typeof matchedRefund.charge === "object" && matchedRefund.charge !== null
        ? matchedRefund.charge
        : null;

    if (charge) {
      try {
        const localOutcome = await applyRefundedChargeToDonation(
          supabaseAdmin,
          charge,
          {
            tenantId: attempt.tenantId,
            knownRefundIds: [matchedRefund.id],
            stripe,
          },
        );

        if (
          localOutcome.action === "charge_refund_missing_payment_intent" ||
          localOutcome.action === "charge_refund_not_matched"
        ) {
          outcomeStatus = "local_update_failed";
          errorCode = "local_update_failed";
          errorMessage = REFUND_LOCAL_MATCH_FAILED;
        }
      } catch {
        outcomeStatus = "local_update_failed";
        errorCode = "local_update_failed";
        errorMessage =
          "The provider refund succeeded but the local update failed. Reconcile this gift against the provider reference.";
      }
    } else {
      outcomeStatus = "local_update_failed";
      errorCode = "local_update_failed";
      errorMessage =
        "The Stripe refund succeeded without an expanded charge during recovery.";
    }

    const result = await finalizeContributionRefundAttempt({
      recovered: true,
      supabaseAdmin,
      attempt,
      providerOutcome: {
        provider: "stripe",
        status: outcomeStatus,
        referenceId: matchedRefund.id,
        ...(errorCode ? { errorCode } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      },
    });

    return {
      action: result.applied
        ? outcomeStatus === "succeeded"
          ? "refund_succeeded"
          : "refund_local_update_failed"
        : "refund_claim_already_resolved",
      donationId: attempt.donationId,
      handled: true,
      providerRefundId: matchedRefund.id,
      tenantId: attempt.tenantId,
    };
  }

  const result = await finalizeContributionRefundAttempt({
    recovered: true,
    supabaseAdmin,
    attempt,
    providerOutcome: {
      provider: "stripe",
      status: providerStatus,
      referenceId: matchedRefund.id,
      ...(matchedRefund.failure_reason
        ? { errorCode: matchedRefund.failure_reason }
        : {}),
    },
  });

  return {
    action: result.applied
      ? providerStatus === "canceled"
        ? "refund_canceled"
        : providerStatus === "failed"
          ? "refund_failed"
          : "refund_pending"
      : "refund_claim_already_resolved",
    donationId: attempt.donationId,
    handled: true,
    providerRefundId: matchedRefund.id,
    tenantId: attempt.tenantId,
  };
}

/**
 * Minimal structural surface of the Stripe SDK used by refund creation and
 * the live-charge remaining check. A full `Stripe` client satisfies this;
 * tests can inject a small stub.
 */
export interface StripeRefundsApi {
  refunds: {
    list?: ChargeRefundReader["refunds"]["list"];
    create(
      params: Stripe.RefundCreateParams,
      options: Stripe.RequestOptions,
    ): Promise<Stripe.Refund>;
  };
  charges: {
    retrieve(id: string): Promise<Stripe.Charge>;
  };
  paymentIntents: {
    retrieve(
      id: string,
      params?: Stripe.PaymentIntentRetrieveParams,
    ): Promise<Stripe.PaymentIntent>;
  };
}

export interface RetrieveLiveChargeForRefundInput {
  stripe: StripeRefundsApi;
  paymentIntentId: string | null;
  chargeId: string | null;
}

/**
 * Retrieves the live Stripe charge backing a refund target so callers can
 * validate against provider truth. Stripe counts pending refunds into
 * `charge.amount_refunded` immediately, so
 * `charge.amount - charge.amount_refunded` is the authority on what actually
 * remains refundable even when the local record has not converged yet.
 * Returns `null` when the payment intent has no charge to inspect; the
 * refund creation call then surfaces provider truth itself.
 */
export async function retrieveLiveChargeForRefund(
  input: RetrieveLiveChargeForRefundInput,
): Promise<Stripe.Charge | null> {
  if (input.chargeId) {
    return await input.stripe.charges.retrieve(input.chargeId);
  }

  if (!input.paymentIntentId) {
    return null;
  }

  const paymentIntent = await input.stripe.paymentIntents.retrieve(
    input.paymentIntentId,
    { expand: ["latest_charge"] },
  );

  const latestCharge = paymentIntent.latest_charge;

  if (typeof latestCharge === "object" && latestCharge !== null) {
    return latestCharge;
  }

  return null;
}

// Leave one hour of Stripe's 24-hour key retention for timing differences.
const REFUND_REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000;

export async function submitRefundParameters(
  refunds: StripeRefundsApi["refunds"],
  parameters: Stripe.RefundCreateParams,
  holder: ContributionRefundAttempt,
) {
  // An overdue dispatch permission must be reacquired by the scheduled worker.
  const now = Date.now();

  if (!(
    now < Date.parse(holder.updatedAt) + 60_000 &&
    now < Date.parse(holder.claimedAt) + REFUND_REPLAY_WINDOW_MS
  )) {
    throw new Error("Refund dispatch permission expired.");
  }

  const refund = await refunds.create(parameters, {
    idempotencyKey: `${holder.idempotencyKey}:refund`,
    maxNetworkRetries: 0,
    timeout: 80_000,
  });

  return {
    refund,
    charge: typeof refund.charge === "object" ? refund.charge : null,
  };
}

export interface DescribedStripeRefundError {
  errorCode: string;
  errorMessage: string;
  /**
   * True when Stripe may or may not have processed the refund. Ambiguous
   * errors must be retried with the same idempotency key, not recorded as
   * terminal failures.
   */
  ambiguous: boolean;
}

/**
 * Describes a Stripe SDK error as a provider outcome error pair plus an
 * ambiguity classification. Returns `null` for non-Stripe errors so the
 * caller rethrows them instead of recording an inaccurate provider failure.
 */
export function describeStripeRefundError(
  error: unknown,
): DescribedStripeRefundError | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const candidate = error as {
    type?: unknown;
    rawType?: unknown;
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
  };

  const errorType = typeof candidate.type === "string" ? candidate.type : null;

  if (!errorType) {
    return null;
  }

  const looksLikeStripeError =
    errorType.startsWith("Stripe") || typeof candidate.rawType === "string";

  if (!looksLikeStripeError) {
    return null;
  }

  const errorCode =
    typeof candidate.code === "string" && candidate.code.length > 0
      ? candidate.code
      : errorType;

  const errorMessage =
    typeof candidate.message === "string" && candidate.message.length > 0
      ? candidate.message
      : "Stripe rejected the refund request.";

  const status = candidate.statusCode;

  const requestRejected =
    typeof status === "number"
      ? status >= 400 && status < 500
      : [
          "StripeInvalidRequestError",
          "StripeCardError",
          "StripeAuthenticationError",
          "StripePermissionError",
        ].includes(errorType);

  const uncertain =
    status === 408 ||
    status === 409 ||
    status === 424 ||
    status === 425 ||
    status === 429 ||
    [
      "StripeConnectionError",
      "StripeRateLimitError",
      "StripeIdempotencyError",
    ].includes(errorType) ||
    errorCode === "rate_limit" ||
    errorCode === "idempotency_key_in_use";

  return {
    errorCode,
    errorMessage,
    ambiguous: !requestRejected || uncertain,
  };
}
