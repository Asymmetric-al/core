import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { toJson } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Stripe from "stripe";
import { z } from "zod";

import { readInvoicePayments } from "../donate/recurring-operations/invoice-payments";
import { createStripeClient } from "./client";
import {
  answerFromStoredEvent,
  claimWhenAccountFree,
  readPaidInvoice,
} from "./payment-event-claim";
import type { PaidInvoiceRead } from "./payment-event-claim";
import {
  INVOICE_READ_TIMEOUT_MS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  invoiceApplyArgs,
  paymentEventRoute,
  storedEventPayload,
  subscriptionApplyArgs,
} from "./payment-event-types";
import { assertStripeTestModeKey } from "./test-mode-key";
import type {
  RecurringDispatchPort,
  RecurringInvoice,
  RecurringInvoiceReader,
} from "../donate/recurring-contract";
import { withAllInvoiceLines } from "../donate/recurring-operations/invoice-lines";
import type { InvoiceLinePage } from "../donate/recurring-operations/invoice-lines";
import {
  recurringDispatch,
  sendCancelPayment,
} from "../workflows/functions/money-schedule";

export { DEFERRED_EVENT_TYPES } from "./payment-event-types";

type AdminClientResult = ReturnType<typeof getAdminClient>;

interface PaymentEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  account?: string | null;
}

export interface PaymentEventVerifier {
  webhooks: {
    constructEvent: (
      payload: string,
      header: string,
      secret: string,
    ) => Stripe.Event | PaymentEvent;
  };
}

export type InvoicePaymentsReader = Pick<
  RecurringInvoiceReader,
  "retrieveInvoiceWithPayments"
>;

export interface InvoiceRetriever {
  invoices: {
    retrieve: (
      id: string,
      params: { expand: string[] },
      options: { stripeAccount: string; timeout: number },
    ) => Promise<RecurringInvoice>;
    listLineItems: (
      id: string,
      params: { limit: number },
      options: { stripeAccount: string; timeout: number },
    ) => Promise<InvoiceLinePage>;
  };
}

export interface StripePaymentEventsWebhookDeps {
  getWebhookSecret?: () => string | undefined;
  adminClientFactory?: () => AdminClientResult;
  createVerifier?: () => PaymentEventVerifier;
  sendCancel?: (operationId: string) => Promise<void>;
  invoiceReader?: () => InvoicePaymentsReader;
  dispatch?: RecurringDispatchPort;
}

const CONNECTED_ACCOUNT = /^acct_[A-Za-z0-9]+$/;

const OPERATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AMOUNT_TOKEN = /"amount[a-z_]*"\s*:\s*([-+0-9.eE]+)/g;
const PLAIN_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;

const paymentEventSchema = z.object({
  id: z.string(),
  type: z.string(),
  created: z.number(),
  livemode: z.boolean(),
  account: z.string().nullish(),
});

const claimPaymentOutcomeSchema = z.object({
  provider_read_account: z.string().nullish(),
  claimed: z.boolean().optional(),
  terminal: z.boolean().optional(),
  outcome: z.string().optional(),
  attempt: z.union([z.number(), z.string().transform(Number)]).optional(),
});

const applyPaymentOutcomeSchema = z.object({
  outcome: z.coerce.string().nullish().catch(null),
  cancel_operation_id: z.string().nullable().catch(null),
  disable_op_id: z.string().nullable().catch(null),
});

const invoiceIdentitySchema = z.object({ id: z.string() });

const subscriptionInvoiceSchema = z.object({
  data: z.object({
    object: invoiceIdentitySchema.extend({
      amount_due: z.unknown().optional(),
      parent: z.object({
        subscription_details: z.object({ subscription: z.string() }),
      }),
    }),
  }),
});

function amountsAreIntegers(rawBody: string): boolean {
  for (const match of rawBody.matchAll(AMOUNT_TOKEN)) {
    const token = match[1];

    if (token === undefined || !PLAIN_INTEGER.test(token)) {
      return false;
    }
  }

  return true;
}

function resolveInitialProcessingOutcome(
  modeMismatch: boolean,
  tenantId: string | null,
  accountId: string | null,
) {
  if (modeMismatch) {
    return { outcome: "mode_mismatch" };
  }

  if (tenantId) {
    return {};
  }

  return {
    outcome: accountId ? "unknown_account" : "not_a_connected_event",
  };
}

function resolveIgnoredOutcome(
  modeMismatch: boolean,
  accountId: string | null,
): string {
  if (modeMismatch) {
    return "ignored_mode_mismatch";
  }

  return accountId ? "ignored_unknown_account" : "ignored";
}

