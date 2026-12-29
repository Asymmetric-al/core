import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const h = vi.hoisted(() => ({
  handling: false,
  user: { id: "00000000-0000-4000-8000-0000000000c1" },
  rpc: vi.fn(),
  proxyRead: vi.fn(),
  signOut: vi.fn(),
  handlerSignOut: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The proxy must distinguish thrown storage failures, retryable provider errors and definitive refusals while a separately reachable handler can still sign out. HTTP responses cannot supply all three SDK outcomes.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: h.rpc,
    auth: h.handling
      ? {
          getUser: async () => ({ data: { user: h.user }, error: null }),
          signOut: h.handlerSignOut,
        }
      : { getUser: h.proxyRead, signOut: h.signOut },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The handler needs its own cookie view after the proxy sees a session chunk. Direct invocation has no Next request store from which to read or clear that cookie.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3002" }),
  cookies: async () => ({
    getAll: () => [
      { name: "sb-local-db-auth-token.0", value: "fixture" },
      { name: "asym-session", value: "fixture" },
    ],
  }),
}));

const { proxy } = await import("../../../apps/missionary/proxy");

const { POST: signOutOthers } =
  await import("../../../packages/api/src/auth/other-sessions");

const ORIGIN = "http://localhost:3002";
const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";

const said = (error: () => Error) => async () => ({
  data: { user: null },
  error: error(),
});

const silences = [
  [
    "a network failure",
    said(() => new AuthRetryableFetchError("fetch failed", 0)),
  ],
  [
    "a 503 from the provider",
    said(() => new AuthRetryableFetchError("down", 503)),
  ],
  [
    "a rate limit",
    said(() => new AuthApiError("slow down", 429, "over_request_rate_limit")),
  ],
  [
    "a 500 the client did not retry",
    said(() => new AuthApiError("broken", 505, undefined)),
  ],
  [
    "an answer the client could not read",
    said(() => new AuthUnknownError("not json", null)),
  ],
  [
    "a time-out the provider answers (408)",
    said(() => new AuthApiError("timed out", 408, "request_timeout")),
  ],
  [
    "a read the client throws instead of returning",
    async () => {
      throw new TypeError("cookie storage failed");
    },
  ],
] as const;

const definiteAnswers = [
  ["no session in the cookie", () => new AuthSessionMissingError()],
  [
    "a token the provider refuses",
    () => new AuthApiError("bad jwt", 403, "bad_jwt"),
  ],
  [
    "no token at all (401)",
    () => new AuthApiError("no token", 401, "no_authorization"),
  ],
  [
    "a person the provider no longer has (404)",
    () => new AuthApiError("gone", 404, "user_not_found"),
  ],
  [
    "a refresh token not found",
    () => new AuthApiError("not found", 400, "refresh_token_not_found"),
  ],
  [
    "a refresh token already used",
    () => new AuthApiError("used", 400, "refresh_token_already_used"),
  ],
  [
    "a session past the provider's own limit",
    () => new AuthApiError("expired", 400, "session_expired"),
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

  if (response.headers.get("x-middleware-next") !== "1") {
    return response;
  }

  if (request.nextUrl.pathname === "/api/auth/other-sessions") {
    h.handling = true;

    try {
      return await signOutOthers(request);
    } finally {
      h.handling = false;
    }
  }

  return new Response("handler", { status: 299 });
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "http://local-db.example",
    "fixture",
  );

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

  return restorePublicEnv;
});

describe.each(requests)("%s with a session cookie", (_route, send) => {
  it.each(silences)(
    "reaches no handler when the provider does not say whose it is: %s, then a second read that answers",
    async (_silence, read) => {
      h.proxyRead.mockImplementation(read);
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
  const visit = (headers: Record<string, string> = {}) =>
    new NextRequest(`${ORIGIN}/tasks`, { headers: { cookie, ...headers } });

  function expectRefusal(response: Response) {
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.has("x-middleware-next")).toBe(false);
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  }

  it.each(silences)(
    "opens on a page that says try again when the provider is down: %s",
    async (_silence, read) => {
      h.proxyRead.mockImplementation(read);
      const response = await proxy(visit({ "sec-fetch-dest": "document" }));
      expectRefusal(response);
      expect(response.headers.get("content-type")).toBe(
        "text/html; charset=utf-8",
      );
      await expect(response.text()).resolves.toContain(
        '<a href="">Try again</a>',
      );
    },
  );

  it.each(silences)(
    "gets the answer the session check gives when a script asks for it and the provider is down: %s",
    async (_silence, read) => {
      h.proxyRead.mockImplementation(read);
      const response = await proxy(visit());
      expectRefusal(response);
      await expect(response.json()).resolves.toEqual({
        code: "SESSION_UNAVAILABLE",
      });
    },
  );
});
