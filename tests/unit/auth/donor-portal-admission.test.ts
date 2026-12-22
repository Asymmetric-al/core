import { beforeEach, expect, test, vi } from "vitest";

import {
  donorPortalLinkRedirect,
  unassignedDonorRedirect,
} from "../../../packages/api/src/auth/donor-portal-admission";

const state = vi.hoisted(() => ({
  client: vi.fn(),
  operator: vi.fn(),
  link: vi.fn(),
  donors: vi.fn(),
  filters: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Portal admission opens a cookie-backed server client before reading account links. Vitest has no Next request carrying the loopback host and empty jar.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [] }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Observe both scope headers at client creation and the ordered link and donor filters, including the two-row ambiguity check, before any database operation.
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

test("sends the dashboard's suspended-organization donor to the one monthly-gifts page (AL-2671 FR-02)", async () => {
  const donorRow = {
    id: "assignment",
    user_id: "giver",
    tenant_id: "org",
    role: "donor",
    staff_role: null,
    is_tenant_admin: false,
    updated_at: "2026-12-22T09:00:00Z",
  };

  for (const [suspended, history, expected] of [
    [[donorRow], true, "/auth/monthly-gifts"],
    [[], true, "/no-access"],
    [[], false, "/auth/claim"],
    [null, true, "/no-access"],
  ] as const) {
    state.operator.mockImplementation(async (name: string) => {
      if (name === "current_user_suspended_donor_assignments") {
        return suspended === null
          ? { data: null, error: { message: "offline" } }
          : { data: suspended, error: null };
      }

      if (name === "current_user_assignments") {
        return { data: [], error: null };
      }

      return {
        data: name === "caller_has_donor_history" ? history : false,
        error: null,
      };
    });

    await expect(unassignedDonorRedirect()).resolves.toBe(expected);
  }
});
