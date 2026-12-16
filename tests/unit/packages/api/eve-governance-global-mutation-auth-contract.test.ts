import { readFileSync } from "node:fs";

import { NextRequest, NextResponse } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { withPlatformOperation } from "../../../../packages/api/src/shared/with-operation";
import type { OperationOptions } from "../../../../packages/api/src/shared/with-operation";

import type { AuthContext } from "@asym/auth/context";

import { callerFetch } from "./admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "operator-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const operatorRpcMock = vi.fn<
  () => Promise<{
    data: { operator_id: string | null } | null;
    error: { code: string; message: string } | null;
  }>
>();

const rejected: unknown[] = [];
const operatorCalls: string[] = [];

function signIn(auth: AuthContext) {
  const [membership] = auth.memberships;
  assert.isDefined(membership);
  assert.isNotNull(auth.userId);
  assert.isNotNull(auth.tenantId);
  assert.isNotNull(auth.profileId);

  const send = callerFetch(
    {
      userId: auth.userId,
      tenantId: auth.tenantId,
      profileId: auth.profileId,
      assignmentId: "00000000-0000-4000-8000-000000000204",
      revision: "1",
      email: auth.email,
      role: membership.role,
      isTenantAdmin: membership.isTenantAdmin === true,
      staffRole: membership.staffRole,
    },
    async (url, request) => {
      if (
        url.pathname !== "/rest/v1/rpc/platform_operator_session" ||
        request.method !== "POST"
      ) {
        throw new Error(`Unexpected operator check ${url.pathname}`);
      }

      operatorCalls.push(url.pathname);
      const { data, error } = await operatorRpcMock();

      return Response.json(error ?? data, { status: error ? 403 : 200 });
    },
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await send(input, init);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

const routeSource = readFileSync(
  new URL(
    "../../../../packages/api/src/eve/governance/route.ts",
    import.meta.url,
  ),
  "utf-8",
);

function readHandlerSource(
  method: "GET" | "POST" | "PATCH",
  nextMethod?: "POST" | "PATCH",
): string {
  const startMarker = `export const ${method} =`;
  const start = routeSource.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);

  if (!nextMethod) {
    return routeSource.slice(start);
  }

  const end = routeSource.indexOf(`export const ${nextMethod} =`, start);
  expect(end).toBeGreaterThan(start);

  return routeSource.slice(start, end);
}

/** The wrapper's gate option, read from the route source. */
function readGate(handlerSource: string): OperationOptions {
  const gate = /\n {2}(\{[^\n]*\}),\n\);\s*$/.exec(handlerSource)?.[1];
  assert.isDefined(gate);
  const admin = /\btenantAdministrator:\s*true\b/.test(gate);
  const operator = /\bplatformOperator:\s*true\b/.test(gate);
  expect(operator).toBe(true);

  return admin
    ? { tenantAdministrator: true, platformOperator: true }
    : { platformOperator: true };
}

const getGate = readGate(readHandlerSource("GET", "POST"));
const postGate = readGate(readHandlerSource("POST", "PATCH"));
const patchSource = readHandlerSource("PATCH");
const patchGate = readGate(patchSource);

const activeTenantStaff: AuthContext = {
  userId: "00000000-0000-4000-8000-000000000202",
  email: "staff@example.test",
  tenantId: "00000000-0000-4000-8000-000000000101",
  role: "staff",
  memberships: [
    {
      tenantId: "00000000-0000-4000-8000-000000000101",
      role: "staff",
      staffRole: "finance",
      isActive: true,
      isTenantAdmin: false,
    },
  ],
  profileId: "staff-profile",
  isAuthenticated: true,
};

/**
 * AL-2675: an administrator is a staff membership with the
 * tenant-administrator flag. A `super_admin` profile holds exactly that in its
 * own tenant after the backfill; platform reach waits for WP2c's operator list.
 */
const tenantAdmin: AuthContext = {
  userId: "00000000-0000-4000-8000-000000000203",
  email: "tenant-admin@example.test",
  tenantId: "00000000-0000-4000-8000-000000000101",
  role: "admin",
  memberships: [
    {
      tenantId: "00000000-0000-4000-8000-000000000101",
      role: "staff",
      staffRole: "development",
      isActive: true,
      isTenantAdmin: true,
    },
  ],
  profileId: "tenant-admin-profile",
  isAuthenticated: true,
};

/** A signed-in request: it carries the Supabase session cookie (review WC3). */
function createRequest(method: "GET" | "POST" | "PATCH"): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/eve/governance",
    {
      method,
      headers: {
        authorization: "Bearer fixture",
        "x-asym-role-class": "staff",
        cookie: "__Host-sb-127-auth-token=session",
      },
    },
  );
}

