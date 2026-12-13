import type Stripe from "stripe";

export interface ChargeRefundReader {
  refunds: {
    list?(
      params: Stripe.RefundListParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.ApiList<Stripe.Refund>>;
  };
  charges: {
    retrieve(
      id: string,
      params?: Stripe.ChargeRetrieveParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Charge>;
  };
}

const pageSize = 100;
const maxPages = 10;
const readOptions = { maxNetworkRetries: 0, timeout: 5000 };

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

function accountedIds(
  charge: Stripe.Charge,
  refunds: Stripe.Refund[],
  knownIds: readonly string[],
) {
  const seen = new Map<string, Stripe.Refund>();
  const ids: string[] = [];
  let total = 0;

  for (const refund of refunds) {
    if (
      !refund.id ||
      seen.has(refund.id) ||
      getStripeObjectId(refund.charge) !== charge.id ||
      refund.currency !== charge.currency ||
      !Number.isSafeInteger(refund.amount) ||
      refund.amount <= 0
    ) {
      return null;
    }

    seen.set(refund.id, refund);

    switch (refund.status) {
      case "failed":
      case "canceled": {
        continue;
      }

      case "succeeded":
      case "pending":
      case "requires_action": {
        ids.push(refund.id);
        total += refund.amount;
        break;
      }

      default: {
        return null;
      }
    }
  }

  if (knownIds.some((id) => !seen.has(id))) {
    return null;
  }

  if (
    charge.refunds?.has_more &&
    charge.refunds.data.some((embedded) => {
      const listed = seen.get(embedded.id);

      return (
        !listed ||
        listed.amount !== embedded.amount ||
        listed.currency !== embedded.currency ||
        listed.status !== embedded.status ||
        getStripeObjectId(embedded.charge) !== charge.id
      );
    })
  ) {
    return null;
  }

  return Number.isSafeInteger(total) && total === charge.amount_refunded
    ? ids
    : null;
}

async function readChargeRefunds(
  charge: Stripe.Charge,
  stripe: ChargeRefundReader,
  knownIds: readonly string[],
) {
  if (!stripe.refunds.list) {
    return undefined;
  }

  const refunds: Stripe.Refund[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    const result = await stripe.refunds.list(
      {
        charge: charge.id,
        limit: pageSize,
        ...(cursor ? { starting_after: cursor } : {}),
      },
      readOptions,
    );

    if (result.data.length > pageSize) {
      return undefined;
    }

    refunds.push(...result.data);

    if (!result.has_more) {
      return accountedIds(charge, refunds, knownIds);
    }

    cursor = result.data.at(-1)?.id;

    if (!cursor || cursors.has(cursor)) {
      return undefined;
    }

    cursors.add(cursor);
  }

  return undefined;
}

export async function chargeRefundEvidence(
  original: Stripe.Charge,
  knownIds: readonly string[],
  getReader: () => Promise<ChargeRefundReader>,
) {
  const embedded = original.refunds;

  const embeddedIds =
    embedded?.has_more === false
      ? accountedIds(original, embedded.data, knownIds)
      : null;

  if (embeddedIds) {
    return { amount: original.amount_refunded, ids: embeddedIds };
  }

  let charge = original;
  let ids: string[] | null | undefined;

  try {
    const stripe = await getReader();
    ids =
      embedded?.has_more === false
        ? null
        : await readChargeRefunds(original, stripe, knownIds);

    if (ids === null && stripe.refunds?.list) {
      const fresh = await stripe.charges.retrieve(charge.id, {}, readOptions);

      if (
        fresh.id === charge.id &&
        fresh.livemode === charge.livemode &&
        fresh.amount === charge.amount &&
        Number.isSafeInteger(fresh.amount_refunded) &&
        fresh.amount_refunded >= 0 &&
        fresh.amount_refunded <= fresh.amount &&
        fresh.currency === charge.currency &&
        getStripeObjectId(fresh.payment_intent) ===
          getStripeObjectId(charge.payment_intent)
      ) {
        charge = fresh;
        ids =
          fresh.refunds?.has_more === false
            ? accountedIds(fresh, fresh.refunds.data, knownIds)
            : await readChargeRefunds(fresh, stripe, knownIds);
      }
    }
  } catch {
    ids = undefined;
  }

  return {
    amount: charge.amount_refunded,
    ids,
  };
}
