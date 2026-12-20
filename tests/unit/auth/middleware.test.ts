import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../packages/auth/e2e-auth";

import type {
  AuthMembership,
  RoleSnapshot,
} from "../../../packages/auth/permissions";

/** One live membership of a class, as the proxies' resolver returns it (AL-2675). */
function membershipFor(role: "donor" | "staff" | "missionary"): AuthMembership {
  return {
    tenantId: "tenant_1",
    role,
    staffRole: role === "staff" ? "development" : null,
    isActive: true,
    isTenantAdmin: false,
  };
}

type MockCookieToSet = {
  name: string;
  value: string;
  options?: Partial<
    import("next/dist/compiled/@edge-runtime/cookies").ResponseCookie
  >;
};

// Stable object identity for hoisted mock factory (reassigning `let` can desync the mock).

interface SupabaseState {
  supabaseCookiesToSetRef: {
    cookies: MockCookieToSet[];
    laterCookies: MockCookieToSet[];
    headers: Record<string, string>;
  };
  supabaseSessionRef: { userId: string | null };
}

const { supabaseCookiesToSetRef, supabaseSessionRef } = vi.hoisted(
  (): SupabaseState => ({
    supabaseCookiesToSetRef: {
      cookies: [],
      laterCookies: [],
      headers: {},
    },
    supabaseSessionRef: { userId: null },
  }),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The middleware must forward refresh writes and response headers supplied through setAll during getUser, which an empty local session cannot trigger.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: MockCookieToSet[],
          headers: Record<string, string>,
        ) => void;
      };
    },
  ) => ({
    auth: {
      getUser: () => {
        if (supabaseCookiesToSetRef.cookies.length > 0) {
          options.cookies.setAll(
            supabaseCookiesToSetRef.cookies,
            supabaseCookiesToSetRef.headers,
          );
        }

        if (supabaseCookiesToSetRef.laterCookies.length > 0) {
          options.cookies.setAll(supabaseCookiesToSetRef.laterCookies, {});
        }

        return Promise.resolve({
          data: {
            user: supabaseSessionRef.userId
              ? { id: supabaseSessionRef.userId }
              : null,
          },
        });
      },
    },
  }),
}));

const { createAuthMiddleware } =
  await import("../../../packages/auth/middleware");

const originalE2EAuthBypass = process.env.E2E_AUTH_BYPASS;
const originalE2ESecret = process.env.E2E_AUTH_SECRET;
const originalE2EAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

function createRequest(
  pathname: string,
  cookieMap?: Record<string, string>,
  hostHeader?: string,
) {
  const headers = new Headers();

  if (hostHeader) {
    headers.set("host", hostHeader);
  }

  const request = new NextRequest(new URL(`https://example.org${pathname}`), {
    headers,
  });

  for (const [name, value] of Object.entries(cookieMap ?? {})) {
    request.cookies.set(name, value);
  }

  return request;
}

function mockNoConfig() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  supabaseCookiesToSetRef.cookies = [];
  supabaseCookiesToSetRef.headers = {};
  supabaseCookiesToSetRef.laterCookies = [];
  supabaseSessionRef.userId = null;
}

function mockConfigWithUser(userId: string | null = "user_123") {
  stubSupabasePublicEnv();
  supabaseSessionRef.userId = userId;
}

