import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import { Stripe } from "../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import { proxy as adminProxy } from "../../../../apps/admin/proxy";
import { createStripeClient } from "../../../../packages/api/src/stripe/client";
import { createStripeConnectWebhookHandler } from "../../../../packages/api/src/stripe/connect-webhook";

const REPO_ROOT = path.resolve(
  new URL("../../../../", import.meta.url).pathname,
);

const WEBHOOK_SECRET = "whsec_wp8a_connect_test_secret";
const TENANT_A = "00000000-0000-0000-0000-00000000000a";
const INTENT_A = "44444444-4444-4444-4444-444444444444";
const stripeHelper = createStripeClient("sk_test_dummy");

function thinEvent(
  overrides: Partial<{
    id: string;
    type: string;
    livemode: boolean;
    account: string | null;
  }> = {},
) {
  const account =
    overrides.account === undefined ? "acct_alpha1" : overrides.account;

  return {
    id: overrides.id ?? "evt_thin_001",
    object: "v2.core.event",
    type:
      overrides.type ??
      "v2.core.account[configuration.merchant].capability_status_updated",
    created: "2026-11-23T10:00:00.000Z",
    livemode: overrides.livemode ?? false,
    related_object: account
      ? {
          id: account,
          type: "v2.core.account",
          url: `/v2/core/accounts/${account}`,
        }
      : null,
  };
}

function signed(
  payload:
    | ReturnType<typeof thinEvent>
    | {
        id: string;
        object: string;
        type: string;
        account: string;
        data: { object: { id: string } };
      },
  secret = WEBHOOK_SECRET,
) {
  const rawBody = JSON.stringify(payload);

  return {
    rawBody,
    signature: stripeHelper.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret,
    }),
  };
}

function request(rawBody: string, signature?: string) {
  const headers = {
    "content-type": "application/json",
    ...(signature !== undefined && { "stripe-signature": signature }),
  };

  return new NextRequest(
    "https://admin.asymmetric.al/api/webhooks/stripe-connect",
    { method: "POST", headers, body: rawBody },
  );
}

type Snapshot = {
  id: string;
  livemode: boolean;
  closed?: boolean;
  dashboard?: string;
  metadata?: Record<string, string>;
  configuration?: {
    merchant: { capabilities: { card_payments: { status: string } } };
  };
};

function fakeProvider(
  accounts: Record<string, Snapshot>,
  options: { fail?: boolean } = {},
) {
  const retrieved: string[] = [];
  const order: string[] = [];

  const client = {
    v2: {
      core: {
        accounts: {
          create: vi.fn(),
          retrieve: vi.fn(
            async (id: string, params?: { include?: string[] }) => {
              retrieved.push(id);
              order.push(`fetch:${id}:${(params?.include ?? []).join("+")}`);

              if (options.fail) {
                throw new Error("Stripe unavailable");
              }

              const account = accounts[id];

              if (!account) {
                throw new Error("No such account");
              }

              return account;
            },
          ),
        },
        accountLinks: { create: vi.fn() },
      },
    },
  };

  return { client, retrieved, order };
}

type StoredEvent = {
  id: string;
  tenant_id: string | null;
  stripe_event_id: string;
  payload_sha256?: string;
  livemode?: boolean;
  processing_status: string;
};

type EventArgs = {
  p_event_id?: string;
  p_attempt?: number;
  p_snapshot?: { id: string; livemode: boolean } | null;
};

