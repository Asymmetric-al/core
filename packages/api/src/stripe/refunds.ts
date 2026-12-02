import { resolveTenantStripe } from "./tenant-client";
import {
  convergePendingContributionRefundWorkflow,
  finalizeContributionRefundAttempt,
  loadContributionRefundAttemptByProviderReference,
  type ContributionRefundAttempt,
} from "../admin/contribution-operations/store";
import { markStagedGiftRefunded } from "../giving/staged-gifts";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type Stripe from "stripe";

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
}

export function getStripeObjectId(
  value: string | { id?: string | null } | null | undefined,
) {
  if (typeof value === "string") {
    return value.length > 0 ? value : null;
  }

  if (value && typeof value.id === "string" && value.id.length > 0) {
    return value.id;
  }

  return null;
}

async function findDonationByPaymentIntentId(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  paymentIntentId: string,
) {
  const { data, error } = await supabaseAdmin
    .from("donations")
    .select(
      "id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, stripe_payment_intent_id, stripe_charge_id, stripe_refund_ids",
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
  values: Record<string, unknown>,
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
 * Merges the Stripe refund ids already stored on the donation with the ids
 * the provider reported for this convergence pass (the charge's embedded
 * refund list plus any refund ids the caller knows directly, e.g. the refund
 * the admin action just created).
 *
 * This is a UNION, not a replace: Stripe's embedded `charge.refunds` list is
 * not guaranteed to be complete — newer API versions omit it unless expanded,
 * and the expanded list is truncated when a charge has many refunds
 * (`has_more`). Replacing would silently drop known ids in those cases, so
 * the honest convergent set is "everything we have ever observed". Refund
 * ids are provider proof pointers only; `refund_amount` remains the absolute
 * financial truth.
 */
export function mergeStripeRefundIds(input: {
  existingIds: readonly string[] | null | undefined;
  charge: Stripe.Charge;
  knownRefundIds?: readonly string[];
}): string[] {
  const chargeRefundIds = (input.charge.refunds?.data ?? [])
    .map((refund) => getStripeObjectId(refund))
    .filter((id): id is string => id !== null);

  const merged: string[] = [];
  const seen = new Set<string>();
  const candidateIds = [
    ...(input.existingIds ?? []),
    ...chargeRefundIds,
    ...(input.knownRefundIds ?? []),
  ];
  for (const id of candidateIds) {
    if (typeof id !== "string" || id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    merged.push(id);
  }

  return merged;
}

export async function applyRefundedChargeToDonation(
  supabaseAdmin: AdminSupabaseClient,
  charge: Stripe.Charge,
  options: {
    tenantId: string;
    knownRefundIds?: readonly string[];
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

  const timestamp = new Date().toISOString();
  const refundAmount = charge.amount_refunded ?? 0;
  const isFullRefund = refundAmount >= donation.amount;

  await updateDonation(supabaseAdmin, options.tenantId, donation.id, {
    refund_amount: refundAmount,
    refunded_at: refundAmount > 0 ? timestamp : null,
    status: isFullRefund ? "refunded" : donation.status,
    stripe_charge_id: charge.id,
    stripe_refund_ids: mergeStripeRefundIds({
      existingIds: donation.stripe_refund_ids,
      charge,
      knownRefundIds: options.knownRefundIds,
    }),
    updated_at: timestamp,
  });
  const stagedGift = await markStagedGiftRefunded({
    supabaseAdmin,
    donationId: donation.id,
    tenantId: options.tenantId,
    stripeChargeId: charge.id,
    fullRefund: isFullRefund,
  });

  return {
    action: isFullRefund ? "charge_refunded" : "charge_partially_refunded",
    donationId: donation.id,
    handled: true,
    mutated: true,
    paymentIntentId,
    stagedGiftId: stagedGift?.id ?? null,
    tenantId: options.tenantId,
  } satisfies StripeRefundOutcome;
}

interface StripeRefundReconciliationApi {
  refunds: {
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

async function createTenantStripeRefundClient(params: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<StripeRefundReconciliationApi> {
  const tenantStripe = await resolveTenantStripe(params);
  if (!tenantStripe.ok) {
    if (tenantStripe.reason === "lookup_failed") {
      throw new Error(tenantStripe.message);
    }
    throw new Error("Stripe is not configured for refund reconciliation.");
  }

  return tenantStripe.stripe;
}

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

  if (refund.status === "pending" || refund.status === "requires_action") {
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

  const stripe =
    params.stripe ??
    (await createTenantStripeRefundClient({ supabaseAdmin, tenantId }));
  let charge: Stripe.Charge;
  if (typeof refund.charge === "object" && refund.charge !== null) {
    charge = refund.charge;
  } else {
    const chargeId = getStripeObjectId(refund.charge);
    if (!chargeId) {
      throw new Error("Stripe refund did not identify a charge to reconcile.");
    }
    charge = await stripe.charges.retrieve(chargeId);
  }

  const localOutcome = await applyRefundedChargeToDonation(
    supabaseAdmin,
    charge,
    { tenantId, knownRefundIds: [refund.id] },
  );
  if (
    localOutcome.action === "charge_refund_missing_payment_intent" ||
    localOutcome.action === "charge_refund_not_matched"
  ) {
    throw new Error("Stripe refund did not converge to a local donation.");
  }

  await convergePendingContributionRefundWorkflow({
    supabaseAdmin,
    attempt,
    providerOutcome: {
      provider: "stripe",
      status: "succeeded",
      referenceId: refund.id,
    },
  });

  return {
    ...localOutcome,
    action: "refund_succeeded",
    providerRefundId: refund.id,
  };
}

export async function reconcileStripeRefundByProviderId(params: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  providerRefundId: string;
}): Promise<StripeRefundOutcome> {
  const stripe = await createTenantStripeRefundClient(params);
  const refund = await stripe.refunds.retrieve(params.providerRefundId, {
    expand: ["charge"],
  });
  return reconcileStripeRefundLifecycle({ ...params, refund, stripe });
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

  let startingAfter: string | undefined;
  for (;;) {
    const page = await params.stripe.refunds.list({
      ...target,
      limit: 100,
      expand: ["data.charge"],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const refund of page.data ?? []) {
      const meta = refund.metadata ?? {};
      if (
        meta.refund_attempt_id === params.attempt.id ||
        meta.refund_idempotency_key === params.attempt.idempotencyKey
      ) {
        return refund;
      }
    }
    if (!page.has_more || !page.data?.length) {
      return null;
    }
    startingAfter = page.data[page.data.length - 1]!.id;
  }
}

export async function reconcileAgedClaimedContributionRefundAttempt(params: {
  supabaseAdmin: AdminSupabaseClient;
  attempt: ContributionRefundAttempt;
  stripe?: StripeRefundReconciliationApi;
}): Promise<StripeRefundOutcome> {
  const { supabaseAdmin, attempt } = params;
  const { data: donationRow, error: donationError } = await supabaseAdmin
    .from("donations")
    .select("stripe_payment_intent_id, stripe_charge_id")
    .eq("tenant_id", attempt.tenantId)
    .eq("id", attempt.donationId)
    .maybeSingle();

  if (donationError) {
    throw new Error(donationError.message);
  }

  const donation = donationRow as {
    stripe_payment_intent_id?: string | null;
    stripe_charge_id?: string | null;
  } | null;
  const paymentIntentId = donation?.stripe_payment_intent_id ?? null;
  const chargeId = donation?.stripe_charge_id ?? null;

  let matchedRefund: Stripe.Refund | null = null;
  if (paymentIntentId || chargeId) {
    const stripe =
      params.stripe ??
      (await createTenantStripeRefundClient({
        supabaseAdmin,
        tenantId: attempt.tenantId,
      }));
    matchedRefund = await findProviderRefundForClaimedAttempt({
      stripe,
      paymentIntentId,
      chargeId,
      attempt,
    });
  }

  if (!matchedRefund) {
    const finalized = await finalizeContributionRefundAttempt({
      supabaseAdmin,
      attempt,
      providerOutcome: {
        provider: "stripe",
        status: "failed",
        errorCode: "refund_claim_expired_uncreated",
        errorMessage:
          "No provider refund was created before the reservation expired.",
      },
    });
    return {
      action: finalized.applied
        ? "refund_claim_expired_uncreated"
        : "refund_claim_already_resolved",
      donationId: attempt.donationId,
      handled: true,
      tenantId: attempt.tenantId,
    };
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
      const localOutcome = await applyRefundedChargeToDonation(
        supabaseAdmin,
        charge,
        { tenantId: attempt.tenantId, knownRefundIds: [matchedRefund.id] },
      );
      if (
        localOutcome.action === "charge_refund_missing_payment_intent" ||
        localOutcome.action === "charge_refund_not_matched"
      ) {
        outcomeStatus = "local_update_failed";
        errorCode = "local_update_failed";
        errorMessage =
          "The Stripe refund succeeded but no local donation record matched the refunded charge. Reconcile the gift against the provider reference.";
      }
    } else {
      outcomeStatus = "local_update_failed";
      errorCode = "local_update_failed";
      errorMessage =
        "The Stripe refund succeeded without an expanded charge during recovery.";
    }
    await finalizeContributionRefundAttempt({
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
      action:
        outcomeStatus === "succeeded"
          ? "refund_succeeded"
          : "refund_local_update_failed",
      donationId: attempt.donationId,
      handled: true,
      providerRefundId: matchedRefund.id,
      tenantId: attempt.tenantId,
    };
  }

  await finalizeContributionRefundAttempt({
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
    action:
      providerStatus === "canceled"
        ? "refund_canceled"
        : providerStatus === "failed"
          ? "refund_failed"
          : "refund_pending",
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
    return input.stripe.charges.retrieve(input.chargeId);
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

export interface CreateStripeRefundInput {
  stripe: StripeRefundsApi;
  paymentIntentId: string | null;
  chargeId: string | null;
  amountCents: number;
  idempotencyKey: string;
  metadata?: Record<string, string>;
}

/**
 * Creates a Stripe refund against the payment intent (preferred) or charge.
 * The caller idempotency key is namespaced with `:refund` so a retried admin
 * action maps to the same Stripe refund attempt.
 */
export async function createStripeRefund(
  input: CreateStripeRefundInput,
): Promise<{ refund: Stripe.Refund; charge: Stripe.Charge | null }> {
  if (!input.paymentIntentId && !input.chargeId) {
    throw new Error(
      "A Stripe payment intent id or charge id is required to create a refund.",
    );
  }

  const target: Pick<Stripe.RefundCreateParams, "payment_intent" | "charge"> =
    input.paymentIntentId
      ? { payment_intent: input.paymentIntentId }
      : { charge: input.chargeId ?? undefined };

  const refund = await input.stripe.refunds.create(
    {
      ...target,
      amount: input.amountCents,
      metadata: input.metadata,
      expand: ["charge"],
    },
    { idempotencyKey: `${input.idempotencyKey}:refund` },
  );

  const charge =
    typeof refund.charge === "object" && refund.charge !== null
      ? refund.charge
      : null;

  return { refund, charge };
}

/**
 * Stripe error types that are AMBIGUOUS: the request may or may not have
 * been processed (connection dropped, Stripe 5xx, idempotency conflict).
 * Stripe's guidance is to retry these with the SAME idempotency key so the
 * original attempt replays safely. Callers must never record them as
 * definitive provider failures.
 */
const AMBIGUOUS_STRIPE_ERROR_TYPES: ReadonlySet<string> = new Set([
  "StripeConnectionError",
  "StripeAPIError",
  "StripeIdempotencyError",
]);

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

  return {
    errorCode,
    errorMessage,
    ambiguous: AMBIGUOUS_STRIPE_ERROR_TYPES.has(errorType),
  };
}
