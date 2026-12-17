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
import { callerFetch } from "./admin/organization-funds-fixture";
import {
  resolveAdminEveSessionIdentity,
  resolveAdminEveSessionIdentityWithClient,
} from "../../../../packages/api/src/eve/session-ownership/identity";

const USER = "00000000-0000-4000-8000-000000000003";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000004";
const conflictingName = "00000000-0000-4000-8000-000000000005";
const transport = vi.fn<typeof fetch>();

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
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== "https://project.supabase.co" ||
      request.headers.get("authorization") !== `Bearer ${token}`
    ) {
      throw new Error("Unexpected Eve identity verification request");
    }

    if (url.pathname !== "/rest/v1/rpc/check_staff_session") {
      const read =
        url.pathname === "/auth/v1/user" ||
        url.pathname === "/rest/v1/profiles";

      if (request.method !== (read ? "GET" : "POST")) {
        throw new Error("Unexpected verification method");
      }

      return await callerFetch(
        {
          userId: USER,
          email: "admin@example.com",
          profileId: PROFILE_ID,
          tenantId: TENANT_ID,
          assignmentId: ASSIGNMENT,
          role: "staff",
          staffRole: "development",
          isTenantAdmin: true,
          revision: "1",
        },
        async () => {
          throw new Error("Unexpected session lookup");
        },
        token,
      )(request);
    }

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
            user_id: USER,
            session_id: "session",
            proof: null,
          },
    );
  });
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected Eve identity request", {
        cause: result.value,
      });
    }
  }
});

const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const PROFILE_ID = "00000000-0000-4000-8000-000000000002";

describe("Eve admin cookie authentication", () => {
  it('authenticates Request cookies without a Next request scope (D-18, N2 part 1: the unproxied assistant also passes nameTenant: "ignore"; AL-2671 N6 PR 1: over HTTPS the session cookie carries __Host-)', async () => {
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
          id: USER,
          role: "authenticated",
          user_metadata: {},
        },
      }),
    ).toString("base64url");

    const request = new Request("https://eve.test/eve/v1/session", {
      headers: {
        "x-asym-name-tenant": conflictingName,
        cookie: `__Host-sb-project-auth-token=base64-${cookieSession}; preference=compact`,
      },
      method: "POST",
    });

    const result = await resolveAdminEveSessionIdentity(request);

    const verifiedIdentity: unknown = expect.objectContaining({
      actorId: USER,
      actorMembershipRoles: ["staff"],
      activeAssignmentId: ASSIGNMENT,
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

    checks.length = 0;
    const withClient = await resolveAdminEveSessionIdentityWithClient(request);
    assert.isTrue(withClient.ok);
    const verifiedRequest = withClient.sessionRequest;
    assert.instanceOf(verifiedRequest, Request);
    expect(verifiedRequest.headers.get("authorization")).toBe(
      "Bearer cookie-access-token",
    );
    expect(verifiedRequest.headers.get("cookie")).toBe(
      request.headers.get("cookie"),
    );
    expect(verifiedRequest.headers.get("x-asym-name-tenant")).toBe(
      conflictingName,
    );
  });

  it('names the staff role class for a bearer request too (D-18, N2 part 1: and never reads the verified-name header, nameTenant: "ignore")', async () => {
    const result = await resolveAdminEveSessionIdentity(
      new Request("https://eve.test/eve/v1/session", {
        headers: {
          authorization: "Bearer direct-token",
          "x-asym-name-tenant": conflictingName,
        },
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

    const identity: unknown = expect.objectContaining({
      actorId: USER,
      actorMembershipRoles: ["staff"],
      activeAssignmentId: ASSIGNMENT,
      tenantId: TENANT_ID,
    });

    expect(result).toEqual({ ok: true, identity });
  });
});

test.each([" ", "  "])(
  "refuses an expired staff session on the direct Eve channel with separator %j",
  async (space) => {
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
