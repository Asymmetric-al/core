import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetUser = vi.fn();
const mockCookieGet = vi.fn();
const mockCookieSet = vi.fn();
const mockSignOut = vi.fn();

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: mockCookieGet,
      getAll: () => [],
      set: mockCookieSet,
    }),
  headers: () =>
    Promise.resolve({
      get: (name: string) => (name === "host" ? "localhost:3005" : null),
    }),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon",
    keyType: "anon" as const,
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: mockGetUser,
      signOut: mockSignOut,
    },
  }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: null }),
}));

import {
  E2E_AUTH_COOKIE_NAMES,
  createE2EAuthCookieValue,
} from "../../../packages/auth/e2e-auth";
import {
  DEMO_PROFILE_ID,
  DEMO_TENANT_ID,
} from "../../../packages/auth/constants";
import {
  getAuthContext,
  getSignedInAssignments,
  requireAuth,
} from "../../../packages/auth/context";

describe("getAuthContext E2E cookie", () => {
  const originalBypass = process.env.E2E_AUTH_BYPASS;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSecret = process.env.E2E_AUTH_SECRET;
  const originalAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

  beforeEach(() => {
    mockGetUser.mockReset();
    mockCookieGet.mockReset();
    process.env.E2E_AUTH_BYPASS = originalBypass;
    process.env.NODE_ENV = originalNodeEnv;
    process.env.E2E_AUTH_SECRET = "auth-context-test-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
  });

  afterEach(() => {
    process.env.E2E_AUTH_BYPASS = originalBypass;
    process.env.NODE_ENV = originalNodeEnv;
    process.env.E2E_AUTH_SECRET = originalSecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalAllowlist;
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
          if (delivery === "thrown") mockGetUser.mockRejectedValueOnce(error);
          else
            mockGetUser.mockResolvedValueOnce({ data: { user: null }, error });
          const answer = await getSignedInAssignments();
          if (enabled && expected === "absent") {
            expect(answer).toMatchObject({
              kind: "signed_in",
              userId: "e2e-donor-user",
            });
          } else {
            expect(answer).toEqual({
              kind: expected === "absent" ? "signed_out" : expected,
            });
            expect(mockCookieGet).not.toHaveBeenCalledWith(
              E2E_AUTH_COOKIE_NAMES.donor,
            );
          }
          expect(mockCookieSet).not.toHaveBeenCalled();
          expect(mockSignOut).not.toHaveBeenCalled();
        },
      );
    },
  );

  it("stops before checking the test identity when the session provider is unreachable", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    process.env.NODE_ENV = "development";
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
      process.env.NODE_ENV = "development";
      const refusal = Object.assign(new Error("refused"), {
        name: "AuthApiError",
        status: 403,
        code: "bad_jwt",
      });
      if (delivery === "thrown") mockGetUser.mockRejectedValue(refusal);
      else
        mockGetUser.mockResolvedValue({ data: { user: null }, error: refusal });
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
      process.env.NODE_ENV = "development";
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
