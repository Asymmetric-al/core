import { createCheckedFetch } from "../checked-fetch";
import { AuthClient } from "@supabase/supabase-js";
import { FetchHttpClient } from "../../../../../packages/api/node_modules/stripe/esm/net/FetchHttpClient";
import { NodePlatformFunctions } from "../../../../../packages/api/node_modules/stripe/esm/platform/NodePlatformFunctions";
import { createAuthRequests } from "../../../auth/next-auth-request";
import { createStripeClient } from "../../../../../packages/api/src/stripe/client";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { JsonObject } from "@asym/database/types";
import type { GuestIntakeCommand } from "../../../../../packages/api/src/donate/guest/intake-handler";

const ORIGIN = "https://entry.supabase.co";
const ADMIN = "offline-intake-service";
const STRIPE = "sk_test_intake_fixture";
const INTAKE = "33333333-3333-4333-8333-333333333333";
const OPERATION = "44444444-4444-4444-8444-444444444444";
const ACCOUNT = "acct_route1";
const INTENT = "pi_route1";
const metadata = { asym_operation: OPERATION, asym_intake: INTAKE };
const requests = createAuthRequests();

const { checkedFetch, transportFailures } = createCheckedFetch();

const intakeCalls: { fn: string; args: JsonObject }[] = [];
const claims = vi.fn<(args: JsonObject) => void>();
const reports = vi.fn<(args: JsonObject) => void>();

const payments =
  vi.fn<
    (input: {
      key: string | null;
      amount: string | null;
      operation: string | null;
      intake: string | null;
    }) => void
  >();

const reads =
  vi.fn<(input: { account: string | null; paymentIntentId: string }) => void>();

function command(fn: string, args: JsonObject) {
  if (fn === "claim_provider_operation") {
    claims(args);

    return {
      outcome: "claimed",
      operation_id: OPERATION,
      tenant_id: "55555555-5555-4555-8555-555555555555",
      attempt: 1,
      lease_expires_at: "2026-07-22T12:02:00Z",
      send_deadline: "2026-07-22T12:01:00Z",
      request_kind: "create_payment",
      idempotency_key: `gift:${INTAKE}:create_payment`,
      request: {
        amount: 6000,
        currency: "usd",
        metadata: { ...metadata, payment_method: "card" },
        payment_method_types: ["card"],
      },
      request_digest: "route",
      provider_account: ACCOUNT,
      livemode: false,
    };
  }

  if (fn === "record_provider_operation_result") {
    reports(args);

    return { outcome: "linked", provider_object_id: INTENT };
  }

  if (
    ![
      "take_intake_attempt",
      "begin_line_gift",
      "signed_in_gift_for_fund",
      "signed_in_gift_for_worker",
    ].includes(fn)
  ) {
    throw new Error(`Unexpected intake command ${fn}`);
  }

  intakeCalls.push({ fn, args });

  if (fn === "take_intake_attempt") {
    return { admitted: true, retry_after_seconds: null };
  }

  return {
    outcome: "created",
    donation_id: INTAKE,
    operation_id: OPERATION,
    amount: 6000,
    provider_account: ACCOUNT,
    payment_intent: null,
    gift_state: "open",
  };
}

