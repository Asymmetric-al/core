import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type * as SupabaseSsr from "@supabase/ssr";
import type * as SupabaseJs from "@supabase/supabase-js";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const h = vi.hoisted(() => ({
  inOperatorRequest: false,
  read: vi.fn(),
  signOut: vi.fn(),
  rpc: vi.fn(),
  handler: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The bearer client must surface the specified thrown and returned Auth failures to the route so a provider outage can be distinguished from a refused token.
vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<typeof SupabaseJs>()),
  createClient: () => ({ auth: { getUser: h.read }, rpc: h.rpc }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Cookie requests must exercise the same outage matrix while recording signOut separately, without refreshing or terminating a real provider session.
vi.mock("@supabase/ssr", async (importOriginal) => ({
  ...(await importOriginal<typeof SupabaseSsr>()),
  createServerClient: () => ({
    auth: { getUser: h.read, signOut: h.signOut },
    rpc: h.rpc,
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Only the operator cases have a request store and operations host. The other cases need Next's outside-request failure while testing the explicit request.
vi.mock("next/headers", () => ({
  cookies: async () => {
    if (h.inOperatorRequest) {
      return { getAll: () => [] };
    }

    throw new Error("outside a request");
  },
  headers: async () => {
    if (h.inOperatorRequest) {
      return new Headers({ host: "ops.example.test" });
    }

    throw new Error("outside a request");
  },
}));

const { getAuthContext } = await import("../../../packages/auth/context");

const { withOperation } =
  await import("../../../packages/api/src/shared/with-operation");

const { operatorSession } =
  await import("../../../packages/api/src/operator/mfa");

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
] as const;

const definiteAnswers = [
  ["no session in the cookie", () => new AuthSessionMissingError()],
  ["a token that is no JWT", () => new AuthInvalidJwtError("not a jwt")],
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
  ["no error and no person", () => null],
] as const;

const credentials = [
  [
    "a bearer token",
    {
      authorization:
        "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzb21lb25lIn0.c2lnbmF0dXJl",
    },
  ],
  [
    "a session cookie",
    { cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture" },
  ],
] as const;

const NO_STORE = "private, no-cache, no-store, must-revalidate, max-age=0";

const route = (headers: Record<string, string>) =>
  new NextRequest("http://localhost:3002/api/missionary/tasks", { headers });

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "http://local-db.example",
    "fixture",
  );

  h.inOperatorRequest = false;
  h.read.mockReset();
  h.rpc
    .mockReset()
    .mockResolvedValue({ data: null, error: { message: "not in this test" } });
  h.handler.mockReset().mockResolvedValue(NextResponse.json({ ok: true }));
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

  return () => {
    quiet.mockRestore();
    restorePublicEnv();
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(credentials)(
  "getAuthContext for a request with %s",
  (_credential, headers) => {
    it.each(silences)(
      "is unavailable, not signed out, when the provider does not say whose it is: %s",
      async (_silence, read) => {
        h.read.mockImplementation(read);
        await expect(getAuthContext(route(headers))).rejects.toMatchObject({
          name: "SessionUnavailableError",
          status: 503,
        });
        expect(h.rpc).not.toHaveBeenCalled();
      },
    );

    it.each(definiteAnswers)(
      "is signed out when the provider says there is no session: %s",
      async (_answer, error) => {
        h.read.mockResolvedValue({ data: { user: null }, error: error() });
        await expect(getAuthContext(route(headers))).resolves.toMatchObject({
          isAuthenticated: false,
          userId: null,
        });
        expect(h.rpc).not.toHaveBeenCalled();
      },
    );
  },
);

describe.each(credentials)(
  "a withOperation route called with %s",
  (_credential, headers) => {
    const GET = withOperation(h.handler);

    it.each([
      ["a rejected network read", 503, new TypeError("fetch failed")],
      ["a rejected bad JWT", 401, new AuthApiError("bad jwt", 403, "bad_jwt")],
    ] as const)(
      "maps %s to %i instead of 500",
      async (_label, status, error) => {
        h.read.mockRejectedValue(error);
        const response = await GET(route(headers));
        expect(response.status).toBe(status);
        expect(response.headers.get("cache-control")).toBe(NO_STORE);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(h.handler).not.toHaveBeenCalled();
        expect(h.rpc).not.toHaveBeenCalled();
      },
    );

    it.each(silences)(
      "answers 503 and reaches no handler when the provider is down: %s",
      async (_silence, read) => {
        h.read.mockImplementation(read);
        const response = await GET(route(headers));
        expect(response.status).toBe(503);
        await expect(response.json()).resolves.toMatchObject({
          code: "SESSION_UNAVAILABLE",
          error: "Session verification is unavailable.",
        });
        expect(response.headers.get("cache-control")).toBe(NO_STORE);
        expect(h.handler).not.toHaveBeenCalled();
      },
    );

    it.each(definiteAnswers)(
      "answers 401 and reaches no handler when there is no session: %s",
      async (_answer, error) => {
        h.read.mockResolvedValue({ data: { user: null }, error: error() });
        const response = await GET(route(headers));
        expect(response.status).toBe(401);
        expect(h.handler).not.toHaveBeenCalled();
      },
    );
  },
);

describe("a bearer that cannot be a token", () => {
  const notAToken = { authorization: "Bearer invalid-token" };
  const GET = withOperation(h.handler);

  it.each(silences)(
    "is signed out, not unavailable, while the provider is silent: %s",
    async (_silence, read) => {
      h.read.mockImplementation(read);
      await expect(getAuthContext(route(notAToken))).resolves.toMatchObject({
        isAuthenticated: false,
        userId: null,
      });
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );

  it.each(silences)(
    "answers 401 and reaches no handler while the provider is silent: %s",
    async (_silence, read) => {
      h.read.mockImplementation(read);
      const response = await GET(route(notAToken));
      expect(response.status).toBe(401);
      expect(h.handler).not.toHaveBeenCalled();
    },
  );
});

describe("the operator second-factor routes' session gate", () => {
  const ask = () =>
    operatorSession(
      new Request("https://ops.example.test/api/operator/mfa/enrol", {
        method: "POST",
        headers: { host: "ops.example.test" },
      }),
    );

  beforeEach(() => {
    h.inOperatorRequest = true;
    vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  });

  it("returns a no-store 503 when the operator session read rejects with a network error", async () => {
    h.read.mockRejectedValueOnce(new TypeError("fetch failed"));
    const answer = await ask();
    expect(answer).toBeInstanceOf(Response);

    if (!(answer instanceof Response)) {
      throw new TypeError("Operator was admitted");
    }

    expect(answer.status).toBe(503);
    expect(answer.headers.get("cache-control")?.split(/\s*,\s*/)).toContain(
      "no-store",
    );
    expect(answer.headers.has("set-cookie")).toBe(false);
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("answers 401 instead of 503 when the provider throws a bad_jwt refusal", async () => {
    h.read.mockRejectedValue(new AuthApiError("bad jwt", 403, "bad_jwt"));
    const answer = await ask();
    assert(answer instanceof Response);
    expect(answer.status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it.each(silences)(
    "answers 503 and reads no operator list when the provider is down: %s",
    async (_silence, read) => {
      h.read.mockImplementation(read);
      const answer = await ask();
      assert(answer instanceof Response);
      expect(answer.status).toBe(503);
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );

  it.each(definiteAnswers)(
    "answers 401 and reads no operator list when there is no session: %s",
    async (_answer, error) => {
      h.read.mockResolvedValue({ data: { user: null }, error: error() });
      const answer = await ask();
      assert(answer instanceof Response);
      expect(answer.status).toBe(401);
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );
});
