import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { toJson } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type Stripe from "stripe";
import { z } from "zod";

import { createStripeClient } from "./client";
import {
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  isDeferredEventType,
} from "./payment-event-types";
import { sendCancelPayment } from "../workflows/functions/money-schedule";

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

export interface StripePaymentEventsWebhookDeps {
  getWebhookSecret?: () => string | undefined;
  adminClientFactory?: () => AdminClientResult;
  createVerifier?: () => PaymentEventVerifier;
  sendCancel?: (operationId: string) => Promise<void>;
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
  claimed: z.boolean().optional(),
  terminal: z.boolean().optional(),
  outcome: z.string().optional(),
  attempt: z.union([z.number(), z.string().transform(Number)]).optional(),
});

const applyPaymentOutcomeSchema = z.object({
  outcome: z.string().optional(),
  cancel_operation_id: z.string().nullish(),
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

  const createVerifier =
    deps.createVerifier ??
    (() => createStripeClient("sk_test_webhook_verify_only"));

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
        raw_payload: toJson(JSON.parse(rawBody)) ?? {},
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
        outcome: resolveIgnoredOutcome(modeMismatch, accountId),
      });
    }

    const claim = await db.rpc("claim_provider_event", {
      p_event_id: storedId,
      p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
    });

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

    const applied = await db.rpc(
      isDeferredEventType(event.type)
        ? "defer_payment_event"
        : "apply_payment_outcome",
      { p_event_id: storedId, p_attempt: attempt },
    );

    if (applied.error) {
      if (applied.error.code !== "55000") {
        await db.rpc("record_provider_event_failure", {
          p_event_id: storedId,
          p_attempt: attempt,
          p_error_code: applied.error.code ?? "apply_failed",
          p_error_message: applied.error.message,
          p_retryable: true,
          p_retry_delay_seconds: PAYMENT_EVENT_RETRY_DELAY_SECONDS,
        });
      }

      return retryLater(event.id, "apply_failed");
    }

    const parsedApplied = applyPaymentOutcomeSchema.safeParse(applied.data);

    const cancelOperation = parsedApplied.success
      ? (parsedApplied.data.cancel_operation_id ?? null)
      : null;

    if (cancelOperation !== null && OPERATION_ID.test(cancelOperation)) {
      await Promise.resolve()
        .then(() => sendCancel(cancelOperation))
        .catch(() => undefined);
    }

    return NextResponse.json({
      received: true,
      eventId: event.id,
      outcome: parsedApplied.success
        ? (parsedApplied.data.outcome ?? "applied")
        : "applied",
    });
  };
}

export const POST = createStripePaymentEventsWebhookHandler();