describe("createAuthMiddleware", () => {
  beforeEach(() => {
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
    process.env.E2E_AUTH_SECRET = "middleware-test-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockNoConfig();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
    process.env.E2E_AUTH_SECRET = originalE2ESecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalE2EAllowlist;
  });

  it("forwards refreshed request cookies to server rendering with the pathname header (D-18, AL-2671 N6 PR 1: every session write sends the cookie module's one cache policy)", async () => {
    mockConfigWithUser();
    supabaseCookiesToSetRef.cookies = [
      { name: "sb-session.0", value: "fresh" },
    ];
    supabaseCookiesToSetRef.headers = { "Cache-Control": "private, no-store" };

    const request = new NextRequest("https://example.org/donor-dashboard", {
      headers: { cookie: "sb-session.0=stale" },
    });

    const response = await createAuthMiddleware()(request);

    expect(response.headers.get("x-middleware-request-cookie")).toContain(
      "sb-session.0=fresh",
    );
    expect(response.headers.get("x-middleware-request-x-asym-pathname")).toBe(
      "/donor-dashboard",
    );
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.cookies.get("sb-session.0")?.value).toBe("fresh");
  });

  it("keeps earlier cookie chunks and the cache policy when the provider writes twice in one refresh (D-18, AL-2671 N6 PR 1: every session write sends the cookie module's one cache policy)", async () => {
    mockConfigWithUser();
    supabaseCookiesToSetRef.cookies = [
      { name: "sb-session.0", value: "first" },
    ];
    supabaseCookiesToSetRef.headers = {
      "Cache-Control": "private, no-store",
      Expires: "0",
      Pragma: "no-cache",
    };
    supabaseCookiesToSetRef.laterCookies = [
      { name: "sb-session.1", value: "second" },
    ];

    const request = new NextRequest("https://example.org/donor-dashboard");

    const response = await createAuthMiddleware()(request);

    const forwarded = response.headers.get("x-middleware-request-cookie");
    expect(forwarded).toContain("sb-session.0=first");
    expect(forwarded).toContain("sb-session.1=second");
    expect(response.cookies.get("sb-session.0")?.value).toBe("first");
    expect(response.cookies.get("sb-session.1")?.value).toBe("second");
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it.each(["/donor-dashboard", "/api/donor-portal/summary"])(
    "sets the surface's role class on %s, overwriting a client-sent value (AL-2675)",
    async (pathname) => {
      mockConfigWithUser();

      const resolveUserRole = vi.fn(async () => ({
        memberships: [membershipFor("donor")],
      }));

      const request = new NextRequest(`https://example.org${pathname}`, {
        headers: { "x-asym-role-class": "staff" },
      });

      const response = await createAuthMiddleware({
        protectedRoutePrefixes: ["/donor-dashboard"],
        roleClass: "donor",
        allowedRoles: ["donor"],
        resolveUserRole,
      })(request);

      expect(response.status).toBe(200);
      expect(
        response.headers.get("x-middleware-request-x-asym-role-class"),
      ).toBe("donor");

      const donorCall = [expect.objectContaining({ roleClass: "donor" })];
      expect(resolveUserRole.mock.calls).toEqual(
        pathname.startsWith("/api/") ? [] : [donorCall],
      );
    },
  );

  it("removes a client-sent role class when the proxy has none", async () => {
    mockConfigWithUser();

    const request = new NextRequest("https://example.org/anything", {
      headers: { "x-asym-role-class": "staff" },
    });

    const response = await createAuthMiddleware()(request);

    expect(
      response.headers.get("x-middleware-request-x-asym-role-class"),
    ).toBeNull();
    expect(response.headers.get("x-middleware-request-x-asym-pathname")).toBe(
      "/anything",
    );
  });

  it("redirects unauthenticated page requests to login with next param", async () => {
    mockConfigWithUser(null);

    const middleware = createAuthMiddleware({
      publicRoutes: ["/register", "/auth/callback"],
      protectedRoutePrefixes: ["/"],
      loginPath: "/login",
    });

    const response = await middleware(createRequest("/reports?tab=open"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/login?next=%2Freports%3Ftab%3Dopen",
    );
  });

  it("passes API routes through when allowApi is true", async () => {
    const middleware = createAuthMiddleware({
      publicRoutes: ["/", "/register", "/auth/callback"],
      loginPath: "/login",
    });

    const response = await middleware(createRequest("/api/secure/tenants"));

    expect(response.status).toBe(200);
  });

  it("allows requests to auth routes without redirecting", async () => {
    mockConfigWithUser();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/", "/register", "/auth/callback"],
      loginPath: "/login",
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(200);
  });

  it("redirects to login from protected route when no session", async () => {
    mockConfigWithUser(null);

    const middleware = createAuthMiddleware({
      publicRoutes: ["/register", "/auth/callback"],
      protectedRoutePrefixes: ["/"],
      loginPath: "/login",
    });

    const response = await middleware(createRequest("/web-studio"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain(
      "https://example.org/login",
    );
    expect(response.headers.get("location")).toContain("next=%2Fweb-studio");
  });

  it("accepts legacy E2E auth cookie when bypass is enabled and role is allowed", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    mockConfigWithUser(null);

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
      allowedRoles: ["donor", "super_admin"],
      resolveUserRole: async () => null,
    });

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const response = await middleware(
      createRequest("/donor-dashboard/settings", {
        asym_e2e_auth: cookieValue,
      }),
    );

    expect(response.status).toBe(200);
  });

  it("accepts surface E2E auth cookie when bypass is enabled and role is allowed", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    mockConfigWithUser(null);

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
      allowedRoles: ["donor", "super_admin"],
      resolveUserRole: async () => null,
    });

    const response = await middleware(
      createRequest(
        "/donor-dashboard/settings",
        {
          [E2E_AUTH_COOKIE_NAMES.donor]: cookieValue,
        },
        "localhost:3005",
      ),
    );

    expect(response.status).toBe(200);
  });

  it("redirects valid surface E2E auth cookie when bypass is unset in development", async () => {
    delete process.env.E2E_AUTH_BYPASS;
    vi.stubEnv("NODE_ENV", "development");
    mockConfigWithUser(null);

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
      allowedRoles: ["donor", "super_admin"],
      resolveUserRole: async () => null,
    });

    const response = await middleware(
      createRequest(
        "/donor-dashboard/settings",
        {
          [E2E_AUTH_COOKIE_NAMES.donor]: cookieValue,
        },
        "localhost:3005",
      ),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/login?next=%2Fdonor-dashboard%2Fsettings",
    );
  });

  it("redirects valid surface E2E auth cookie when bypass is false against a non-allowlisted datasource", async () => {
    process.env.E2E_AUTH_BYPASS = "false";
    vi.stubEnv("NODE_ENV", "development");
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockConfigWithUser(null);
    stubSupabasePublicEnv("https://prodxxxx.supabase.co");

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
      allowedRoles: ["donor", "super_admin"],
      resolveUserRole: async () => null,
    });

    const response = await middleware(
      createRequest(
        "/donor-dashboard/settings",
        {
          [E2E_AUTH_COOKIE_NAMES.donor]: cookieValue,
        },
        "localhost:3005",
      ),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/login?next=%2Fdonor-dashboard%2Fsettings",
    );
  });

  it("rejects E2E auth cookie when role is not allowed", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    mockConfigWithUser(null);

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
      allowedRoles: ["donor", "super_admin"],
      resolveUserRole: async () => null,
    });

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-admin-user",
      role: "admin",
      tenantId: null,
    });

    const response = await middleware(
      createRequest("/donor-dashboard/settings", {
        asym_e2e_auth: cookieValue,
      }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
  });

  it("allows auth route request when session present", async () => {
    mockConfigWithUser();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(200);
  });

  it("redirects a signed-in visitor away from an auth route when redirectAuthenticatedTo is set", async () => {
    mockConfigWithUser();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/donor-dashboard",
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/donor-dashboard",
    );
  });

  it("preserves refreshed auth cookies when redirecting a signed-in visitor off an auth route", async () => {
    mockConfigWithUser();
    supabaseCookiesToSetRef.cookies = [
      {
        name: "sb-access-token",
        value: "refreshed-access-token",
        options: { path: "/", httpOnly: true },
      },
    ];

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/donor-dashboard",
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/donor-dashboard",
    );
    expect(response.cookies.get("sb-access-token")?.value).toBe(
      "refreshed-access-token",
    );
  });

  it.each([
    ["/donor-dashboard", "user_123", 200],
    ["/login", "user_123", 307],
    ["/donor-dashboard", null, 307],
  ] as const)(
    "preserves refresh cookies and prevents caching for %s with user %s (D-18, AL-2671 N6 PR 1: every session write sends the cookie module's one cache policy)",
    async (pathname, userId, status) => {
      mockConfigWithUser(userId);
      supabaseCookiesToSetRef.cookies = [
        { name: "sb-session.0", value: userId ? "refreshed-token" : "" },
      ];
      supabaseCookiesToSetRef.headers = {
        "Cache-Control": "private, no-store",
        Expires: "0",
        Pragma: "no-cache",
      };

      const middleware = createAuthMiddleware({
        publicRoutes: ["/login"],
        protectedRoutePrefixes: ["/donor-dashboard"],
        redirectAuthenticatedTo: "/donor-dashboard",
      });

      const response = await middleware(createRequest(pathname));

      expect(response.status).toBe(status);
      expect(response.cookies.get("sb-session.0")?.value).toBe(
        userId ? "refreshed-token" : "",
      );
      expect(response.headers.get("Cache-Control")).toBe(
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
      expect(response.headers.get("Expires")).toBe("0");
      expect(response.headers.get("Pragma")).toBe("no-cache");
    },
  );

  it("honours a safe next param when redirecting a signed-in visitor off an auth route", async () => {
    mockConfigWithUser();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/donor-dashboard",
    });

    const response = await middleware(
      createRequest("/login?next=%2Fdonor-dashboard%2Fhistory"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/donor-dashboard/history",
    );
  });

  it("ignores an off-origin next param when redirecting a signed-in visitor", async () => {
    mockConfigWithUser();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/donor-dashboard",
    });

    const response = await middleware(
      createRequest("/login?next=https%3A%2F%2Fevil.example%2Fsteal"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/donor-dashboard",
    );
  });

  it("redirects a signed-in wrong-role visitor without entering an auth loop", async () => {
    mockConfigWithUser("user_donor");

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/no-access"],
      protectedRoutePrefixes: ["/"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/",
      unauthorizedRedirectTo: "/no-access",
      allowedRoles: ["staff", "admin", "super_admin"],
      resolveUserRole: async () => ({
        memberships: [membershipFor("donor")],
      }),
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/no-access",
    );
  });

  it("leaves auth routes alone for an E2E-bypass session with no Supabase user", async () => {
    // The bypass cookie populates `userId` but never a Supabase `user`; keying
    // the redirect off `userId` would bounce the e2e suite off /login.
    mockConfigWithUser(null);
    process.env.E2E_AUTH_BYPASS = "true";

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/auth/callback"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/donor-dashboard",
    });

    const response = await middleware(createRequest("/login"));

    expect(response.status).toBe(200);
  });

  it("uses only nextUrl.origin for redirect (no open redirect)", async () => {
    mockNoConfig();

    const middleware = createAuthMiddleware({
      publicRoutes: ["/register", "/auth/callback"],
      loginPath: "/login",
    });

    const request = createRequest("/reports");
    const response = await middleware(request);

    expect(response.status).toBe(307);
    const location = response.headers.get("location");
    expect(location).toMatch(/^https:\/\/example\.org\/login/);
    expect(location).not.toMatch(/^https:\/\/evil\.com/);
  });

  it("allows protected routes when E2E bypass cookie is present (no Supabase user)", async () => {
    process.env.E2E_AUTH_BYPASS = "true";
    vi.stubEnv("NODE_ENV", "development");
    mockConfigWithUser(null);

    const e2eValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login", "/register"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
    });

    const response = await middleware(
      createRequest("/donor-dashboard/settings", {
        asym_e2e_auth: e2eValue,
      }),
    );

    expect(response.status).toBe(200);
  });

  it("throws before serving when bypass is enabled against a non-allowlisted datasource", async () => {
    process.env.E2E_AUTH_BYPASS = "1";
    vi.stubEnv("NODE_ENV", "development");
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockConfigWithUser(null);
    // Point at a production-looking ref that is NOT in the allowlist.
    stubSupabasePublicEnv("https://prodxxxx.supabase.co");

    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    const middleware = createAuthMiddleware({
      publicRoutes: ["/login"],
      protectedRoutePrefixes: ["/donor-dashboard"],
      loginPath: "/login",
    });

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    await expect(
      middleware(
        createRequest(
          "/donor-dashboard/settings",
          {
            [E2E_AUTH_COOKIE_NAMES.donor]: cookieValue,
          },
          "localhost:3005",
        ),
      ),
    ).rejects.toThrow(/allowlisted/i);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("E2E bypass blocked"),
    );
  });
});

