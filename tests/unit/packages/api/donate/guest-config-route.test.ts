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
  it.each(["admitted", "limited", "signed out"])(
    "uses the live account and the designation's limit for a monthly gift (%s)",
    async (admission) => {
      const { createPaymentStateHandler } =
        await import("../../../../../packages/api/src/donate/guest/payment-handler");

      const actor = {
        user_id: "44444444-4444-4444-8444-444444444444",
        email: null,
        email_confirmed: false,
      };

      const commands: string[] = [];

      const read = createPaymentStateHandler({
        enabled: () => true,
        resolveActor: async () => (admission === "signed out" ? null : actor),
        rpc: () => async (name, args) => {
          commands.push(name);

          if (
            name === "signed_in_gift_for_worker" &&
            args.p_step === "limit" &&
            args.p_missionary_id === FUND
          ) {
            return {
              data: { admitted: admission === "admitted" },
              error: null,
            };
          }

          return {
            data:
              args.p_user_id === actor.user_id &&
              args.p_monthly === true &&
              args.p_missionary_id === FUND
                ? "paid"
                : "pending",
            error: null,
          };
        },
      });

      const response = await read(
        new Request(
          "https://give.asymmetric.al/api/checkout/config?read=payment",
          {
            method: "POST",
            headers: {
              host: "give.asymmetric.al",
              "x-forwarded-for": "198.51.100.4",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              key: "22222222-2222-4222-8222-222222222222",
              intakeId: "33333333-3333-4333-8333-333333333333",
              monthly: true,
              target: { kind: "missionary", id: FUND },
            }),
          },
        ),
      );

      const expected =
        admission === "signed out" ? [] : ["signed_in_gift_for_worker"];

      if (admission === "admitted") {
        expected.push("checkout_payment_state");
      }

      expect(commands).toEqual(expected);
      await expect(response.json()).resolves.toEqual({
        state: admission === "admitted" ? "paid" : "pending",
      });
    },
  );

  it.each(["paid", "pending", "canceled", "limited", "unexpected", "closed"])(
    "returns only the recorded state and respects admission (%s)",
    async (answer) => {
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-checkout");

      if (answer === "closed") {
        vi.stubEnv("GUEST_GIVING_ENABLED", "");
      }

      const paths: string[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const path = new URL(request.url).pathname;

          paths.push(path);

          if (path.endsWith("/take_intake_attempt")) {
            return Response.json(
              answer === "limited"
                ? {
                    admitted: false,
                    retry_after_seconds: 12,
                    bucket: "address",
                  }
                : { admitted: true },
            );
          }

          return Response.json(answer);
        },
      );

      const { POST } =
        await import("../../../../../packages/api/src/donate/guest/config-route");

      const response = await POST(
        new Request(
          "https://give.example.test/api/checkout/config?read=payment",
          {
            method: "POST",
            headers: {
              host: "give.example.test",
              "x-forwarded-for": "198.51.100.4",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              key: "22222222-2222-4222-8222-222222222222",
              intakeId: "33333333-3333-4333-8333-333333333333",
              monthly: false,
              target: { kind: "fund", id: FUND },
            }),
          },
        ),
      );

      const expected = ["/rest/v1/rpc/take_intake_attempt"];

      if (answer !== "limited") {
        expected.push("/rest/v1/rpc/checkout_payment_state");
      }

      expect(paths).toEqual(answer === "closed" ? [] : expected);
      expect(response.status).toBe(answer === "closed" ? 503 : 200);
      await expect(response.json()).resolves.toEqual(
        answer === "closed"
          ? { error: "giving_unavailable" }
          : {
              state:
                answer === "paid" || answer === "canceled" ? answer : "pending",
            },
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(cookieBound).not.toHaveBeenCalled();
    },
  );
});
