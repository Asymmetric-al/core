import { toJson } from "@asym/database/types";

import type { RecurringInvoice } from "../donate/recurring-contract";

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

export function isDeferredEventType(type: string): boolean {
  return (
    type.startsWith("charge.refund") ||
    type.startsWith("refund.") ||
    type.startsWith("charge.dispute.")
  );
}

export type PaymentEventRoute =
  | "defer"
  | "invoice"
  | "subscription"
  | "payment";

export function paymentEventRoute(type: string): PaymentEventRoute {
  if (isDeferredEventType(type)) {
    return "defer";
  }

  if (INVOICE_EVENT_TYPES.has(type)) {
    return "invoice";
  }

  if (SUBSCRIPTION_EVENT_TYPES.has(type)) {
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

export const PAYMENT_EVENT_LEASE_SECONDS = 120;
export const PAYMENT_EVENT_RETRY_DELAY_SECONDS = 60;
export const INVOICE_READ_TIMEOUT_MS = 8000;
