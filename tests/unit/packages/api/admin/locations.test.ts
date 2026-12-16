import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";
import {
  DELETE,
  GET,
  POST,
} from "../../../../../packages/api/src/admin/locations";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  }),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  sessionFrom: vi.fn(),
  sessionRpc: vi.fn(),
  eqCalls: [] as [string, unknown][],
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.getAdminClient,
  createAdminClient: mocks.getAdminClient,
  publicAdminClientFailure: () => "Admin unavailable",
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

const LOCATION_ROWS = [
  { id: "location-own", tenant_id: TENANT_ID, title: "Ours" },
];

const DIRECTORY_ROWS = [
  {
    id: "worker-linked",
    tenant_id: TENANT_ID,
    location: "Accra",
    mission_field: "West Africa",
    full_name: "Grace Linked",
    display_name: "Grace",
    has_profile: true,
  },
  {
    id: "worker-restricted",
    tenant_id: TENANT_ID,
    location: null,
    mission_field: null,
    full_name: null,
    display_name: "Alias Cedar",
    has_profile: true,
  },
  {
    id: "worker-no-login",
    tenant_id: TENANT_ID,
    location: "Lima",
    mission_field: "Andes",
    full_name: null,
    display_name: null,
    has_profile: false,
  },
];

function locationsQuery(): unknown {
  return Object.assign(Promise.resolve({ data: LOCATION_ROWS, error: null }), {
    select: () => locationsQuery(),
    order: () => locationsQuery(),
    eq: (column: string, value: unknown) => {
      mocks.eqCalls.push([column, value]);

      return locationsQuery();
    },
  });
}

function makeAuth(role: "staff" | "donor") {
  return {
    isAuthenticated: true,
    userId: USER_ID,
    profileId: USER_ID,
    tenantId: TENANT_ID,
    email: `${role}@locations.test`,
    role,
    memberships: membershipsForRole(role, TENANT_ID),
    assignment: {
      assignmentId: "33333333-3333-4333-8333-333333333333",
      userId: USER_ID,
      tenantId: TENANT_ID,
      membershipRole: role === "donor" ? "donor" : "staff",
      staffRole: role === "donor" ? null : "development",
      isTenantAdmin: false,
      revision: "rev-1",
    },
  };
}

function jsonRequest(method: string, body: unknown) {
  return new NextRequest("https://example.test/api/admin/locations", {
    method,
    body: JSON.stringify(body),
    headers: {
      authorization: "Bearer test-token",
      "content-type": "application/json",
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eqCalls.length = 0;
  mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));
  mocks.sessionFrom.mockImplementation(locationsQuery);
  mocks.sessionRpc.mockImplementation((fn: string) =>
    Promise.resolve(
      fn === "admin_missionary_directory_rows"
        ? { data: DIRECTORY_ROWS, error: null }
        : { data: { id: "new-location" }, error: null },
    ),
  );
  mocks.createRequestSessionClient.mockResolvedValue({
    from: mocks.sessionFrom,
    rpc: mocks.sessionRpc,
  });
});

test("GET reads locations on the session inside the caller's tenant and names workers through the staff directory reader", async () => {
  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations", {
      headers: { authorization: "Bearer test-token" },
    }),
  );

  expect(response.status).toBe(200);

  const json = (await response.json()) as {
    locations: { id: string }[];
    linkedEntities: { missionaries: { id: string; full_name: string }[] };
  };

  expect(json.locations.map((location) => location.id)).toEqual([
    "location-own",
  ]);
  expect(mocks.eqCalls).toEqual([["tenant_id", TENANT_ID]]);
  expect(mocks.sessionFrom.mock.calls.map(([table]) => table)).toEqual([
    "locations",
  ]);
  expect(mocks.sessionRpc).toHaveBeenCalledWith(
    "admin_missionary_directory_rows",
    { p_limit: 200, p_offset: 0 },
  );
  expect(json.linkedEntities.missionaries).toEqual([
    { id: "worker-restricted", full_name: "Alias Cedar" },
    { id: "worker-linked", full_name: "Grace Linked" },
    { id: "worker-no-login", full_name: "Unnamed missionary" },
  ]);
  expect(mocks.getAdminClient).not.toHaveBeenCalled();
});

test("GET refuses a donor before reading anything", async () => {
  mocks.getAuthContext.mockResolvedValue(makeAuth("donor"));

  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations", {
      headers: { authorization: "Bearer test-token" },
    }),
  );

  expect(response.status).toBe(403);
  expect(mocks.sessionFrom).not.toHaveBeenCalled();
  expect(mocks.sessionRpc).not.toHaveBeenCalled();
});

test.each(["partner", "custom"])(
  "POST sends %s markers to the tenant-bound command, which clears the relationship",
  async (type) => {
    const response = await POST(
      jsonRequest("POST", {
        title: "Partner site",
        type,
        lat: 10,
        lng: 20,
        linked_id: "old-member",
        status: "draft",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "upsert_admin_location",
      expect.objectContaining({
        p_tenant_id: TENANT_ID,
        p_location_id: null,
        p_type: type,
      }),
    );
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  },
);

test("answers 404 when the command finds no location in the caller's tenant", async () => {
  mocks.sessionRpc.mockResolvedValue({
    data: null,
    error: { code: "P0002", message: "Location not found." },
  });

  const updated = await POST(
    jsonRequest("POST", {
      id: "66666666-6666-4666-8666-666666666666",
      title: "Base",
      type: "custom",
      lat: 1,
      lng: 2,
      status: "draft",
    }),
  );

  expect(updated.status).toBe(404);
  await expect(updated.json()).resolves.toMatchObject({
    error: "Location not found",
  });

  const deleted = await DELETE(
    jsonRequest("DELETE", { id: "66666666-6666-4666-8666-666666666666" }),
  );

  expect(deleted.status).toBe(404);
});

const seededLocationId = "95000000-0000-0000-0000-000000000001";

function editRequest(id: string) {
  return jsonRequest("POST", {
    id,
    title: "Updated location",
    type: "custom",
    lat: 10,
    lng: 20,
    status: "draft",
  });
}

test("edits a seeded marker in the signed-in staff member's tenant", async () => {
  const response = await POST(editRequest(seededLocationId));

  expect(response.status).toBe(200);
  expect(mocks.sessionRpc).toHaveBeenCalledExactlyOnceWith(
    "upsert_admin_location",
    expect.objectContaining({
      p_tenant_id: TENANT_ID,
      p_location_id: seededLocationId,
      p_title: "Updated location",
    }),
  );
  expect(mocks.getAdminClient).not.toHaveBeenCalled();
});

test("deletes a seeded marker in the signed-in staff member's tenant", async () => {
  const response = await DELETE(
    jsonRequest("DELETE", { id: seededLocationId }),
  );

  expect(response.status).toBe(200);
  expect(mocks.sessionRpc).toHaveBeenCalledExactlyOnceWith(
    "delete_admin_location",
    { p_tenant_id: TENANT_ID, p_location_id: seededLocationId },
  );
  expect(mocks.getAdminClient).not.toHaveBeenCalled();
});

test.each(["not-a-uuid", "95000000-0000-0000-0000-00000000000z", ""])(
  "rejects malformed marker ID %j before editing or deleting",
  async (id) => {
    const edited = await POST(editRequest(id));
    const deleted = await DELETE(jsonRequest("DELETE", { id }));

    expect(edited.status).toBe(400);
    expect(deleted.status).toBe(400);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  },
);
