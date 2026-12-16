import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../packages/api/src/auth/sign-in";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fixture = vi.hoisted(() => ({
  take: vi.fn(),
  settle: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [], set: () => undefined }),
}));

vi.mock("../../../packages/api/src/identity/sign-in-limits", () => ({
  takeSignInAttempt: fixture.take,
  settleSignInAttempt: fixture.settle,
}));

const fetchMock = vi.fn(async () =>
  Response.json(
    { code: 400, error_code: "invalid_credentials", msg: "Invalid" },
    { status: 400 },
  ),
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
    await signIn("Known@Example.test");
    expect(fixture.take).toHaveBeenCalledWith({
      account: "known@example.test",
      address: "198.51.100.7",
    });
  });
});
