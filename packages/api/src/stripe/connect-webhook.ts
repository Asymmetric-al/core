import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { toJson, toJsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { createStripeClient } from "./client";
import {
  StripeLiveModeRefusedError,
  assertStripeTestModeKey,
  fetchConnectedAccountSnapshot,
} from "./connect";
import type { ConnectedAccountSnapshot, StripeConnectClient } from "./connect";
import {
  ACCOUNT_READ_DEADLINE_MS,
  FINAL_EVENT_STATUSES,
} from "./payment-event-types";

type AdminClientResult = ReturnType<typeof getAdminClient>;

interface ConnectEventNotification {
  id: string;
  type: string;
  created: string;
  livemode: boolean;
  related_object?: { id?: string; type?: string } | null;
}

export interface ConnectEventVerifier {
  parseEventNotification: (
    payload: string,
    header: string,
    secret: string,
  ) => ConnectEventNotification;
}

const connectEventNotificationSchema = z.object({
  id: z.string(),
  type: z.string(),
  created: z.string(),
  livemode: z.boolean(),
  related_object: z
    .object({
      id: z.string().optional(),
      type: z.string().optional(),
    })
    .nullish(),
});

const rpcOutcomeSchema = z.object({
  outcome: z.string().optional(),
});

const claimEventOutcomeSchema = z.object({
  provider_read_account: z.string().nullish(),
  claimed: z.boolean().optional(),
  terminal: z.boolean().optional(),
  outcome: z.string().optional(),
  attempt: z.union([z.number(), z.string().transform(Number)]).optional(),
});

type TenantLookupResult = { ok: true; tenantId: string | null } | { ok: false };

export const CONNECT_ACCOUNT_EVENT_PREFIX = "v2.core.account";
export const CONNECT_ACCOUNT_CLOSED_EVENT = "v2.core.account.closed";
const CONFIRMED_OUTCOMES = new Set(["confirmed", "already_confirmed"]);
const LEASE_SECONDS = 120;
const RETRY_DELAY_SECONDS = 60;

export interface StripeConnectWebhookDeps {
  getWebhookSecret?: () => string | undefined;
  getSecretKey?: () => string | undefined;
  adminClientFactory?: () => AdminClientResult;
  createVerifier?: () => ConnectEventVerifier;
  createProviderStripe?: (secretKey: string) => StripeConnectClient;
}

function accountOf(notification: ConnectEventNotification): string | null {
  const related = notification.related_object;

  if (
    !notification.type.startsWith(CONNECT_ACCOUNT_EVENT_PREFIX) ||
    notification.type.startsWith("v2.core.account_") ||
    related?.type !== "v2.core.account" ||
    !related.id ||
    !/^acct_[A-Za-z0-9]+$/.test(related.id)
  ) {
    return null;
  }

  return related.id;
}

function retryLater(eventId: string, outcome: string) {
  return NextResponse.json(
    { received: false, eventId, outcome, retry: true },
    { status: 503 },
  );
}

export function createStripeConnectWebhookHandler(
  deps: StripeConnectWebhookDeps = {},
) {
  const getWebhookSecret =
    deps.getWebhookSecret ?? (() => serverEnv.STRIPE_CONNECT_WEBHOOK_SECRET);

  const getSecretKey = deps.getSecretKey ?? (() => serverEnv.STRIPE_SECRET_KEY);
  const resolveAdminClient = deps.adminClientFactory ?? getAdminClient;

  const createVerifier =
    deps.createVerifier ??
    (() => createStripeClient("sk_test_webhook_verify_only"));

  const createProviderStripe =
    deps.createProviderStripe ??
    ((key: string) =>
      createStripeClient(key, { timeout: ACCOUNT_READ_DEADLINE_MS }));

  return async function POST(request: NextRequest) {
    const webhookSecret = getWebhookSecret()?.trim();

    if (!webhookSecret) {
      return NextResponse.json(
        { error: "Stripe Connect webhook is not configured." },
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

    let rawNotification: ConnectEventNotification;

    try {
      rawNotification = createVerifier().parseEventNotification(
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

    const parsedNotification =
      connectEventNotificationSchema.safeParse(rawNotification);

    if (!parsedNotification.success) {
      return NextResponse.json(
        { error: "Unsupported Stripe event notification." },
        { status: 400 },
      );
    }

    const notification = parsedNotification.data;
    const { client: db, error: adminError } = resolveAdminClient();

    if (!db) {
      return NextResponse.json(
        { error: adminError ?? "Database unavailable." },
        { status: 503 },
      );
    }

    let providerStripe: StripeConnectClient | null = null;

    const provider = (): StripeConnectClient => {
      if (providerStripe) {
        return providerStripe;
      }

      try {
        providerStripe = createProviderStripe(
          assertStripeTestModeKey(getSecretKey() ?? ""),
        );
      } catch (error) {
        throw error instanceof StripeLiveModeRefusedError
          ? error
          : new Error("Stripe is not configured for this environment.");
      }

      return providerStripe;
    };

    const accountId = accountOf(notification);

    const resolveTenant = async (): Promise<TenantLookupResult> => {
      if (!accountId) {
        return { ok: true, tenantId: null };
      }

      const res = await db
        .from("payment_provider_accounts")
        .select("tenant_id")
        .eq("provider_account_id", accountId)
        .eq("livemode", notification.livemode)
        .maybeSingle();

      if (res.error) {
        return { ok: false };
      }

      return { ok: true, tenantId: res.data?.tenant_id ?? null };
    };

    let tenantLookup = await resolveTenant();

    if (!tenantLookup.ok) {
      return retryLater(notification.id, "account_lookup_failed");
    }

    let tenantId = tenantLookup.tenantId;

    if (!tenantId && accountId && !notification.livemode) {
      const storedRes = await db
        .from("stripe_connect_events")
        .select("id, tenant_id, processing_status")
        .eq("stripe_event_id", notification.id)
        .maybeSingle();

      if (
        !storedRes.error &&
        storedRes.data &&
        !storedRes.data.tenant_id &&
        storedRes.data.processing_status === "ignored"
      ) {
        return NextResponse.json({
          received: true,
          eventId: notification.id,
          outcome: "ignored_unknown_account",
        });
      }

      let snapshot: ConnectedAccountSnapshot;

      try {
        snapshot = await fetchConnectedAccountSnapshot(provider(), accountId);
      } catch {
        return retryLater(notification.id, "account_fetch_failed");
      }

      if (snapshot.metadata.asym_onboarding_intent) {
        const confirmRes = await db.rpc("confirm_payment_account_onboarding", {
          p_stripe_event_id: notification.id,
          p_livemode: notification.livemode,
          p_snapshot: toJsonObject(snapshot),
        });

        if (confirmRes.error && confirmRes.error.code !== "22023") {
          return retryLater(notification.id, "confirmation_failed");
        }

        const parsedConfirm = rpcOutcomeSchema.safeParse(confirmRes.data);

        const confirmOutcome = parsedConfirm.success
          ? (parsedConfirm.data.outcome ?? "")
          : "";

        if (CONFIRMED_OUTCOMES.has(confirmOutcome)) {
          tenantLookup = await resolveTenant();

          if (!tenantLookup.ok) {
            return retryLater(notification.id, "account_lookup_failed");
          }

          tenantId = tenantLookup.tenantId;
        }
      }
    }

    const insertRes = await db
      .from("stripe_connect_events")
      .insert({
        tenant_id: tenantId,
        stripe_event_id: notification.id,
        event_type: notification.type,
        livemode: notification.livemode,
        provider_account_id: accountId,
        event_created_at: notification.created,
        payload_sha256: createHash("sha256").update(rawBody).digest("hex"),
        raw_payload: toJson(JSON.parse(rawBody)) ?? {},
        processing_status: tenantId ? "received" : "ignored",
        processing_outcome: tenantId
          ? {}
          : { outcome: accountId ? "unknown_account" : "not_an_account_event" },
      })
      .select("id, tenant_id, processing_status")
      .single();

    let rawEventId = insertRes.data?.id ?? null;
    let storedTenantId = insertRes.data?.tenant_id ?? null;
    let storedStatus = insertRes.data?.processing_status ?? null;

    if (insertRes.error) {
      if (insertRes.error.code !== "23505") {
        return retryLater(notification.id, "store_failed");
      }

      const existingRes = await db
        .from("stripe_connect_events")
        .select("id, tenant_id, processing_status")
        .eq("stripe_event_id", notification.id)
        .maybeSingle();

      if (existingRes.error || !existingRes.data) {
        return retryLater(notification.id, "store_failed");
      }

      rawEventId = existingRes.data.id;
      storedTenantId = existingRes.data.tenant_id;
      storedStatus = existingRes.data.processing_status ?? null;
    }

    if (!storedTenantId || !rawEventId) {
      return NextResponse.json({
        received: true,
        eventId: notification.id,
        outcome: accountId ? "ignored_unknown_account" : "ignored",
      });
    }

    if (storedStatus !== null && FINAL_EVENT_STATUSES.has(storedStatus)) {
      return NextResponse.json({
        received: true,
        eventId: notification.id,
        outcome: storedStatus,
      });
    }

    let reader: StripeConnectClient | null = null;

    if (
      !notification.livemode &&
      notification.type !== CONNECT_ACCOUNT_CLOSED_EVENT
    ) {
      try {
        reader = provider();
      } catch {
        return retryLater(notification.id, "stripe_unavailable");
      }
    }

    const claimRes = await db.rpc("claim_provider_event", {
      p_event_id: rawEventId,
      p_lease_seconds: LEASE_SECONDS,
    });

    const parsedClaim = claimEventOutcomeSchema.safeParse(claimRes.data);

    if (claimRes.error || !parsedClaim.success) {
      return retryLater(notification.id, "claim_failed");
    }

    const claimData = parsedClaim.data;

    if (claimData.claimed !== true) {
      const outcome = claimData.outcome ?? "skipped";

      if (claimData.terminal === true) {
        return NextResponse.json({
          received: true,
          eventId: notification.id,
          outcome,
        });
      }

      return retryLater(notification.id, outcome);
    }

    const attempt = claimData.attempt ?? Number.NaN;

    const recordFailure = async (code: string, message: string) => {
      await db.rpc("record_provider_event_failure", {
        p_event_id: rawEventId,
        p_attempt: attempt,
        p_error_code: code,
        p_error_message: message,
        p_retryable: true,
        p_retry_delay_seconds: RETRY_DELAY_SECONDS,
      });
    };

    let snapshot: ConnectedAccountSnapshot | null = null;

    try {
      snapshot =
        reader && accountId && claimData.provider_read_account === accountId
          ? await fetchConnectedAccountSnapshot(reader, accountId)
          : null;
    } catch {
      await recordFailure(
        "account_fetch_failed",
        "Could not read the connected account from Stripe.",
      );

      return retryLater(notification.id, "account_fetch_failed");
    }

    const applyRes = await db.rpc("apply_account_event", {
      p_event_id: rawEventId,
      p_attempt: attempt,
      p_snapshot: snapshot ? toJsonObject(snapshot) : null,
    });

    if (applyRes.error) {
      if (applyRes.error.code !== "55000") {
        await recordFailure(
          applyRes.error.code ?? "apply_account_event_failed",
          applyRes.error.message,
        );
      }

      return retryLater(notification.id, "apply_failed");
    }

    const parsedApply = rpcOutcomeSchema.safeParse(applyRes.data);

    return NextResponse.json({
      received: true,
      eventId: notification.id,
      outcome: parsedApply.success
        ? (parsedApply.data.outcome ?? "applied")
        : "applied",
    });
  };
}

export const POST = createStripeConnectWebhookHandler();
