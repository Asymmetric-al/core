import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { assert, describe, expect, it, vi } from "vitest";

import { createStripeClient } from "../../../../packages/api/src/stripe/client";
import {
  DEFERRED_EVENT_TYPES,
  createStripePaymentEventsWebhookHandler,
} from "../../../../packages/api/src/stripe/payment-events-webhook";

const SECRET = "whsec_wp8a_payment_events_test_secret";
const TENANT_A = "00000000-0000-0000-0000-00000000000a";
const stripeHelper = createStripeClient("sk_test_dummy");

type EventObject = {
  id: string;
  object: string;
  amount?: number;
  amount_received?: number;
  amount_paid?: number;
  currency?: string;
  livemode?: boolean;
  payment_intent?: string;
  customer?: string;
  subscription?: string;
  metadata?: Record<string, string>;
};

function snapshotEvent(
  over: Partial<{
    id: string;
    type: string;
    livemode: boolean;
    account: string | null;
    object: EventObject;
  }> = {},
) {
  const account = over.account === undefined ? "acct_alpha1" : over.account;

  const event = {
    id: over.id ?? "evt_pay_001",
    object: "event",
    api_version: "2026-10-28.acacia",
    created: 1_790_000_000,
    livemode: over.livemode ?? false,
    type: over.type ?? "payment_intent.succeeded",
    data: {
      object: over.object ?? {
        id: "pi_alpha1",
        object: "payment_intent",
        amount: 10_330,
        amount_received: 10_330,
        currency: "usd",
        livemode: over.livemode ?? false,
        metadata: { asym_intake: "forged-tenant-b-intake" },
      },
    },
  };

  if (account !== null) {
    return { ...event, account };
  }

  return event;
}

function signed(rawBody: string, secret = SECRET) {
  return stripeHelper.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
  });
}

function request(rawBody: string, signature?: string) {
  const headers = {
    "content-type": "application/json",
    ...(signature !== undefined && { "stripe-signature": signature }),
  };

  return new NextRequest(
    "https://admin.asymmetric.al/api/webhooks/stripe-payment-events",
    {
      method: "POST",
      headers,
      body: rawBody,
    },
  );
}

type StoredEvent = {
  id: string;
  tenant_id: string | null;
  stripe_event_id: string;
  payload_sha256: string;
  livemode: boolean;
  processing_status: string;
};

type EventArgs = {
  p_event?: string;
  p_payments?: { id: string } | null;
  p_event_id?: string;
  p_attempt?: number;
  p_snapshot?: { id: string; livemode: boolean } | null;
};