function fakeDatabase(
  options: {
    mappings?: {
      tenant_id: string;
      provider_account_id: string;
      livemode: boolean;
    }[];
    claim?: {
      claimed: boolean;
      terminal: boolean;
      outcome: string;
      attempt?: number;
      provider_read_account?: string | null;
    };
    applyError?: { code?: string; message: string };
    confirmOutcome?: string;
    seed?: StoredEvent[];
  } = {},
) {
  const mappings = [...(options.mappings ?? [])];
  const stored: StoredEvent[] = [...(options.seed ?? [])];
  const rpcCalls: { fn: string; args: EventArgs }[] = [];
  const order: string[] = [];
  const tablesTouched: string[] = [];
  let seq = 0;

  const rpc = async (fn: string, args: EventArgs) => {
    rpcCalls.push({ fn, args });
    order.push(fn);

    if (fn === "confirm_payment_account_onboarding") {
      const outcome = options.confirmOutcome ?? "confirmed";
      const snapshot = args.p_snapshot;

      if (outcome === "confirmed") {
        assert.exists(snapshot);
        mappings.push({
          tenant_id: TENANT_A,
          provider_account_id: snapshot.id,
          livemode: snapshot.livemode,
        });
      }

      return { data: { outcome }, error: null };
    }

    if (fn === "claim_provider_event") {
      return {
        data: options.claim ?? {
          claimed: true,
          terminal: false,
          outcome: "claimed",
          attempt: 1,
          provider_read_account: mappings[0]?.provider_account_id,
        },
        error: null,
      };
    }

    if (fn === "apply_account_event") {
      if (options.applyError) {
        return { data: null, error: options.applyError };
      }

      return { data: { outcome: "applied", status: "active" }, error: null };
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

    tablesTouched.push(table);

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
      throw new Error(`The connected-accounts webhook must not touch ${table}`);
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

      order.push(`store:${String(row.tenant_id)}`);

      if (stored.some((e) => e.stripe_event_id === row.stripe_event_id)) {
        return Response.json(
          { code: "23505", message: "duplicate" },
          { status: 409 },
        );
      }

      seq += 1;

      const saved = {
        id: `00000000-0000-0000-0000-0000000001${String(seq).padStart(2, "0")}`,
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

  return { client, stored, rpcCalls, order, tablesTouched, mappings };
}

function handler(
  db: ReturnType<typeof fakeDatabase>,
  provider: ReturnType<typeof fakeProvider>,
  options: { secret?: string; secretKey?: string } = {},
) {
  const adminClientFactory = vi.fn(() => ({
    client: db.client,
    error: null,
  }));

  const createProviderStripe = vi.fn(() => provider.client);

  const POST = createStripeConnectWebhookHandler({
    getWebhookSecret: () => options.secret ?? WEBHOOK_SECRET,
    getSecretKey: () => options.secretKey ?? "sk_test_platform",
    adminClientFactory,
    createProviderStripe,
  });

  return { POST, adminClientFactory, createProviderStripe };
}

const accountSnapshot = (
  id: string,
  card: string,
  metadata: Record<string, string> = {},
): Snapshot => ({
  id,
  livemode: false,
  closed: false,
  dashboard: "full",
  metadata,
  configuration: {
    merchant: { capabilities: { card_payments: { status: card } } },
  },
});

function collectStripeWebhookRoutes(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") {
      continue;
    }

    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      collectStripeWebhookRoutes(full, acc);
    } else if (
      entry.name === "route.ts" &&
      /[/\\]webhooks[/\\]stripe[^/\\]*[/\\]route\.ts$/.test(full)
    ) {
      acc.push(path.relative(REPO_ROOT, full).replaceAll("\\", "/"));
    }
  }

  return acc.sort();
}

