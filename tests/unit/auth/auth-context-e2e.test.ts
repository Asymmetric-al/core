import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AuthContextPorts,
  RequestCookieJar,
} from "../../../packages/auth/context";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@asym/database/types";
import {
  E2E_AUTH_COOKIE_NAMES,
  createE2EAuthCookieValue,
} from "../../../packages/auth/e2e-auth";
import {
  DEMO_PROFILE_ID,
  DEMO_TENANT_ID,
} from "../../../packages/auth/constants";
import {
  authSessionOf,
  createAuthContextReader,
  requireAuth,
} from "../../../packages/auth/context";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const openSession = vi.fn<AuthContextPorts["openSession"]>();
const mockGetUser = vi.fn();

const mockCookieGet =
  vi.fn<(name: string) => { name: string; value: string } | undefined>();

const mockCookieGetAll = vi.fn<() => { name: string; value: string }[]>();
const mockCookieSet = vi.fn<RequestCookieJar["set"]>();
const mockSignOut = vi.fn();

const unexpectedRequest = vi.fn<typeof fetch>(async () => {
  throw new Error(
    "The assignment reader attempted an unexpected provider request",
  );
});

const { getAuthContext, getSignedInAssignments } = createAuthContextReader({
  connection: async () => undefined,
  cookies: async () => ({
    get: mockCookieGet,
    getAll: mockCookieGetAll,
    set: mockCookieSet,
  }),
  headers: async () => new Headers({ host: "localhost:3005" }),
  openSession,
  openBearerSession: () => {
    throw new Error("Unexpected bearer session");
  },
});

beforeEach(() => stubSupabasePublicEnv("https://example.supabase.co", "anon"));

