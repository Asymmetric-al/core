import { AuthClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const termsRead = vi.fn(() => Response.json([]));

const configRequest = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (
    [
      "http://127.0.0.1:54321/rest/v1/rpc/checkout_shown_terms",
      "http://127.0.0.1:54321/rest/v1/rpc/checkout_card_fee",
    ].includes(request.url) &&
    request.method === "POST" &&
    request.headers.get("authorization") === "Bearer giving-fixture" &&
    request.headers.get("apikey") === "giving-fixture"
  ) {
    return request.url.endsWith("/checkout_shown_terms")
      ? termsRead()
      : Response.json([]);
  }

  if (
    request.url !==
      "http://127.0.0.1:54321/rest/v1/rpc/checkout_giving_config" ||
    request.method !== "POST" ||
    request.headers.get("authorization") !== "Bearer test-anon-key" ||
    request.headers.get("apikey") !== "test-anon-key"
  ) {
    throw new Error("Unexpected giving request");
  }

  return Response.json([
    { connected_account_id: "acct_1", way_back_host: null },
  ]);
});

const FUND = "11111111-1111-4111-8111-111111111111";

const OPEN = {
  GUEST_GIVING_ENABLED: "true",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_51abc",
};

function post(path: string, body: unknown) {
  return new Request(`https://give.example.test${path}`, {
    method: "POST",
    headers: {
      host: "give.example.test",
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.7",
    },
    body: JSON.stringify(body),
  });
}

const gift = {
  key: "open-key-0001",
  mode: "guest",
  surface: "website",
  lines: [{ fundId: FUND, amountCents: 2500 }],
  coverFees: false,
  paymentMethod: "card",
  isAnonymous: false,
  contact: { email: "gail@example.test" },
  challengeToken: "token-1",
};

async function routes() {
  const { POST: configRead } =
    await import("../../../../../packages/api/src/donate/guest/config-route");

  const { POST: intake } =
    await import("../../../../../packages/api/src/donate/guest/intake-route");

  return { configRead, intake };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "giving-fixture");

  for (const [name, value] of Object.entries(OPEN)) {
    vi.stubEnv(name, value);
  }

  vi.stubGlobal("fetch", configRequest);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  for (const result of configRequest.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected config request", { cause: result.value });
    }
  }
});

describe("AL-2681 B fix round X9: giving is open is one question, asked the same way by the proxy and by both routes", () => {
  it.each([
    ["the switch", { GUEST_GIVING_ENABLED: "" }],
    ["the challenge secret", { TURNSTILE_SECRET_KEY: "" }],
    ["the challenge site key", { NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" }],
    ["the publishable key", { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "" }],
    [
      "a test-mode publishable key (a live one is set)",
      { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_51abc" },
    ],
  ])(
    "without %s, the config read and the intake answer 503 giving_unavailable before any client is made",
    async (_control, missing) => {
      const { configRead, intake } = await routes();
      const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

      for (const [name, value] of Object.entries(missing)) {
        vi.stubEnv(name, value);
      }

      const read = await configRead(
        post("/api/checkout/config", { targets: [{ fundId: FUND }] }),
      );

      const sent = await intake(post("/api/donate", gift));
      expect([read.status, await read.json()]).toEqual([
        503,
        { error: "giving_unavailable" },
      ]);
      expect([sent.status, await sent.json()]).toEqual([
        503,
        { error: "giving_unavailable" },
      ]);
      expect(registrations).not.toHaveBeenCalled();
      expect(configRequest).not.toHaveBeenCalled();
    },
  );

  it("with every control set, the config read asks anonymously, then reads the words of the funds (AL-695) and the card fee (AL-705) as the server, and answers", async () => {
    const { configRead } = await routes();
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

    const read = await configRead(
      post("/api/checkout/config", { targets: [{ fundId: FUND }] }),
    );

    expect(read.status).toBe(200);
    expect(registrations).toHaveBeenCalledTimes(2);
    expect(
      configRequest.mock.calls.map(([input, init]) =>
        new URL(new Request(input, init).url).pathname.split("/").at(-1),
      ),
    ).toEqual([
      "checkout_giving_config",
      "checkout_shown_terms",
      "checkout_card_fee",
    ]);
  });

  const recipient = {
    connected_account_id: "acct_1",
    way_back_host: null,
    recipient_name: null,
  };

  const statement = {
    missionary: true,
    text: "Support the ministry.",
    digest: "a".repeat(64),
    lines: [1],
  };

  it.each([
    ["a statement", { ...recipient, fund_terms: [statement] }, "1"],
    ["a cleared statement", { ...recipient, fund_terms: [] }, "0"],
    ["a missing list", recipient, null],
    ["a malformed statement", { ...recipient, fund_terms: [{}] }, null],
    ["a list without a recipient", [statement], null],
    ["a failed service read", null, null],
  ] as const)(
    "confirms only a complete guest snapshot on the config route: %s",
    async (_what, result, count) => {
      const { configRead } = await routes();

      const request = post("/api/checkout/config", {
        targets: [{ fundId: FUND }],
      });

      request.headers.set("X-Asym-Checkout-Terms-Count", "0");
      termsRead.mockReturnValueOnce(
        result === null
          ? Response.json({ message: "unavailable" }, { status: 503 })
          : Response.json(result),
      );
      const answer = await configRead(request);

      expect(answer.status).toBe(200);
      expect(answer.headers.get("X-Asym-Checkout-Terms-Count")).toBe(count);
      await expect(answer.json()).resolves.toEqual({
        publishableKey: OPEN.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
        connectedAccountId: "acct_1",
        wayBackHost: null,
        recipientName: null,
        ...(count === "1" && { fundTerms: [statement] }),
      });
    },
  );

  it("the proxy asks the very predicate the routes ask", async () => {
    const policy = await import("../../../../../apps/donor/lib/route-policy");

    const shared =
      await import("../../../../../packages/api/src/donate/guest/giving-open");

    expect(policy.isGuestGivingOpen).toBe(shared.isGuestGivingOpen);
  });
});

describe("AL-2681 WP8c fix round R1: the published testing keys open giving only where tests may run", () => {
  const open = {
    GUEST_GIVING_ENABLED: "true",
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_51abc",
  };

  it("locally, in CI and on an ordinary preview the testing keys open it", async () => {
    const { isGuestGivingOpen } =
      await import("../../../../../packages/api/src/donate/guest/giving-open");

    for (const where of [
      {},
      { CI: "true" },
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview" },
    ]) {
      expect(isGuestGivingOpen({ ...open, ...where })).toBe(true);
    }
  });

  it("on production, the hosted development target or staging a testing secret or site key keeps it shut; real keys open it", async () => {
    const { isGuestGivingOpen } =
      await import("../../../../../packages/api/src/donate/guest/giving-open");

    for (const where of [
      { VERCEL_ENV: "production" },
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
      { VERCEL_TARGET_ENV: "staging" },
    ]) {
      expect(isGuestGivingOpen({ ...open, ...where })).toBe(false);
      expect(
        isGuestGivingOpen({
          ...open,
          ...where,
          TURNSTILE_SECRET_KEY: "0x4AAAAAAArealsecret",
        }),
      ).toBe(false);
      expect(
        isGuestGivingOpen({
          ...open,
          ...where,
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAArealsite",
        }),
      ).toBe(false);
      expect(
        isGuestGivingOpen({
          ...open,
          ...where,
          TURNSTILE_SECRET_KEY: "0x4AAAAAAArealsecret",
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAArealsite",
        }),
      ).toBe(true);
    }
  });
});
