import { z } from "zod";
import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../packages/api/src/auth/sign-in";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fixture = vi.hoisted(() => ({
  take: vi.fn<
    typeof import("../../../packages/api/src/identity/sign-in-limits").takeSignInAttempt
  >(),
  settle: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-limits-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sign-in-fixture.supabase.co");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Password sign-in opens a server cookie jar before calling Auth. Provide a loopback request and writable cookie interface so the attempt window and provider refusal run without Next.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [], set: () => undefined }),
}));

const attempt = z.strictObject({
  p_account: z.string(),
  p_address: z.string(),
});

const settlement = attempt.extend({
  p_window: z.string(),
  p_outcome: z.enum(["accepted", "refused", "provider_failed"]),
});

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = postgrestRequestUrl(input);
    const key = new Headers(init?.headers).get("apikey");

    if (
      url.origin !== "https://sign-in-fixture.supabase.co" ||
      init?.method !== "POST"
    ) {
      throw new Error(`Unexpected sign-in request: ${url.pathname}`);
    }

    if (
      url.pathname === "/auth/v1/token" &&
      url.search === "?grant_type=password" &&
      key === "fixture-anon-key"
    ) {
      return Response.json(
        { code: 400, error_code: "invalid_credentials", msg: "Invalid" },
        { status: 400 },
      );
    }

    if (key !== "fixture-limits-key" || url.search) {
      throw new Error("Only the limits client can spend or settle an attempt");
    }

    if (url.pathname === "/rest/v1/rpc/reserve_sign_in_attempt") {
      const args = await parsePostgrestJsonBody(init, attempt);

      const reservation = await fixture.take({
        account: args.p_account,
        address: args.p_address,
      });

      return Response.json(reservation?.window ?? null);
    }

    if (url.pathname === "/rest/v1/rpc/settle_sign_in_attempt") {
      const args = await parsePostgrestJsonBody(init, settlement);
      await fixture.settle(
        {
          account: args.p_account,
          address: args.p_address,
          window: args.p_window,
        },
        args.p_outcome,
      );

      return Response.json(null);
    }

    throw new Error(`Unexpected limits RPC: ${url.pathname}`);
  },
);

function signIn(email: string) {
  return POST(
    new Request("http://localhost:3000/api/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.7",
      },
      body: JSON.stringify({ email, password: "any sign-in phrase" }),
    }),
  );
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://sign-in-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.take
    .mockReset()
    .mockImplementation(
      async (
        key: import("../../../packages/api/src/identity/sign-in-limits").SignInLimitKey,
      ) => ({ ...key, window: "w-1" }),
    );
  fixture.settle.mockReset().mockResolvedValue(undefined);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();

  const failure = fetchMock.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Invalid sign-in or limits request", { cause: failure });
  }
});

describe("AL-2671 N6 PR 1 addendum 1, A5: no caller can address the operator's second-factor bucket through sign-in", () => {
  it.each([
    "operator-totp:0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
    "no-at-sign",
    "name@",
    "@example.test",
    "two@at@example.test",
  ])(
    "an email of %j, which is not an address, is refused before any attempt is spent or the provider is asked",
    async (email) => {
      const response = await signIn(email);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        code: "SIGN_IN_REFUSED",
      });
      expect(fixture.take).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("an address still spends one attempt in its own account's window", async () => {
    const response = await signIn("Known@Example.test");
    expect(response.status).toBe(401);
    expect(fixture.settle).toHaveBeenCalledWith(
      { account: "known@example.test", address: "198.51.100.7", window: "w-1" },
      "refused",
    );
    expect(fixture.take).toHaveBeenCalledExactlyOnceWith({
      account: "known@example.test",
      address: "198.51.100.7",
    });
  });
});
