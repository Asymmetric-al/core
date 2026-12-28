import { serviceClient as getAdminClientMock } from "./staff-clients";
import { offlineRequests } from "./staff-requests";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  createFundDirectoryGet,
  GET as fundDirectory,
} from "../../../../../packages/api/src/admin/fund-directory";
import {
  administrator,
  callerFetch,
  callerHeaders,
  FEE_COVER,
  FUNDS,
  OTHER_ORG_FUND,
  OTHER_TENANT,
  PROJECT_FUND,
  strictReadFetch,
  TENANT,
} from "./organization-funds-fixture";

let readFunds: (url: URL, request: Request) => Promise<Response>;

offlineRequests(async (url, request) => await readFunds(url, request));

async function callDirectory(
  url: string,
  auth: { role: "admin" | "super_admin"; tenantId: string },
) {
  const GET = createFundDirectoryGet(async () => ({
    ...auth,
    userId: "user-1",
    profileId: "profile-1",
    email: null,
    isAuthenticated: true,
    memberships: [
      {
        role: "staff",
        staffRole: "development",
        tenantId: auth.tenantId,
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: "assignment-1",
      userId: "user-1",
      tenantId: auth.tenantId,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
  }));

  const calls: [string, ...unknown[]][] = [];

  readFunds = async ({ pathname, searchParams }, request) => {
    if (
      request.method !== "GET" ||
      pathname !== "/rest/v1/funds" ||
      request.headers.get("authorization") !== "Bearer directory" ||
      request.headers.get("x-asym-tenant") !== auth.tenantId ||
      request.headers.get("x-asym-assignment") !== "assignment-1"
    ) {
      throw new Error("Unexpected fund directory request");
    }

    calls.push(["from", pathname.slice("/rest/v1/".length)]);

    for (const [key, filter] of searchParams) {
      if (filter.startsWith("eq.")) {
        calls.push(["eq", key, filter.slice(3)]);
      }

      if (filter.startsWith("ilike.")) {
        calls.push(["ilike", key, filter.slice(6)]);
      }

      if (["order", "limit", "offset"].includes(key)) {
        calls.push([key, filter]);
      }

      if (filter === "is.null") {
        calls.push(["is", key, null]);
      }
    }

    return Response.json([{ id: "fund-1" }]);
  };

  const response = await GET(
    new NextRequest(url, { headers: { authorization: "Bearer directory" } }),
  );

  expect(getAdminClientMock).not.toHaveBeenCalled();

  return { calls, response };
}

async function lookup(query: string, caller = administrator) {
  const reads: URL[] = [];

  const read = strictReadFetch({
    funds: [
      ...FUNDS,
      ...Array.from({ length: 201 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: "Well project",
        tenant_id: TENANT,
        system_purpose: null,
      })),
    ],
  });

  const transport = callerFetch(caller, async (url, request) => {
    reads.push(url);

    return await read(url, {
      method: request.method,
      headers: request.headers,
    });
  });

  readFunds = async (_url, request) => await transport(request);

  const response = await fundDirectory(
    new NextRequest(`https://admin.example.test/api/admin/funds?${query}`, {
      headers: callerHeaders(caller),
    }),
  );

  return { response, reads };
}

describe("admin fund directory", () => {
  it("selects the exact fund before paging even with 201 earlier namesakes", async () => {
    const { response, reads } = await lookup(
      `id=${PROJECT_FUND}&limit=1&tenantId=${OTHER_TENANT}`,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      funds: [
        {
          id: PROJECT_FUND,
          tenant_id: TENANT,
          name: "Well project",
          description: "Internal care notes",
          missionary_id: null,
        },
      ],
    });
    expect(reads).toHaveLength(1);
    expect(reads[0]?.searchParams.get("id")).toBe(`eq.${PROJECT_FUND}`);
  });

  it.each([OTHER_ORG_FUND, FEE_COVER, "ffffffff-0000-4000-8000-000000000001"])(
    "returns the same empty result for another tenant, a reserved fund or a missing ID (%s)",
    async (id) => {
      const { response } = await lookup(`id=${id}&tenantId=${OTHER_TENANT}`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ funds: [] });
    },
  );

  it.each(["id=", "id=%20", "id=not-a-guid", `id=${PROJECT_FUND}&id=bad`])(
    "refuses an invalid exact lookup before reading funds (%s)",
    async (query) => {
      const { response, reads } = await lookup(query);

      expect(response.status).toBe(400);
      expect(reads).toHaveLength(0);
    },
  );

  it("denies a donor's exact lookup before reading funds", async () => {
    const { response, reads } = await lookup(`id=${PROJECT_FUND}`, {
      ...administrator,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
    });

    expect(response.status).toBe(403);
    expect(reads).toHaveLength(0);
  });

  it("keeps staff in their own tenant even when another tenant is asked for", async () => {
    const { calls, response } = await callDirectory(
      "http://admin.test/api/admin/funds?tenantId=00000000-0000-4000-8000-000000000002",
      { role: "admin", tenantId: "tenant-own" },
    );

    expect(response.status).toBe(200);
    expect(calls).toContainEqual(["is", "system_purpose", null]);

    const tenantFilters = calls.filter(
      ([method, column]) => method === "eq" && column === "tenant_id",
    );

    expect(tenantFilters).toEqual([["eq", "tenant_id", "tenant-own"]]);
  });

  it("keeps a caller whose role says super_admin in their own tenant when another tenant is asked for (D-18, AL-2675: this case let a super_admin role scope the directory to the tenant asked for; the directory has no such branch now)", async () => {
    const { calls, response } = await callDirectory(
      "http://admin.test/api/admin/funds?tenantId=00000000-0000-4000-8000-000000000002",
      { role: "super_admin", tenantId: "tenant-own" },
    );

    expect(response.status).toBe(200);

    const tenantFilters = calls.filter(
      ([method, column]) => method === "eq" && column === "tenant_id",
    );

    expect(tenantFilters).toEqual([["eq", "tenant_id", "tenant-own"]]);
  });

  it("rejects a malformed tenant id instead of ignoring it", async () => {
    const { calls, response } = await callDirectory(
      "http://admin.test/api/admin/funds?tenantId=not-a-tenant",
      { role: "super_admin", tenantId: "tenant-own" },
    );

    expect(response.status).toBe(400);
    expect(calls.some(([method]) => method === "from")).toBe(false);
  });

  it("searches fund names on the server, with LIKE wildcards escaped", async () => {
    const { calls } = await callDirectory(
      "http://admin.test/api/admin/funds?q=%20100%25_Fund%20",
      { role: "admin", tenantId: "tenant-own" },
    );

    expect(calls).toContainEqual(["ilike", "name", String.raw`%100\%\_Fund%`]);
  });

  it("breaks ties between equal names by id, so offset pages neither repeat nor skip a fund (ISM-63)", async () => {
    const { calls } = await callDirectory(
      "http://admin.test/api/admin/funds?limit=200&offset=200",
      { role: "admin", tenantId: "tenant-own" },
    );

    expect(calls).toContainEqual(["order", "name.asc,id.asc"]);
  });

  it.each([
    ["limit=200&offset=400", "200", "400"],
    ["limit=999&offset=-5", "200", "0"],
  ])(
    "reads the page asked for, up to 200 rows: %s",
    async (page, limit, offset) => {
      const { calls } = await callDirectory(
        `http://admin.test/api/admin/funds?${page}`,
        { role: "admin", tenantId: "tenant-own" },
      );

      expect(calls).toContainEqual(["limit", limit]);
      expect(calls).toContainEqual(["offset", offset]);
    },
  );

  it("adds no name filter for an empty search", async () => {
    const { calls } = await callDirectory(
      "http://admin.test/api/admin/funds?q=%20%20",
      { role: "admin", tenantId: "tenant-own" },
    );

    expect(calls.some(([method]) => method === "ilike")).toBe(false);
  });
});
