import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../packages/auth/e2e-auth";

const {
  mockedCreateServerClient,
  mockedGetUser,
  mockedGetSession,
  mockedGetSupabasePublicConfig,
} = vi.hoisted(() => ({
  mockedCreateServerClient: vi.fn(),
  mockedGetUser: vi.fn(),
  mockedGetSession: vi.fn(),
  mockedGetSupabasePublicConfig: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockedCreateServerClient,
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: mockedGetSupabasePublicConfig,
}));

const originalE2EAuthBypass = process.env.E2E_AUTH_BYPASS;
const originalNodeEnv = process.env.NODE_ENV;
const originalE2ESecret = process.env.E2E_AUTH_SECRET;
const originalE2EAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

function createMockRequest(
  url: string,
  cookieMap?: Record<string, string>,
  hostHeader?: string,
) {
  const nextUrl = new URL(url);
  const headers = new Headers();

  if (hostHeader) {
    headers.set("host", hostHeader);
  }

  return {
    headers,
    url: nextUrl.href,
    method: "GET",
    nextUrl,
    cookies: {
      getAll: () => [],
      set: vi.fn(),
      get: vi.fn((name: string) =>
        cookieMap && name in cookieMap
          ? { name, value: cookieMap[name]! }
          : undefined,
      ),
    },
  };
}

async function invokeDonorProxy(
  url: string,
  cookieMap?: Record<string, string>,
  hostHeader?: string,
) {
  const { proxy } = await import("../../../apps/donor/proxy");

  return await proxy(createMockRequest(url, cookieMap, hostHeader) as never);
}

describe("apps/donor/proxy (auth middleware)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
    process.env.NODE_ENV = originalNodeEnv;
    process.env.E2E_AUTH_SECRET = "proxy-middleware-test-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockedCreateServerClient.mockReturnValue({
      auth: {
        getUser: mockedGetUser,
        getSession: mockedGetSession,
      },
    });
  });

  afterEach(() => {
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
    process.env.NODE_ENV = originalNodeEnv;
    process.env.E2E_AUTH_SECRET = originalE2ESecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalE2EAllowlist;
    vi.restoreAllMocks();
  });

  it("sends a verified login with zero assignments to the claim page, while refusing operators and failed reads", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://example.supabase.co",
      key: "anon-key",
      keyType: "anon",
    });
    mockedGetUser.mockResolvedValue({
      data: { user: { id: "00000000-0000-4000-8000-000000000123" } },
    });

    for (const [operator, history, expected] of [
      [false, false, "/auth/claim"],
      [false, true, "/no-access"],
      [false, null, "/no-access"],
      [true, false, "/no-access"],
      [null, false, "/no-access"],
    ] as const) {
      const rpc = vi.fn(async (name: string) => {
        if (name === "current_user_assignments") {
          return { data: [], error: null };
        }

        const data =
          name === "caller_is_platform_operator" ? operator : history;

        return { data, error: data === null ? { message: "offline" } : null };
      });

      mockedCreateServerClient.mockReturnValue({
        auth: { getUser: mockedGetUser, getSession: mockedGetSession },
        rpc,
      });

      const response = await invokeDonorProxy(
        "https://give.asymmetric.al/donor-dashboard",
      );

      expect(
        rpc.mock.calls.filter(([name]) => name === "caller_has_donor_history"),
      ).toHaveLength(operator === false ? 1 : 0);
      expect(response.headers.get("location")).toBe(
        `https://give.asymmetric.al${expected}`,
      );
    }
  });

  it("refuses the claim page on an organization website before reading a session", async () => {
    const response = await invokeDonorProxy(
      "https://hope-mission.example/auth/claim",
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mockedGetUser).not.toHaveBeenCalled();
  });

  it("redirects unauthenticated protected routes to login with next param", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://example.supabase.co",
      key: "anon-key",
      keyType: "anon",
    });
    mockedGetUser.mockResolvedValue({ data: { user: null } });

    const response = await invokeDonorProxy(
      "https://give.asymmetric.al/donor-dashboard?tab=history",
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://give.asymmetric.al/login?next=%2Fdonor-dashboard%3Ftab%3Dhistory",
    );
    expect(response.headers.get("location")).not.toContain(
      "auth_misconfigured",
    );
    expect(mockedGetSupabasePublicConfig).toHaveBeenCalled();
  });

  it("sends signed-out checkout visitors to sign in and back to the same gift", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://example.supabase.co",
      key: "anon-key",
      keyType: "anon",
    });
    mockedGetUser.mockResolvedValue({ data: { user: null } });

    const response = await invokeDonorProxy(
      "https://give.asymmetric.al/checkout?workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001",
    );

    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe("https://give.asymmetric.al");
    expect(location.pathname).toBe("/login");
    // The whole gift (worker, recipient) survives sign-in; no payment UI first.
    expect(location.searchParams.get("next")).toBe(
      "/checkout?workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001",
    );
  });

  it("allows authenticated checkout visitors through the donor proxy", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://example.supabase.co",
      key: "anon-key",
      keyType: "anon",
    });
    process.env.E2E_AUTH_BYPASS = "1";
    process.env.NODE_ENV = "development";
    mockedGetUser.mockResolvedValue({ data: { user: null } });

    const cookieValue = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: null,
    });

    const response = await invokeDonorProxy(
      "https://give.asymmetric.al/checkout?workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001",
      {
        [E2E_AUTH_COOKIE_NAMES.donor]: cookieValue,
      },
      "localhost:3005",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("throws before serving when bypass is enabled against a non-allowlisted datasource", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: "https://prodxxxx.supabase.co",
      key: "anon-key",
      keyType: "anon",
    });
    process.env.E2E_AUTH_BYPASS = "1";
    process.env.NODE_ENV = "development";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockedGetUser.mockResolvedValue({ data: { user: null } });

    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await expect(
      invokeDonorProxy(
        "https://give.asymmetric.al/donor-dashboard?tab=history",
        undefined,
        "localhost:3005",
      ),
    ).rejects.toThrow(/allowlisted/i);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("E2E bypass blocked"),
    );
  });

  it("fails closed on protected routes when public Supabase config is missing", async () => {
    mockedGetSupabasePublicConfig.mockReturnValue({
      url: null,
      key: null,
      keyType: null,
    });

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const response = await invokeDonorProxy(
      "https://give.asymmetric.al/donor-dashboard?tab=history",
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://give.asymmetric.al/login?next=%2Fdonor-dashboard%3Ftab%3Dhistory&error=auth_misconfigured",
    );
    expect(mockedCreateServerClient).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'Failing closed for protected path "/donor-dashboard"',
      ),
    );
  });
});