async function offlineRequest(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const auth = request.headers.get("authorization");

  if (
    url.href === "https://challenges.cloudflare.com/turnstile/v0/siteverify" &&
    request.method === "POST"
  ) {
    return Response.json({ success: true, hostname: "site.give.example.test" });
  }

  if (
    url.href === `${ORIGIN}/auth/v1/user` &&
    request.method === "GET" &&
    auth === "Bearer held-session"
  ) {
    return Response.json({ message: "Rate limited" }, { status: 429 });
  }

  if (
    url.origin === ORIGIN &&
    !url.search &&
    request.method === "POST" &&
    url.pathname.startsWith("/rest/v1/rpc/") &&
    request.headers.get("apikey") === ADMIN &&
    auth === `Bearer ${ADMIN}`
  ) {
    return Response.json(
      command(
        url.pathname.slice("/rest/v1/rpc/".length),
        jsonObjectSchema.parse(await request.json()),
      ),
    );
  }

  if (
    url.origin === "https://api.stripe.com" &&
    !url.search &&
    auth === `Bearer ${STRIPE}` &&
    request.headers.get("stripe-account") === ACCOUNT
  ) {
    if (request.method === "POST" && url.pathname === "/v1/payment_intents") {
      const body = new URLSearchParams(await request.text());
      payments({
        key: request.headers.get("idempotency-key"),
        amount: body.get("amount"),
        operation: body.get("metadata[asym_operation]"),
        intake: body.get("metadata[asym_intake]"),
      });

      return Response.json({
        id: INTENT,
        object: "payment_intent",
        livemode: false,
        amount: 6000,
        currency: "usd",
        metadata,
      });
    }

    if (
      request.method === "GET" &&
      url.pathname === `/v1/payment_intents/${INTENT}`
    ) {
      reads({
        account: request.headers.get("stripe-account"),
        paymentIntentId: url.pathname.slice("/v1/payment_intents/".length),
      });

      return Response.json({ id: INTENT, client_secret: "pi_route1_secret_x" });
    }
  }

  throw new Error(
    `Unexpected intake request ${request.method} ${url.pathname}`,
  );
}

async function route() {
  return await import("../../../../../packages/api/src/donate/guest/intake-route");
}

function giftRequest() {
  return new Request("https://site.give.example.test/api/donate", {
    method: "POST",
    headers: {
      host: "site.give.example.test",
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.4",
    },
    body: JSON.stringify({
      key: "route-key-0001",
      lines: [
        { fundId: "11111111-1111-4111-8111-111111111111", amountCents: 6000 },
      ],
      coverFees: false,
      paymentMethod: "card",
      isAnonymous: false,
      contact: {
        email: "gail@example.test",
        firstName: "Gail",
        lastName: "Guest",
      },
      challengeToken: "token-1",
    }),
  });
}

