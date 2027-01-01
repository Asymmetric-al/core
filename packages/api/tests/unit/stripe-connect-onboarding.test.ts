import {
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "./offline-supabase";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defined } from "../fixtures/defined";
import { strictTableClient } from "../fixtures/strict-table-client";
import { createPaymentAccountsHandlers } from "../../src/admin/payment-accounts/route";
import {
  CONNECTED_ACCOUNT_INCLUDE,
  ConnectedAccountMismatchError,
  STRIPE_CONNECT_ACCOUNT_CONFIGURATION,
  StripeLiveModeRefusedError,
  assertAccountBelongsToIntent,
  assertConnectedAccountId,
  assertStripeTestModeKey,
  buildAccountLinkParams,
  buildConnectOnboardingUrls,
  buildConnectedAccountCreateParams,
  connectedAccountRequestOptions,
  isUnknownProviderOutcome,
  onboardingIntentIdempotencyKey,
  resolveAdminConfiguredOrigin,
} from "../../src/stripe/connect";
import type { StripeConnectClient } from "../../src/stripe/connect";

import type Stripe from "stripe";

type AccountCreateParams = Stripe.V2.Core.AccountCreateParams;

type AccountLinkCreateParams = Stripe.V2.Core.AccountLinkCreateParams;

type SessionRpcArgs = {
  p_tenant_id?: string;
  p_legal_entity_id?: string;
  p_livemode?: boolean;
  p_reason?: string;
};

type SessionRpcResult = {
  data: unknown;
  error: { code?: string; hint?: string; message: string } | null;
};

type FakeSessionClient = {
  rpc: (fn: string, args: SessionRpcArgs) => Promise<SessionRpcResult>;
};

type PostBody = {
  legal_entity_id?: string;
  restricted_binding?: { id: string; legal_entity_id: string };
  open_intent?: { id: string; legal_entity_id: string };
  pending_binding?: { id: string; legal_entity_id: string };
  reason: string;
  idempotency_key?: string;
};

const DEFAULT_POST_BODY = {
  legal_entity_id: "22222222-2222-2222-2222-222222222222",
  reason: "Initial setup",
};

const onboardingResponseSchema = z.object({
  providerAccountId: z.string(),
});

const getPaymentAccountsResponseSchema = z.object({
  livemode: z.boolean(),
  configured: z.boolean(),
  liveModeRefused: z.boolean(),
  legalEntities: z.array(
    z.looseObject({
      id: z.string(),
      tax_id: z.string().nullable(),
      tax_time_zone: z.unknown(),
      missionary_statement: z.unknown(),
      missionary_statement_version: z.unknown(),
      currentBinding: z.unknown(),
      openIntent: z.unknown(),
    }),
  ),
});

const rpcArgsSchema = z.looseObject({
  p_tenant_id: z.string().optional(),
  p_legal_entity_id: z.string().optional(),
  p_livemode: z.boolean().optional(),
  p_reason: z.string().optional(),
});

let sessionClient: FakeSessionClient | undefined;
const staffProof = vi.fn<() => string | null>();
const ORIGIN = "https://admin.asymmetric.al";
const ENTITY_ID = DEFAULT_POST_BODY.legal_entity_id;

const RESTRICTED = {
  id: "55555555-5555-5555-5555-555555555555",
  tenant_id: tenantId,
  legal_entity_id: ENTITY_ID,
  livemode: false,
  version: 1,
  status: "restricted",
  provider_account_ref: "acct_mine",
  onboarding_intent_id: "44444444-4444-4444-4444-444444444444",
};

const REMEDIATION = {
  restricted_binding: { id: RESTRICTED.id, legal_entity_id: ENTITY_ID },
  reason: "Stripe restricted card payments",
};

let binding: Omit<typeof RESTRICTED, "onboarding_intent_id"> & {
  onboarding_intent_id: string | null;
};

const CONTINUE_OPEN = {
  open_intent: {
    id: RESTRICTED.onboarding_intent_id,
    legal_entity_id: ENTITY_ID,
  },
  reason: "Finish verification",
};

const CONTINUE_PENDING = {
  pending_binding: { id: RESTRICTED.id, legal_entity_id: ENTITY_ID },
  reason: "Finish verification",
};

const OPEN_INTENT = {
  id: RESTRICTED.onboarding_intent_id,
  tenant_id: tenantId,
  legal_entity_id: ENTITY_ID,
  livemode: false,
  version: 1,
  created_at: new Date().toISOString(),
  status: "open",
};

let storedIntent = OPEN_INTENT;

