import { z } from "zod";

import { invalidRequest, paymentMethod, paymentMethodId } from "./contract";
import type { RecurringInvoice } from "../recurring-contract";

const PAYMENTS = ["payments"];

const PAYMENTS_AND_CARD = [
  "payments",
  "payments.data.payment.payment_intent",
  "parent.subscription_details.subscription.default_payment_method",
];

const reference = z.union([
  z.string(),
  z.object({ id: z.string() }).transform(({ id }) => id),
]);

const paidWith = z.object({
  status: z.literal("paid"),
  payment: z.object({
    payment_intent: z.object({
      payment_method: reference.pipe(paymentMethodId),
    }),
  }),
});

const savedMethod = z.object({
  subscription_details: z.object({
    subscription: z.object({ default_payment_method: paymentMethod }),
  }),
});

type InvoicePayments = NonNullable<RecurringInvoice["payments"]>;

function namedOnly(payments: InvoicePayments): InvoicePayments {
  return {
    ...payments,
    data: payments.data.map((entry) => {
      const intent = reference.safeParse(entry.payment.payment_intent);

      return intent.success
        ? {
            ...entry,
            payment: { ...entry.payment, payment_intent: intent.data },
          }
        : entry;
    }),
  };
}

function methodThatPaid({ parent, payments }: RecurringInvoice) {
  const id = payments?.data
    .map((entry) => paidWith.safeParse(entry).data)
    .find(Boolean)?.payment.payment_intent.payment_method;

  if (!id) {
    return null;
  }

  const saved =
    savedMethod.safeParse(parent).data?.subscription_details.subscription
      .default_payment_method;

  return saved?.id === id ? saved : { id };
}

async function retrieveWithCard(
  retrieve: (expand: string[]) => Promise<RecurringInvoice>,
) {
  try {
    return await retrieve(PAYMENTS_AND_CARD);
  } catch (error) {
    if (invalidRequest.safeParse(error).data?.statusCode !== 400) {
      throw error;
    }
  }

  return await retrieve(PAYMENTS);
}

export async function readInvoicePayments(
  retrieve: (expand: string[]) => Promise<RecurringInvoice>,
): Promise<RecurringInvoice> {
  const { parent, ...invoice } = await retrieveWithCard(retrieve);
  const method = methodThatPaid({ ...invoice, parent });

  if (method) {
    invoice.payment_method = method;
  }

  if (invoice.payments) {
    invoice.payments = namedOnly(invoice.payments);
  }

  return invoice;
}
