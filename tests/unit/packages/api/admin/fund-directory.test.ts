import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET } from "../../../../../packages/api/src/admin/fund-directory";

const { getAdminClientMock } = vi.hoisted(() => ({
  getAdminClientMock: vi.fn(() => {
    throw new Error("getAdminClient must not be called");
  }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation:
    (
      handler: (
        context: DirectoryContext & { request: NextRequest },
      ) => Promise<Response>,
    ) =>
    (request: NextRequest & DirectoryContext) =>
      handler({
        request,
        auth: request.auth,
        sessionClient: request.sessionClient,
      }),
  withPlatformOperation: () => {
    throw new Error(
      "fund-directory must use withOperation, not withPlatformOperation",
    );
  },
}));

type DirectoryContext = {
  auth: { role: string; tenantId: string };
  sessionClient: ReturnType<typeof createFakeSupabaseClient>;
};

async function callDirectory(url: string, auth: DirectoryContext["auth"]) {
  const calls: [string, ...unknown[]][] = [];

  const sessionClient = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    calls.push(["from", pathname.slice("/rest/v1/".length)]);

    for (const [key, filter] of searchParams) {
      if (filter.startsWith("eq.")) {
        calls.push(["eq", key, filter.slice(3)]);
      }

      if (filter.startsWith("ilike.")) {
        calls.push(["ilike", key, filter.slice(6)]);
      }

      if (filter === "is.null") {
        calls.push(["is", key, null]);
      }
    }

    return Response.json([{ id: "fund-1" }]);
  });

  const request = new NextRequest(url);

  const response = await GET(Object.assign(request, { sessionClient, auth }));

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

  it("adds no name filter for an empty search", async () => {
    const { calls } = await callDirectory(
      "http://admin.test/api/admin/funds?q=%20%20",
      { role: "admin", tenantId: "tenant-own" },
    );

    expect(calls.some(([method]) => method === "ilike")).toBe(false);
  });
});
