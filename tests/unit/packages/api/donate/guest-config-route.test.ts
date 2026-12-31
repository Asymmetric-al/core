import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookieBound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("Expired session cookies must never be read");
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Fail on any cookie-store access during anonymous checkout, including a caught attempt.
vi.mock("next/headers", () => ({ cookies: cookieBound }));

const calls: {
  method: string;
  url: string;
  authorization: string | null;
  body: string;
}[] = [];

const FUND = "11111111-1111-4111-8111-111111111111";

function checkoutRequest(cookie?: string) {
  const headers = new Headers({
    host: "give.example.test",
    "content-type": "application/json",
  });

  if (cookie) {
    headers.set("cookie", cookie);
  }

  return new Request("https://give.example.test/api/checkout/config", {
    method: "POST",
    headers,
    body: JSON.stringify({ targets: [{ fundId: FUND }] }),
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("GUEST_GIVING_ENABLED", "true");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_51abc");
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      const call = {
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization"),
        body: await request.text(),
      };

      calls.push(call);

      if (
        call.method !== "POST" ||
        call.url !==
          "http://127.0.0.1:54321/rest/v1/rpc/checkout_giving_config" ||
        call.authorization !== "Bearer test-anon-key" ||
        calls.length > 2
      ) {
        throw new Error("Unexpected checkout request");
      }

      return Response.json([
        { connected_account_id: "acct_alpha1", way_back_host: null },
      ]);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AL-2681 part 2a fix round F4: the config read is anonymous", () => {
  it("a request carrying an expired session cookie gets the answer a request with none gets; no cookie is read or written", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/donate/guest/config-route");

    const withCookie = await POST(
      checkoutRequest("sb-127-auth-token=base64-expired-session; theme=dark"),
    );

    const without = await POST(checkoutRequest());
    expect(withCookie.status).toBe(200);
    await expect(withCookie.text()).resolves.toBe(await without.text());
    expect(withCookie.headers.get("set-cookie")).toBeNull();
    expect(cookieBound).not.toHaveBeenCalled();

    const expected = {
      method: "POST",
      url: "http://127.0.0.1:54321/rest/v1/rpc/checkout_giving_config",
      authorization: "Bearer test-anon-key",
      body: JSON.stringify({
        p_host: "give.example.test",
        p_targets: [{ fund_id: FUND }],
        p_surface: "website",
        p_source_site: null,
      }),
    };

    expect(calls).toEqual([expected, expected]);
  });
});

