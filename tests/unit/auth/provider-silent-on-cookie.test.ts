import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: { id: "00000000-0000-4000-8000-0000000000c1" },
  rpc: vi.fn(),
  proxyRead: vi.fn(),
  signOut: vi.fn(),
  handlerSignOut: vi.fn(),
}));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "http://local-db.example",
    key: "fixture",
    keyType: "anon",
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: h.rpc,
    auth: { getUser: h.proxyRead, signOut: h.signOut },
  }),
}));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
      signOut: h.handlerSignOut,
    },
  }),
}));

const { proxy } = await import("../../../apps/missionary/proxy");
const { POST: signOutOthers } =
  await import("../../../packages/api/src/auth/other-sessions");

const ORIGIN = "http://localhost:3002";
const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";

const silences = [
  ["a network failure", () => new AuthRetryableFetchError("fetch failed", 0)],
  ["a 503 from the provider", () => new AuthRetryableFetchError("down", 503)],
  [
    "a rate limit",
    () => new AuthApiError("slow down", 429, "over_request_rate_limit"),
  ],
  [
    "a 500 the client did not retry",
    () => new AuthApiError("broken", 505, undefined),
  ],
  [
    "an answer the client could not read",
    () => new AuthUnknownError("not json", null),
  ],
] as const;

const definiteAnswers = [
  ["no session in the cookie", () => new AuthSessionMissingError()],
  [
    "a token the provider refuses",
    () => new AuthApiError("bad jwt", 403, "bad_jwt"),
  ],
] as const;

const requests = [
  [
    "the sign-out of other sessions",
    () =>
      new NextRequest(`${ORIGIN}/api/auth/other-sessions`, {
        method: "POST",
        headers: { origin: ORIGIN, "sec-fetch-site": "same-origin", cookie },
      }),
  ],
  [
    "an ordinary API read",
    () =>
      new NextRequest(`${ORIGIN}/api/missionary/tasks`, {
        headers: { cookie },
      }),
  ],
] as const;

async function throughProxy(request: NextRequest): Promise<Response> {
  const response = await proxy(request);
  if (response.headers.get("x-middleware-next") !== "1") return response;
  if (request.nextUrl.pathname === "/api/auth/other-sessions")
    return signOutOthers(request);
  return new Response("handler", { status: 299 });
}

beforeEach(() => {
  h.rpc
    .mockReset()
    .mockImplementation(async (name: string) =>
      name === "check_staff_session"
        ? { data: { state: "unrestricted" }, error: null }
        : { data: null, error: { message: "not in this test" } },
    );
  h.proxyRead.mockReset();
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.handlerSignOut.mockReset().mockResolvedValue({ error: null });
});

describe.each(requests)("%s with a session cookie", (_route, send) => {
  it.each(silences)(
    "reaches no handler when the provider does not say whose it is: %s, then a second read that answers",
    async (_silence, error) => {
      h.proxyRead.mockResolvedValue({ data: { user: null }, error: error() });
      const response = await throughProxy(send());
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe(
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
      expect(response.headers.get("pragma")).toBe("no-cache");
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(h.handlerSignOut).not.toHaveBeenCalled();
      expect(h.signOut).not.toHaveBeenCalled();
    },
  );

  it.each(definiteAnswers)(
    "goes on as before when the provider says there is no session: %s",
    async (_answer, error) => {
      h.proxyRead.mockResolvedValue({ data: { user: null }, error: error() });
      const response = await proxy(send());
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );
});

describe("a page with a session cookie", () => {
  it.each(silences)(
    "gets the answer the session check gives when the provider is down: %s",
    async (_silence, error) => {
      h.proxyRead.mockResolvedValue({ data: { user: null }, error: error() });
      const response = await proxy(
        new NextRequest(`${ORIGIN}/tasks`, { headers: { cookie } }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "SESSION_UNAVAILABLE" });
      expect(response.headers.get("cache-control")).toBe(
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
      expect(response.headers.get("set-cookie")).toBeNull();
    },
  );
});