function fakeDatabase(
  options: {
    claim?: { claimed: boolean; terminal: boolean; outcome: string };
    applyError?: { code?: string; message: string };
    applyOutcome?: string;
    applyData?: {
      outcome: string | number | null;
      reason?: string;
      cancel_operation_id?: string | number;
    };
  } = {},
) {
  const mappings = [
    {
      tenant_id: TENANT_A,
      provider_account_id: "acct_alpha1",
      livemode: false,
    },
  ];

  const stored: StoredEvent[] = [];
  const rpcCalls: { fn: string; args: EventArgs }[] = [];
  const lookups: Partial<(typeof mappings)[number]>[] = [];
  const touched: string[] = [];
  let seq = 0;

  const rpc = async (fn: string, args: EventArgs) => {
    rpcCalls.push({ fn, args });

    if (fn === "claim_provider_event") {
      return {
        data: options.claim ?? {
          claimed: true,
          terminal: false,
          outcome: "claimed",
          attempt: 1,
        },
        error: null,
      };
    }

    if (fn === "apply_payment_outcome") {
      if (options.applyError) {
        return { data: null, error: options.applyError };
      }

      return {
        data: options.applyData ?? {
          outcome: options.applyOutcome ?? "staged",
        },
        error: null,
      };
    }

    if (fn === "defer_payment_event") {
      return { data: { outcome: "deferred" }, error: null };
    }

    if (fn === "apply_invoice" || fn === "apply_subscription_state") {
      return {
        data: { outcome: options.applyOutcome ?? "recorded" },
        error: null,
      };
    }

    if (fn === "record_provider_event_failure") {
      return { data: { outcome: "failed" }, error: null };
    }

    return { data: null, error: { message: `unexpected ${fn}` } };
  };

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.replace("/rest/v1/", "");

    if (table.startsWith("rpc/")) {
      const args = await parsePostgrestJsonBody(
        init,
        z.looseObject({
          p_event: z.string().optional(),
          p_payments: z.looseObject({ id: z.string() }).nullish(),
          p_event_id: z.string().optional(),
          p_attempt: z.number().optional(),
          p_snapshot: z
            .looseObject({ id: z.string(), livemode: z.boolean() })
            .nullish(),
        }),
      );

      const result = await rpc(table.slice(4), args);

      return result.error
        ? Response.json(result.error, { status: 400 })
        : Response.json(result.data);
    }

    touched.push(table);

    if (table === "payment_provider_accounts") {
      const filter: Partial<(typeof mappings)[number]> = {};

      for (const [key, value] of searchParams) {
        if (key === "provider_account_id" && value.startsWith("eq.")) {
          filter.provider_account_id = value.slice(3);
        } else if (
          key === "livemode" &&
          (value === "eq.false" || value === "eq.true")
        ) {
          filter.livemode = value === "eq.true";
        } else if (key !== "select") {
          throw new Error(`Unexpected account filter: ${key}`);
        }
      }

      lookups.push({ ...filter });

      return Response.json(
        mappings
          .filter(
            (row) =>
              (filter.provider_account_id === undefined ||
                row.provider_account_id === filter.provider_account_id) &&
              (filter.livemode === undefined ||
                row.livemode === filter.livemode),
          )
          .slice(0, 1),
      );
    }

    if (table !== "stripe_connect_events") {
      throw new Error(`The payment-event destination must not touch ${table}`);
    }

    if (init?.method === "POST") {
      const row = await parsePostgrestJsonBody(
        init,
        z.looseObject({
          tenant_id: z.string().nullable(),
          stripe_event_id: z.string(),
          payload_sha256: z.string(),
          livemode: z.boolean(),
          processing_status: z.string(),
        }),
      );

      if (stored.some((e) => e.stripe_event_id === row.stripe_event_id)) {
        return Response.json(
          { code: "23505", message: "duplicate" },
          { status: 409 },
        );
      }

      seq += 1;

      const saved = {
        id: `00000000-0000-0000-0000-0000000002${String(seq).padStart(2, "0")}`,
        ...row,
      };

      stored.push(saved);

      return Response.json(saved, { status: 201 });
    }

    const eventId = searchParams.get("stripe_event_id");

    return Response.json(
      stored
        .filter((row) => eventId === `eq.${row.stripe_event_id}`)
        .slice(0, 1),
    );
  });

  return { client, stored, rpcCalls, lookups, touched };
}

function handlerWith(
  db: ReturnType<typeof fakeDatabase>,
  secret: string | null = SECRET,
  sendCancel: (operationId: string) => Promise<void> = async () => undefined,
) {
  return createStripePaymentEventsWebhookHandler({
    getWebhookSecret: () => secret ?? undefined,
    adminClientFactory: () => ({ client: db.client, error: null }),
    sendCancel,
  });
}

