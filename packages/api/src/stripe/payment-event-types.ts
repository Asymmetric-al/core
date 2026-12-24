import { toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import type { RecurringInvoice } from "../donate/recurring-contract";
import { cardDetails } from "../donate/recurring-operations/contract";

export const DEFERRED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "charge.refunded",
  "charge.refund.updated",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
]);

export const INVOICE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "invoice.created",
  "invoice.finalized",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.voided",
]);

export const SUBSCRIPTION_EVENT_TYPES: ReadonlySet<string> = new Set([
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export const PAYMENT_METHOD_EVENT_TYPES: ReadonlySet<string> = new Set([
  "payment_method.updated",
  "payment_method.automatically_updated",
]);

const storedPaymentMethodEvent = z.object({
  id: z.string(),
  object: z.string().optional(),
  api_version: z.string().nullish(),
  account: z.string().nullish(),
  created: z.number(),
  livemode: z.boolean(),
  type: z.string(),
  data: z
    .object({
      object: z.object({
        id: z.string(),
        object: z.string(),
        type: z.string(),
        card: cardDetails.optional().catch(undefined),
      }),
    })
    .or(z.unknown().transform(() => ({ object: {} }))),
});

export const FINAL_EVENT_STATUSES: ReadonlySet<string> = new Set([
  "processed",
  "ignored",
  "dead_letter",
  "deferred",
]);

export function storedEventPayload(type: string, payload: Json): Json {
  return PAYMENT_METHOD_EVENT_TYPES.has(type)
    ? toJson(storedPaymentMethodEvent.parse(payload))
    : payload;
}

export function isDeferredEventType(type: string): boolean {
  return (
    type.startsWith("charge.refund") ||
    type.startsWith("refund.") ||
    type.startsWith("charge.dispute.")
  );
}

type PaymentEventRoute = "defer" | "invoice" | "subscription" | "payment";

export function paymentEventRoute(type: string): PaymentEventRoute {
  if (isDeferredEventType(type)) {
    return "defer";
  }

  if (INVOICE_EVENT_TYPES.has(type)) {
    return "invoice";
  }

  if (
    SUBSCRIPTION_EVENT_TYPES.has(type) ||
    PAYMENT_METHOD_EVENT_TYPES.has(type)
  ) {
    return "subscription";
  }

  return "payment";
}

export function invoiceApplyArgs(
  eventId: string,
  attempt: number,
  payments: RecurringInvoice | null,
) {
  return { p_event: eventId, p_attempt: attempt, p_payments: toJson(payments) };
}

export function subscriptionApplyArgs(eventId: string, attempt: number) {
  return { p_event: eventId, p_attempt: attempt };
}

export const PAYMENT_EVENT_LEASE_SECONDS = 30;
export const PAYMENT_EVENT_RETRY_DELAY_SECONDS = 60;
export const INVOICE_READ_TIMEOUT_MS = 8000;
export const ACCOUNT_READ_DEADLINE_MS = 10_000;
export const ACCOUNT_BUSY_WAIT_MS = 5000;
export const PAYMENT_EVENT_REQUEST_BUDGET_MS = 10_000;
