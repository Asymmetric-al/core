import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO_PROFILE_ID, DEMO_TENANT_ID } from "./constants";
import { createE2EAuthCookieValue, E2E_AUTH_COOKIE_NAME } from "./e2e-auth";

const originalBypass = process.env.E2E_AUTH_BYPASS;
const originalNodeEnv = process.env.NODE_ENV;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const originalSecret = process.env.E2E_AUTH_SECRET;
const originalAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

const mockedCreateServerClient = vi.hoisted(() => vi.fn());
const mockedGetSupabasePublicConfig = vi.hoisted(() => vi.fn());

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: vi.fn(() =>
    Promise.resolve({
      get: () => null,
    }),
  ),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockedCreateServerClient,
  parseCookieHeader: (header: string) =>
    header
      .split(";")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separator = entry.indexOf("=");

        return {
          name: decodeURIComponent(entry.slice(0, separator)),
          value: decodeURIComponent(entry.slice(separator + 1)),
        };
      }),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: mockedGetSupabasePublicConfig,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({ client: null, error: null })),
}));

describe("getAuthContext E2E bypass", () => {
  beforeEach(async () => {
    process.env.E2E_AUTH_BYPASS = "true";
    process.env.NODE_ENV = "development";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "example-anon-key";
    process.env.E2E_AUTH_SECRET = "context-test-e2e-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://example.supabase.co",
      key: "example-anon-key",
      keyType: "anon",
    });
    const { cookies, headers } = await import("next/headers");
    vi.mocked(cookies).mockReset();
    vi.mocked(headers).mockReset();
    vi.mocked(headers).mockResolvedValue({
      get: () => null,
    } as never);
  });

  afterEach(() => {
    process.env.E2E_AUTH_BYPASS = originalBypass;
    process.env.NODE_ENV = originalNodeEnv;
    process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalSupabaseAnon;
    process.env.E2E_AUTH_SECRET = originalSecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalAllowlist;
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("returns authenticated context from asym_e2e_auth cookie when Supabase returns no user (AL-2676: the cookie names its tenant)", async () => {
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: DEMO_TENANT_ID,
    });

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx.isAuthenticated).toBe(true);
    expect(ctx.userId).toBe("e2e-donor-user");
    expect(ctx.role).toBe("donor");
    expect("profileRole" in ctx).toBe(false);
    expect(ctx.memberships).toEqual([
      {
        tenantId: DEMO_TENANT_ID,
        role: "donor",
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ]);
    expect(ctx.tenantId).toBe(DEMO_TENANT_ID);
    expect(ctx.profileId).toBe(DEMO_PROFILE_ID);
  });

  it("authenticates a forwarded request from explicit cookies when ambient store is unavailable", async () => {
    mockedCreateServerClient.mockImplementation((_url, _key, options) => ({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
      __cookieOptions: options.cookies,
    }));

    const value = await createE2EAuthCookieValue({
      userId: "e2e-admin-forwarded",
      role: "admin",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });

    const { cookies, headers } = await import("next/headers");
    vi.mocked(cookies).mockRejectedValue(
      new Error("ambient cookies unavailable"),
    );
    vi.mocked(headers).mockRejectedValue(
      new Error("ambient headers must not be read"),
    );

    const request = new Request("http://localhost:3030/eve/v1/session", {
      headers: {
        cookie: `unrelated=private; asym_e2e_auth_admin=${value}`,
      },
    });

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext(request);

    expect(ctx).toMatchObject({
      isAuthenticated: true,
      userId: "e2e-admin-forwarded",
      role: "admin",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });
    expect(headers).not.toHaveBeenCalled();

    const cookieOptions = mockedCreateServerClient.mock.calls[0]?.[2].cookies;
    expect(cookieOptions.getAll()).toEqual([
      { name: "unrelated", value: "private" },
      { name: "asym_e2e_auth_admin", value },
    ]);
  });

  it("persists refreshed auth cookies for request-scoped API handlers (D-18, AL-2671 N6 PR 1: with the cookie module's attributes, Secure when the request names no loopback host)", async () => {
    const setCookie = vi.fn();
    mockedCreateServerClient.mockImplementation((_url, _key, options) => ({
      auth: {
        getUser: vi.fn().mockImplementation(async () => {
          options.cookies.setAll([
            {
              name: "sb-access-token",
              value: "refreshed-token",
              options: { path: "/" },
            },
          ]);

          return { data: { user: null } };
        }),
      },
    }));

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: () => undefined,
      getAll: () => [{ name: "sb-refresh-token", value: "refresh" }],
      set: setCookie,
    } as never);

    const request = new Request("http://localhost:3030/api/admin/example", {
      headers: {
        cookie: "sb-refresh-token=refresh",
      },
    });

    const { getAuthContext } = await import("./context");
    await getAuthContext(request);

    expect(setCookie).toHaveBeenCalledWith(
      "sb-access-token",
      "refreshed-token",
      { path: "/", sameSite: "lax", httpOnly: true, secure: true },
    );
  });

  it("signs out a super_admin E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });

    const value = await createE2EAuthCookieValue({
      userId: "e2e-super",
      role: "super_admin",
      tenantId: null,
    });

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("signs out a staff-capable E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });

    const value = await createE2EAuthCookieValue({
      userId: "e2e-admin-user",
      role: "admin",
      tenantId: null,
    });

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("signs out a donor E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor",
      role: "donor",
      tenantId: null,
    });

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("preserves explicit tenant IDs for donor E2E bypass", async () => {
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor",
      role: "donor",
      tenantId: "00000000-0000-0000-0000-000000000099",
    });

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx.isAuthenticated).toBe(true);
    expect(ctx.tenantId).toBe("00000000-0000-0000-0000-000000000099");
    expect(ctx.profileId).toBe(DEMO_PROFILE_ID);
  });

  it("prefers Supabase session over stale asym_e2e_auth when both are present", async () => {
    const e2eValue = await createE2EAuthCookieValue({
      userId: "e2e-stale-user",
      role: "super_admin",
      tenantId: "00000000-0000-0000-0000-000000000099",
    });

    const realUser = "00000000-0000-4000-8000-0000000000a1";
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: realUser } },
        }),
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: { id: "profile-real" },
              }),
          }),
        }),
      }),
      rpc: () =>
        Promise.resolve({
          data: [
            {
              id: "00000000-0000-4000-8000-000000000101",
              user_id: realUser,
              tenant_id: "00000000-0000-0000-0000-000000000001",
              role: "staff",
              staff_role: "development",
              is_tenant_admin: false,
              updated_at: "2026-11-17T09:00:00.000000+00:00",
            },
          ],
          error: null,
        }),
    });
    const { headers } = await import("next/headers");
    vi.mocked(headers).mockResolvedValue({
      get: (name: string) => (name === "x-asym-role-class" ? "staff" : null),
    } as never);

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) =>
        name === E2E_AUTH_COOKIE_NAME ? { value: e2eValue } : undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    const ctx = await getAuthContext();

    expect(ctx.userId).toBe(realUser);
    expect(ctx.profileId).toBe("profile-real");
    expect(ctx.tenantId).toBe("00000000-0000-0000-0000-000000000001");
    expect(ctx.role).toBe("staff");
  });

  it("throws when bypass is enabled against a non-allowlisted datasource", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://prodxxxx.supabase.co",
      key: "example-anon-key",
      keyType: "anon",
    });
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: () => undefined,
      getAll: () => [],
      set: vi.fn(),
    } as never);

    const { getAuthContext } = await import("./context");
    await expect(getAuthContext()).rejects.toThrow(/allowlisted/i);
  });
});
