/** #2402 c13: five real handlers use session RPCs without actor arguments;
 * real validation/service/error mapping retains 200/400/403/404/409/500.
 * Only auth, database clients and audit/network boundaries are mocked.
 * Amended by AL-2675 (WP2a): the context is a tenant administrator's flagged
 * staff membership; a super_admin profile role grants nothing.
 * D-18 (AL-2671 N6 PR 1, invariant 2): the session cookie fixture is the
 * active project's name only, with __Host- over HTTPS, as a browser sends it.
 */
import { createAuthRequests } from "../../auth/next-auth-request";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { getAdminClient } from "@asym/database/supabase/admin";
import type { AuthContext } from "@asym/auth/context";
import { readRow } from "../../../fixtures/pg-results";
import * as R from "../../../../packages/api/src/admin/crm/table-preferences/route";

const m = vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-crm-admin");

  const auth: AuthContext = {
    email: null,
    isAuthenticated: true,
    userId: "55555555-5555-4555-8555-555555555555",
    tenantId: "11111111-1111-4111-8111-111111111111",
    profileId: "22222222-2222-4222-8222-222222222222",
    // D-18: supply the session's selected assignment, now required before the same route assertions run.
    assignment: {
      assignmentId: "44444444-4444-4444-8444-444444444444",
      userId: "55555555-5555-4555-8555-555555555555",
      tenantId: "11111111-1111-4111-8111-111111111111",
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
    role: "admin",
    memberships: [
      {
        tenantId: "11111111-1111-4111-8111-111111111111",
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
  };

  return { auth };
});

const requests = createAuthRequests();

const { client: admin } = getAdminClient();

if (!admin) {
  throw new Error("Missing offline admin client");
}

const adminRpc = vi.spyOn(admin, "rpc");
const adminFrom = vi.spyOn(admin, "from");
const calls: { name: string; params: ReturnType<typeof readRow> }[] = [];
const unexpected: string[] = [];
let reply: Response;

const viewId = "33333333-3333-4333-8333-333333333333";

function response(data: unknown, error?: { code: string; message: string }) {
  reply = error ? Response.json(error, { status: 400 }) : Response.json(data);
}

async function offline(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { origin, pathname } = new URL(request.url);
  const name = pathname.slice("/rest/v1/rpc/".length);

  try {
    if (
      origin !== "http://127.0.0.1:54321" ||
      request.headers.get("authorization") !== "Bearer acceptance-token" ||
      request.headers.get("apikey") !== "test-anon-key"
    ) {
      throw new Error("Unexpected CRM origin or key");
    }

    const { assignment } = m.auth;

    if (!assignment) {
      throw new Error("Missing assignment");
    }

    if (request.method === "GET" && pathname === "/auth/v1/user") {
      return Response.json({ id: m.auth.userId });
    }

    if (
      request.method === "GET" &&
      pathname === "/rest/v1/profiles" &&
      new URL(request.url).searchParams.get("user_id") === `eq.${m.auth.userId}`
    ) {
      return Response.json({ id: m.auth.profileId });
    }

    if (
      request.method === "POST" &&
      name === "current_user_assignments" &&
      pathname === "/rest/v1/rpc/current_user_assignments"
    ) {
      return Response.json([
        {
          id: assignment.assignmentId,
          user_id: assignment.userId,
          tenant_id: assignment.tenantId,
          role: assignment.membershipRole,
          staff_role: assignment.staffRole,
          is_tenant_admin: assignment.isTenantAdmin,
          updated_at: assignment.revision,
        },
      ]);
    }

    if (
      request.headers.get("x-asym-tenant") !== m.auth.tenantId ||
      request.headers.get("x-asym-assignment") !==
        m.auth.assignment?.assignmentId
    ) {
      throw new Error("Expected a scoped session request");
    }

    if (
      request.method === "GET" &&
      [
        "/rest/v1/crm_table_user_preferences",
        "/rest/v1/crm_table_tenant_defaults",
      ].includes(pathname)
    ) {
      return Response.json([]);
    }

    if (
      request.method !== "POST" ||
      !pathname.startsWith("/rest/v1/rpc/") ||
      !names.includes(name)
    ) {
      throw new Error("Unexpected CRM preference call");
    }

    calls.push({ name, params: readRow(await request.json()) });

    return reply.clone();
  } catch (error) {
    unexpected.push(`${request.method} ${pathname}`);
    throw error;
  }
}

beforeEach(() => {
  vi.stubGlobal("fetch", offline);
  calls.length = 0;
  unexpected.length = 0;
  m.auth.profileId = "22222222-2222-4222-8222-222222222222";
  response({
    id: viewId,
    name: "View",
    is_default: false,
    deleted: true,
    schema_version: 1,
    pinned_action_id: null,
    settings: {},
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await requests.settle();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
  }
});

afterAll(() => {
  adminRpc.mockRestore();
  adminFrom.mockRestore();
  vi.unstubAllEnvs();
});

const routes = [
  R.PUT,
  R.PUT_TENANT_DEFAULT,
  R.POST_NAMED_VIEW,
  R.PUT_NAMED_VIEW,
  R.DELETE_NAMED_VIEW,
];

const names = [
  "save_crm_user_table_preference",
  "save_crm_tenant_table_default",
  "create_crm_table_named_view",
  "update_crm_table_named_view",
  "delete_crm_table_named_view",
];

const cookieSession = Buffer.from(
  JSON.stringify({
    access_token: "acceptance-token",
    refresh_token: "offline-refresh",
    expires_at: 4_102_444_800,
    user: { id: "55555555-5555-4555-8555-555555555555" },
  }),
).toString("base64url");

function run(i: number, body?: unknown, bearer = true) {
  const writeMethod = i === 2 ? "POST" : "PUT";

  const request = new NextRequest(
    "http://localhost/api/admin/crm/table-preferences",
    {
      method: i === 4 ? "DELETE" : writeMethod,
      headers: {
        "content-type": "application/json",
        "x-asym-role-class": "staff",
        ...(bearer
          ? { authorization: "Bearer acceptance-token" }
          : {
              cookie: `sb-127-auth-token=base64-${cookieSession}`,
              host: "localhost",
            }),
      },
      ...(i === 4
        ? undefined
        : {
            body: JSON.stringify(body === undefined ? { name: "View" } : body),
          }),
    },
  );

  if (!bearer) {
    return requests.inRequest(request, () => R.PUT(request));
  }

  if (i === 2 && m.auth.profileId === null) {
    return R.createNamedViewPost(async () => m.auth)(request);
  }

  const handler = routes[i];

  if (handler === undefined) {
    throw new TypeError("Missing handler");
  }

  return handler(request, { params: Promise.resolve({ viewId }) });
}

test.each(names)("13: session-only %s; no actor arguments", async (name) => {
  expect((await run(names.indexOf(name))).status).toBe(200);
  expect(adminRpc.mock.invocationCallOrder).toHaveLength(0);
  expect(adminFrom).not.toHaveBeenCalled();
  expect(calls).toHaveLength(1);
  const call = calls[0];

  if (call === undefined) {
    throw new TypeError("Missing call");
  }

  const { name: fn, params } = call;
  expect(fn).toBe(name);
  expect(params.p_tenant_id).toBe(m.auth.tenantId);
  expect(
    Object.keys(params).filter((k) =>
      /profile|actor|user_id|can_manage/.test(k),
    ),
  ).toEqual([]);
});

test("13: cookie-only request uses session RPC", async () => {
  expect((await run(0, {}, false)).status).toBe(200);
  expect(adminRpc.mock.invocationCallOrder).toHaveLength(0);
  expect(adminFrom).not.toHaveBeenCalled();
  expect(calls).toHaveLength(1);
});

test.each([400, 403, 404, 409, 500])("13: retains HTTP %i", async (status) => {
  if (status === 403) {
    m.auth.profileId = null;
  }

  if (status === 404) {
    response(null);
  }

  if (status >= 409) {
    response(null, {
      code: status === 409 ? "23505" : "XX000",
      message: "acceptance error",
    });
  }

  const r = await run(
    status === 404 ? 3 : 2,
    status === 400 ? { name: "View", tableId: "invalid" } : undefined,
  );

  expect(r.status).toBe(status);
  await expect(r.json()).resolves.toHaveProperty("error");
});