describe("Connected-accounts webhook: thin v2 account events (W8-R3, W8-R10, R31, R33, R38)", () => {
  it("answers 503 without touching the database while STRIPE_CONNECT_WEBHOOK_SECRET is unset", async () => {
    const { POST, adminClientFactory, createProviderStripe } = handler(
      fakeDatabase(),
      fakeProvider({}),
      {
        secret: "",
      },
    );

    const { rawBody, signature } = signed(thinEvent());
    const res = await POST(request(rawBody, signature));
    expect(res.status).toBe(503);
    expect(adminClientFactory).not.toHaveBeenCalled();
    expect(createProviderStripe).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong signature, and a v1 snapshot payload, before any database access", async () => {
    const { POST, adminClientFactory, createProviderStripe } = handler(
      fakeDatabase(),
      fakeProvider({}),
    );

    const good = signed(thinEvent());
    expect((await POST(request(good.rawBody))).status).toBe(400);
    const forged = signed(thinEvent(), "whsec_someone_else");
    expect((await POST(request(forged.rawBody, forged.signature))).status).toBe(
      400,
    );

    const snapshot = signed({
      id: "evt_v1",
      object: "event",
      type: "account.updated",
      account: "acct_alpha1",
      data: { object: { id: "acct_alpha1" } },
    });

    expect(
      (await POST(request(snapshot.rawBody, snapshot.signature))).status,
    ).toBe(400);
    expect(adminClientFactory).not.toHaveBeenCalled();
    expect(createProviderStripe).not.toHaveBeenCalled();
  });

  it("stores an event for an unknown account without a tenant and claims nothing", async () => {
    const db = fakeDatabase();

    const provider = fakeProvider({
      acct_stranger: accountSnapshot("acct_stranger", "active"),
    });

    const { POST } = handler(db, provider);

    const { rawBody, signature } = signed(
      thinEvent({ account: "acct_stranger" }),
    );

    const res = await POST(request(rawBody, signature));
    expect(res.status).toBe(200);
    expect(db.stored).toEqual([
      expect.objectContaining({
        tenant_id: null,
        provider_account_id: "acct_stranger",
        processing_status: "ignored",
        event_type:
          "v2.core.account[configuration.merchant].capability_status_updated",
      }),
    ]);
    expect(db.rpcCalls).toEqual([]);
    expect(db.tablesTouched).not.toContain("stripe_raw_events");
  });

  it("confirms the mapping from a signed event when Stripe says the account carries an open intent, then stores, claims, re-reads Stripe and applies", async () => {
    const db = fakeDatabase();

    const provider = fakeProvider({
      acct_alpha1: accountSnapshot("acct_alpha1", "active", {
        asym_onboarding_intent: INTENT_A,
        tenant_id: "00000000-0000-0000-0000-00000000000b",
      }),
    });

    const { POST } = handler(db, provider);

    const { rawBody, signature } = signed(
      thinEvent({ type: "v2.core.account.created" }),
    );

    const res = await POST(request(rawBody, signature));
    expect(res.status).toBe(200);
    expect(db.rpcCalls[0]).toEqual({
      fn: "confirm_payment_account_onboarding",
      args: {
        p_stripe_event_id: "evt_thin_001",
        p_livemode: false,
        p_snapshot: {
          id: "acct_alpha1",
          livemode: false,
          closed: false,
          dashboard: "full",
          card_payments_status: "active",
          metadata: { asym_onboarding_intent: INTENT_A },
        },
      },
    });
    expect(db.order).toEqual([
      "confirm_payment_account_onboarding",
      `store:${TENANT_A}`,
      "claim_provider_event",
      "apply_account_event",
    ]);
    expect(provider.order).toEqual([
      "fetch:acct_alpha1:configuration.merchant+requirements",
      "fetch:acct_alpha1:configuration.merchant+requirements",
    ]);
    expect(db.stored[0]).toMatchObject({
      tenant_id: TENANT_A,
      processing_status: "received",
    });
  });

  it("an unknown account whose Stripe record carries no intent, or whose confirmation is refused, stays tenantless", async () => {
    for (const [metadata, outcome] of [
      [{}, "confirmed"],
      [{ asym_onboarding_intent: INTENT_A }, "account_already_mapped"],
    ] as const) {
      const db = fakeDatabase({ confirmOutcome: outcome });

      const provider = fakeProvider({
        acct_alpha1: accountSnapshot("acct_alpha1", "active", metadata),
      });

      const { rawBody, signature } = signed(thinEvent());
      const res = await handler(db, provider).POST(request(rawBody, signature));

      expect(res.status).toBe(200);
      expect(db.stored[0]).toMatchObject({
        tenant_id: null,
        processing_status: "ignored",
      });
      expect(db.rpcCalls.map((c) => c.fn)).not.toContain(
        "claim_provider_event",
      );
    }
  });

  it("asks Stripe to retry, storing nothing, when Stripe cannot be read for an unmapped account", async () => {
    const db = fakeDatabase();
    const provider = fakeProvider({}, { fail: true });
    const { rawBody, signature } = signed(thinEvent());
    const res = await handler(db, provider).POST(request(rawBody, signature));
    expect(res.status).toBe(503);
    expect(db.stored).toEqual([]);
  });

  it.each(["lease_active", "account_busy", "not_due"])(
    "answers a non-terminal claim (%s) so that Stripe retries (R33)",
    async (outcome) => {
      const db = fakeDatabase({
        mappings: [
          {
            tenant_id: TENANT_A,
            provider_account_id: "acct_alpha1",
            livemode: false,
          },
        ],
        claim: { claimed: false, terminal: false, outcome },
      });

      const provider = fakeProvider({});
      const { rawBody, signature } = signed(thinEvent());
      const res = await handler(db, provider).POST(request(rawBody, signature));
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({ outcome, retry: true });
      expect(provider.retrieved).toEqual([]);
    },
  );

  it("acknowledges a terminal claim without applying", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
      claim: { claimed: false, terminal: true, outcome: "processed" },
    });

    const { rawBody, signature } = signed(thinEvent());

    const res = await handler(db, fakeProvider({})).POST(
      request(rawBody, signature),
    );

    expect(res.status).toBe(200);
    expect(db.rpcCalls.map((c) => c.fn)).toEqual(["claim_provider_event"]);
  });

  it.each([
    ["before the event is claimed", [], []],
    [
      "after the event is claimed",
      [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
      ["claim_provider_event", "record_provider_event_failure"],
    ],
  ])(
    "waits ten seconds in all for an account read whose answer never ends, %s, and asks Stripe to send the event again (AL-2671 FR-153)",
    async (_label, mappings, calls) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });

      const db = fakeDatabase({ mappings });
      const provider = fakeProvider({});
      const { promise: endless } = Promise.withResolvers<never>();
      const retrieve = provider.client.v2.core.accounts.retrieve;
      retrieve.mockReturnValue(endless);

      const { rawBody, signature } = signed(thinEvent());
      let settled = false;

      const answered = handler(db, provider)
        .POST(request(rawBody, signature))
        .finally(() => {
          settled = true;
        });

      await vi.waitFor(() => {
        expect(retrieve).toHaveBeenCalledOnce();
      });
      await vi.advanceTimersByTimeAsync(9000);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => {
        expect(settled).toBe(true);
      });
      const res = await answered;

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({
        outcome: "account_fetch_failed",
        retry: true,
      });
      expect(db.rpcCalls.map((c) => c.fn)).toEqual(calls);
    },
  );

  it("leaves no timer behind once the account has answered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const provider = fakeProvider({});
    const { rawBody, signature } = signed(thinEvent());

    await handler(fakeDatabase({ mappings: [] }), provider).POST(
      request(rawBody, signature),
    );

    expect(provider.client.v2.core.accounts.retrieve).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives its own Stripe client the same ten seconds for each answer (AL-2671 FR-153)", async () => {
    const send = vi
      .spyOn(
        Object.getPrototypeOf(Stripe.createNodeHttpClient()),
        "makeRequest",
      )
      .mockResolvedValue({
        getStatusCode: () => 404,
        getHeaders: () => ({}),
        getRawResponse: () => ({}),
        toStream: () => null,
        toJSON: async () => ({ error: { message: "No such account" } }),
      });

    onTestFinished(() => {
      send.mockRestore();
    });

    const db = fakeDatabase();
    const { rawBody, signature } = signed(thinEvent());

    const POST = createStripeConnectWebhookHandler({
      getWebhookSecret: () => WEBHOOK_SECRET,
      getSecretKey: () => "sk_test_platform",
      adminClientFactory: () => ({ client: db.client, error: null }),
    });

    const res = await POST(request(rawBody, signature));
    const sent = z.array(z.unknown()).parse(send.mock.lastCall);

    expect(res.status).toBe(503);
    expect(sent[2]).toMatch(/^\/v2\/core\/accounts\/acct_alpha1/);
    expect(sent[7]).toBe(10_000);
  });

  it("records a retryable failure and asks Stripe to retry when the account cannot be re-read after the claim", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
    });

    const { rawBody, signature } = signed(thinEvent());

    const res = await handler(db, fakeProvider({}, { fail: true })).POST(
      request(rawBody, signature),
    );

    expect(res.status).toBe(503);
    expect(db.rpcCalls.map((c) => c.fn)).toEqual([
      "claim_provider_event",
      "record_provider_event_failure",
    ]);
    const stored = db.stored[0];
    assert.isDefined(stored);
    expect(
      db.rpcCalls.at(-1)?.args,
      "a Stripe Connect event with an account read failure must remain retryable on redelivery",
    ).toMatchObject({
      p_event_id: stored.id,
      p_attempt: 1,
      p_error_code: "account_fetch_failed",
      p_retryable: true,
      p_retry_delay_seconds: 60,
    });
  });

  it("passes no snapshot when a mapped update has no permission to read Stripe", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
      claim: {
        claimed: true,
        terminal: false,
        outcome: "claimed",
        attempt: 3,
        provider_read_account: null,
      },
    });

    const provider = fakeProvider({}, { fail: true });
    const { rawBody, signature } = signed(thinEvent());

    const response = await handler(db, provider).POST(
      request(rawBody, signature),
    );

    expect(provider.retrieved).toEqual([]);
    expect(response.status).toBe(200);
    expect(db.rpcCalls.at(-1)).toMatchObject({
      fn: "apply_account_event",
      args: { p_attempt: 3, p_snapshot: null },
    });
  });

  it("applies a closed event without reading the closed account", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
    });

    const { rawBody, signature } = signed(
      thinEvent({ type: "v2.core.account.closed" }),
    );

    const provider = fakeProvider({}, { fail: true });
    const res = await handler(db, provider).POST(request(rawBody, signature));

    expect(res.status).toBe(200);
    expect(provider.retrieved).toEqual([]);
    const eventId: unknown = expect.any(String);
    expect(db.rpcCalls.at(-1)).toEqual({
      fn: "apply_account_event",
      args: { p_event_id: eventId, p_attempt: 1, p_snapshot: null },
    });
  });

  it("a stale attempt is not reported as a failure; another apply error is, and both ask Stripe to retry", async () => {
    for (const [code, expected] of [
      ["55000", ["claim_provider_event", "apply_account_event"]],
      [
        "XX000",
        [
          "claim_provider_event",
          "apply_account_event",
          "record_provider_event_failure",
        ],
      ],
    ] as const) {
      const db = fakeDatabase({
        mappings: [
          {
            tenant_id: TENANT_A,
            provider_account_id: "acct_alpha1",
            livemode: false,
          },
        ],
        applyError: { code, message: "apply refused" },
      });

      const provider = fakeProvider({
        acct_alpha1: accountSnapshot("acct_alpha1", "active"),
      });

      const { rawBody, signature } = signed(thinEvent());
      const res = await handler(db, provider).POST(request(rawBody, signature));
      expect(res.status).toBe(503);
      expect(db.rpcCalls.map((c) => c.fn)).toEqual(expected);

      const stored = db.stored[0];
      assert.isDefined(stored);
      expect(
        db.rpcCalls.at(-1)?.args,
        "a Stripe Connect event with a transient apply error must remain retryable on redelivery",
      ).toMatchObject(
        code === "XX000"
          ? {
              p_event_id: stored.id,
              p_attempt: 1,
              p_retryable: true,
              p_retry_delay_seconds: 60,
            }
          : { p_event_id: stored.id, p_attempt: 1 },
      );
    }
  });

  it("de-duplicates within its own lane only and resolves the tenant from the stored mapping, never from the payload", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
    });

    const provider = fakeProvider({
      acct_alpha1: accountSnapshot("acct_alpha1", "active", {
        tenant_id: "00000000-0000-0000-0000-00000000000b",
      }),
    });

    const { POST } = handler(db, provider);
    const { rawBody, signature } = signed(thinEvent());
    expect((await POST(request(rawBody, signature))).status).toBe(200);
    expect((await POST(request(rawBody, signature))).status).toBe(200);
    expect(db.stored).toHaveLength(1);
    expect(db.stored[0]).toMatchObject({ tenant_id: TENANT_A });
    expect(db.tablesTouched).not.toContain("stripe_raw_events");
    const stored = db.stored[0];
    assert.isDefined(stored);
    expect(
      db.rpcCalls
        .filter((c) => c.fn === "claim_provider_event")
        .map((c) => c.args.p_event_id),
    ).toEqual([stored.id, stored.id]);
  });

  it("a live-mode event for an account mapped only in test mode is not attributed to the tenant", async () => {
    const db = fakeDatabase({
      mappings: [
        {
          tenant_id: TENANT_A,
          provider_account_id: "acct_alpha1",
          livemode: false,
        },
      ],
      confirmOutcome: "mode_mismatch",
    });

    const provider = fakeProvider({
      acct_alpha1: {
        ...accountSnapshot("acct_alpha1", "active", {
          asym_onboarding_intent: INTENT_A,
        }),
        livemode: true,
      },
    });

    const { rawBody, signature } = signed(thinEvent({ livemode: true }));
    const res = await handler(db, provider).POST(request(rawBody, signature));
    expect(res.status).toBe(200);
    expect(db.stored[0]).toMatchObject({ tenant_id: null, livemode: true });
    expect(provider.retrieved).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });

  it("admits originless signed POST to /api/webhooks/stripe-connect through the admin proxy", async () => {
    const res = await adminProxy(
      new NextRequest(
        "https://admin.asymmetric.al/api/webhooks/stripe-connect",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      ),
    );

    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("route surface (F7 / W8-R3; D-18, AL-2681: and the payment-event destination of W8-R39 beside it; part C-2b retires the legacy mounts): exactly one connected-accounts webhook route exists in apps/admin", () => {
    const routes = collectStripeWebhookRoutes(path.join(REPO_ROOT, "apps"));
    expect(routes).toEqual([
      "apps/admin/app/api/webhooks/stripe-connect/route.ts",
      "apps/admin/app/api/webhooks/stripe-payment-events/route.ts",
    ]);

    const connectRoute = readFileSync(
      path.join(
        REPO_ROOT,
        "apps/admin/app/api/webhooks/stripe-connect/route.ts",
      ),
      "utf-8",
    );

    expect(connectRoute).toContain("@asym/api/stripe/connect-webhook");

    const connectModule = readFileSync(
      path.join(REPO_ROOT, "packages/api/src/stripe/connect-webhook.ts"),
      "utf-8",
    );

    expect(connectModule).toContain("STRIPE_CONNECT_WEBHOOK_SECRET");
    expect(connectModule).toContain("parseEventNotification");
    expect(connectModule).not.toContain("stripe_raw_events");
    expect(connectModule).not.toMatch(/metadata\??\.tenant_id/);

    for (const legacy of [
      "apps/admin/app/api/webhooks/stripe/route.ts",
      "apps/donor/app/api/webhooks/stripe/route.ts",
      "apps/missionary/app/api/webhooks/stripe/route.ts",
    ]) {
      expect(existsSync(path.join(REPO_ROOT, legacy))).toBe(false);
    }
  });
});

