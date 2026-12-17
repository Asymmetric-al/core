import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PUT } from "../../../../../packages/api/src/admin/crm/table-preferences/route";
import type { Json } from "@asym/database/types";

/**
 * Behavioral handler tests for the CRM table-preferences PUT route (#271).
 *
 * The write RPC runs on the request's session client (#2402): the database
 * takes the acting profile from auth.uid() and checks the tenant against it.
 * The handler still scopes the tenant from the authenticated context, never
 * from the request body, sends no profile, and rejects unknown pinned
 * operation ids before persistence.
 */

const {
  AUTH_TENANT_ID,
  AUTH_PROFILE_ID,
  AUTH_ASSIGNMENT_ID,
  adminRpcCalls,
  bearerClientOptions,
  cookieClientScopes,
  rpcCalls,
  sessionClient,
} = vi.hoisted(() => {
  const recordedCalls: {
    name: string;
    params: Record<string, Json | undefined>;
  }[] = [];

  return {
    AUTH_TENANT_ID: "11111111-1111-4111-8111-111111111111",
    AUTH_PROFILE_ID: "22222222-2222-4222-8222-222222222222",
    AUTH_ASSIGNMENT_ID: "33333333-3333-4333-8333-333333333333",
    adminRpcCalls: [] as string[],
    bearerClientOptions: [] as unknown[],
    cookieClientScopes: [] as unknown[],
    rpcCalls: recordedCalls,
    sessionClient: {
      rpc: async (name: string, params: Record<string, Json | undefined>) => {
        recordedCalls.push({ name, params });

        if (name === "save_crm_user_table_preference") {
          return {
            data: {
              pinned_action_id: params.p_pinned_action_id,
              schema_version: params.p_schema_version,
              settings: null,
            },
            error: null,
          };
        }

        throw new Error(`Unexpected RPC: ${name}`);
      },
    },
  };
});

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "crm-fixture");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the request cookie store absent when the preferences handler runs outside Next.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "sb-127-auth-token", value: "session" }],
  }),
}));