async function readTarget(url: URL) {
  const table = url.pathname.split("/").at(-1) ?? "";

  const db = strictTableClient<typeof binding | typeof storedIntent>({
    payment_account_bindings: [
      binding,
      { ...RESTRICTED, tenant_id: "another-tenant" },
    ],
    payment_onboarding_intents: [
      storedIntent,
      { ...OPEN_INTENT, tenant_id: "another-tenant" },
    ],
  });

  const query = db.from(table).select(defined(url.searchParams.get("select")));

  for (const [field, filter] of url.searchParams) {
    if (field !== "select") {
      expect(filter).toMatch(/^eq\./);
      query.eq(
        field,
        field === "livemode" ? filter === "eq.true" : filter.slice(3),
      );
    }
  }

  return Response.json((await query).data);
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  sessionClient = undefined;
  binding = RESTRICTED;
  storedIntent = OPEN_INTENT;
  staffProof.mockReset().mockReturnValue("password");
  offlineCaller(
    async (url, request) => {
      if (url.pathname === "/rest/v1/rpc/check_staff_session") {
        z.strictObject({
          p_tenant_id: z.literal(tenantId),
          p_touch: z.literal(false),
        }).parse(await request.json());

        return Response.json({
          state: "active",
          user_id: userId,
          session_id: "staff-session",
          proof: staffProof(),
        });
      }

      if (
        url.pathname === "/rest/v1/payment_account_bindings" ||
        url.pathname === "/rest/v1/payment_onboarding_intents"
      ) {
        if (url.searchParams.has("id")) {
          return await readTarget(url);
        }

        z.literal("eq.false").parse(url.searchParams.get("livemode"));

        return Response.json([]);
      }

      if (url.pathname === "/rest/v1/payment_provider_accounts") {
        z.literal("GET").parse(request.method);

        return Response.json([]);
      }

      const answer = await defined(sessionClient).rpc(
        url.pathname.replace("/rest/v1/rpc/", ""),
        rpcArgsSchema.parse(await request.json()),
      );

      return answer.error
        ? Response.json(answer.error, { status: 400 })
        : Response.json(answer.data);
    },
    { admin: true },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const ENTITY = {
  id: ENTITY_ID,
  tenant_id: tenantId,
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization Inc.",
  country_code: "US",
  currency: "usd",
  tax_id: "12-3456789",
  created_at: "2026-11-23T00:00:00Z",
};

type FakeAccount = {
  id: string;
  livemode: boolean;
  closed: boolean;
  dashboard: string;
  metadata: Record<string, string>;
  configuration: {
    merchant: { capabilities: { card_payments: { status: string } } };
  };
};

function stripeError(type: string, message: string, statusCode?: number) {
  return Object.assign(new Error(message), { type, statusCode });
}

interface StripeCalls {
  create: { params: AccountCreateParams; key?: string }[];
  retrieve: string[];
  links: AccountLinkCreateParams[];
  v1Create: { key?: string }[];
}

function createFakeStripe(
  options: { loseResponses?: number; failCreateWith?: Error } = {},
) {
  const accounts = new Map<string, FakeAccount>();
  const byKey = new Map<string, string>();

  const calls: StripeCalls = {
    create: [],
    retrieve: [],
    links: [],
    v1Create: [],
  };

  let seq = 0;
  let lost = options.loseResponses ?? 0;
  let failNextLink = false;

  const create = (params: AccountCreateParams, key?: string) => {
    if (key && byKey.has(key)) {
      return defined(accounts.get(defined(byKey.get(key))));
    }

    seq += 1;

    const account: FakeAccount = {
      id: `acct_fake${seq}`,
      livemode: false,
      closed: false,
      dashboard: params.dashboard ?? "full",
      metadata: Object.fromEntries(
        Object.entries(params.metadata ?? {}).flatMap(([entryKey, value]) =>
          value === null ? [] : [[entryKey, String(value)]],
        ),
      ),
      configuration: {
        merchant: { capabilities: { card_payments: { status: "pending" } } },
      },
    };

    accounts.set(account.id, account);

    if (key) {
      byKey.set(key, account.id);
    }

    return account;
  };

  const client: StripeConnectClient = {
    v2: {
      core: {
        accounts: {
          create: vi.fn(
            async (
              params: AccountCreateParams,
              opts?: Stripe.RequestOptions,
            ) => {
              calls.create.push({ params, key: opts?.idempotencyKey });

              if (options.failCreateWith) {
                throw options.failCreateWith;
              }

              const account = create(params, opts?.idempotencyKey);

              if (lost > 0) {
                lost -= 1;
                throw stripeError(
                  "StripeConnectionError",
                  "socket hang up after the account was created",
                );
              }

              return account;
            },
          ),
          retrieve: vi.fn(async (id: string) => {
            calls.retrieve.push(id);
            const account = accounts.get(id);

            if (!account) {
              throw stripeError(
                "StripeInvalidRequestError",
                "No such account",
                404,
              );
            }

            return account;
          }),
        },
        accountLinks: {
          create: vi.fn(async (params: AccountLinkCreateParams) => {
            calls.links.push(params);

            if (
              params.use_case.type === "account_update" &&
              accounts.get(params.account)?.dashboard !== "none"
            ) {
              throw stripeError(
                "StripeInvalidRequestError",
                "account_update links are refused for an account with a Stripe-hosted Dashboard",
                400,
              );
            }

            if (failNextLink) {
              failNextLink = false;
              throw new Error("process crashed after the account was created");
            }

            return {
              url: `https://connect.stripe.test/onboard/${params.account}`,
              expires_at: "2026-11-24T00:00:00Z",
            };
          }),
        },
      },
    },
  };

  return {
    client,
    calls,
    accounts,
    crashNextLink: () => {
      failNextLink = true;
    },
    providerCallCount: () =>
      calls.create.length +
      calls.retrieve.length +
      calls.links.length +
      calls.v1Create.length,
  };
}

type Intent = {
  intent_id: string;
  tenant_id: string;
  legal_entity_id: string;
  livemode: boolean;
  version: number;
  status: "open" | "confirmed";
  provider_account_id: string | null;
  binding_id: string | null;
  binding_status: string | null;
  created_at: string | null;
  replayed: boolean;
};

function createFakeSession(
  options: {
    confirmed?: { accountId: string; bindingStatus: string };
    refuseWith?: { code: string; message: string };
    openedAt?: string;
    afterDisconnect?: boolean;
    entityRows?: (typeof ENTITY & {
      tax_time_zone?: string | null;
      missionary_statement?: string | null;
      missionary_statement_version?: number;
    })[];
  } = {},
) {
  let open: Intent | null = null;
  const rpcCalls: { fn: string; args: SessionRpcArgs }[] = [];

  const intentId = options.afterDisconnect
    ? "66666666-6666-6666-6666-666666666666"
    : RESTRICTED.onboarding_intent_id;

  const session: FakeSessionClient = {
    rpc: vi.fn(
      async (fn: string, args: SessionRpcArgs): Promise<SessionRpcResult> => {
        rpcCalls.push({ fn, args });

        if (options.refuseWith) {
          return { data: null, error: options.refuseWith };
        }

        if (fn === "list_payment_legal_entities") {
          return { data: options.entityRows ?? [ENTITY], error: null };
        }

        if (fn === "read_card_fee_setting") {
          return {
            data: {
              tenant_id: args.p_tenant_id,
              choice: "optional_opt_out",
              rate_bps: 290,
              revision: 0,
            },
            error: null,
          };
        }

        if (fn !== "begin_payment_account_onboarding") {
          return { data: null, error: { message: `unexpected ${fn}` } };
        }

        if (options.confirmed) {
          const intent: Intent = {
            intent_id: intentId,
            tenant_id: String(args.p_tenant_id),
            legal_entity_id: String(args.p_legal_entity_id),
            livemode: false,
            version: 1,
            status: "confirmed",
            provider_account_id: options.confirmed.accountId,
            binding_id: "55555555-5555-5555-5555-555555555555",
            binding_status: options.confirmed.bindingStatus,
            created_at: null,
            replayed: true,
          };

          return { data: intent, error: null };
        }

        if (open) {
          return { data: { ...open, replayed: true }, error: null };
        }

        open = {
          intent_id: intentId,
          tenant_id: String(args.p_tenant_id),
          legal_entity_id: String(args.p_legal_entity_id),
          livemode: Boolean(args.p_livemode),
          version: options.afterDisconnect ? 2 : 1,
          status: "open",
          provider_account_id: null,
          binding_id: null,
          binding_status: null,
          created_at: options.openedAt ?? new Date().toISOString(),
          replayed: false,
        };

        return { data: open, error: null };
      },
    ),
  };

  return { session, rpcCalls, intentId };
}

const post = (
  handlers: ReturnType<typeof createPaymentAccountsHandlers>,
  body: PostBody = DEFAULT_POST_BODY,
  headers: Record<string, string> = {},
) =>
  handlers.POST(
    new NextRequest("https://evil.example/api/admin/payment-accounts", {
      method: "POST",
      headers: {
        ...callerHeaders(),
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );

function handlersWith(
  fake: ReturnType<typeof createFakeStripe>,
  secretKey = "sk_test_123",
) {
  const createStripe = vi.fn(() => fake.client);

  const handlers = createPaymentAccountsHandlers({
    getSecretKey: () => secretKey,
    getConfiguredOrigin: () => ORIGIN,
    createStripe,
  });

  return { handlers, createStripe };
}

describe("Stripe Connect helper (W8-R2, R38: Accounts v2)", () => {
  it("holds the ruled account configuration in one constant, in Accounts v2 form", () => {
    expect(STRIPE_CONNECT_ACCOUNT_CONFIGURATION).toEqual({
      dashboard: "full",
      defaults: {
        responsibilities: {
          fees_collector: "stripe",
          losses_collector: "stripe",
        },
      },
      configuration: {
        merchant: { capabilities: { card_payments: { requested: true } } },
      },
    });

    const params = buildConnectedAccountCreateParams({
      intentId: "intent-1",
      countryCode: "US",
      currency: "usd",
      legalName: "GiveHope Organization Inc.",
    });

    expect(params).toEqual({
      display_name: "GiveHope Organization Inc.",
      dashboard: "full",
      identity: { country: "US" },
      defaults: {
        currency: "usd",
        responsibilities: {
          fees_collector: "stripe",
          losses_collector: "stripe",
        },
      },
      configuration: {
        merchant: { capabilities: { card_payments: { requested: true } } },
      },
      metadata: { asym_onboarding_intent: "intent-1" },
      include: [...CONNECTED_ACCOUNT_INCLUDE],
    });
    expect(JSON.stringify(params)).not.toMatch(
      /application_fee|controller|"type"|tenant_id|legal_entity_id/,
    );
    expect(onboardingIntentIdempotencyKey("intent-1")).toBe(
      "asym-wp8a-onboarding:intent-1:account",
    );
  });

  it.each([
    "//admin.asymmetric.al",
    ["javascript", "alert(1)"].join(":"),
    "https://donor.asymmetric.al",
    "https://field.asymmetric.al",
    "https://admin.asymmetric.al.example.org",
    "https://tenant.example.org",
    "https://stranger.asymmetric.al",
    "https://user@admin.asymmetric.al",
    "https://admin.asymmetric.al@tenant.example",
    "https://admin.asymmetric.al:8080",
    "http://admin.asymmetric.al",
    "http://localhost:3000",
    "https://admin.asymmetric.al/path",
    "https://admin.asymmetric.al/..",
    "https://admin.asymmetric.al?next=//elsewhere.test",
    "https://admin.asymmetric.al/#x",
    "https://admin.asymmetric.al\\\\bad",
  ])("refuses an invalid configured staff origin (%s)", (raw) => {
    expect(() =>
      resolveAdminConfiguredOrigin({ NEXT_PUBLIC_APP_URL: raw }),
    ).toThrow("Core admin origin is not configured or is invalid.");
    expect(() => buildConnectOnboardingUrls(raw)).toThrow(
      "Connect requires the configured Core admin origin.",
    );
  });

  it("requires a configured admin origin and binds callbacks to that exact deployment", () => {
    expect(() =>
      resolveAdminConfiguredOrigin({ NEXT_PUBLIC_SITE_URL: ORIGIN }),
    ).toThrow("Core admin origin is not configured or is invalid.");
    expect(() =>
      buildConnectOnboardingUrls("https://development-admin.asymmetric.al"),
    ).toThrow("Connect requires the configured Core admin origin.");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
    expect(() => buildConnectOnboardingUrls(ORIGIN)).toThrow(
      "Core admin origin is not configured or is invalid.",
    );
  });

  it("uses the explicitly configured development and local admin origins", () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("VERCEL_TARGET_ENV", undefined);

    for (const origin of [
      "https://development-admin.asymmetric.al",
      "http://localhost:3030",
    ]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
      vi.stubEnv("VERCEL", undefined);
      expect(buildConnectOnboardingUrls(origin).refreshUrl).toBe(
        `${origin}/settings/payments?onboarding=refresh`,
      );
    }
  });

  it("refuses a loopback callback when only a Vercel custom target is set", () => {
    expect(() =>
      resolveAdminConfiguredOrigin({
        NEXT_PUBLIC_APP_URL: "http://localhost:3030",
        VERCEL_TARGET_ENV: "staging",
      }),
    ).toThrow("Core admin origin is not configured or is invalid.");
  });

  it("admits a preview URL only for the exact deployment of the admin project", () => {
    const address = "https://admin-preview-asymmetric-al.vercel.app";

    const env = {
      NEXT_PUBLIC_APP_URL: address,
      VERCEL: "1",
      VERCEL_PROJECT_ID: "prj_SB9DucsrJOT0wF1v43SWMFsSNdn8",
      VERCEL_URL: new URL(address).host,
    };

    expect(resolveAdminConfiguredOrigin(env)).toBe(address);

    for (const changes of [
      { VERCEL_PROJECT_ID: "wrong-project" },
      { VERCEL_URL: "another.vercel.app" },
      { VERCEL_URL: undefined },
    ]) {
      expect(() =>
        resolveAdminConfiguredOrigin({ ...env, ...changes }),
      ).toThrow("Core admin origin is not configured or is invalid.");
    }

    expect(() =>
      resolveAdminConfiguredOrigin({
        NEXT_PUBLIC_APP_URL: "http://localhost:3030",
        NODE_ENV: "production",
      }),
    ).toThrow("Core admin origin is not configured or is invalid.");
  });

  it("builds Accounts v2 account links from the configured origin only", () => {
    expect(resolveAdminConfiguredOrigin({ NEXT_PUBLIC_APP_URL: ORIGIN })).toBe(
      ORIGIN,
    );
    expect(() => resolveAdminConfiguredOrigin({})).toThrow(/not configured/);
    expect(buildConnectOnboardingUrls(`${ORIGIN}/`)).toEqual(
      buildConnectOnboardingUrls(ORIGIN),
    );
    expect(buildConnectOnboardingUrls(ORIGIN)).toEqual({
      returnUrl: `${ORIGIN}/settings/payments?onboarding=return`,
      refreshUrl: `${ORIGIN}/settings/payments?onboarding=refresh`,
    });
    expect(
      buildAccountLinkParams({
        accountId: "acct_1Abc",
        origin: ORIGIN,
      }),
    ).toEqual({
      account: "acct_1Abc",
      use_case: {
        type: "account_onboarding",
        account_onboarding: {
          configurations: ["merchant"],
          return_url: `${ORIGIN}/settings/payments?onboarding=return`,
          refresh_url: `${ORIGIN}/settings/payments?onboarding=refresh`,
        },
      },
    });
  });

  it("refuses live keys, requires a connected account on connected-account requests, and classifies provider outcomes", () => {
    for (const key of ["sk_live_x", "rk_live_x", "pk_live_x"]) {
      expect(() => assertStripeTestModeKey(key)).toThrow(
        StripeLiveModeRefusedError,
      );
    }

    expect(assertStripeTestModeKey("sk_test_123")).toBe("sk_test_123");
    expect(assertStripeTestModeKey("rk_test_123")).toBe("rk_test_123");
    expect(() => assertStripeTestModeKey("whsec_x")).toThrow(
      "Expected a Stripe test secret key (sk_test_ or rk_test_).",
    );
    expect(() => assertConnectedAccountId("cus_123")).toThrow(
      "A connected Stripe account id (acct_...) is required.",
    );
    expect(connectedAccountRequestOptions("acct_1Abc", "idem-1")).toEqual({
      stripeAccount: "acct_1Abc",
      idempotencyKey: "idem-1",
    });
    expect(
      isUnknownProviderOutcome(stripeError("StripeConnectionError", "x")),
    ).toBe(true);
    expect(
      isUnknownProviderOutcome(stripeError("StripeAPIError", "x", 500)),
    ).toBe(true);
    expect(isUnknownProviderOutcome(new Error("socket"))).toBe(true);
    expect(
      isUnknownProviderOutcome(
        stripeError("StripeInvalidRequestError", "x", 400),
      ),
    ).toBe(false);
    expect(
      isUnknownProviderOutcome(stripeError("StripeIdempotencyError", "x", 400)),
    ).toBe(false);
  });

  it("accepts an account only when Stripe says it carries this intent, in this mode, open, with the full dashboard", () => {
    const account = {
      id: "acct_1Abc",
      livemode: false,
      closed: false,
      dashboard: "full",
      metadata: { asym_onboarding_intent: "intent-1" },
    };

    expect(
      assertAccountBelongsToIntent(account, {
        intentId: "intent-1",
        livemode: false,
      }),
    ).toMatchObject({ id: "acct_1Abc", card_payments_status: null });

    for (const [change, intent] of [
      [{ metadata: { asym_onboarding_intent: "intent-2" } }, "intent-1"],
      [{ livemode: true }, "intent-1"],
      [{ closed: true }, "intent-1"],
      [{ dashboard: "express" }, "intent-1"],
    ] as const) {
      expect(() =>
        assertAccountBelongsToIntent(
          { ...account, ...change },
          { intentId: intent, livemode: false },
        ),
      ).toThrow(ConnectedAccountMismatchError);
    }
  });
});

describe("Mission Control onboarding route (R31, finding 8)", () => {
  it("refuses a live key before any provider client exists, and names no account to the database", async () => {
    const fake = createFakeStripe();
    const { session, rpcCalls } = createFakeSession();
    sessionClient = session;
    const { handlers, createStripe } = handlersWith(fake, "sk_live_platform");
    const res = await post(handlers);
    expect(res.status).toBe(503);
    expect(createStripe).not.toHaveBeenCalled();
    expect(fake.providerCallCount()).toBe(0);
    expect(rpcCalls).toEqual([]);
  });

  it("records the intent first with no provider account id, and a caller's idempotency key never reaches Stripe", async () => {
    const fake = createFakeStripe();
    const { session, rpcCalls, intentId } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);

    const first = await post(handlers, {
      legal_entity_id: ENTITY_ID,
      reason: "Initial setup",
      idempotency_key: "client-key-1",
    });

    const second = await post(handlers, {
      legal_entity_id: ENTITY_ID,
      reason: "Clicked again",
      idempotency_key: "client-key-2",
    });

    expect([first.status, second.status]).toEqual([201, 200]);

    const bodies = [
      onboardingResponseSchema.parse(await first.json()),
      onboardingResponseSchema.parse(await second.json()),
    ];

    expect(bodies.map((b) => b.providerAccountId)).toEqual([
      "acct_fake1",
      "acct_fake1",
    ]);
    expect(fake.accounts.size).toBe(1);
    expect(fake.calls.create.map((c) => c.key)).toEqual([
      onboardingIntentIdempotencyKey(intentId),
      onboardingIntentIdempotencyKey(intentId),
    ]);

    const begin = rpcCalls.find(
      (c) => c.fn === "begin_payment_account_onboarding",
    );

    expect(begin?.args).toEqual({
      p_tenant_id: tenantId,
      p_legal_entity_id: ENTITY_ID,
      p_livemode: false,
      p_reason: "Initial setup",
    });
    expect(fake.calls.links[0]).toEqual(
      buildAccountLinkParams({
        accountId: "acct_fake1",
        origin: ORIGIN,
      }),
    );
  });

  it.each([
    ["disconnected", { status: "disconnected" }],
    ["active", { status: "active" }],
    ["pending", { status: "pending" }],
    ["replaced", { id: "66666666-6666-6666-6666-666666666666" }],
    ["another legal entity", { legal_entity_id: "another-entity" }],
    ["live mode", { livemode: true }],
    ["missing intent", { onboarding_intent_id: null }],
    ["missing account", { provider_account_ref: "" }],
  ] as const)(
    "refuses a stale restricted binding (%s) without starting another account",
    async (_state, change) => {
      const fake = createFakeStripe();
      const { session, rpcCalls } = createFakeSession();
      sessionClient = session;
      binding = { ...RESTRICTED, ...change };
      const { handlers } = handlersWith(fake);

      const res = await post(handlers, REMEDIATION);

      expect(res.status).toBe(409);
      expect(rpcCalls.map(({ fn }) => fn)).not.toContain(
        "begin_payment_account_onboarding",
      );
      expect(fake.providerCallCount()).toBe(0);
    },
  );

  it.each([CONTINUE_OPEN, CONTINUE_PENDING])(
    "cannot allocate the successor on a stale continuation %o",
    async (command) => {
      binding = { ...RESTRICTED, status: "disconnected" };
      storedIntent = { ...storedIntent, status: "confirmed" };
      const fake = createFakeStripe();

      const { session, rpcCalls, intentId } = createFakeSession({
        afterDisconnect: true,
      });

      sessionClient = session;
      const { handlers } = handlersWith(fake);
      const stale = await post(handlers, command);
      expect(stale.status).toBe(409);
      expect(rpcCalls.map(({ fn }) => fn)).not.toContain(
        "begin_payment_account_onboarding",
      );
      expect(fake.providerCallCount()).toBe(0);

      const explicit = await post(handlers);
      expect(explicit.status).toBe(201);
      expect(fake.calls.create.map(({ key }) => key)).toEqual([
        onboardingIntentIdempotencyKey(intentId),
      ]);
    },
  );

  it("retries the persisted open intent with its original account key, even if link delivery failed", async () => {
    const fake = createFakeStripe();
    const { session, rpcCalls, intentId } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);
    fake.crashNextLink();
    expect((await post(handlers)).status).toBe(500);
    const result = await post(handlers, CONTINUE_OPEN);
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      providerAccountId: "acct_fake1",
      intent: {
        intent_id: intentId,
        status: "open",
        version: 1,
        replayed: true,
      },
    });
    expect(fake.accounts.size).toBe(1);
    expect(fake.calls.create.map(({ key }) => key)).toEqual([
      onboardingIntentIdempotencyKey(intentId),
      onboardingIntentIdempotencyKey(intentId),
    ]);
    expect(
      rpcCalls.filter(({ fn }) => fn === "begin_payment_account_onboarding"),
    ).toHaveLength(1);
  });

  it.each([
    ["another intent", { id: "66666666-6666-6666-6666-666666666666" }],
    ["another legal entity", { legal_entity_id: "another-entity" }],
    ["live mode", { livemode: true }],
    ["expired provider key", { created_at: "2026-01-01T00:00:00Z" }],
    ["missing creation time", { created_at: "" }],
  ] as const)("rejects an open continuation for %s", async (_state, change) => {
    storedIntent = { ...storedIntent, ...change };
    const fake = createFakeStripe();
    const { session, rpcCalls } = createFakeSession();
    sessionClient = session;
    const result = await post(handlersWith(fake).handlers, CONTINUE_OPEN);
    expect(result.status).toBe(409);
    expect(rpcCalls.map(({ fn }) => fn)).not.toContain(
      "begin_payment_account_onboarding",
    );
    expect(fake.providerCallCount()).toBe(0);
  });

  it.each([CONTINUE_OPEN, CONTINUE_PENDING])(
    "checks the current target after the capability read for %o",
    async (command) => {
      binding = { ...RESTRICTED, status: "pending" };
      const fake = createFakeStripe();
      const { session } = createFakeSession();
      sessionClient = {
        rpc: async (fn, args) => {
          if (fn === "list_payment_legal_entities") {
            storedIntent = { ...storedIntent, status: "confirmed" };
            binding = { ...binding, status: "disconnected" };
          }

          return await session.rpc(fn, args);
        },
      };
      const result = await post(handlersWith(fake).handlers, command);
      expect(result.status).toBe(409);
      expect(fake.providerCallCount()).toBe(0);
    },
  );

  it("never falls back to a start for malformed or ambiguous remediation", async () => {
    const fake = createFakeStripe();
    const { session, rpcCalls } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);

    for (const body of [
      { ...DEFAULT_POST_BODY, ...REMEDIATION },
      { ...DEFAULT_POST_BODY, ...CONTINUE_OPEN },
      { ...DEFAULT_POST_BODY, ...CONTINUE_PENDING },
      { ...CONTINUE_OPEN, ...CONTINUE_PENDING },
      { ...CONTINUE_OPEN, reason: "" },
      { ...CONTINUE_PENDING, reason: "  " },
      { ...REMEDIATION, reason: "  " },
      {
        ...REMEDIATION,
        restricted_binding: { id: "", legal_entity_id: ENTITY_ID },
      },
    ]) {
      expect((await post(handlers, body)).status).toBe(400);
    }

    expect(rpcCalls).toHaveLength(0);
    expect(fake.providerCallCount()).toBe(0);
  });

  it.each([REMEDIATION, CONTINUE_OPEN, CONTINUE_PENDING])(
    "refuses %o when proof expires while the command is being read",
    async (command) => {
      const fake = createFakeStripe();
      staffProof.mockReturnValueOnce("password").mockReturnValue(null);
      sessionClient = createFakeSession().session;
      const res = await post(handlersWith(fake).handlers, command);

      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({
        code: "FRESH_PROOF_REQUIRED",
      });
      expect(fake.providerCallCount()).toBe(0);
    },
  );

  it.each([REMEDIATION, CONTINUE_OPEN, CONTINUE_PENDING])(
    "requires the database capability for %o before calling Stripe",
    async (command) => {
      const fake = createFakeStripe();

      const { session, rpcCalls } = createFakeSession({
        refuseWith: { code: "42501", message: "no authority" },
      });

      sessionClient = session;
      const res = await post(handlersWith(fake).handlers, command);

      expect(res.status).toBe(403);
      expect(rpcCalls.map(({ fn }) => fn)).toEqual([
        "list_payment_legal_entities",
      ]);
      expect(fake.providerCallCount()).toBe(0);
    },
  );

  it("a crash after Stripe created the account, then a retry, leaves one account", async () => {
    const fake = createFakeStripe();
    const { session } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);
    fake.crashNextLink();
    const crashed = await post(handlers);
    expect(crashed.status).toBe(500);
    const retried = await post(handlers);
    expect(retried.status).toBe(200);
    expect(fake.accounts.size).toBe(1);
    expect(
      onboardingResponseSchema.parse(await retried.json()).providerAccountId,
    ).toBe("acct_fake1");
  });

  it("an unknown outcome is reconciled with the same key before anything else is created", async () => {
    const fake = createFakeStripe({ loseResponses: 1 });
    const { session, intentId } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);
    const res = await post(handlers);
    expect(res.status).toBe(201);
    expect(fake.calls.create.map((c) => c.key)).toEqual([
      onboardingIntentIdempotencyKey(intentId),
      onboardingIntentIdempotencyKey(intentId),
    ]);
    expect(fake.accounts.size).toBe(1);
  });

  it("a definite provider refusal is not retried and creates nothing", async () => {
    const fake = createFakeStripe({
      failCreateWith: stripeError(
        "StripeInvalidRequestError",
        "Connect is not enabled",
        400,
      ),
    });

    const { session } = createFakeSession();
    sessionClient = session;
    const { handlers } = handlersWith(fake);
    const res = await post(handlers);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(fake.calls.create).toHaveLength(1);
    expect(fake.accounts.size).toBe(0);
  });

  it.each(["GET", "POST"] as const)(
    "preserves session expiry at the legal-entity RPC during %s",
    async (method) => {
      const fake = createFakeStripe();
      const { session } = createFakeSession();
      const rpc = session.rpc;
      sessionClient = {
        ...session,
        rpc: async (fn: string, args: SessionRpcArgs) =>
          fn === "list_payment_legal_entities"
            ? {
                data: null,
                error: {
                  code: "42501",
                  hint: "SESSION_EXPIRED",
                  message: "Staff verification required.",
                },
              }
            : await rpc(fn, args),
      };
      const { handlers, createStripe } = handlersWith(fake);

      const response =
        method === "POST"
          ? await post(handlers)
          : await handlers.GET(
              new NextRequest(`${ORIGIN}/api/admin/payment-accounts`, {
                headers: callerHeaders(),
              }),
            );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
      });
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(createStripe).not.toHaveBeenCalled();
    },
  );

  it("a database refusal comes before any provider call", async () => {
    const fake = createFakeStripe();

    const { session } = createFakeSession({
      refuseWith: { code: "42501", message: "no authority" },
    });

    sessionClient = session;
    const { handlers, createStripe } = handlersWith(fake);
    const res = await post(handlers);
    expect(res.status).toBe(403);
    expect(createStripe).not.toHaveBeenCalled();
    expect(fake.providerCallCount()).toBe(0);
  });

  it("re-issues a link for a confirmed account only after Stripe says the account carries this intent", async () => {
    const fake = createFakeStripe();
    const intentId = "44444444-4444-4444-4444-444444444444";
    fake.accounts.set("acct_mine", {
      id: "acct_mine",
      livemode: false,
      closed: false,
      dashboard: "full",
      metadata: { asym_onboarding_intent: intentId },
      configuration: {
        merchant: { capabilities: { card_payments: { status: "restricted" } } },
      },
    });
    fake.accounts.set("acct_theirs", {
      id: "acct_theirs",
      livemode: false,
      closed: false,
      dashboard: "full",
      metadata: { asym_onboarding_intent: "someone-else" },
      configuration: {
        merchant: { capabilities: { card_payments: { status: "active" } } },
      },
    });

    const { session, rpcCalls } = createFakeSession();
    sessionClient = session;
    const ok = await post(handlersWith(fake).handlers, REMEDIATION);
    expect(rpcCalls.map(({ fn }) => fn)).toEqual([
      "list_payment_legal_entities",
    ]);
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({
      providerAccountId: "acct_mine",
      intent: {
        intent_id: intentId,
        status: "confirmed",
        binding_id: RESTRICTED.id,
        binding_status: "restricted",
        replayed: true,
      },
    });
    expect(fake.calls.create).toHaveLength(0);
    expect(fake.calls.retrieve).toEqual(["acct_mine"]);
    expect(fake.calls.links.at(-1)).toEqual(
      buildAccountLinkParams({ accountId: "acct_mine", origin: ORIGIN }),
    );
    expect(fake.calls.links.at(-1)).toMatchObject({
      use_case: { type: "account_onboarding" },
    });

    binding = { ...RESTRICTED, status: "pending" };
    const pending = await post(handlersWith(fake).handlers, CONTINUE_PENDING);
    expect(pending.status).toBe(200);
    await expect(pending.json()).resolves.toMatchObject({
      intent: {
        binding_status: "pending",
        binding_id: binding.id,
        replayed: true,
      },
      providerAccountId: "acct_mine",
    });
    expect(fake.calls.create).toHaveLength(0);
    expect(fake.calls.retrieve).toEqual(["acct_mine", "acct_mine"]);
    expect(rpcCalls.map(({ fn }) => fn)).not.toContain(
      "begin_payment_account_onboarding",
    );

    for (const bindingStatus of ["restricted", "pending"]) {
      sessionClient = createFakeSession({
        confirmed: { accountId: "acct_mine", bindingStatus },
      }).session;
      const legacy = await post(handlersWith(fake).handlers);
      expect(legacy.status).toBe(200);
      expect(fake.calls.create).toHaveLength(0);
    }

    sessionClient = createFakeSession({
      confirmed: { accountId: "acct_theirs", bindingStatus: "pending" },
    }).session;
    const linksBefore = fake.calls.links.length;
    const refused = await post(handlersWith(fake).handlers);
    expect(refused.status).toBe(409);
    expect(fake.calls.links).toHaveLength(linksBefore);

    sessionClient = createFakeSession({
      confirmed: { accountId: "acct_mine", bindingStatus: "active" },
    }).session;
    const callsBefore = fake.providerCallCount();
    const active = await post(handlersWith(fake).handlers);
    expect(active.status).toBe(409);
    expect(fake.providerCallCount()).toBe(callsBefore);
  });

  it("refuses to create for an open intent older than the provider's idempotency window", async () => {
    const fake = createFakeStripe();
    sessionClient = createFakeSession({
      openedAt: "2026-09-01T00:00:00Z",
    }).session;
    const res = await post(handlersWith(fake).handlers);
    expect(res.status).toBe(409);
    expect(fake.providerCallCount()).toBe(0);
  });

  it.each([
    "https://tenant.example.org",
    "https://donor.asymmetric.al",
    "https://development-admin.asymmetric.al",
  ])(
    "rejects a foreign adapter origin before any intent or provider call (%s)",
    async (origin) => {
      const fake = createFakeStripe();
      const { session, rpcCalls } = createFakeSession();
      sessionClient = session;

      const handlers = createPaymentAccountsHandlers({
        getSecretKey: () => "sk_test_123",
        getConfiguredOrigin: () => origin,
        createStripe: () => fake.client,
      });

      const res = await post(handlers);
      expect(res.status).toBe(503);
      expect(rpcCalls).toHaveLength(0);
      expect(fake.providerCallCount()).toBe(0);
    },
  );

  it("ignores forged Host and x-forwarded-host headers and refuses when the configured origin is unset", async () => {
    const fake = createFakeStripe();
    sessionClient = createFakeSession().session;

    const unconfigured = createPaymentAccountsHandlers({
      getSecretKey: () => "sk_test_123",
      getConfiguredOrigin: () => resolveAdminConfiguredOrigin({}),
      createStripe: () => fake.client,
    });

    const refused = await post(unconfigured, undefined, {
      host: "evil.example",
      "x-forwarded-host": "evil-forwarded.example",
    });

    expect(refused.status).toBe(503);
    expect(fake.providerCallCount()).toBe(0);

    const ok = await post(handlersWith(fake).handlers, undefined, {
      host: "evil.example",
      "x-forwarded-host": "attacker.example",
    });

    expect(ok.status).toBe(201);
    expect(fake.calls.links[0]).toMatchObject({
      use_case: {
        account_onboarding: {
          return_url: `${ORIGIN}/settings/payments?onboarding=return`,
          refresh_url: `${ORIGIN}/settings/payments?onboarding=refresh`,
        },
      },
    });
  });

  it("GET reads entities through the capability-checked read and reports a refused live key as not configured", async () => {
    const fake = createFakeStripe();
    const { session, rpcCalls } = createFakeSession();
    sessionClient = session;
    const { handlers, createStripe } = handlersWith(fake, "sk_live_platform");

    const res = await handlers.GET(
      new NextRequest(`${ORIGIN}/api/admin/payment-accounts`, {
        headers: callerHeaders(),
      }),
    );

    expect(res.status).toBe(200);
    const body = getPaymentAccountsResponseSchema.parse(await res.json());
    expect(body).toMatchObject({
      livemode: false,
      configured: false,
      liveModeRefused: true,
    });
    expect(body.legalEntities[0]).toMatchObject({
      id: ENTITY_ID,
      tax_id: "12-3456789",
      currentBinding: null,
      openIntent: null,
    });
    expect(rpcCalls.map((c) => c.fn)).toEqual([
      "list_payment_legal_entities",
      "read_card_fee_setting",
    ]);
    expect(createStripe).not.toHaveBeenCalled();
  });

  it("GET reports each legal entity's tax time zone, and none for a database whose read does not return one yet (AL-2671 FR-01)", async () => {
    const fake = createFakeStripe();
    const zonedId = "33333333-3333-4333-8333-333333333333";

    const { session } = createFakeSession({
      entityRows: [
        ENTITY,
        { ...ENTITY, id: zonedId, tax_time_zone: "America/Chicago" },
      ],
    });

    sessionClient = session;

    const { handlers } = handlersWith(fake);

    const res = await handlers.GET(
      new NextRequest(`${ORIGIN}/api/admin/payment-accounts`, {
        headers: callerHeaders(),
      }),
    );

    expect(res.status).toBe(200);
    const body = getPaymentAccountsResponseSchema.parse(await res.json());
    expect(
      body.legalEntities.map((entity) => [entity.id, entity.tax_time_zone]),
    ).toEqual([
      [ENTITY_ID, null],
      [zonedId, "America/Chicago"],
    ]);
  });

  it("GET reports what donors read before they give toward a missionary, for each legal entity, and none for a database that has no such words yet (AL-695)", async () => {
    const fake = createFakeStripe();
    const spokenFor = "33333333-3333-4333-8333-333333333333";
    const cleared = "44444444-4444-4444-8444-444444444444";
    const words = "Your gift supports the missionary you chose.\nThank you.";

    const { session } = createFakeSession({
      entityRows: [
        ENTITY,
        {
          ...ENTITY,
          id: spokenFor,
          missionary_statement: words,
          missionary_statement_version: 3,
        },
        {
          ...ENTITY,
          id: cleared,
          missionary_statement: null,
          missionary_statement_version: 2,
        },
      ],
    });

    sessionClient = session;

    const { handlers } = handlersWith(fake);

    const res = await handlers.GET(
      new NextRequest(`${ORIGIN}/api/admin/payment-accounts`, {
        headers: callerHeaders(),
      }),
    );

    expect(res.status).toBe(200);
    const body = getPaymentAccountsResponseSchema.parse(await res.json());
    expect(
      body.legalEntities.map((entity) => [
        entity.id,
        entity.missionary_statement,
        entity.missionary_statement_version,
      ]),
    ).toEqual([
      [ENTITY_ID, null, 0],
      [spokenFor, words, 3],
      [cleared, null, 2],
    ]);
  });
});