describe("AL-2681 WP8c pull request 1, issue 2857 item 29: a Stripe key that cannot build a reader spends none of an account event's attempts", () => {
  it.each([
    ["a missing key", ""],
    ["a malformed key", "not_a_stripe_key"],
    ["a live key", "sk_live_platform"],
  ])(
    "%s: the mapped account's event is answered retry with no claim and no recorded failure",
    async (_label, secretKey) => {
      const db = fakeDatabase({
        mappings: [
          {
            tenant_id: TENANT_A,
            provider_account_id: "acct_alpha1",
            livemode: false,
          },
        ],
      });

      const { rawBody, signature } = signed(thinEvent());

      const res = await handler(
        db,
        fakeProvider({ acct_alpha1: accountSnapshot("acct_alpha1", "active") }),
        { secretKey },
      ).POST(request(rawBody, signature));

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({
        outcome: "stripe_unavailable",
        retry: true,
      });
      expect(db.stored).toEqual([
        expect.objectContaining({
          stripe_event_id: thinEvent().id,
          tenant_id: TENANT_A,
          processing_status: "received",
        }),
      ]);
      expect(db.rpcCalls.map((c) => c.fn)).not.toContain(
        "claim_provider_event",
      );
      expect(db.rpcCalls.map((c) => c.fn)).not.toContain(
        "record_provider_event_failure",
      );
    },
  );
});

