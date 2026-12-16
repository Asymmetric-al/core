import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { createStripeClient } from "./client";
import {
  INVOICE_READ_TIMEOUT_MS,
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  invoiceApplyArgs,
  paymentEventRoute,
  subscriptionApplyArgs,
} from "./payment-event-types";
import { assertStripeTestModeKey } from "./test-mode-key";
import type {
  RecurringDispatchPort,
  RecurringInvoiceReader,
} from "../donate/recurring-contract";
import {
  recurringDispatch,
  sendCancelPayment,
} from "../workflows/functions/money-schedule";

export { DEFERRED_EVENT_TYPES } from "./payment-event-types";

type AdminClientResult = ReturnType<typeof getAdminClient>;

type QueryError = { code?: string; message: string } | null;

interface PaymentEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  account?: string | null;
}

export interface PaymentEventVerifier {
  webhooks: {
    constructEvent(payload: string, header: string, secret: string): unknown;
  };
}

type WorkerWrapper =
  | "claim_provider_event"
  | "apply_payment_outcome"
  | "defer_payment_event"
  | "apply_invoice"
  | "apply_subscription_state"
  | "record_provider_event_failure";

export type InvoicePaymentsReader = Pick<
  RecurringInvoiceReader,
  "retrieveInvoiceWithPayments"
>;

export interface InvoiceRetriever {
  invoices: {
    retrieve(
      id: string,
      params: { expand: string[] },
      options: { stripeAccount: string; timeout: number },
    ): Promise<unknown>;
  };
}

interface PaymentEventsDatabase {
  from(table: "payment_provider_accounts"): {
    select(columns: string): {
      eq(
        column: string,
        value: string | boolean,
      ): {
        eq(
          column: string,
          value: string | boolean,
        ): {
          maybeSingle(): Promise<{
            data: { tenant_id: string } | null;
            error: QueryError;
          }>;
        };
      };
    };
  };
  from(table: "stripe_connect_events"): {
    insert(row: Record<string, unknown>): {
      select(columns: string): {
        single(): Promise<{
          data: { id: string; tenant_id: string | null } | null;
          error: QueryError;
        }>;
      };
    };
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        maybeSingle(): Promise<{
          data: { id: string; tenant_id: string | null } | null;
          error: QueryError;
        }>;
      };
    };
  };
  rpc(
    fn: WorkerWrapper,
    args: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
}

export interface StripePaymentEventsWebhookDeps {
  getWebhookSecret?: () => string | undefined;
  adminClientFactory?: () => AdminClientResult;
  createVerifier?: () => PaymentEventVerifier;
  sendCancel?: (operationId: string) => Promise<unknown>;
  invoiceReader?: () => InvoicePaymentsReader;
  dispatch?: RecurringDispatchPort;
}

const CONNECTED_ACCOUNT = /^acct_[A-Za-z0-9]+$/;

const OPERATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AMOUNT_TOKEN = /"amount[a-z_]*"\s*:\s*([-+0-9.eE]+)/g;
const PLAIN_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;

function amountsAreIntegers(rawBody: string): boolean {
  for (const match of rawBody.matchAll(AMOUNT_TOKEN)) {
    if (!PLAIN_INTEGER.test(match[1]!)) {
      return false;
    }
  }

  return true;
}

function isPaymentEvent(value: unknown): value is PaymentEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const event = value as Record<string, unknown>;

  return (
    typeof event.id === "string" &&
    typeof event.type === "string" &&
    typeof event.created === "number" &&
    typeof event.livemode === "boolean" &&
    (event.account === undefined ||
      event.account === null ||
      typeof event.account === "string")
  );
}

export function createInvoiceReader(
  stripe: InvoiceRetriever,
): InvoicePaymentsReader {
  return {
    async retrieveInvoiceWithPayments({ account, invoiceId, timeoutMs }) {
      const invoice = await stripe.invoices.retrieve(
        invoiceId,
        { expand: ["payments"] },
        { stripeAccount: account, timeout: timeoutMs },
      );

      if (
        typeof invoice !== "object" ||
        invoice === null ||
        (invoice as { id?: unknown }).id !== invoiceId
      ) {
        throw new Error("invoice_mismatch");
      }

      return invoice;
    },
  };
}

function defaultInvoiceReader(): InvoicePaymentsReader {
  return createInvoiceReader(
    createStripeClient(
      assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? ""),
      { timeout: INVOICE_READ_TIMEOUT_MS, maxNetworkRetries: 0 },
    ) as unknown as InvoiceRetriever,
  );
}

