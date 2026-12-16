import { beforeEach, expect, test, vi } from "vitest";

import { donorPortalLinkRedirect } from "../../../packages/api/src/auth/donor-portal-admission";

const state = vi.hoisted(() => ({
  client: vi.fn(),
  operator: vi.fn(),
  link: vi.fn(),
  donors: vi.fn(),
  filters: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [] }),
}));

vi.mock("@supabase/ssr", () => ({ createServerClient: state.client }));

const scope = {
  userId: "giver",
  tenantId: "org",
  assignmentId: "assignment",
  addressPrefix: "",
};

beforeEach(() => {
  vi.resetAllMocks();
  state.client.mockReturnValue({
    rpc: state.operator,
    from: (table: string) => {
      const query = {
        eq: (column: string, value: string) => {
          state.filters(table, column, value);

          return query;
        },
        select: () => query,
        maybeSingle: state.link,
        limit: state.donors,
      };

      return query;
    },
  });
  state.link.mockResolvedValue({ data: { party_id: "party" }, error: null });
  state.operator.mockResolvedValue({ data: false, error: null });
});

test.each<["found" | "none" | "multiple", string | null]>([
  ["found", null],
  ["none", "/auth/claim"],
  ["multiple", "/no-access"],
])("routes the scoped portal lookup %s", async (status, expected) => {
  const rows = {
    found: [{ id: "one" }],
    none: [],
    multiple: [{ id: "one" }, { id: "two" }],
  };

  state.donors.mockResolvedValue({ data: rows[status], error: null });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe(expected);
  expect(state.client).toHaveBeenCalledWith(
    expect.any(String),
    expect.any(String),
    expect.objectContaining({
      global: {
        headers: {
          "x-asym-tenant": scope.tenantId,
          "x-asym-assignment": scope.assignmentId,
        },
      },
    }),
  );
  expect(state.filters.mock.calls).toEqual([
    ["account_links", "tenant_id", scope.tenantId],
    ["account_links", "user_id", scope.userId],
    ["donors", "tenant_id", scope.tenantId],
    ["donors", "party_id", "party"],
  ]);
  expect(state.donors).toHaveBeenCalledWith(2);
});

test("refuses an unreadable donor record or an unlinked operator", async () => {
  state.link
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue({ data: null, error: null });
  state.operator.mockResolvedValue({ data: true, error: null });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/no-access");
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/no-access");
  expect(state.operator.mock.calls).toEqual([["caller_is_platform_operator"]]);
});