export function createInvoiceReader(
  stripe: InvoiceRetriever,
): InvoicePaymentsReader {
  return {
    async retrieveInvoiceWithPayments({ account, invoiceId, timeoutMs }) {
      const deadline = Date.now() + timeoutMs;

      const requestOptions = () => {
        const timeout = deadline - Date.now();

        if (timeout <= 0) {
          throw new Error("invoice_read_deadline_passed");
        }

        return { stripeAccount: account, timeout };
      };

      const readWhole = async () => {
        const invoice = await readInvoicePayments(
          async (expand) =>
            await stripe.invoices.retrieve(
              invoiceId,
              { expand },
              requestOptions(),
            ),
        );

        if (invoiceIdentitySchema.safeParse(invoice).data?.id !== invoiceId) {
          throw new Error("invoice_mismatch");
        }

        return await withAllInvoiceLines(
          invoice,
          async (params) =>
            await stripe.invoices.listLineItems(
              invoiceId,
              params,
              requestOptions(),
            ),
        );
      };

      let timer: ReturnType<typeof setTimeout> | undefined;

      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("invoice_read_deadline_passed"));
        }, timeoutMs);
      });

      try {
        return await Promise.race([readWhole(), late]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function defaultInvoiceReader(): InvoicePaymentsReader {
  return createInvoiceReader(
    createStripeClient(
      assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? ""),
      { timeout: INVOICE_READ_TIMEOUT_MS, maxNetworkRetries: 0 },
    ),
  );
}

function paidSubscriptionInvoice(
  event: Stripe.Event | PaymentEvent,
): string | null {
  const invoice = subscriptionInvoiceSchema.safeParse(event).data?.data.object;

  return invoice && invoice.amount_due !== 0 ? invoice.id : null;
}

function retryLater(eventId: string, outcome: string) {
  return NextResponse.json(
    { received: false, eventId, outcome, retry: true },
    { status: 503 },
  );
}

export function createStripePaymentEventsWebhookHandler(
  deps: StripePaymentEventsWebhookDeps = {},
) {
  const getWebhookSecret =
    deps.getWebhookSecret ??
    (() => serverEnv.STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET);

  const resolveAdminClient = deps.adminClientFactory ?? getAdminClient;
  const sendCancel = deps.sendCancel ?? sendCancelPayment;
  const invoiceReader = deps.invoiceReader ?? defaultInvoiceReader;

  const createVerifier =
    deps.createVerifier ??
    (() => createStripeClient("sk_test_webhook_verify_only"));

  return async function POST(request: NextRequest) {
    const requestStarted = Date.now();
    const webhookSecret = getWebhookSecret()?.trim();

    if (!webhookSecret) {
      return NextResponse.json(
        { error: "Stripe payment events are not configured." },
        { status: 503 },
      );
    }

    const rawBody = await request.text();
    const signature = request.headers.get("stripe-signature");

    if (!signature) {
      return NextResponse.json(
        { error: "Missing Stripe signature." },
        { status: 400 },
      );
    }

    let verified: Stripe.Event | PaymentEvent;

    try {
      verified = createVerifier().webhooks.constructEvent(
        rawBody,
        signature,
        webhookSecret,
      );
    } catch {
      return NextResponse.json(
        { error: "Invalid Stripe signature." },
        { status: 400 },
      );
    }

    const parsedEvent = paymentEventSchema.safeParse(verified);

    if (!parsedEvent.success) {
      return NextResponse.json(
        { error: "payment_event_malformed" },
        { status: 400 },
      );
    }

    const event = parsedEvent.data;

    if (!amountsAreIntegers(rawBody)) {
      return NextResponse.json(
        { error: "payment_event_malformed" },
        { status: 400 },
      );
    }

    const { client: db, error: adminError } = resolveAdminClient();

    if (!db) {
      return NextResponse.json(
        { error: adminError ?? "Database unavailable." },
        { status: 503 },
      );
    }

    const accountId =
      event.account && CONNECTED_ACCOUNT.test(event.account)
        ? event.account
        : null;

    let tenantId: string | null = null;
    const modeMismatch = event.livemode;

    if (accountId && !modeMismatch) {
      const res = await db
        .from("payment_provider_accounts")
        .select("tenant_id")
        .eq("provider_account_id", accountId)
        .eq("livemode", false)
        .maybeSingle();

      if (res.error) {
        return retryLater(event.id, "account_lookup_failed");
      }

      tenantId = res.data?.tenant_id ?? null;
    }

    const insertRes = await db
      .from("stripe_connect_events")
      .insert({
        tenant_id: tenantId,
        stripe_event_id: event.id,
        event_type: event.type,
        livemode: event.livemode,
        provider_account_id: accountId,
        event_created_at: new Date(event.created * 1000).toISOString(),
        payload_sha256: createHash("sha256").update(rawBody).digest("hex"),
        raw_payload:
          storedEventPayload(event.type, toJson(JSON.parse(rawBody))) ?? {},
        processing_status: tenantId ? "received" : "ignored",
        processing_outcome: resolveInitialProcessingOutcome(
          modeMismatch,
          tenantId,
          accountId,
        ),
      })
      .select("id, tenant_id")
      .single();

    let storedId = insertRes.data?.id ?? null;
    let storedTenant = insertRes.data?.tenant_id ?? null;
    let settled: ReturnType<typeof answerFromStoredEvent> = null;

    if (insertRes.error) {
      if (insertRes.error.code !== "23505") {
        return retryLater(event.id, "store_failed");
      }

      const existing = await db
        .from("stripe_connect_events")
        .select(
          "id, tenant_id, processing_status, next_attempt_at, lease_expires_at",
        )
        .eq("stripe_event_id", event.id)
        .maybeSingle();

      if (existing.error || !existing.data) {
        return retryLater(event.id, "store_failed");
      }

      storedId = existing.data.id;
      storedTenant = existing.data.tenant_id;
      settled = answerFromStoredEvent(existing.data);
    }

    if (modeMismatch || !storedTenant || !storedId) {
      return NextResponse.json({
        received: true,
        eventId: event.id,
        outcome: resolveIgnoredOutcome(modeMismatch, accountId),
      });
    }

    const invoiceId =
      event.type === "invoice.paid" ? paidSubscriptionInvoice(verified) : null;

    let read: PaidInvoiceRead = { state: "not_needed" };

    if (invoiceId && accountId) {
      if (settled?.terminal) {
        return NextResponse.json({
          received: true,
          eventId: event.id,
          outcome: settled.outcome,
        });
      }

      if (settled) {
        return retryLater(event.id, settled.outcome);
      }

      const bindings = await db
        .from("payment_account_bindings")
        .select("status")
        .eq("tenant_id", storedTenant)
        .eq("provider_account_ref", accountId)
        .eq("livemode", false);

      if (bindings.error) {
        return retryLater(event.id, "account_lookup_failed");
      }

      const readable =
        bindings.data.length > 0 &&
        bindings.data.every(({ status }) => status !== "disconnected");

      read = readable
        ? await readPaidInvoice(
            async (timeoutMs) =>
              await invoiceReader().retrieveInvoiceWithPayments({
                account: accountId,
                invoiceId,
                timeoutMs,
              }),
          )
        : { state: "not_allowed" };
    }

    const claim = await claimWhenAccountFree(
      db,
      storedId,
      accountId,
      requestStarted,
    );

    const parsedClaim = claimPaymentOutcomeSchema.safeParse(claim.data);

    if (claim.error || !parsedClaim.success) {
      return retryLater(event.id, "claim_failed");
    }

    const claimData = parsedClaim.data;

    if (claimData.claimed !== true) {
      const outcome = claimData.outcome ?? "skipped";

      if (claimData.terminal === true) {
        return NextResponse.json({
          received: true,
          eventId: event.id,
          outcome,
        });
      }

      return retryLater(event.id, outcome);
    }

    const attempt = claimData.attempt ?? Number.NaN;
    const eventId = storedId;
    const route = paymentEventRoute(event.type);

    const recordFailure = (code: string, message: string) =>
      db.rpc("record_provider_event_failure", {
        p_event_id: eventId,
        p_attempt: attempt,
        p_error_code: code,
        p_error_message: message,
        p_retryable: true,
        p_retry_delay_seconds: PAYMENT_EVENT_RETRY_DELAY_SECONDS,
      });

    let applied;

    if (route === "invoice") {
      if (
        read.state === "not_allowed" ||
        (read.state !== "not_needed" &&
          claimData.provider_read_account !== accountId)
      ) {
        await recordFailure(
          "invoice_read_unavailable",
          "Invoice payments require access to the original account.",
        );

        return retryLater(event.id, "invoice_read_unavailable");
      }

      if (read.state === "failed") {
        await recordFailure("invoice_fetch_failed", "invoice_fetch_failed");

        return retryLater(event.id, "invoice_fetch_failed");
      }

      applied = await db.rpc(
        "apply_invoice",
        invoiceApplyArgs(
          eventId,
          attempt,
          read.state === "read" ? read.invoice : null,
        ),
      );
    } else if (route === "subscription") {
      applied = await db.rpc(
        "apply_subscription_state",
        subscriptionApplyArgs(eventId, attempt),
      );
    } else {
      applied = await db.rpc(
        route === "defer" ? "defer_payment_event" : "apply_payment_outcome",
        { p_event_id: eventId, p_attempt: attempt },
      );
    }

    if (applied.error) {
      if (applied.error.code !== "55000") {
        await recordFailure(
          applied.error.code ?? "apply_failed",
          applied.error.message,
        );
      }

      return retryLater(event.id, "apply_failed");
    }

    const parsedApplied = applyPaymentOutcomeSchema.safeParse(applied.data);

    const cancelOperation = parsedApplied.data?.cancel_operation_id;

    if (cancelOperation && OPERATION_ID.test(cancelOperation)) {
      await Promise.resolve()
        .then(() => sendCancel(cancelOperation))
        .catch(() => undefined);
    }

    const disableOperation = parsedApplied.data?.disable_op_id;
    const dispatch = deps.dispatch;

    if (
      dispatch &&
      event.type === "invoice.payment_failed" &&
      disableOperation &&
      OPERATION_ID.test(disableOperation)
    ) {
      await Promise.resolve()
        .then(() => dispatch.sendOperation(disableOperation))
        .catch(() => undefined);
    }

    return NextResponse.json({
      received: true,
      eventId: event.id,
      outcome: parsedApplied.data?.outcome ?? "applied",
    });
  };
}

export const POST = createStripePaymentEventsWebhookHandler({
  dispatch: recurringDispatch,
});