describe("AL-2681 WP8c addendum A8: a redelivered account event that already reached a final state is answered 200 without building a reader", () => {
  const mapped = [
    {
      tenant_id: TENANT_A,
      provider_account_id: "acct_alpha1",
      livemode: false,
    },
  ];

  it.each(["processed", "ignored", "dead_letter", "deferred"])(
    "stored %s: 200 with a missing key, and no claim",
    async (status) => {
      const event = thinEvent();

      const db = fakeDatabase({
        mappings: mapped,
        seed: [
          {
            id: "00000000-0000-0000-0000-000000000199",
            stripe_event_id: event.id,
            tenant_id: TENANT_A,
            processing_status: status,
          },
        ],
      });

      const { rawBody, signature } = signed(event);

      const res = await handler(
        db,
        fakeProvider({ acct_alpha1: accountSnapshot("acct_alpha1", "active") }),
        { secretKey: "" },
      ).POST(request(rawBody, signature));

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        received: true,
        outcome: status,
      });
      expect(db.rpcCalls.map((c) => c.fn)).not.toContain(
        "claim_provider_event",
      );
    },
  );

  it("stored but not final: still 503 before any attempt is spent (item 29 stands)", async () => {
    const event = thinEvent();

    const db = fakeDatabase({
      mappings: mapped,
      seed: [
        {
          id: "00000000-0000-0000-0000-000000000198",
          stripe_event_id: event.id,
          tenant_id: TENANT_A,
          processing_status: "received",
        },
      ],
    });

    const { rawBody, signature } = signed(event);

    const res = await handler(
      db,
      fakeProvider({ acct_alpha1: accountSnapshot("acct_alpha1", "active") }),
      { secretKey: "" },
    ).POST(request(rawBody, signature));

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      outcome: "stripe_unavailable",
      retry: true,
    });
    expect(db.stored).toEqual([
      expect.objectContaining({
        id: "00000000-0000-0000-0000-000000000198",
        processing_status: "received",
      }),
    ]);
    expect(db.rpcCalls.map((c) => c.fn)).not.toContain("claim_provider_event");
  });

  it("issue 2857 item 102: an unmapped account's event already stored as ignored, redelivered while no reader can be built, is answered 200 without asking the provider", async () => {
    const event = thinEvent({ account: "acct_stranger" });

    const db = fakeDatabase({
      seed: [
        {
          id: "00000000-0000-0000-0000-000000000197",
          stripe_event_id: event.id,
          tenant_id: null,
          processing_status: "ignored",
        },
      ],
    });

    const provider = fakeProvider({
      acct_stranger: accountSnapshot("acct_stranger", "active"),
    });

    const { POST, createProviderStripe } = handler(db, provider, {
      secretKey: "",
    });

    const { rawBody, signature } = signed(event);
    const res = await POST(request(rawBody, signature));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      received: true,
      outcome: "ignored_unknown_account",
    });
    expect(createProviderStripe).not.toHaveBeenCalled();
    expect(provider.retrieved).toEqual([]);
    expect(db.stored).toHaveLength(1);
    expect(db.rpcCalls).toEqual([]);
  });
});