describe("Eve governance global mutation authorization contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rejected.length = 0;
    operatorCalls.length = 0;
    operatorRpcMock.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "platform: the caller is not a platform operator",
      },
    });
  });

  // Rewritten by AL-2675 (WP2c, part 1): the PATCH wrapper named the
  // `super_admin` role, which no membership holds. It names the shared
  // operator check now, and no role name.
  it("gates the PATCH wrapper on the shared operator check, not a role name (WP2c)", () => {
    expect(patchGate).toEqual({ platformOperator: true });
    expect(patchSource).not.toMatch(/roles:\s*\[/);
    expect(patchSource).toContain("await setEveKillSwitch({");
  });

  it("rejects active tenant staff before the global mutation can execute", async () => {
    signIn(activeTenantStaff);
    const setEveKillSwitch = vi.fn();

    const patch = withPlatformOperation(async () => {
      setEveKillSwitch();

      return NextResponse.json({ ok: true });
    }, patchGate);

    const response = await patch(createRequest("PATCH"));

    expect(response.status).toBe(403);
    expect(setEveKillSwitch).not.toHaveBeenCalled();
  });

  it("refuses the notification PATCH to a confirmed operator without tenant administration", async () => {
    signIn(activeTenantStaff);
    operatorRpcMock.mockResolvedValue({
      data: { operator_id: activeTenantStaff.userId },
      error: null,
    });

    const { PATCH } =
      await import("../../../../packages/api/src/eve/notifications/route");

    expect((await PATCH(createRequest("PATCH"))).status).toBe(403);
  });

  // AL-2675: the kill switch named only super_admin, which is no membership
  // role, so it failed closed for a tenant administrator too. Since WP2c it
  // is a platform operator's, confirmed in the database: a tenant
  // administrator the check refuses is still refused.
  it("refuses the global PATCH to a tenant administrator who is not a confirmed operator", async () => {
    signIn(tenantAdmin);
    const setEveKillSwitch = vi.fn();

    const patch = withPlatformOperation(async () => {
      setEveKillSwitch();

      return NextResponse.json({ ok: true });
    }, patchGate);

    const response = await patch(createRequest("PATCH"));

    expect(response.status).toBe(403);
    expect(setEveKillSwitch).not.toHaveBeenCalled();
    expect(operatorCalls).toEqual(["/rest/v1/rpc/platform_operator_session"]);
  });

  it("admits the global PATCH for a confirmed platform operator (WP2c)", async () => {
    signIn(tenantAdmin);
    operatorRpcMock.mockResolvedValue({
      data: { operator_id: tenantAdmin.userId },
      error: null,
    });
    const setEveKillSwitch = vi.fn();

    // The governance route runs on the platform wrapper (AL-2677).
    const patch = withPlatformOperation(async () => {
      setEveKillSwitch();

      return NextResponse.json({ ok: true });
    }, patchGate);

    const response = await patch(createRequest("PATCH"));

    expect(response.status).toBe(200);
    expect(setEveKillSwitch).toHaveBeenCalledOnce();
  });

  it("admits GET and POST for a confirmed platform operator only (ADR-0241)", async () => {
    expect(getGate).toEqual({
      tenantAdministrator: true,
      platformOperator: true,
    });
    expect(postGate).toEqual({
      tenantAdministrator: true,
      platformOperator: true,
    });

    const handler = vi.fn(async () => NextResponse.json({ ok: true }));
    const get = withPlatformOperation(handler, getGate);
    const post = withPlatformOperation(handler, postGate);

    signIn(activeTenantStaff);

    const staffResponses = await Promise.all([
      get(createRequest("GET")),
      post(createRequest("POST")),
    ]);

    expect(staffResponses.map((response) => response.status)).toEqual([
      403, 403,
    ]);
    expect(handler).not.toHaveBeenCalled();

    signIn(tenantAdmin);

    const adminResponses = await Promise.all([
      get(createRequest("GET")),
      post(createRequest("POST")),
    ]);

    expect(adminResponses.map((response) => response.status)).toEqual([
      403, 403,
    ]);
    expect(handler).not.toHaveBeenCalled();

    operatorRpcMock.mockResolvedValue({
      data: { operator_id: tenantAdmin.userId },
      error: null,
    });

    const operatorResponses = await Promise.all([
      get(createRequest("GET")),
      post(createRequest("POST")),
    ]);

    expect(operatorResponses.map((response) => response.status)).toEqual([
      200, 200,
    ]);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
