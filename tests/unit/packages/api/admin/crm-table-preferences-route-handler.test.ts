import { serviceClient, scopedClient } from "./staff-clients";
import { offlineRequests } from "./staff-requests";
import { createAuthRequests } from "../../../auth/next-auth-request";
import { z } from "zod";
import { NextRequest } from "next/server";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import { createTablePreferencePut } from "../../../../../packages/api/src/admin/crm/table-preferences/route";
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

const AUTH_TENANT_ID = "11111111-1111-4111-8111-111111111111";
const AUTH_PROFILE_ID = "22222222-2222-4222-8222-222222222222";
const AUTH_ASSIGNMENT_ID = "33333333-3333-4333-8333-333333333333";
const rpcCalls: { name: string; params: Record<string, Json> }[] = [];
const requests = createAuthRequests();

const put = createTablePreferencePut(async () => ({
  isAuthenticated: true,
  userId: "user-1",
  tenantId: AUTH_TENANT_ID,
  profileId: AUTH_PROFILE_ID,
  email: null,
  role: "admin",
  memberships: [
    {
      tenantId: AUTH_TENANT_ID,
      role: "staff",
      staffRole: "development",
      isActive: true,
      isTenantAdmin: true,
    },
  ],
  assignment: {
    assignmentId: AUTH_ASSIGNMENT_ID,
    userId: "user-1",
    tenantId: AUTH_TENANT_ID,
    revision: "1",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: true,
  },
}));

function PUT(request: NextRequest) {
  return requests.inRequest(request, () => put(request));
}

const sessionCookie = Buffer.from(
  JSON.stringify({
    access_token: "cookie-access-token",
    refresh_token: "cookie-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

offlineRequests(async (url, request) => {
  if (
    request.method !== "POST" ||
    url.pathname !== "/rest/v1/rpc/save_crm_user_table_preference" ||
    url.search ||
    request.headers.get("x-asym-tenant") !== AUTH_TENANT_ID ||
    request.headers.get("x-asym-assignment") !== AUTH_ASSIGNMENT_ID ||
    !["Bearer caller-access-token", "Bearer cookie-access-token"].includes(
      request.headers.get("authorization") ?? "",
    )
  ) {
    throw new Error("Unexpected preferences request");
  }

  const params = z.record(z.string(), z.json()).parse(await request.json());
  rpcCalls.push({ name: url.pathname.slice("/rest/v1/rpc/".length), params });

  return Response.json({
    pinned_action_id: params.p_pinned_action_id,
    schema_version: params.p_schema_version,
    settings: null,
  });
});

function bearerClientOptions() {
  return scopedClient.mock.calls.flatMap(([headers, options]) =>
    headers.has("authorization") ? [options] : [],
  );
}

function cookieClientScopes() {
  return scopedClient.mock.calls.flatMap(([headers]) =>
    headers.has("authorization")
      ? []
      : [
          {
            tenantId: headers.get("x-asym-tenant"),
            assignmentId: headers.get("x-asym-assignment"),
          },
        ],
  );
}

function putRequest(
  body: Record<string, Json>,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest("http://localhost/api/admin/crm/table-preferences", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      cookie: `sb-127-auth-token=base64-${sessionCookie}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("admin/crm/table-preferences PUT handler", () => {
  beforeEach(() => {
    rpcCalls.length = 0;
  });
  afterEach(async () => {
    await requests.settle();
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
    expect(cookieClientScopes()).toEqual([
      { tenantId: AUTH_TENANT_ID, assignmentId: AUTH_ASSIGNMENT_ID },
    ]);

    const bearer = await PUT(
      putRequest(
        { tableId: "crm.giftHistory", pinnedActionId: "resend_receipt" },
        { ...forged, authorization: "Bearer caller-access-token" },
      ),
    );

    expect(bearer.status).toBe(200);
    expect(bearerClientOptions()).toHaveLength(1);
    expect(bearerClientOptions()[0]).toMatchObject({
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
    expect(serviceClient).not.toHaveBeenCalled();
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
    expect(bearerClientOptions()).toEqual([]);
  });

  it("forwards a bearer session to the RPC client", async () => {
    const response = await PUT(
      putRequest(
        { tableId: "crm.giftHistory", pinnedActionId: "resend_receipt" },
        { authorization: "Bearer caller-access-token" },
      ),
    );

    expect(response.status).toBe(200);
    expect(serviceClient).not.toHaveBeenCalled();
    expect(rpcCalls.map((call) => call.name)).toEqual([
      "save_crm_user_table_preference",
    ]);
    expect(bearerClientOptions()).toHaveLength(1);
    expect(bearerClientOptions()[0]).toMatchObject({
      global: { headers: { Authorization: "Bearer caller-access-token" } },
    });
  });

  it.each(["all", "completed", "pending", "failed", "refunded", "reversed"])(
    "saves %s as the payment filter",
    async (paymentStatus) => {
      const response = await PUT(
        putRequest({
          tableId: "crm.giftHistory",
          filtersSort: { paymentStatus },
        }),
      );

      expect(response.status).toBe(200);
      expect(rpcCalls.map((call) => call.params.p_settings_patch)).toEqual([
        { filtersSort: { paymentStatus } },
      ]);
    },
  );

  it("rejects a payment filter it does not know before persistence", async () => {
    const response = await PUT(
      putRequest({
        tableId: "crm.giftHistory",
        filtersSort: { paymentStatus: "posted" },
      }),
    );

    expect(response.status).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });

  it("rejects unknown pinned operation ids with 400 before persistence", async () => {
    const response = await PUT(
      putRequest({
        tableId: "crm.giftHistory",
        pinnedActionId: "legacy_unknown_action",
      }),
    );

    expect(response.status).toBe(400);
    expect(serviceClient).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(0);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Unknown operation id"),
    );
  });
});
