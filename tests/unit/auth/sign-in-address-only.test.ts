import type { Database } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../packages/api/src/auth/sign-in";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type RpcName = "reserve_sign_in_attempt" | "settle_sign_in_attempt";

type RpcCall = {
  [Name in RpcName]: [Name, Database["public"]["Functions"][Name]["Args"]];
}[RpcName];

const fixture = vi.hoisted(() => ({
  take: vi.fn<
    typeof import("../../../packages/api/src/identity/sign-in-limits").takeSignInAttempt
  >(),
  settle: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-limits-key");
});

vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (
      url: string,
      key: string,
      options: Parameters<typeof sdk.createClient>[2],
    ) => {
      if (key !== "fixture-limits-key") {
        return sdk.createClient(url, key, options);
      }

      return {
        rpc: async (...[name, args]: RpcCall) => {
          switch (name) {
            case "reserve_sign_in_attempt": {
              const reservation = await fixture.take({
                account: args.p_account,
                address: args.p_address,
              });

              return { data: reservation?.window ?? null, error: null };
            }

            case "settle_sign_in_attempt": {
              await fixture.settle(
                {
                  account: args.p_account,
                  address: args.p_address,
                  window: args.p_window,
                },
                args.p_outcome,
              );

              return { data: null, error: null };
            }

            default: {
              throw new Error(name);
            }
          }
        },
      };
    },
  };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [], set: () => undefined }),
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
