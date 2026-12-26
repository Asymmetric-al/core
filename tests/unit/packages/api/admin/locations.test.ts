import type { JsonObject } from "@asym/database/types";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { NextRequest } from "next/server";
import { afterEach, aroundEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import {
  DELETE,
  GET,
  POST,
} from "../../../../../packages/api/src/admin/locations";

const locationsAnswer = z.object({
  locations: z.array(z.looseObject({ id: z.string() })),
  linkedEntities: z.looseObject({
    missionaries: z.array(
      z.looseObject({ id: z.string(), full_name: z.string() }),
    ),
  }),
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  }),
  sessionFrom: vi.fn<(table: string) => void>(),
  directoryPage: vi.fn<(select: string[], args: JsonObject) => void>(),
  sessionRpc: vi.fn<
    (
      name: string,
      args: JsonObject,
    ) => Promise<{
      data: object | null;
      error: { code: string; message: string; hint?: string } | null;
    }>
  >(),
  eqCalls: new Array<[string, unknown]>(),
}));

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: mocks.getAdminClient },
    run,
  );
});

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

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
  {
    id: "worker-imported",
    tenant_id: TENANT_ID,
    location: null,
    mission_field: null,
    full_name: "Esther Imported",
    display_name: "Esther Imported",
    has_profile: false,
  },
  {
    id: "worker-restricted-no-login",
    tenant_id: TENANT_ID,
    location: null,
    mission_field: null,
    full_name: null,
    display_name: "Alias Juniper",
    has_profile: false,
  },
];

const staff = {
  ...administrator,
  userId: USER_ID,
  profileId: USER_ID,
  tenantId: TENANT_ID,
  email: "staff@locations.test",
  assignmentId: "33333333-3333-4333-8333-333333333333",
  staffRole: "development",
  isTenantAdmin: false,
  revision: "rev-1",
} satisfies typeof administrator;

function useCaller(actor: typeof administrator) {
  vi.stubGlobal(
    "fetch",
    checkedFetch(
      callerFetch(
        actor,
        async (url, request) => {
          const name = z.string().parse(url.pathname.split("/").at(-1));

          if (
            url.pathname.startsWith("/rest/v1/rpc/") &&
            request.method === "POST" &&
            [
              "admin_missionary_directory_rows",
              "upsert_admin_location",
              "delete_admin_location",
            ].includes(name)
          ) {
            const args = z
              .record(z.string(), z.json())
              .parse(await request.json());

            if (name === "admin_missionary_directory_rows") {
              mocks.directoryPage(url.searchParams.getAll("select"), args);
            }

            const { data, error } = await mocks.sessionRpc(name, args);

            return Response.json(error ?? data, { status: error ? 400 : 200 });
          }

          mocks.sessionFrom(name);

          for (const [key, value] of url.searchParams) {
            if (value.startsWith("eq.")) {
              mocks.eqCalls.push([key, value.slice(3)]);
            }
          }

          if (
            url.pathname !== "/rest/v1/locations" ||
            request.method !== "GET"
          ) {
            throw new Error(`Unexpected table ${name}`);
          }

          return Response.json(
            LOCATION_ROWS.slice(Number(url.searchParams.get("offset"))),
          );
        },
        "test-token",
      ),
    ),
  );
}