describe("checkout payment read", () => {
  const actor = {
    user_id: randomUUID(),
    email: null,
    email_confirmed: false,
  };

  const key = randomUUID();
  const intakeId = randomUUID();
  const host = "give.asymmetric.al";
  const worker = randomUUID();

  function request(
    name: string,
    payload: {
      key: string;
      intakeId?: string;
      paymentIntentId?: string;
      monthly: boolean;
      target: { kind: string; id: string };
      actor?: typeof actor;
    },
  ) {
    return new Request(`https://${name}/api/checkout/config?read=payment`, {
      method: "POST",
      headers: {
        host: name,
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.4",
      },
      body: JSON.stringify(payload),
    });
  }

  const account = randomUUID();

  it.each([
    { session: "signed in", organization: undefined, older: false },
    { session: "signed out", organization: undefined, older: false },
    { session: "signed in", organization: account, older: false },
    { session: "signed in", organization: "unreadable", older: false },
    { session: "signed in", organization: account, older: true },
    { session: "signed out", organization: account, older: true },
    { session: "signed in", organization: "unreadable", older: true },
  ])(
    "reads only this monthly payment without spending an intake attempt (%s)",
    async ({ session, organization, older }) => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");

      const { createPaymentStateHandler } =
        await import("../../../../../packages/api/src/donate/guest/payment-handler");

      const signed = session === "signed in";
      const readable = signed && organization !== "unreadable";
      const commands: unknown[] = [];

      const read = createPaymentStateHandler({
        enabled: () => true,
        resolveActor: async () => (signed ? actor : null),
        rpc: () => async (name, args) => {
          commands.push([name, args]);

          return { data: "paid", error: null };
        },
      });

      const payment = request(
        organization ? "hope.donor.asymmetric.al" : host,
        {
          key,
          ...(older ? { paymentIntentId: "pi_1" } : { intakeId }),
          monthly: true,
          target: { kind: "missionary", id: worker },
        },
      );

      if (organization) {
        payment.headers.set("x-asym-account-tenant", organization);
      }

      const response = await read(payment);

      expect(commands).toEqual(
        readable
          ? [
              [
                "checkout_payment_state",
                {
                  p_host: payment.headers.get("host"),
                  p_key: key,
                  p_intake_id: older ? null : intakeId,
                  p_payment_intent: older ? "pi_1" : null,
                  p_account_organization: organization ?? null,
                  p_monthly: true,
                  p_user_id: actor.user_id,
                  p_fund_id: null,
                  p_missionary_id: worker,
                },
              ],
            ]
          : [],
      );
      await expect(response.json()).resolves.toEqual({
        state: readable ? "paid" : "pending",
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
    },
  );

  it.each([
    ["both references", { intakeId, paymentIntentId: "pi_1" }],
    ["missing reference", {}],
    ["client secret", { paymentIntentId: "pi_1_secret_test" }],
  ] as const)(
    "refuses an ambiguous or invalid payment read (%s)",
    async (_, reference) => {
      const { createPaymentStateHandler } =
        await import("../../../../../packages/api/src/donate/guest/payment-handler");

      const rpc = vi.fn(() => null);

      const read = createPaymentStateHandler({
        enabled: () => true,
        resolveActor: async () => actor,
        rpc,
      });

      const response = await read(
        request(host, {
          key,
          ...reference,
          monthly: true,
          target: { kind: "missionary", id: worker },
        }),
      );

      await expect(response.json()).resolves.toEqual({ state: "pending" });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    "saved before intake IDs",
    "paid",
    "canceled",
    "pending",
    "unexpected",
    "closed",
    "invalid",
    "oversize",
    "undeclared",
  ])(
    "passes the complete guest attempt and returns only its recorded state (%s)",
    async (answer) => {
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-checkout");

      if (answer === "closed") {
        vi.stubEnv("GUEST_GIVING_ENABLED", "");
      }

      const legacy = answer === "saved before intake IDs";
      const recorded = legacy ? "paid" : answer;
      const requests: unknown[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const sent = new Request(input, init);
          requests.push([new URL(sent.url).pathname, await sent.json()]);

          return Response.json(recorded);
        },
      );

      const { POST } =
        await import("../../../../../packages/api/src/donate/guest/config-route");

      const site = `give-${randomUUID()}.example.test`;

      const body = {
        key,
        ...(legacy ? { paymentIntentId: "pi_1" } : { intakeId }),
        monthly: false,
        target: { kind: "fund", id: FUND },
      };

      const incoming = request(
        site,
        answer === "invalid" ? { ...body, actor } : body,
      );

      if (answer === "oversize") {
        incoming.headers.set("content-length", "1000000");
      }

      const response = await POST(
        answer === "undeclared"
          ? new Request(incoming, {
              method: "POST",
              body: " ".repeat(1024) + JSON.stringify(body),
            })
          : incoming,
      );

      expect(requests).toEqual(
        ["invalid", "closed", "oversize", "undeclared"].includes(answer)
          ? []
          : [
              [
                "/rest/v1/rpc/checkout_payment_state",
                {
                  p_host: site,
                  p_key: key,
                  p_intake_id: legacy ? null : intakeId,
                  p_payment_intent: legacy ? "pi_1" : null,
                  p_account_organization: null,
                  p_monthly: false,
                  p_user_id: null,
                  p_fund_id: FUND,
                  p_missionary_id: null,
                },
              ],
            ],
      );
      expect(response.status).toBe(answer === "closed" ? 503 : 200);
      await expect(response.json()).resolves.toEqual(
        answer === "closed"
          ? { error: "giving_unavailable" }
          : {
              state:
                recorded === "paid" || recorded === "canceled"
                  ? recorded
                  : "pending",
            },
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(cookieBound).not.toHaveBeenCalled();
    },
  );
});