// Cookie sessions use the shared server client; bearer sessions get an
// anon-key client that forwards the caller's token.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Distinguish bearer options from cookie scope at construction before the preferences RPC.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { global: { headers: Record<string, string> } },
  ) => {
    const headers = new Headers(options.global.headers);

    if (headers.has("authorization")) {
      bearerClientOptions.push(options);
    } else {
      cookieClientScopes.push({
        tenantId: headers.get("x-asym-tenant"),
        assignmentId: headers.get("x-asym-assignment"),
      });
    }

    return sessionClient;
  },
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/auth/context")>();

  const auth = {
    isAuthenticated: true,
    userId: "user-1",
    tenantId: AUTH_TENANT_ID,
    profileId: AUTH_PROFILE_ID,
    role: "admin",
    // AL-2675: an administrator is a flagged staff membership.
    memberships: [
      {
        tenantId: AUTH_TENANT_ID,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    // The row the resolver selected (WP2b, AL-2675).
    assignment: {
      assignmentId: AUTH_ASSIGNMENT_ID,
      userId: "user-1",
      tenantId: AUTH_TENANT_ID,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
  };

  return {
    ...actual,
    getAuthContext: async () => auth,
    requireAuth: () => {},
    requireRole: () => {},
    // AL-2675: the gates that replaced requireRole, stubbed alike.
    requireCapability: () => {},
    requireTenantAdministrator: () => {},
    requireRoleClass: () => {},
  };
});

function putRequest(
  body: Record<string, Json>,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest("http://localhost/api/admin/crm/table-preferences", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      cookie: "sb-127-auth-token=session",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("admin/crm/table-preferences PUT handler", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      adminRpcCalls.push(
        input instanceof Request ? input.url : input.toString(),
      );
      throw new Error("Unexpected service-role request");
    });
    adminRpcCalls.length = 0;
    bearerClientOptions.length = 0;
    cookieClientScopes.length = 0;
    rpcCalls.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    if (adminRpcCalls.length > 0) {
      throw new Error("Service role reached the preferences database");
    }
  });

  it("sends the resolved tenant and assignment to the database, never the caller's headers (WP2b, AL-2675)", async () => {
    const forged = {
      "x-asym-tenant": "99999999-9999-4999-8999-999999999999",
      "x-asym-assignment": "88888888-8888-4888-8888-888888888888",
    };

    const resolved = {
      "x-asym-tenant": AUTH_TENANT_ID,
      "x-asym-assignment": AUTH_ASSIGNMENT_ID,
    };

    const cookie = await PUT(
      putRequest(
        { tableId: "crm.giftHistory", pinnedActionId: "resend_receipt" },
        forged,
      ),
    );

    expect(cookie.status).toBe(200);
    expect(cookieClientScopes).toEqual([
      { tenantId: AUTH_TENANT_ID, assignmentId: AUTH_ASSIGNMENT_ID },
    ]);

    const bearer = await PUT(
      putRequest(
        { tableId: "crm.giftHistory", pinnedActionId: "resend_receipt" },
        { ...forged, authorization: "Bearer caller-access-token" },
      ),
    );

    expect(bearer.status).toBe(200);
    expect(bearerClientOptions).toHaveLength(1);
    expect(bearerClientOptions[0]).toMatchObject({
      global: { headers: resolved },
    });
  });

  it("scopes the tenant from the authenticated context, never the body, and sends no profile", async () => {
    const response = await PUT(
      putRequest({
        tableId: "crm.giftHistory",
        pinnedActionId: "resend_receipt",
        // Attacker-supplied scoping fields must be ignored: zod strips them
        // and the handler only ever uses the requireCrmAccess(auth) tenant.
        tenantId: "99999999-9999-4999-8999-999999999999",
        profileId: "88888888-8888-4888-8888-888888888888",
        tenant_id: "99999999-9999-4999-8999-999999999999",
        profile_id: "88888888-8888-4888-8888-888888888888",
      }),
    );

    expect(response.status).toBe(200);
    expect(adminRpcCalls).toEqual([]);
    expect(rpcCalls).toHaveLength(1);
    const call = rpcCalls[0];
    assert.isDefined(call);
    expect(call.name).toBe("save_crm_user_table_preference");
    expect(call.params.p_tenant_id).toBe(AUTH_TENANT_ID);
    expect(call.params.p_pinned_action_id).toBe("resend_receipt");
    expect(Object.values(call.params)).not.toContain(AUTH_PROFILE_ID);
    expect(
      Object.keys(call.params).filter((key) => /profile|actor/.test(key)),
    ).toEqual([]);

    await expect(response.json()).resolves.toHaveProperty(
      ["user", "actionId"],
      "resend_receipt",
    );
    expect(bearerClientOptions).toEqual([]);
  });

  it("forwards a bearer session to the RPC client", async () => {
    const response = await PUT(
      putRequest(
        { tableId: "crm.giftHistory", pinnedActionId: "resend_receipt" },
        { authorization: "Bearer caller-access-token" },
      ),
    );

    expect(response.status).toBe(200);
    expect(adminRpcCalls).toEqual([]);
    expect(rpcCalls.map((call) => call.name)).toEqual([
      "save_crm_user_table_preference",
    ]);
    expect(bearerClientOptions).toHaveLength(1);
    expect(bearerClientOptions[0]).toMatchObject({
      global: { headers: { Authorization: "Bearer caller-access-token" } },
    });
  });

  it("rejects unknown pinned operation ids with 400 before persistence", async () => {
    const response = await PUT(
      putRequest({
        tableId: "crm.giftHistory",
        pinnedActionId: "legacy_unknown_action",
      }),
    );

    expect(response.status).toBe(400);
    expect(adminRpcCalls).toEqual([]);
    expect(rpcCalls).toHaveLength(0);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Unknown operation id"),
    );
  });
});