describe("preview role-gate diagnostics", () => {
  const middlewareFor = (snapshot: RoleSnapshot | null) =>
    createAuthMiddleware({
      protectedRoutePrefixes: ["/crm"],
      allowedRoles: ["staff"],
      redirectAuthenticatedTo: "/crm",
      unauthorizedRedirectTo: "/no-access",
      resolveUserRole: async () => snapshot,
    });

  beforeEach(() => {
    mockNoConfig();
    mockConfigWithUser("private-user");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E_AUTH_BYPASS", "false");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_TARGET_ENV", "preview");
    vi.spyOn(console, "warn").mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    mockNoConfig();
  });

  it.each(["/crm", "/login"])(
    "identifies role denial on %s while preserving redirect and refreshed cookies",
    async (pathname) => {
      supabaseCookiesToSetRef.cookies = [
        {
          name: "sb-access-token",
          value: "private-refresh-cookie",
          options: { path: "/", httpOnly: true, sameSite: "lax" },
        },
      ];

      const middleware = middlewareFor({
        memberships: [membershipFor("donor")],
      });

      const response = await middleware(
        createRequest(`${pathname}?private=secret-query`),
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://example.org/no-access",
      );
      expect(response.cookies.get("sb-access-token")).toMatchObject({
        value: "private-refresh-cookie",
        path: "/",
        httpOnly: true,
        sameSite: "lax",
      });
      expect(console.warn).toHaveBeenCalledExactlyOnceWith({
        event: "auth_access_diagnostic",
        stage: "role_gate",
        outcome: "role_denied",
        code: null,
      });
    },
  );

  it.each(["/crm", "/login"])(
    "keeps %s denied with refreshed cookies when the diagnostic sink throws",
    async (pathname) => {
      vi.mocked(console.warn).mockImplementation(() => {
        throw new Error("private sink error");
      });
      supabaseCookiesToSetRef.cookies = [
        {
          name: "sb-access-token",
          value: "private-refresh-cookie",
          options: { path: "/", httpOnly: true },
        },
      ];

      const middleware = middlewareFor({
        memberships: [membershipFor("donor")],
      });

      const response = await middleware(createRequest(pathname));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://example.org/no-access",
      );
      expect(response.cookies.get("sb-access-token")?.value).toBe(
        "private-refresh-cookie",
      );
      expect(console.warn).toHaveBeenCalledOnce();
    },
  );

  it.each(["/crm", "/login"])(
    "keeps %s denied but silent when production contradicts a preview target",
    async (pathname) => {
      vi.stubEnv("VERCEL_ENV", "production");

      const middleware = middlewareFor({
        memberships: [membershipFor("donor")],
      });

      const response = await middleware(createRequest(pathname));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://example.org/no-access",
      );
      expect(console.warn).not.toHaveBeenCalled();
    },
  );

  it.each(["/crm", "/login"])(
    "preserves allowed and unresolved behavior on %s without a role-denial event",
    async (pathname) => {
      const allowed = await middlewareFor({
        memberships: [membershipFor("staff")],
      })(createRequest(pathname));

      expect(allowed.status).toBe(pathname === "/login" ? 307 : 200);
      expect(allowed.headers.get("location")).toBe(
        pathname === "/login" ? "https://example.org/crm" : null,
      );
      const unresolved = await middlewareFor(null)(createRequest(pathname));
      expect(unresolved.status).toBe(307);
      expect(unresolved.headers.get("location")).toBe(
        "https://example.org/no-access",
      );
      expect(console.warn).not.toHaveBeenCalled();
    },
  );
});