describe("getAuthContext E2E cookie", () => {
  const originalBypass = process.env.E2E_AUTH_BYPASS;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSecret = process.env.E2E_AUTH_SECRET;
  const originalAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

  beforeEach(() => {
    vi.stubGlobal("fetch", unexpectedRequest);
    mockGetUser.mockReset();
    mockCookieGet.mockReset();
    mockCookieGetAll.mockReturnValue([]);
    openSession.mockImplementation((url, key, options) => {
      const client = createServerClient<Database>(url, key, options);
      vi.spyOn(client.auth, "signOut").mockImplementation(mockSignOut);

      return { ...authSessionOf(client), getUser: mockGetUser };
    });
    process.env.E2E_AUTH_BYPASS = originalBypass;
    vi.stubEnv("NODE_ENV", originalNodeEnv);
    process.env.E2E_AUTH_SECRET = "auth-context-test-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env.E2E_AUTH_BYPASS = originalBypass;
    vi.stubEnv("NODE_ENV", originalNodeEnv);
    process.env.E2E_AUTH_SECRET = originalSecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalAllowlist;

    if (unexpectedRequest.mock.calls.length > 0) {
      throw new Error("Auth attempted a request outside the user-read fixture");
    }
  });

  describe.each([false, true])(
    "assignment reader with signed test identity enabled: %s",
    (enabled) => {
      const missing = new AuthSessionMissingError();
      const invalid = new AuthApiError("refused", 403, "bad_jwt");

      const answers = [
        [
          "network failure",
          "returned",
          new AuthRetryableFetchError("fetch failed", 0),
          "unavailable",
        ],
        [
          "retryable 503",
          "returned",
          new AuthRetryableFetchError("down", 503),
          "unavailable",
        ],
        [
          "provider 500",
          "returned",
          new AuthApiError("down", 500, undefined),
          "unavailable",
        ],
        [
          "timeout",
          "returned",
          new AuthApiError("timed out", 408, "request_timeout"),
          "unavailable",
        ],
        [
          "rate limit",
          "returned",
          new AuthApiError("rate limited", 429, "over_request_rate_limit"),
          "unavailable",
        ],
        [
          "unreadable body",
          "returned",
          new AuthUnknownError("unreadable", null),
          "unavailable",
        ],
        [
          "network rejection",
          "thrown",
          new TypeError("fetch failed"),
          "unavailable",
        ],
        [
          "unrecognized JSON 400",
          "returned",
          new AuthApiError("bad request", 400, undefined),
          "unavailable",
        ],
        [
          "401",
          "returned",
          new AuthApiError("no token", 401, "no_authorization"),
          "signed_out",
        ],
        ["403", "returned", invalid, "signed_out"],
        [
          "404",
          "returned",
          new AuthApiError("gone", 404, "user_not_found"),
          "signed_out",
        ],
        [
          "invalid JWT",
          "returned",
          new AuthInvalidJwtError("invalid"),
          "signed_out",
        ],
        [
          "refresh token not found",
          "returned",
          new AuthApiError("gone", 400, "refresh_token_not_found"),
          "signed_out",
        ],
        [
          "refresh token already used",
          "returned",
          new AuthApiError("used", 400, "refresh_token_already_used"),
          "signed_out",
        ],
        [
          "expired session",
          "returned",
          new AuthApiError("expired", 400, "session_expired"),
          "signed_out",
        ],
        ["rejected JWT", "thrown", invalid, "signed_out"],
        ["rejected missing session", "thrown", missing, "signed_out"],
        ["missing session", "returned", missing, "absent"],
        ["no user and no error", "returned", null, "absent"],
      ] as const;

      beforeEach(async () => {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("E2E_AUTH_BYPASS", enabled ? "1" : "0");

        const value = await createE2EAuthCookieValue({
          userId: "e2e-donor-user",
          role: "donor",
          tenantId: DEMO_TENANT_ID,
        });

        mockCookieGet.mockImplementation((name: string) =>
          name === E2E_AUTH_COOKIE_NAMES.donor ? { name, value } : undefined,
        );
      });
      afterEach(() => vi.unstubAllEnvs());

      it.each(answers)(
        "classifies %s",
        async (_label, delivery, error, expected) => {
          if (delivery === "thrown") {
            mockGetUser.mockRejectedValueOnce(error);
          } else {
            mockGetUser.mockResolvedValueOnce({ data: { user: null }, error });
          }

          const answer = await getSignedInAssignments();

          const useIdentity = enabled && expected === "absent";

          const signedIn: unknown = expect.objectContaining({
            kind: "signed_in",
            userId: "e2e-donor-user",
          });

          const refusal = {
            kind: expected === "absent" ? "signed_out" : expected,
          };

          expect(answer).toEqual(useIdentity ? signedIn : refusal);
          expect(
            mockCookieGet.mock.calls.some(
              ([name]) => name === E2E_AUTH_COOKIE_NAMES.donor,
            ),
          ).toBe(useIdentity);
          expect(mockSignOut).not.toHaveBeenCalled();
        },
      );
    },
  );

  describe("assignment reads through the SSR cookie adapter", () => {
    const cookieName = "sb-example-auth-token";
    beforeEach(async () => {
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("E2E_AUTH_BYPASS", "0");

      const session = {
        access_token: "fixture-access",
        refresh_token: "fixture-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };

      mockCookieGetAll.mockReturnValue([
        {
          name: cookieName,
          value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
        },
      ]);

      openSession.mockImplementationOnce((url, key, options) =>
        authSessionOf(createServerClient<Database>(url, key, options)),
      );
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      [
        "preserves the session cookie on an outage",
        503,
        "unavailable",
        "unavailable",
      ],
      [
        "clears the session cookie on a confirmed missing session",
        403,
        "session_not_found",
        "signed_out",
      ],
    ] as const)("%s", async (_label, status, errorCode, kind) => {
      const fetchUser = vi.fn<typeof fetch>(async (input, init) => {
        if (
          input !== "https://example.supabase.co/auth/v1/user" ||
          init?.method !== "GET"
        ) {
          return await unexpectedRequest(input, init);
        }

        return Response.json(
          { error_code: errorCode, message: errorCode },
          { status },
        );
      });

      vi.stubGlobal("fetch", fetchUser);
      await expect(getSignedInAssignments()).resolves.toEqual({ kind });
      expect(fetchUser).toHaveBeenCalledWith(
        "https://example.supabase.co/auth/v1/user",
        expect.objectContaining({ method: "GET" }),
      );

      const expired: unknown = expect.objectContaining({ maxAge: 0 });

      const expectedWrites =
        kind === "unavailable" ? [] : [[cookieName, "", expired]];

      expect(mockCookieSet.mock.calls).toEqual(expectedWrites);
    });
  });

  it("stops before checking the test identity when the session provider is unreachable", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    vi.stubEnv("NODE_ENV", "development");
    mockGetUser.mockRejectedValue(new TypeError("fetch failed"));
    await expect(getAuthContext()).rejects.toMatchObject({
      name: "SessionUnavailableError",
    });
    expect(mockCookieGet).not.toHaveBeenCalledWith(E2E_AUTH_COOKIE_NAMES.donor);
  });

  it.each(["returned", "thrown"])(
    "keeps a %s token refusal signed out even with a valid test identity cookie",
    async (delivery) => {
      process.env.E2E_AUTH_BYPASS = "1";
      vi.stubEnv("NODE_ENV", "development");

      const refusal = Object.assign(new Error("refused"), {
        name: "AuthApiError",
        status: 403,
        code: "bad_jwt",
      });

      if (delivery === "thrown") {
        mockGetUser.mockRejectedValue(refusal);
      } else {
        mockGetUser.mockResolvedValue({ data: { user: null }, error: refusal });
      }

      const value = await createE2EAuthCookieValue({
        userId: "e2e-donor-user",
        role: "donor",
        tenantId: DEMO_TENANT_ID,
      });

      mockCookieGet.mockImplementation((name: string) =>
        name === E2E_AUTH_COOKIE_NAMES.donor ? { name, value } : undefined,
      );
      await expect(getAuthContext()).resolves.toMatchObject({
        isAuthenticated: false,
        userId: null,
      });
      expect(mockCookieGet).not.toHaveBeenCalledWith(
        E2E_AUTH_COOKIE_NAMES.donor,
      );
    },
  );

  it.each([
    ["no user", null],
    ["a missing session", new AuthSessionMissingError()],
  ] as const)(
    "returns the valid test cookie's donor and tenant when the provider reports %s",
    async (_label, error) => {
      process.env.E2E_AUTH_BYPASS = "1";
      vi.stubEnv("NODE_ENV", "development");
      mockGetUser.mockResolvedValue({ data: { user: null }, error });

      const cookieValue = await createE2EAuthCookieValue({
        userId: "e2e-donor-user",
        role: "donor",
        tenantId: DEMO_TENANT_ID,
      });

      mockCookieGet.mockImplementation((name: string) =>
        name === E2E_AUTH_COOKIE_NAMES.donor
          ? { name, value: cookieValue }
          : undefined,
      );

      const ctx = await getAuthContext();

      expect(ctx.isAuthenticated).toBe(true);
      expect(ctx.userId).toBe("e2e-donor-user");
      expect(ctx.role).toBe("donor");
      expect(ctx.tenantId).toBe(DEMO_TENANT_ID);
      expect(ctx.profileId).toBe(DEMO_PROFILE_ID);
      expect(() => requireAuth(ctx)).not.toThrow();
    },
  );
});
