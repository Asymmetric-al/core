import { AuthSessionMissingError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetUser = vi.fn();
const mockCookieGet = vi.fn();

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: mockCookieGet,
      getAll: () => [],
      set: vi.fn(),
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
import { getAuthContext, requireAuth } from "../../../packages/auth/context";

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
