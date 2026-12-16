import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { resolveAdminEveSessionIdentity } from "../../../../packages/api/src/eve/session-ownership/identity";
import type { AuthContext } from "@asym/auth/context";

const { getAuthContextMock } = vi.hoisted(() => ({
  getAuthContextMock:
    vi.fn<
      (
        request: Request,
        options: Parameters<
          typeof import("@asym/auth/context").getAuthContext
        >[1],
      ) => Promise<AuthContext>
    >(),
}));

let expired = false;
let token = "direct-token";

const checks: {
  method: string;
  url: string;
  authorization: string | null;
  body: string;
}[] = [];

beforeEach(() => {
  expired = false;
  token = "direct-token";
  checks.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      const call = {
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization"),
        body: await request.text(),
      };

      checks.push(call);

      if (
        request.url !==
          "https://project.supabase.co/rest/v1/rpc/check_staff_session" ||
        request.method !== "POST" ||
        checks.length !== 1
      ) {
        throw new Error("Unexpected staff session request");
      }

      return Response.json(
        expired
          ? { state: "expired" }
          : {
              state: "active",
              user_id: "verified-user",
              session_id: "session",
              proof: null,
            },
      );
    },
  );
});

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const PROFILE_ID = "00000000-0000-4000-8000-000000000002";

const verifiedAdmin = {
  userId: "verified-user",
  email: "admin@example.com",
  tenantId: TENANT_ID,
  role: "admin",
  // AL-2675: an administrator is a staff membership with the flag.
  memberships: [
    {
      isActive: true,
      isTenantAdmin: true,
      role: "staff",
      staffRole: "development",
      tenantId: TENANT_ID,
    },
  ],
  profileId: PROFILE_ID,
  isAuthenticated: true,
} satisfies AuthContext;

describe("Eve admin cookie authentication", () => {
  beforeEach(() => {
    getAuthContextMock.mockReset();
  });

  it('authenticates Request cookies without a Next request scope (D-18, N2 part 1: the unproxied assistant also passes nameTenant: "ignore"; AL-2671 N6 PR 1: over HTTPS the session cookie carries __Host-)', async () => {
    getAuthContextMock.mockImplementation(async (request: Request) => {
      if (
        request.headers.get("authorization") !== "Bearer cookie-access-token"
      ) {
        throw new Error("cookies was called outside a request scope");
      }

      return verifiedAdmin;
    });

    token = "cookie-access-token";

    const cookieSession = Buffer.from(
      JSON.stringify({
        access_token: "cookie-access-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600,
        refresh_token: "cookie-refresh-token",
        token_type: "bearer",
        user: {
          app_metadata: {},
          aud: "authenticated",
          created_at: "2026-01-01T00:00:00.000Z",
          email: "admin@example.com",
          id: "verified-user",
          role: "authenticated",
          user_metadata: {},
        },
      }),
    ).toString("base64url");

    const request = new Request("https://eve.test/eve/v1/session", {
      headers: {
        cookie: `__Host-sb-project-auth-token=base64-${cookieSession}; preference=compact`,
      },
      method: "POST",
    });

    const result = await resolveAdminEveSessionIdentity(request);

    const verifiedIdentity: unknown = expect.objectContaining({
      actorId: "verified-user",
      actorProfileId: PROFILE_ID,
      tenantId: TENANT_ID,
    });

    expect(checks).toEqual([
      {
        method: "POST",
        url: "https://project.supabase.co/rest/v1/rpc/check_staff_session",
        authorization: `Bearer ${token}`,
        body: JSON.stringify({ p_tenant_id: null, p_touch: false }),
      },
    ]);
    expect(result).toEqual({
      ok: true,
      identity: verifiedIdentity,
    });

    const verifiedRequest = getAuthContextMock.mock.calls[0]?.[0];
    assert.instanceOf(verifiedRequest, Request);
    expect(verifiedRequest.headers.get("authorization")).toBe(
      "Bearer cookie-access-token",
    );
    expect(verifiedRequest.headers.get("cookie")).toBe(
      request.headers.get("cookie"),
    );
    // AL-2675: the Eve runtime has no proxy in front of it, so it names the
    // surface's role class itself: Eve admin sessions act on a staff row.
    expect(getAuthContextMock.mock.calls[0]?.[1]).toEqual({
      roleClass: "staff",
      nameTenant: "ignore",
    });
  });

  it('names the staff role class for a bearer request too (D-18, N2 part 1: and never reads the verified-name header, nameTenant: "ignore")', async () => {
    getAuthContextMock.mockResolvedValue(verifiedAdmin);
    await resolveAdminEveSessionIdentity(
      new Request("https://eve.test/eve/v1/session", {
        headers: { authorization: "Bearer direct-token" },
        method: "POST",
      }),
    );
    expect(checks).toEqual([
      {
        method: "POST",
        url: "https://project.supabase.co/rest/v1/rpc/check_staff_session",
        authorization: `Bearer ${token}`,
        body: JSON.stringify({ p_tenant_id: null, p_touch: false }),
      },
    ]);
    expect(getAuthContextMock).toHaveBeenCalledWith(expect.any(Request), {
      roleClass: "staff",
      nameTenant: "ignore",
    });
  });
});

test.each([" ", "  "])(
  "refuses an expired staff session on the direct Eve channel with separator %j",
  async (space) => {
    getAuthContextMock.mockResolvedValue(verifiedAdmin);
    expired = true;

    const req = new Request("https://eve.test/eve/v1/session", {
      headers: { authorization: `Bearer${space}direct-token` },
    });

    await expect(resolveAdminEveSessionIdentity(req)).resolves.toEqual({
      ok: false,
      reason: "unauthenticated",
    });
    expect(checks).toEqual([
      {
        method: "POST",
        url: "https://project.supabase.co/rest/v1/rpc/check_staff_session",
        authorization: `Bearer ${token}`,
        body: JSON.stringify({ p_tenant_id: null, p_touch: false }),
      },
    ]);
  },
);
