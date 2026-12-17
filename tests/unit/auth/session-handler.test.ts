import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../../packages/api/src/auth/session";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fixture = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The session endpoint must see both empty and populated incoming cookie jars while the real Auth client verifies the user over the offline transport.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () =>
      Array.from(fixture.cookies, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      fixture.cookies.set(name, value);
    },
  }),
}));

const SESSION_ROUTE = "http://localhost:3000/api/auth/session";

const USER = {
  id: "0f8fa7b5-2d8a-4c9e-9a51-2a4b7d0e8c11",
  aud: "authenticated",
  role: "authenticated",
  email: "known@example.test",
  app_metadata: {},
  user_metadata: { first_name: "Known" },
  created_at: "2026-11-01T00:00:00Z",
};

function withSessionCookie() {
  const session = {
    access_token: "fixture-access-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: "fixture-refresh-token",
    user: USER,
  };

  fixture.cookies.set(
    "sb-session-fixture-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
}

function fakeProvider(options: { down?: boolean } = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : input.toString();

    if (options.down) {
      throw new TypeError("fetch failed");
    }

    if (url.endsWith("/auth/v1/user")) {
      return Response.json(USER);
    }

    throw new Error(`Unexpected request from Core's session route: ${url}`);
  });
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://session-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.cookies.clear();
  vi.stubGlobal("fetch", fakeProvider());

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Core's session-state route (AL-2671 N4 PR 1)", () => {
  it("answers a signed-out browser with no user and no provider call, never cached", async () => {
    const response = await GET(new Request(SESSION_ROUTE));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ user: null });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers a signed-in browser with the user the provider verified, and no token (D-18, AL-2671 N6 PR 1 addendum 1, A3: the user's named fields, id and email, no metadata)", async () => {
    withSessionCookie();
    const response = await GET(new Request(SESSION_ROUTE));
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(body)).toEqual({
      user: { id: USER.id, email: USER.email },
    });
    expect(body).not.toContain("user_metadata");
    expect(body).not.toContain("fixture-access-token");
    expect(body).not.toContain("fixture-refresh-token");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("answers no user, as unavailable, when the provider cannot be reached", async () => {
    withSessionCookie();
    vi.stubGlobal("fetch", fakeProvider({ down: true }));
    const response = await GET(new Request(SESSION_ROUTE));
    const body = await response.text();
    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toEqual({ user: null });
    expect(body).not.toContain("fetch failed");
  });
});
