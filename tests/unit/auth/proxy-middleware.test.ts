import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../packages/auth/e2e-auth";

const { mockedCreateServerClient, mockedGetUser, mockedGetSession } =
  vi.hoisted(() => ({
    mockedCreateServerClient: vi.fn(),
    mockedGetUser: vi.fn(),
    mockedGetSession: vi.fn(),
  }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The donor proxy checks when a client is built and getUser is skipped, as well as how assignment answers change checkout and claim redirects.
vi.mock("@supabase/ssr", () => ({
  createServerClient: mockedCreateServerClient,
}));

const originalE2EAuthBypass = process.env.E2E_AUTH_BYPASS;
const originalE2ESecret = process.env.E2E_AUTH_SECRET;
const originalE2EAllowlist = process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;

function proxyRequest(
  url: string,
  cookieMap?: Record<string, string>,
  hostHeader?: string,
) {
  const headers = new Headers();

  if (hostHeader) {
    headers.set("host", hostHeader);
  }

  const request = new NextRequest(url, { headers });

  for (const [name, value] of Object.entries(cookieMap ?? {})) {
    request.cookies.set(name, value);
  }

  return request;
}

async function invokeDonorProxy(
  url: string,
  cookieMap?: Record<string, string>,
  hostHeader?: string,
) {
  const { proxy } = await import("../../../apps/donor/proxy");

  return await proxy(proxyRequest(url, cookieMap, hostHeader));
}

describe("apps/donor/proxy (auth middleware)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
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
    vi.unstubAllEnvs();
    process.env.E2E_AUTH_BYPASS = originalE2EAuthBypass;
    process.env.E2E_AUTH_SECRET = originalE2ESecret;
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = originalE2EAllowlist;
    vi.restoreAllMocks();
  });

  it("sends a verified login with zero assignments to the claim page, while refusing operators and failed reads", async () => {
    stubSupabasePublicEnv("https://example.supabase.co");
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

  it("sends the donor of a suspended organization to the one monthly-gifts page, and nobody else (AL-2671 FR-02)", async () => {
    stubSupabasePublicEnv("https://example.supabase.co");
    mockedGetUser.mockResolvedValue({
      data: { user: { id: "00000000-0000-4000-8000-000000000123" } },
    });

    const suspendedDonor = {
      id: "00000000-0000-4000-8000-000000000201",
      user_id: "00000000-0000-4000-8000-000000000123",
      tenant_id: "00000000-0000-4000-8000-000000000301",
      role: "donor",
      staff_role: null,
      is_tenant_admin: false,
      updated_at: "2026-12-22T09:00:00.000000+00:00",
    };

    for (const [path, suspended, history, expected] of [
      ["/auth/monthly-gifts", [suspendedDonor], true, null],
      ["/login", [suspendedDonor], true, "/auth/monthly-gifts"],
      ["/donor-dashboard", [suspendedDonor], true, "/auth/monthly-gifts"],
      [
        "/donor-dashboard/pledges",
        [suspendedDonor],
        true,
        "/auth/monthly-gifts",
      ],
      [
        "/donor-dashboard/history",
        [suspendedDonor],
        true,
        "/auth/monthly-gifts",
      ],
      ["/", [suspendedDonor], true, "/auth/monthly-gifts"],
      ["/donor-dashboard", [], true, "/no-access"],
      [
        "/donor-dashboard",
        [
          suspendedDonor,
          {
            ...suspendedDonor,
            id: "00000000-0000-4000-8000-000000000202",
            tenant_id: "00000000-0000-4000-8000-000000000302",
          },
        ],
        true,
        "/no-access",
      ],
      ["/donor-dashboard", [], false, "/auth/claim"],
      ["/donor-dashboard", null, true, "/no-access"],
    ] as const) {
      const rpc = vi.fn(async (name: string) => {
        if (name === "current_user_assignments") {
          return { data: [], error: null };
        }

        if (name === "current_user_suspended_donor_assignments") {
          return suspended === null
            ? { data: null, error: { message: "offline" } }
            : { data: suspended, error: null };
        }

        return {
          data: name === "caller_is_platform_operator" ? false : history,
          error: null,
        };
      });

      mockedCreateServerClient.mockReturnValue({
        auth: { getUser: mockedGetUser, getSession: mockedGetSession },
        rpc,
      });

      const response = await invokeDonorProxy(
        `https://give.asymmetric.al${path}`,
      );

      expect(response.headers.get("location"), path).toBe(
        expected === null ? null : `https://give.asymmetric.al${expected}`,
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
    stubSupabasePublicEnv("https://example.supabase.co");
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
    expect(mockedCreateServerClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "anon-key",
      expect.any(Object),
    );
  });

  it("sends signed-out checkout visitors to sign in and back to the same gift", async () => {
    stubSupabasePublicEnv("https://example.supabase.co");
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
    stubSupabasePublicEnv("https://example.supabase.co");
    process.env.E2E_AUTH_BYPASS = "1";
    vi.stubEnv("NODE_ENV", "development");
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
    stubSupabasePublicEnv("https://prodxxxx.supabase.co");
    process.env.E2E_AUTH_BYPASS = "1";
    vi.stubEnv("NODE_ENV", "development");
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";
    mockedGetUser.mockResolvedValue({ data: { user: null } });

    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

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
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);

    const consoleError = vi.spyOn(console, "error").mockReturnValue(undefined);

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
