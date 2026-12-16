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
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: () => {
    throw new Error(
      "fund-directory must use withOperation, not withPlatformOperation",
    );
  },
}));

type Call = [method: string, ...args: unknown[]];

function recordingClient(rows: unknown[] = []) {
  const calls: Call[] = [];

  function record(method: string) {
    return (...args: unknown[]) => {
      calls.push([method, ...args]);

      return query;
    };
  }

  const query = {
    select: record("select"),
    order: record("order"),
    range: record("range"),
    eq: record("eq"),
    ilike: record("ilike"),
    is: record("is"),
    then: <T>(resolve: (value: { data: unknown[]; error: null }) => T) =>
      resolve({ data: rows, error: null }),
  };

  return {
    calls,
    client: {
      from: (table: string) => {
        calls.push(["from", table]);

        return query;
      },
    },
  };
}

const handler = GET as unknown as (context: unknown) => Promise<Response>;

async function callDirectory(
  url: string,
  auth: { role: string; tenantId: string },
) {
  const { calls, client } = recordingClient([{ id: "fund-1" }]);

  const response = await handler({
    sessionClient: client,
    auth,
    request: new Request(url),
  });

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