function paidSubscriptionInvoice(event: unknown): string | null {
  const data = (event as { data?: { object?: unknown } }).data;

  const invoice = data?.object as
    | {
        id?: unknown;
        parent?: { subscription_details?: { subscription?: unknown } } | null;
      }
    | undefined;

  if (
    typeof invoice?.id !== "string" ||
    typeof invoice.parent?.subscription_details?.subscription !== "string"
  ) {
    return null;
  }

  return invoice.id;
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
    (() =>
      createStripeClient(
        "sk_test_webhook_verify_only",
      ) as unknown as PaymentEventVerifier);

  return async function POST(request: NextRequest) {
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

    let verified: unknown;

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

    if (!isPaymentEvent(verified)) {
      return NextResponse.json(
        { error: "payment_event_malformed" },
        { status: 400 },
      );
    }

    const event = verified;

    if (!amountsAreIntegers(rawBody)) {
      return NextResponse.json(
        { error: "payment_event_malformed" },
        { status: 400 },
      );
    }

    const { client: adminClient, error: adminError } = resolveAdminClient();

    if (!adminClient) {
      return NextResponse.json(
        { error: adminError ?? "Database unavailable." },
        { status: 503 },
      );
    }

    const db = adminClient as unknown as PaymentEventsDatabase;

    const accountId =
      typeof event.account === "string" && CONNECTED_ACCOUNT.test(event.account)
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
        raw_payload: JSON.parse(rawBody) as Record<string, unknown>,
        processing_status: tenantId ? "received" : "ignored",
        processing_outcome: modeMismatch
          ? { outcome: "mode_mismatch" }
          : tenantId
            ? {}
            : {
                outcome: accountId
                  ? "unknown_account"
                  : "not_a_connected_event",
              },
      })
      .select("id, tenant_id")
      .single();

    let storedId = insertRes.data?.id ?? null;
    let storedTenant = insertRes.data?.tenant_id ?? null;

    if (insertRes.error) {
      if (insertRes.error.code !== "23505") {
        return retryLater(event.id, "store_failed");
      }

      const existing = await db
        .from("stripe_connect_events")
        .select("id, tenant_id")
        .eq("stripe_event_id", event.id)
        .maybeSingle();

      if (existing.error || !existing.data) {
        return retryLater(event.id, "store_failed");
      }

      storedId = existing.data.id;
      storedTenant = existing.data.tenant_id;
    }

    if (modeMismatch || !storedTenant || !storedId) {
      return NextResponse.json({
        received: true,
        eventId: event.id,
        outcome: modeMismatch
          ? "ignored_mode_mismatch"
          : accountId
            ? "ignored_unknown_account"
            : "ignored",
      });
    }

    const claim = await db.rpc("claim_provider_event", {
      p_event_id: storedId,
      p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
    });

    if (claim.error || !claim.data) {
      return retryLater(event.id, "claim_failed");
    }

    if (claim.data.claimed !== true) {
      const outcome = String(claim.data.outcome ?? "skipped");

      if (claim.data.terminal === true) {
        return NextResponse.json({
          received: true,
          eventId: event.id,
          outcome,
        });
      }

      return retryLater(event.id, outcome);
    }

    const attempt = Number(claim.data.attempt);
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

    let applied: Awaited<ReturnType<PaymentEventsDatabase["rpc"]>>;

    if (route === "invoice") {
      const invoiceId =
        event.type === "invoice.paid"
          ? paidSubscriptionInvoice(verified)
          : null;

      let payments: unknown = null;

      if (invoiceId && accountId) {
        try {
          payments = await invoiceReader().retrieveInvoiceWithPayments({
            account: accountId,
            invoiceId,
            timeoutMs: INVOICE_READ_TIMEOUT_MS,
          });
        } catch {
          await recordFailure("invoice_fetch_failed", "invoice_fetch_failed");

          return retryLater(event.id, "invoice_fetch_failed");
        }
      }

      applied = await db.rpc(
        "apply_invoice",
        invoiceApplyArgs(eventId, attempt, payments),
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

    const cancelOperation = applied.data?.cancel_operation_id;

    if (
      typeof cancelOperation === "string" &&
      OPERATION_ID.test(cancelOperation)
    ) {
      await Promise.resolve()
        .then(() => sendCancel(cancelOperation))
        .catch(() => undefined);
    }

    const disableOperation = applied.data?.disable_op_id;
    const dispatch = deps.dispatch;

    if (
      dispatch &&
      event.type === "invoice.payment_failed" &&
      typeof disableOperation === "string" &&
      OPERATION_ID.test(disableOperation)
    ) {
      await Promise.resolve()
        .then(() => dispatch.sendOperation(disableOperation))
        .catch(() => undefined);
    }

    return NextResponse.json({
      received: true,
      eventId: event.id,
      outcome: String(applied.data?.outcome ?? "applied"),
    });
  };
}

export const POST = createStripePaymentEventsWebhookHandler({
  dispatch: recurringDispatch,
});
