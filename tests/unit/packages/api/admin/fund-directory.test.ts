import { serviceClient as getAdminClientMock } from "./staff-clients";
import { offlineRequests } from "./staff-requests";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { createFundDirectoryGet } from "../../../../../packages/api/src/admin/fund-directory";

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

describe("admin fund directory", () => {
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