describe("edge role enforcement", () => {
  beforeEach(() => {
    process.env.E2E_AUTH_BYPASS = "false";
    mockConfigWithUser("user_donor");
  });

  it("redirects a signed-in user whose role is not allowed for the app", async () => {
    const middleware = createAuthMiddleware({
      protectedRoutePrefixes: ["/crm"],
      allowedRoles: ["staff", "admin", "super_admin"],
      unauthorizedRedirectTo: "/no-access",
      resolveUserRole: async () => ({
        memberships: [membershipFor("donor")],
      }),
    });

    const response = await middleware(createRequest("/crm"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/no-access",
    );
  });

  it("lets a signed-in user with an allowed role through", async () => {
    const middleware = createAuthMiddleware({
      protectedRoutePrefixes: ["/crm"],
      allowedRoles: ["staff", "admin", "super_admin"],
      unauthorizedRedirectTo: "/no-access",
      resolveUserRole: async () => ({
        memberships: [membershipFor("staff")],
      }),
    });

    const response = await middleware(createRequest("/crm"));

    expect(response.status).toBe(200);
  });

  it("allows any active membership instead of only the primary role", async () => {
    const middleware = createAuthMiddleware({
      protectedRoutePrefixes: ["/donor-dashboard"],
      allowedRoles: ["donor"],
      unauthorizedRedirectTo: "/no-access",
      resolveUserRole: async () => ({
        memberships: [
          {
            tenantId: "tenant_1",
            role: "donor",
            staffRole: null,
            isActive: true,
            isTenantAdmin: false,
          },
          {
            tenantId: "tenant_1",
            role: "staff",
            staffRole: "hr",
            isActive: true,
            isTenantAdmin: false,
          },
        ],
      }),
    });

    const response = await middleware(createRequest("/donor-dashboard"));

    expect(response.status).toBe(200);
  });

  /**
   * The missionary app's shape: everything protected, and the app's own home
   * page is the dashboard. Listing "/" as public cancels the gate outright,
   * because the public check returns before authentication runs.
   */
  const missionaryLikeMiddleware = (
    resolveUserRole: () => Promise<RoleSnapshot>,
  ) =>
    createAuthMiddleware({
      publicRoutes: ["/login", "/register", "/no-access"],
      protectedRoutePrefixes: ["/"],
      loginPath: "/login",
      redirectAuthenticatedTo: "/",
      unauthorizedRedirectTo: "/no-access",
      allowedRoles: ["missionary", "admin", "staff", "super_admin"],
      resolveUserRole,
    });

  it("sends an anonymous visitor on a protected home page to login", async () => {
    mockConfigWithUser(null);

    const middleware = missionaryLikeMiddleware(async () => ({
      memberships: [membershipFor("missionary")],
    }));

    const response = await middleware(createRequest("/"));

    // A 200 here means the dashboard shell was generated and the redirect was
    // left to the layout, which arrives after the markup does.
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://example.org/login?next=%2F",
    );
  });

  it("sends a wrong-role visitor on a protected home page to a terminal page", async () => {
    const middleware = missionaryLikeMiddleware(async () => ({
      memberships: [membershipFor("donor")],
    }));

    const response = await middleware(createRequest("/"));

    expect(response.status).toBe(307);
    // Not "/": bouncing there re-enters this same failing check and loops.
    expect(response.headers.get("location")).toBe(
      "https://example.org/no-access",
    );
  });

  it("still serves a protected home page to an allowed role", async () => {
    const middleware = missionaryLikeMiddleware(async () => ({
      memberships: [membershipFor("missionary")],
    }));

    expect((await middleware(createRequest("/"))).status).toBe(200);
  });

  it("refuses to build a role-gated middleware without a role resolver", () => {
    // Without this guard the misconfiguration is silent and total: every
    // signed-in user resolves to a `null` role, fails closed, and is redirected
    // off every protected path. All three apps set `allowedRoles`, and admin and
    // missionary protect "/", so that is a full lockout. Fail at construction.
    expect(() =>
      createAuthMiddleware({
        protectedRoutePrefixes: ["/"],
        allowedRoles: ["staff"],
      }),
    ).toThrow(/resolveUserRole/);
  });
});