describe("AL-2681 PR 2a: the payment-event destination (mounted; refuses without its secret)", () => {
  it("refuses without its secret, a signature, or a valid one, and stores nothing", async () => {
    const db = fakeDatabase();
    const raw = JSON.stringify(snapshotEvent());
    expect(
      (await handlerWith(db, null)(request(raw, signed(raw)))).status,
    ).toBe(503);
    expect(
      (await handlerWith(db, "  ")(request(raw, signed(raw)))).status,
    ).toBe(503);
    expect((await handlerWith(db)(request(raw))).status).toBe(400);
    expect(
      (await handlerWith(db)(request(raw, signed(raw, "whsec_other")))).status,
    ).toBe(400);
    const altered = raw.replaceAll("10330", "10331");
    expect(altered).not.toBe(raw);
    expect((await handlerWith(db)(request(altered, signed(raw)))).status).toBe(
      400,
    );
    expect(db.stored).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });

  it("stores verified mismatched evidence once, without attributing live money to a test binding or dispatching it", async () => {
    const db = fakeDatabase();
    const raw = JSON.stringify(snapshotEvent({ livemode: true }));
    expect((await handlerWith(db)(request(raw))).status).toBe(400);
    expect(
      (await handlerWith(db)(request(raw, signed(raw, "whsec_other")))).status,
    ).toBe(400);
    expect(db.stored).toEqual([]);

    for (let i = 0; i < 2; i++) {
      const res = await handlerWith(db)(request(raw, signed(raw)));
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        received: true,
        outcome: "ignored_mode_mismatch",
      });
    }

    expect(db.stored).toHaveLength(1);
    expect(db.stored[0]).toMatchObject({
      tenant_id: null,
      provider_account_id: "acct_alpha1",
      livemode: true,
      processing_status: "ignored",
      processing_outcome: { outcome: "mode_mismatch" },
      raw_payload: z.json().parse(JSON.parse(raw)),
    });
    expect(db.lookups).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });

  it("refuses an amount written as an exponent, which jsonb would read as an integer (ADR 0009 decision 17)", async () => {
    const db = fakeDatabase();

    const raw = JSON.stringify(snapshotEvent()).replace(
      '"amount":10330',
      '"amount":1.033e4',
    );

    expect(raw).toContain("1.033e4");
    const res = await handlerWith(db)(request(raw, signed(raw)));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: "payment_event_malformed",
    });
    expect(db.stored).toEqual([]);

    const fractional = JSON.stringify(snapshotEvent()).replace(
      '"amount_received":10330',
      '"amount_received":10330.0',
    );

    const res2 = await handlerWith(db)(request(fractional, signed(fractional)));
    expect(res2.status).toBe(400);
  });

  it("takes the organization from the event's account in test mode only, whatever the metadata names, then claims and applies in its own request", async () => {
    const db = fakeDatabase();
    const raw = JSON.stringify(snapshotEvent());
    const res = await handlerWith(db)(request(raw, signed(raw)));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      received: true,
      eventId: "evt_pay_001",
      outcome: "staged",
    });
    expect(db.lookups).toEqual([
      { provider_account_id: "acct_alpha1", livemode: false },
    ]);
    expect(db.stored).toHaveLength(1);
    expect(db.stored[0]).toMatchObject({
      tenant_id: TENANT_A,
      stripe_event_id: "evt_pay_001",
      event_type: "payment_intent.succeeded",
      livemode: false,
      provider_account_id: "acct_alpha1",
      processing_status: "received",
    });
    const stored1 = db.stored[0];
    assert.isDefined(stored1);
    expect(stored1.payload_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(db.rpcCalls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "apply_payment_outcome",
    ]);
    const rpcCall = db.rpcCalls[1];
    assert.isDefined(rpcCall);
    const stored2 = db.stored[0];
    assert.isDefined(stored2);
    expect(rpcCall.args).toEqual({
      p_event_id: stored2.id,
      p_attempt: 1,
    });
  });

  it("stores an unknown account's or a platform event as ignored and applies nothing", async () => {
    for (const account of ["acct_unknown9", null]) {
      const db = fakeDatabase();
      const raw = JSON.stringify(snapshotEvent({ account }));
      const res = await handlerWith(db)(request(raw, signed(raw)));
      expect(res.status).toBe(200);
      expect(db.stored[0]).toMatchObject({
        tenant_id: null,
        processing_status: "ignored",
      });
      expect(db.rpcCalls).toEqual([]);
    }
  });

  it("defers a connected refund or dispute to WP8c instead of applying it", async () => {
    expect([...DEFERRED_EVENT_TYPES].sort()).toEqual(
      [
        "charge.dispute.closed",
        "charge.dispute.created",
        "charge.dispute.funds_reinstated",
        "charge.dispute.funds_withdrawn",
        "charge.dispute.updated",
        "charge.refund.updated",
        "charge.refunded",
        "refund.created",
        "refund.failed",
        "refund.updated",
      ].sort(),
    );

    for (const type of ["charge.refunded", "charge.dispute.created"]) {
      const db = fakeDatabase();

      const raw = JSON.stringify(
        snapshotEvent({
          type,
          object: {
            id: "ch_1",
            object: "charge",
            payment_intent: "pi_alpha1",
            amount: 10_330,
          },
        }),
      );

      const res = await handlerWith(db)(request(raw, signed(raw)));
      expect(res.status).toBe(200);
      expect(db.rpcCalls.map((c) => c.fn)).toEqual([
        "claim_provider_event",
        "defer_payment_event",
      ]);
    }
  });

  it("a second delivery finds the stored event; a terminal claim answers received", async () => {
    const db = fakeDatabase({
      claim: { claimed: false, terminal: true, outcome: "processed" },
    });

    const raw = JSON.stringify(snapshotEvent());
    await handlerWith(db)(request(raw, signed(raw)));
    const res = await handlerWith(db)(request(raw, signed(raw)));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      received: true,
      eventId: "evt_pay_001",
      outcome: "processed",
    });
    expect(db.stored).toHaveLength(1);
    expect(db.rpcCalls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "claim_provider_event",
    ]);
    const rpcCall1 = db.rpcCalls[1];
    assert.isDefined(rpcCall1);
    const stored3 = db.stored[0];
    assert.isDefined(stored3);
    expect(rpcCall1.args).toMatchObject({
      p_event_id: stored3.id,
    });
  });

  it("a failed apply records the failure and asks the provider to deliver again", async () => {
    const db = fakeDatabase({ applyError: { code: "XX000", message: "boom" } });
    const raw = JSON.stringify(snapshotEvent());
    const res = await handlerWith(db)(request(raw, signed(raw)));
    expect(res.status).toBe(503);
    expect(db.rpcCalls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "apply_payment_outcome",
      "record_provider_event_failure",
    ]);
    const stored = db.stored[0];
    assert.isDefined(stored);
    expect(
      db.rpcCalls.at(-1)?.args,
      "a Stripe payment event with a transient apply error must remain retryable on redelivery",
    ).toMatchObject({
      p_event_id: stored.id,
      p_attempt: 1,
      p_retryable: true,
      p_retry_delay_seconds: 60,
    });
  });

  it("a tenant named in the metadata is never believed: the organization is the account's (W8-R39)", async () => {
    const db = fakeDatabase();
    const event = snapshotEvent();
    const object = event.data.object;
    object.metadata = {
      tenant_id: "00000000-0000-0000-0000-00000000000b",
      asym_intake: "x",
    };
    const raw = JSON.stringify(event);
    const res = await handlerWith(db)(request(raw, signed(raw)));
    expect(res.status).toBe(200);
    expect(db.stored[0]).toMatchObject({ tenant_id: TENANT_A });
    expect(db.lookups).toEqual([
      { provider_account_id: "acct_alpha1", livemode: false },
    ]);
  });
});

