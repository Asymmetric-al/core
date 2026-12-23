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
          "http://127.0.0.1:54321/rest/v1/rpc/checkout_giving_config_with_terms" ||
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
      url: "http://127.0.0.1:54321/rest/v1/rpc/checkout_giving_config_with_terms",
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
