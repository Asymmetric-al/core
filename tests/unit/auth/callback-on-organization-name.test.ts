import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const exchanges = { count: 0 };
const unexpected: string[] = [];

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The Core-host control needs a verifier cookie for the real exchange so an organization-host refusal cannot pass merely because the verifier was missing.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => [
      {
        name: "sb-callback-fixture-auth-token-code-verifier",
        value: `base64-${Buffer.from(JSON.stringify("fixture-verifier")).toString("base64url")}`,
      },
    ],
    set: () => undefined,
  }),
}));

const callback = await import("../../../packages/api/src/auth/callback");

const recovery =
  await import("../../../packages/api/src/auth/password-recovery");

function at(host: string, path: string): Request {
  return new Request(`https://${host}${path}`, { headers: { host } });
}

beforeEach(() => {
  const restore = stubSupabasePublicEnv(
    "https://callback-fixture.supabase.co",
    "fixture-key",
  );

  exchanges.count = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.method === "POST" &&
        request.url ===
          "https://callback-fixture.supabase.co/auth/v1/token?grant_type=pkce"
      ) {
        exchanges.count += 1;

        return Response.json({
          access_token: "fixture-access",
          refresh_token: "fixture-refresh",
          expires_in: 3600,
          token_type: "bearer",
          user: { id: "callback-user" },
        });
      }

      unexpected.push(request.url);
      throw new Error("Unexpected callback request");
    },
  );

  return restore;
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("the callbacks on a name that is not Core's", () => {
  it.each([
    "www.hope-mission.org",
    "hope.localhost:25160",
    "someone-else.vercel.app",
  ])("refuse %s with 404 no-store and exchange nothing", async (host) => {
    for (const [name, handler, path] of [
      ["sign-in", callback.GET, "/auth/callback?code=abc"],
      ["recovery", recovery.GET, "/forgot-password/callback?code=abc"],
    ] as const) {
      const response = await handler(at(host, path));
      expect(response.status, name).toBe(404);
      expect(response.headers.get("cache-control"), name).toBe("no-store");
      expect(response.headers.get("location"), name).toBeNull();
      expect(response.headers.get("set-cookie"), name).toBeNull();
    }

    expect(exchanges.count).toBe(0);
  });

  it("still exchange on Core's own name", async () => {
    await recovery.GET(
      at("give.asymmetric.al", "/forgot-password/callback?code=abc"),
    );
    expect(exchanges.count).toBe(1);
  });
});