const repoRoot = process.cwd();

function latestApplyFunction() {
  const head =
    "CREATE OR REPLACE FUNCTION tenant_guard.money_apply_payment_event(";

  const dir = path.join(repoRoot, "supabase/migrations");

  const migrations = readdirSync(dir)
    .filter((name) => /^\d{14}_.*\.sql$/.test(name))
    .sort()
    .reverse();

  for (const name of migrations) {
    const sql = readFileSync(path.join(dir, name), "utf-8").replaceAll(
      /^[ \t]*--.*$/gm,
      "",
    );

    const start = sql.indexOf(head);

    if (start !== -1) {
      return sql.slice(start, sql.indexOf("$$;", start));
    }
  }

  throw new Error(
    "No migration defines tenant_guard.money_apply_payment_event",
  );
}

function appRouteFiles() {
  const files: string[] = [];

  for (const app of ["admin", "donor", "missionary"]) {
    const dir = path.join(repoRoot, "apps", app, "app");

    for (const entry of readdirSync(dir, {
      recursive: true,
      encoding: "utf-8",
    })) {
      if (/(^|[\\/])route\.tsx?$/.test(entry)) {
        files.push(path.join(dir, entry));
      }
    }
  }

  return files;
}

describe("AL-2681 part C-2b, NB-02: an invoice or subscription event never moves a pledge counter", () => {
  it.each([
    ["invoice.paid", "invoice", "apply_invoice", "not_recurring"],
    [
      "invoice.payment_succeeded",
      "invoice",
      "apply_payment_outcome",
      "ignored_type",
    ],
    ["invoice.payment_failed", "invoice", "apply_invoice", "not_recurring"],
    [
      "customer.subscription.updated",
      "subscription",
      "apply_subscription_state",
      "not_recurring",
    ],
    [
      "customer.subscription.deleted",
      "subscription",
      "apply_subscription_state",
      "not_recurring",
    ],
  ])(
    "%s reaches %s's reducer %s and is answered %s, and no pledge table is touched",
    async (type, object, command, outcome) => {
      const db = fakeDatabase({ applyOutcome: outcome });

      const raw = JSON.stringify(
        snapshotEvent({
          id: `evt_${object}_1`,
          type,
          object: {
            id: object === "invoice" ? "in_1" : "sub_1",
            object,
            customer: "cus_1",
            subscription: "sub_1",
            amount_paid: 10_330,
            metadata: { pledge_id: "pledge_1" },
          },
        }),
      );

      const res = await handlerWith(db)(request(raw, signed(raw)));
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        received: true,
        eventId: `evt_${object}_1`,
        outcome,
      });
      expect(db.rpcCalls.map((c) => c.fn)).toEqual([
        "claim_provider_event",
        command,
      ]);
      expect([...new Set(db.touched)].sort()).toEqual([
        "payment_provider_accounts",
        "stripe_connect_events",
      ]);
    },
  );

  it("the stored-event apply answers ignored_type for every type but the four payment-intent outcomes, and names no pledge", () => {
    const body = latestApplyFunction();

    const effect = /v_effect := CASE v_event\.event_type([\s\S]*?)END;/.exec(
      body,
    );

    expect(
      [...(effect?.[1] ?? "").matchAll(/WHEN '([a-z_.]+)'/g)].map((m) => m[1]),
    ).toEqual([
      "payment_intent.succeeded",
      "payment_intent.canceled",
      "payment_intent.processing",
      "payment_intent.payment_failed",
    ]);
    expect(body).toMatch(
      /IF v_effect IS NULL THEN\s+RETURN pg_catalog\.jsonb_build_object\('outcome', 'ignored_type'\);/,
    );
    expect(body).not.toMatch(/pledge/i);
  });

  it("no app route mounts the retired webhook that moved pledge counters, and its pledge writer is gone", () => {
    expect(
      existsSync(path.join(repoRoot, "packages/api/src/stripe/recurring.ts")),
    ).toBe(false);

    const mounts = appRouteFiles().filter((file) =>
      /@asym\/api\/stripe\/(webhooks|recurring)["']/.test(
        readFileSync(file, "utf-8"),
      ),
    );

    expect(mounts).toEqual([]);
  });
});

