import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Json, JsonObject } from "@asym/database/types";
import type { GuestIntakeCommand } from "../../../../../packages/api/src/donate/guest/intake-handler";

vi.hoisted(() => {
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
});

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const admin = vi.hoisted(() => ({
  made: 0,
  calls: [] as { fn: string; args: Record<string, Json | undefined> }[],
}));

const provider = vi.hoisted(() => ({
  sendFirstPayment: vi.fn(async () => ({ paymentIntentId: "pi_route1" })),
  paymentClientSecret: vi.fn(async () => "pi_route1_secret_x"),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    admin.made += 1;

    return {
      client: {
        rpc: async (fn: string, args: Record<string, Json | undefined>) => {
          admin.calls.push({ fn, args });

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

          if (fn === "take_intake_attempt") {
            return {
              data: { admitted: true, retry_after_seconds: null },
              error: null,
            };
          }

          return {
            data: {
              outcome: "created",
              donation_id: "33333333-3333-4333-8333-333333333333",
              operation_id: "44444444-4444-4444-8444-444444444444",
              amount: 6000,
              provider_account: "acct_route1",
              payment_intent: null,
              gift_state: "open",
            },
            error: null,
          };
        },
        from: () => {
          throw new Error("the intake route reads and writes no table");
        },
      },
      error: null,
    };
  },
}));

const session = vi.hoisted(() => ({
  error: null as { name: string; status: number } | null,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: null }, error: session.error }),
    },
  }),
}));

vi.mock(
  "../../../../../packages/api/src/workflows/functions/money-schedule",
  () => provider,
);

const { POST, serviceGivingRpc, sessionGiver } =
  await import("../../../../../packages/api/src/donate/guest/intake-route");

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
  session.error = null;
  admin.made = 0;
  admin.calls = [];
  provider.sendFirstPayment.mockClear();
  provider.paymentClientSecret.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      checkedFetch(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (
          url.hostname !== "challenges.cloudflare.com" ||
          url.pathname !== "/turnstile/v0/siteverify" ||
          request.method !== "POST"
        ) {
          throw new Error(`Unexpected intake request ${url.pathname}`);
        }

        return Response.json(
          {
            success: true,
            hostname: "site.give.example.test",
          },
          { status: 200 },
        );
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
      const rpc = serviceGivingRpc();
      assert.isNotNull(rpc);
      await rpc(fn, args);

      for (const key of Object.keys(args)) {
        const incomplete = Object.fromEntries(
          Object.entries(args).filter(([name]) => name !== key),
        );

        await expect(rpc(fn, incomplete)).rejects.toThrow(key);
      }

      expect(admin.calls).toEqual([{ fn, args }]);
    },
  );

  it("a temporary Auth failure keeps the held reference, while a missing session is signed out", async () => {
    session.error = { name: "AuthApiError", status: 429 };
    await expect(sessionGiver()).rejects.toThrow("Session unavailable");
    session.error = { name: "AuthSessionMissingError", status: 400 };
    await expect(sessionGiver()).resolves.toBeNull();
  });

  it("with the switch off it answers 503 giving_unavailable before any client is made", async () => {
    const res = await POST(giftRequest());
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "giving_unavailable" });
    expect(admin.made).toBe(0);
    expect(provider.sendFirstPayment).not.toHaveBeenCalled();
  });

  it("with the switch on, its one service-key client calls exactly the limit and the intake command, and reads no table; the first send and the client secret go through the money schedule's own client", async () => {
    vi.stubEnv("GUEST_GIVING_ENABLED", "true");
    const res = await POST(giftRequest());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      intakeId: "33333333-3333-4333-8333-333333333333",
      clientSecret: "pi_route1_secret_x",
      connectedAccountId: "acct_route1",
      amountCents: 6000,
    });
    expect(admin.made).toBe(1);
    expect(admin.calls.map((c) => c.fn)).toEqual([
      "take_intake_attempt",
      "begin_line_gift",
    ]);
    expect(provider.sendFirstPayment).toHaveBeenCalledWith(
      "44444444-4444-4444-8444-444444444444",
    );
    expect(provider.paymentClientSecret).toHaveBeenCalledWith({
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

      const res = await POST(giftRequest());
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({
        error: "giving_unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(admin.made).toBe(0);
    },
  );
});
