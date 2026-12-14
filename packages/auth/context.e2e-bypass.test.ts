import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO_PROFILE_ID, DEMO_TENANT_ID } from "./constants";
import { createAuthContextReader } from "./context";
import type {
  AuthContextPorts,
  AuthSessionClient,
  RequestCookieJar,
} from "./context";
import { createE2EAuthCookieValue } from "./e2e-auth";

import type { SetAllCookies } from "@supabase/ssr";

const SHARED_E2E_COOKIE = "asym_e2e_auth";

const fakes = {
  cookies: vi.fn<AuthContextPorts["cookies"]>(),
  headers: vi.fn<AuthContextPorts["headers"]>(),
  createServerClient: vi.fn<AuthContextPorts["createServerClient"]>(),
};

const { getAuthContext } = createAuthContextReader({
  cookies: fakes.cookies,
  headers: fakes.headers,
  connection: async () => {
    await Promise.resolve();
  },
  createServerClient: fakes.createServerClient,
  createClient: () => {
    throw new Error("a bearer client was not expected");
  },
});

function unexpectedRead(): never {
  throw new Error("this fake client answers no data reads");
}

function signedOutClient(): AuthSessionClient {
  return {
    auth: {
      getUser: vi
        .fn<AuthSessionClient["auth"]["getUser"]>()
        .mockResolvedValue({ data: { user: null }, error: null }),
    },
    from: unexpectedRead,
    rpc: unexpectedRead,
  };
}

function cookieJar(read: RequestCookieJar["get"]): RequestCookieJar {
  return { get: read, getAll: () => [], set: vi.fn<RequestCookieJar["set"]>() };
}

function sharedCookie(value: string): RequestCookieJar["get"] {
  return (name) => (name === SHARED_E2E_COOKIE ? { value } : undefined);
}

describe("getAuthContext E2E bypass", () => {
  beforeEach(() => {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
    vi.stubEnv("E2E_AUTH_SECRET", "context-test-e2e-secret");
    vi.stubEnv("E2E_AUTH_ALLOWED_SUPABASE_REFS", "example");
    fakes.cookies.mockReset();
    fakes.headers.mockReset();
    fakes.createServerClient.mockReset();
    fakes.headers.mockResolvedValue({
      get: () => null,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("returns authenticated context from asym_e2e_auth cookie when Supabase returns no user (AL-2676: the cookie names its tenant)", async () => {
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: DEMO_TENANT_ID,
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(value)));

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
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-admin-forwarded",
      role: "admin",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });

    fakes.cookies.mockRejectedValue(new Error("ambient cookies unavailable"));
    fakes.headers.mockRejectedValue(
      new Error("ambient headers must not be read"),
    );

    const request = new Request("http://localhost:3030/eve/v1/session", {
      headers: {
        cookie: `unrelated=private; asym_e2e_auth_admin=${value}`,
      },
    });

    const ctx = await getAuthContext(request);

    expect(ctx).toMatchObject({
      isAuthenticated: true,
      userId: "e2e-admin-forwarded",
      role: "admin",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });
    expect(fakes.headers).not.toHaveBeenCalled();

    const cookieOptions = fakes.createServerClient.mock.calls[0]?.[2].cookies;
    expect(cookieOptions?.getAll()).toEqual([
      { name: "unrelated", value: "private" },
      { name: "asym_e2e_auth_admin", value },
    ]);
  });

  it("persists refreshed auth cookies for request-scoped API handlers (D-18, AL-2671 N6 PR 1: with the cookie module's attributes, Secure when the request names no loopback host)", async () => {
    const setCookie = vi.fn<RequestCookieJar["set"]>();

    const refreshed: Parameters<SetAllCookies>[0] = [
      {
        name: "sb-access-token",
        value: "refreshed-token",
        options: { path: "/" },
      },
    ];

    fakes.createServerClient.mockImplementation((_url, _key, options) => ({
      ...signedOutClient(),
      auth: {
        getUser: async () => {
          await options.cookies.setAll(refreshed);

          return { data: { user: null }, error: null };
        },
      },
    }));

    fakes.cookies.mockResolvedValue({
      get: () => undefined,
      getAll: () => [{ name: "sb-refresh-token", value: "refresh" }],
      set: setCookie,
    });

    const request = new Request("http://localhost:3030/api/admin/example", {
      headers: {
        cookie: "sb-refresh-token=refresh",
      },
    });

    await getAuthContext(request);

    expect(setCookie).toHaveBeenCalledWith(
      "sb-access-token",
      "refreshed-token",
      { path: "/", sameSite: "lax", httpOnly: true, secure: true },
    );
  });

  it("signs out a super_admin E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-super",
      role: "super_admin",
      tenantId: null,
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(value)));

    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("signs out a staff-capable E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-admin-user",
      role: "admin",
      tenantId: null,
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(value)));

    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("signs out a donor E2E bypass cookie that names no tenant (AL-2676: the bypass implies no demo organization)", async () => {
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor",
      role: "donor",
      tenantId: null,
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(value)));

    const ctx = await getAuthContext();

    expect(ctx).toMatchObject({
      isAuthenticated: false,
      tenantId: null,
      profileId: null,
      memberships: [],
    });
  });

  it("preserves explicit tenant IDs for donor E2E bypass", async () => {
    fakes.createServerClient.mockReturnValue(signedOutClient());

    const value = await createE2EAuthCookieValue({
      userId: "e2e-donor",
      role: "donor",
      tenantId: "00000000-0000-0000-0000-000000000099",
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(value)));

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
    fakes.createServerClient.mockReturnValue({
      auth: {
        getUser: vi
          .fn<AuthSessionClient["auth"]["getUser"]>()
          .mockResolvedValue({
            data: { user: { id: realUser } },
            error: null,
          }),
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: { id: "profile-real" },
              error: null,
            }),
          }),
        }),
      }),
      rpc: async () => ({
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
    fakes.headers.mockResolvedValue({
      get: (name: string) => (name === "x-asym-role-class" ? "staff" : null),
    });

    fakes.cookies.mockResolvedValue(cookieJar(sharedCookie(e2eValue)));

    const ctx = await getAuthContext();

    expect(ctx.userId).toBe(realUser);
    expect(ctx.profileId).toBe("profile-real");
    expect(ctx.tenantId).toBe("00000000-0000-0000-0000-000000000001");
    expect(ctx.role).toBe("staff");
  });

  it("throws when bypass is enabled against a non-allowlisted datasource", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://prodxxxx.supabase.co");
    fakes.createServerClient.mockReturnValue(signedOutClient());
    vi.spyOn(console, "error").mockReturnValue(undefined);

    fakes.cookies.mockResolvedValue(cookieJar(() => undefined));

    await expect(getAuthContext()).rejects.toThrow(/allowlisted/i);
  });
});