describe("AL-2681 WP8c pull request 1, issue 2857 item 22 part 1: a fourth decline's cancel is sent after the apply commits, and the schedule is its fallback", () => {
  const OPERATION = "99999999-9999-4999-8999-999999999999";

  it("an apply that abandoned the gift sends its cancel request once, after the apply, and answers the outcome", async () => {
    const db = fakeDatabase({
      applyData: {
        outcome: "abandoned",
        reason: "fourth_decline",
        cancel_operation_id: OPERATION,
      },
    });

    const order: string[] = [];

    const sendCancel = vi.fn(async (id: string) => {
      order.push(`send:${id}:after:${db.rpcCalls.map((c) => c.fn).join(",")}`);
    });

    const raw = JSON.stringify(
      snapshotEvent({ type: "payment_intent.payment_failed" }),
    );

    const res = await handlerWith(
      db,
      SECRET,
      sendCancel,
    )(request(raw, signed(raw)));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ outcome: "abandoned" });
    expect(sendCancel).toHaveBeenCalledOnce();
    expect(order).toEqual([
      `send:${OPERATION}:after:claim_provider_event,apply_payment_outcome`,
    ]);
  });

  it.each([
    { outcome: 42, cancel_operation_id: OPERATION, expected: "42", sends: 1 },
    {
      outcome: null,
      cancel_operation_id: OPERATION,
      expected: "applied",
      sends: 1,
    },
    {
      outcome: "abandoned",
      cancel_operation_id: 42,
      expected: "abandoned",
      sends: 0,
    },
  ])(
    "handles the applied outcome and cancel ID independently for $outcome",
    async ({ outcome, cancel_operation_id, expected, sends }) => {
      const db = fakeDatabase({ applyData: { outcome, cancel_operation_id } });
      const sendCancel = vi.fn(async () => undefined);

      const raw = JSON.stringify(
        snapshotEvent({ type: "payment_intent.payment_failed" }),
      );

      const res = await handlerWith(
        db,
        SECRET,
        sendCancel,
      )(request(raw, signed(raw)));

      expect(res.status).toBe(200);
      expect(sendCancel.mock.calls).toEqual(sends === 1 ? [[OPERATION]] : []);
      await expect(res.json()).resolves.toMatchObject({ outcome: expected });
    },
  );

  it("a send that fails is left to the schedule: the webhook still answers 200", async () => {
    const db = fakeDatabase({
      applyData: { outcome: "abandoned", cancel_operation_id: OPERATION },
    });

    const sendCancel = vi.fn(async () => {
      throw new Error("Stripe unavailable");
    });

    const raw = JSON.stringify(
      snapshotEvent({ type: "payment_intent.payment_failed" }),
    );

    const res = await handlerWith(
      db,
      SECRET,
      sendCancel,
    )(request(raw, signed(raw)));

    expect(res.status).toBe(200);
    expect(sendCancel).toHaveBeenCalledOnce();
  });

  it("an apply with no cancel request sends nothing", async () => {
    const db = fakeDatabase({ applyOutcome: "applied" });
    const sendCancel = vi.fn(async () => undefined);

    const raw = JSON.stringify(
      snapshotEvent({ type: "payment_intent.payment_failed" }),
    );

    await handlerWith(db, SECRET, sendCancel)(request(raw, signed(raw)));
    expect(sendCancel).not.toHaveBeenCalled();
  });
});