beforeEach(() => {
  vi.stubEnv("GUEST_GIVING_ENABLED", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_51abc");
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", ADMIN);
  vi.stubEnv("STRIPE_SECRET_KEY", STRIPE);
  intakeCalls.length = 0;
  vi.stubGlobal("fetch", vi.fn(checkedFetch(offlineRequest)));
  const transport = new FetchHttpClient(fetch);
  vi.spyOn(
    NodePlatformFunctions.prototype,
    "createDefaultHttpClient",
  ).mockReturnValue(transport);
  assert.strictEqual(
    createStripeClient(STRIPE).getApiField("httpClient"),
    transport,
  );
});

afterEach(async () => {
  try {
    await requests.settle();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }

  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("AL-2681 PR 2b: the intake route on the donor app (ruling W8-R17's service-key site)", () => {
  it.each([
    {
      fn: "take_intake_attempt",
      args: {
        p_address: "198.51.100.4",
        p_client_key: "gift",
        p_host: "give.test",
        p_surface: "website",
        p_user_id: null,
      },
    },
    {
      fn: "begin_line_gift",
      args: {
        p_actor: null,
        p_client_key: "gift",
        p_contact: {},
        p_entry_surface: "website",
        p_fee_cover: 0,
        p_host: "give.test",
        p_is_anonymous: false,
        p_lines: [],
        p_payment_method: "card",
        p_site_id: null,
        p_source_code: null,
      },
    },
    {
      fn: "signed_in_gift_for_fund",
      args: { p_fund_id: "fund", p_request: {}, p_step: "guest_way" },
    },
    {
      fn: "signed_in_gift_for_worker",
      args: { p_missionary_id: "worker", p_request: {}, p_step: "guest_way" },
    },
  ] satisfies { fn: GuestIntakeCommand; args: JsonObject }[])(
    "passes every required $fn argument and refuses omissions before dispatch",
    async ({ fn, args }) => {
      const { serviceGivingRpc } = await route();
      const rpc = serviceGivingRpc();
      assert.isNotNull(rpc);

      const ask = async (given: JsonObject) =>
        // @ts-expect-error The types refuse a loose pair; the run-time check must refuse it too.
        await rpc(fn, given);

      await ask(args);

      for (const key of Object.keys(args)) {
        const incomplete = Object.fromEntries(
          Object.entries(args).filter(([name]) => name !== key),
        );

        await expect(ask(incomplete)).rejects.toThrow(key);
      }

      expect(intakeCalls).toEqual([{ fn, args }]);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it("a temporary Auth failure keeps the held reference, while a missing session is signed out", async () => {
    const { sessionGiver } = await route();

    const session = Buffer.from(
      JSON.stringify({
        access_token: "held-session",
        refresh_token: "held-refresh",
        expires_at: 4_102_444_800,
      }),
    ).toString("base64url");

    const held = giftRequest();
    held.headers.set("cookie", `__Host-sb-entry-auth-token=base64-${session}`);
    await requests.inRequest(held, async () => {
      await expect(sessionGiver()).rejects.toThrow("Session unavailable");

      return new Response(null);
    });
    await requests.inRequest(giftRequest(), async () => {
      await expect(sessionGiver()).resolves.toBeNull();

      return new Response(null);
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("with the switch off it answers 503 giving_unavailable before any client is made", async () => {
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
    const { POST } = await route();
    const res = await POST(giftRequest());
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "giving_unavailable" });
    expect(registrations).not.toHaveBeenCalled();
    expect(claims).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("with the switch on, its one service-key client calls exactly the limit and the intake command, and reads no table; the first send and the client secret go through the money schedule's own client", async () => {
    vi.stubEnv("GUEST_GIVING_ENABLED", "true");
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
    const { POST } = await route();
    const res = await POST(giftRequest());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      intakeId: "33333333-3333-4333-8333-333333333333",
      clientSecret: "pi_route1_secret_x",
      connectedAccountId: "acct_route1",
      amountCents: 6000,
    });
    expect(registrations).toHaveBeenCalledOnce();
    const { getAdminClient } = await import("@asym/database/supabase/admin");
    const { client } = getAdminClient();
    assert.isNotNull(client);
    expect(registrations.mock.contexts[0]).toBe(client.auth);
    expect(intakeCalls.map((c) => c.fn)).toEqual([
      "take_intake_attempt",
      "begin_line_gift",
    ]);
    expect(claims).toHaveBeenCalledExactlyOnceWith({
      p_operation_id: "44444444-4444-4444-8444-444444444444",
      p_lease_seconds: 120,
    });
    expect(payments).toHaveBeenCalledExactlyOnceWith({
      key: `gift:${INTAKE}:create_payment`,
      amount: "6000",
      operation: OPERATION,
      intake: INTAKE,
    });
    expect(reports).toHaveBeenCalledExactlyOnceWith({
      p_operation_id: OPERATION,
      p_attempt: 1,
      p_result: { result: "succeeded", provider_object_id: INTENT },
    });
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(reads).toHaveBeenCalledExactlyOnceWith({
      account: "acct_route1",
      paymentIntentId: "pi_route1",
    });
  });
});

describe("AL-2681 WP8c fix round R1: a protected deployment with Cloudflare's published testing keys never opens giving", () => {
  it.each([
    [
      "production",
      { VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production" },
    ],
    [
      "the hosted development target",
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    ],
  ])(
    "on %s, with the switch on, the intake answers 503 giving_unavailable and asks no challenge",
    async (_label, target) => {
      vi.stubEnv("GUEST_GIVING_ENABLED", "true");

      for (const [name, value] of Object.entries(target)) {
        vi.stubEnv(name, value);
      }

      const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
      const { POST } = await route();
      const res = await POST(giftRequest());
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({
        error: "giving_unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(registrations).not.toHaveBeenCalled();
    },
  );
});
