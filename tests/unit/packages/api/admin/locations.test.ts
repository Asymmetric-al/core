import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { insert, client } = vi.hoisted(() => {
  const insert = vi.fn();
  const chain = { insert, select: vi.fn(), single: vi.fn() };
  insert.mockImplementation(() => chain);
  chain.select.mockImplementation(() => chain);
  chain.single.mockResolvedValue({ data: { id: "new-location" }, error: null });
  return { insert, client: { from: vi.fn(() => chain) } };
});
vi.mock("@asym/auth/context", () => ({
  getAuthContext: vi.fn(async () => ({ tenantId: "tenant", role: "staff" })),
  requireRole: vi.fn(),
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: vi.fn(),
  requireTenantAdministrator: vi.fn(),
  requireRoleClass: vi.fn(),
  requireAuth: () => undefined,
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client }),
}));
import { GET, POST } from "../../../../../packages/api/src/admin/locations";
beforeEach(() => insert.mockClear());
const TABLE_ROWS: Record<string, Array<Record<string, unknown>>> = {
  locations: [
    { id: "location-own", tenant_id: "tenant", title: "Ours" },
    { id: "location-other", tenant_id: "other-tenant", title: "Theirs" },
  ],
  missionaries: [],
};
function tableQuery(rows: Array<Record<string, unknown>>): unknown {
  return Object.assign(Promise.resolve({ data: rows, error: null }), {
    select: () => tableQuery(rows),
    order: () => tableQuery(rows),
    eq: (column: string, value: unknown) =>
      tableQuery(rows.filter((row) => row[column] === value)),
  });
}
it("GET reads locations with the admin client inside the staff member's tenant: its rows and none of another tenant's", async () => {
  const fromTable = (table: string) => tableQuery(TABLE_ROWS[table] ?? []);
  vi.mocked(client.from)
    .mockImplementationOnce(fromTable as never)
    .mockImplementationOnce(fromTable as never);
  const response = await GET(
    new NextRequest("https://example.test/api/admin/locations"),
  );
  expect(response.status).toBe(200);
  const json = (await response.json()) as { locations: Array<{ id: string }> };
  expect(json.locations.map((location) => location.id)).toEqual([
    "location-own",
  ]);
  expect(client.from).toHaveBeenCalledWith("locations");
});
it.each(["partner", "custom"])(
  "accepts %s markers without carrying an incompatible relationship",
  async (type) => {
    const response = await POST(
      new NextRequest("https://example.test/api/admin/locations", {
        method: "POST",
        body: JSON.stringify({
          title: "Partner site",
          type,
          lat: 10,
          lng: 20,
          linked_id: "old-member",
          status: "draft",
        }),
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(response.status).toBe(200);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_id: "tenant", type, linked_id: null }),
    );
  },
);
