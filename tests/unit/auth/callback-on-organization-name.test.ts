import { beforeEach, describe, expect, it, vi } from "vitest";

// N5 part 2 invariant 2 (AL-2671): both callbacks refuse an organization's
// name before `exchangeCodeForSession`, behind the proxies' own refusal.
const exchanges = vi.hoisted(() => ({ count: 0 }));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => {
        exchanges.count += 1;
        return { error: null };
      },
      getUser: async () => ({ data: { user: null } }),
    },
  }),
}));

const callback = await import("../../../packages/api/src/auth/callback");
const recovery =
  await import("../../../packages/api/src/auth/password-recovery");

function at(host: string, path: string): Request {
  return new Request(`https://${host}${path}`, { headers: { host } });
}

beforeEach(() => {
  exchanges.count = 0;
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