function jsonRequest(method: string, body: unknown) {
  return new NextRequest("https://example.test/api/admin/locations", {
    method,
    body: JSON.stringify(body),
    headers: {
      ...callerHeaders(staff, "test-token"),
      "content-type": "application/json",
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eqCalls.length = 0;
  mocks.sessionRpc.mockImplementation(async (name) => ({
    data:
      name === "admin_missionary_directory_rows"
        ? DIRECTORY_ROWS
        : { id: "new-location" },
    error: null,
  }));
  useCaller(staff);
});

afterEach(() => {
  vi.unstubAllGlobals();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

test("GET reads locations on the session inside the caller's tenant and names workers through the staff directory reader", async () => {
  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations", {
      headers: { ...callerHeaders(staff, "test-token") },
    }),
  );

  expect(response.status).toBe(200);

  const json = locationsAnswer.parse(await response.json());

  expect(json.locations.map((location) => location.id)).toEqual([
    "location-own",
  ]);
  expect(mocks.eqCalls).toEqual([
    ["tenant_id", TENANT_ID],
    ["tenant_id", TENANT_ID],
  ]);
  expect(mocks.sessionFrom.mock.calls.map(([table]) => table)).toEqual([
    "locations",
    "locations",
  ]);
  expect(mocks.sessionRpc).toHaveBeenCalledWith(
    "admin_missionary_directory_rows",
    { p_limit: null, p_offset: 0 },
  );
  expect(
    mocks.sessionRpc,
    "A reader that repeats the same rows ends the directory read",
  ).toHaveBeenCalledTimes(2);
  expect(json.linkedEntities.missionaries).toEqual([
    { id: "worker-restricted", full_name: "Alias Cedar" },
    { id: "worker-restricted-no-login", full_name: "Alias Juniper" },
    { id: "worker-imported", full_name: "Esther Imported" },
    { id: "worker-linked", full_name: "Grace Linked" },
    { id: "worker-no-login", full_name: "Unnamed missionary" },
  ]);
  expect(mocks.getAdminClient).not.toHaveBeenCalled();
});

function syntheticDirectory(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `worker-${String(count - index).padStart(5, "0")}`,
    tenant_id: TENANT_ID,
    location: null,
    mission_field: null,
    full_name: index === 0 ? null : `Worker ${count - index}`,
    display_name: index === 0 ? "Alias Newest" : null,
    has_profile: true,
  }));
}

function serveDirectory(
  rows: ReturnType<typeof syntheticDirectory>,
  dataApiMaxRows = 1000,
) {
  mocks.sessionRpc.mockImplementation(async (name, args) => {
    if (name !== "admin_missionary_directory_rows") {
      return { data: { id: "new-location" }, error: null };
    }

    const offset = Math.max(Number(args.p_offset ?? 0), 0);

    const limit =
      args.p_limit === null || args.p_limit === undefined
        ? 1000
        : Math.min(Math.max(Number(args.p_limit), 1), 200);

    return {
      data: rows.slice(offset, offset + Math.min(limit, dataApiMaxRows)),
      error: null,
    };
  });
}

async function readLinkedMissionaries() {
  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations", {
      headers: { ...callerHeaders(staff, "test-token") },
    }),
  );

  expect(response.status).toBe(200);

  return locationsAnswer.parse(await response.json()).linkedEntities
    .missionaries;
}

test("GET names every worker of a 10,001-worker directory, so the oldest can be linked", async () => {
  serveDirectory(syntheticDirectory(10_001));

  const missionaries = await readLinkedMissionaries();
  const ids = new Set(missionaries.map((missionary) => missionary.id));

  expect(missionaries).toHaveLength(10_001);
  expect(ids.size).toBe(10_001);
  expect(ids.has("worker-00001")).toBe(true);
  expect(missionaries).toContainEqual({
    id: "worker-10001",
    full_name: "Alias Newest",
  });
  expect(mocks.sessionRpc.mock.calls.length).toBeLessThanOrEqual(12);
});

test("GET requests only name fields and IDs on every capped directory page without skipping workers", async () => {
  serveDirectory(syntheticDirectory(1201), 500);

  const missionaries = await readLinkedMissionaries();

  expect(mocks.directoryPage.mock.calls).toEqual(
    [0, 500, 1000, 1201].map((offset) => [
      ["id,full_name,display_name"],
      { p_limit: null, p_offset: offset },
    ]),
  );
  expect(new Set(missionaries.map((missionary) => missionary.id)).size).toBe(
    1201,
  );
});

test("GET refuses a donor before reading anything", async () => {
  const donor = {
    ...staff,
    role: "donor",
    staffRole: null,
    email: "donor@locations.test",
  } satisfies typeof administrator;

  useCaller(donor);

  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations", {
      headers: { ...callerHeaders(donor, "test-token") },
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

test("says that the linked record was not found when the command refuses a link", async () => {
  mocks.sessionRpc.mockResolvedValue({
    data: null,
    error: {
      code: "22023",
      hint: "linked_record_not_found",
      message: "The linked record was not found.",
    },
  });

  const response = await POST(
    jsonRequest("POST", {
      title: "Base",
      type: "missionary",
      linked_id: "66666666-6666-4666-8666-666666666666",
      lat: 1,
      lng: 2,
      status: "draft",
    }),
  );

  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toMatchObject({
    error:
      "The linked record was not found. Choose another one and save again.",
  });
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
