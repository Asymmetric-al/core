import { z } from "zod";

import { isText } from "../../shared/json-coerce";

export const productId = z.string().regex(/^prod_[A-Za-z0-9]+$/);
export const customerId = z.string().regex(/^cus_[A-Za-z0-9]+$/);
export const subscriptionId = z.string().regex(/^sub_[A-Za-z0-9]+$/);
export const invoiceId = z.string().regex(/^in_[A-Za-z0-9]+$/);
export const paymentMethodId = z.string().regex(/^pm_[A-Za-z0-9]+$/);
export const itemId = z.string().regex(/^si_[A-Za-z0-9]+$/);
export const setupId = z.string().regex(/^seti_[A-Za-z0-9]+$/);
export const accountId = z.string().regex(/^acct_[A-Za-z0-9]+$/);

export const cardDetails = z.object({
  brand: z.string().min(1).max(40),
  last4: z.string().regex(/^\d{4}$/),
  exp_month: z.int().min(1).max(12),
  exp_year: z.int().min(1000).max(9999),
});

export const paymentMethod = z.object({
  id: paymentMethodId,
  type: z.string().regex(/^[a-z0-9_]{1,64}$/),
  card: cardDetails.optional().catch(undefined),
});

export const invalidRequest = z.object({
  type: z.literal("StripeInvalidRequestError"),
  statusCode: z.int(),
  code: z.string().optional(),
});

export const KEY_REFUSED = "stripe_authentication";

export const keyRefusal = z.object({ statusCode: z.literal(401) });
export const readRefusal = z.object({ statusCode: z.literal([401, 403]) });

export const failureCode = (otherwise: string) =>
  keyRefusal.transform((): string => KEY_REFUSED).catch(otherwise);

const currency = z.string().regex(/^[a-z]{3}$/);
const item = z.object({ line_id: z.guid(), amount_cents: z.int().positive() });

export const creation = z.object({
  group_id: z.guid(),
  currency,
  customer_id: customerId.nullish(),
  recurring_product_id: productId.nullish(),
  items: z.array(item).min(1).max(20),
});

export const change = z.object({
  sub_id: subscriptionId,
  currency,
  recurring_product_id: productId,
  items: z
    .array(item.extend({ item_id: itemId }))
    .min(1)
    .max(20),
});

export const skip = z.object({
  sub_id: subscriptionId,
  gift_date: z.iso.date(),
  giving_tz: z.string().min(1),
  confirm_only: z.boolean(),
});

export const collection = z.object({
  sub_id: subscriptionId,
  giving_tz: z.string().min(1),
  automatic: z.boolean(),
  confirm_only: z.boolean(),
  hold: z.boolean(),
  paused_dates: z.array(z.iso.date()),
  skip_date: z.iso.date().nullable(),
});

export const dateMove = z.object({
  sub_id: subscriptionId,
  giving_tz: z.string().min(1),
  from_date: z.iso.date(),
  to_date: z.iso.date(),
  confirm_only: z.boolean(),
});

export const linesEnd = z.object({
  sub_id: subscriptionId,
  currency,
  recurring_product_id: productId,
  remove: z
    .array(z.object({ line_id: z.guid(), item_id: itemId }))
    .min(1)
    .max(20),
  items: z.array(item.extend({ item_id: itemId })).max(1),
});

const pauseCollection = z
  .object({
    behavior: z.enum(["void", "keep_as_draft", "mark_uncollectible"]),
    resumesAt: z.int().positive().nullable(),
  })
  .nullable();

export const methods = {
  create_subscription: "createSubscription",
  update_item_amount: "updateItemAmount",
  set_payment_method: "setPaymentMethod",
  cancel_subscription: "cancelSubscription",
  disable_invoice_auto_advance: "disableInvoiceAutoAdvance",
  skip_occurrence: "skipOccurrence",
  pause_collection: "pauseCollection",
  resume_collection: "resumeCollection",
  check_collection: "checkCollection",
  change_next_date: "changeNextDate",
  end_lines: "endLines",
} as const;

export const operationOutcome = z.looseObject({ outcome: z.string() });

export type RecurringOperationOutcome = z.infer<typeof operationOutcome>;

export const claim = z.object({
  outcome: z.literal("claimed"),
  op_id: z.guid(),
  tenant_id: z.guid(),
  attempt: z.int().positive(),
  lease_at: z.iso.datetime({ offset: true }),
  send_deadline: z.iso.datetime({ offset: true }),
  request_kind: z.custom<keyof typeof methods>(
    (key) => isText(key) && Object.hasOwn(methods, key),
  ),
  idem_key: z.string().min(1).max(255),
  request: z.record(z.string(), z.json()),
  req_digest: z.string().min(1),
  provider_account_id: accountId,
  livemode: z.literal(false),
  recurring_product_id: productId.nullable(),
});

export const answer = z.union([
  z.object({
    result: z.literal("succeeded"),
    providerObjectId: z.union([subscriptionId, invoiceId]),
    productId: productId.optional(),
    customerId: customerId.optional(),
    subscriptionId: subscriptionId.optional(),
    latestInvoiceId: invoiceId.nullish(),
    paymentIntentId: z
      .string()
      .regex(/^pi_[A-Za-z0-9]+$/)
      .nullish(),
    items: z
      .array(
        z.object({
          lineId: z.guid(),
          itemId,
          priceId: z
            .string()
            .regex(/^price_[A-Za-z0-9]+$/)
            .nullable(),
        }),
      )
      .optional(),
    status: z
      .string()
      .regex(/^[a-z_]+$/)
      .optional(),
    paymentMethod: paymentMethod.optional().catch(undefined),
    pauseCollection: pauseCollection.optional(),
  }),
  z.object({
    result: z.enum(["refused", "not_performed", "unknown"]),
    errorCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    pauseCollection: pauseCollection.optional(),
  }),
]);
