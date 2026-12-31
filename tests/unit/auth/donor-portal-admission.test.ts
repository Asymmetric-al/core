import { beforeEach, expect, test, vi } from "vitest";

import {
  donorPortalLinkRedirect,
  unassignedDonorRedirect,
} from "../../../packages/api/src/auth/donor-portal-admission";

type Answer = {
  data: { id: string } | readonly object[] | boolean | null;
  error: { code?: string; message: string } | null;
};

const state = vi.hoisted(() => ({
  client: vi.fn(),
  operator: vi.fn<(name: string, ...rest: unknown[]) => Promise<Answer>>(),
  link: vi.fn(),
  donor: vi.fn<(...call: unknown[]) => Promise<Answer>>(),
  filters: vi.fn(),
  headers: new Headers({ host: "localhost:3000" }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Portal admission opens a cookie-backed server client before reading account links. Vitest has no Next request carrying the loopback host and empty jar.
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ getAll: () => [] }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Observe both scope headers at client creation, the link filters and the donor record call, which takes no argument.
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
    rpc: (...call: [string, ...unknown[]]) =>
      call[0] === "donor_own_record"
        ? { maybeSingle: () => state.donor(...call) }
        : state.operator(...call),
    from: (table: string) => {
      const query = {
        eq: (column: string, value: string) => {
          state.filters(table, column, value);

          return query;
        },
        select: () => query,
        maybeSingle: state.link,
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
  const answers = {
    found: { data: { id: "one" }, error: null },
    none: { data: null, error: null },
    multiple: {
      data: null,
      error: { code: "21000", message: "More than one donor record" },
    },
  };

  state.donor.mockResolvedValue(answers[status]);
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
  ]);
  expect(state.donor.mock.calls).toEqual([["donor_own_record"]]);
});

test("sends a giver whose account link is not readable to the claim page without asking for a donor record", async () => {
  state.link.mockResolvedValue({ data: null, error: null });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/auth/claim");
  expect(state.donor).not.toHaveBeenCalled();
});

test("refuses a donor record the database will not answer", async () => {
  state.donor.mockResolvedValue({
    data: null,
    error: { code: "42501", message: "refused" },
  });
  await expect(donorPortalLinkRedirect(scope)).resolves.toBe("/no-access");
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

test("asks about the address's own organization, whatever the person holds elsewhere", async () => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  const A = "00000000-0000-0000-0000-000000000001";
  const B = "00000000-0000-0000-0000-000000000002";

  const row = (tenant: string) => ({
    id: `00000000-0000-4000-8000-00000000000${tenant.at(-1)}`,
    user_id: "00000000-0000-4000-8000-0000000000aa",
    tenant_id: tenant,
    role: "donor",
    staff_role: null,
    is_tenant_admin: false,
    updated_at: "2026-12-22T09:00:00Z",
  });

  const asked: unknown[] = [];

  for (const [active, suspended, history, expected] of [
    [[], [A, B], [A, B], "/auth/monthly-gifts"],
    [[B], [A], [A, B], "/auth/monthly-gifts"],
    [[], [B], [B], "/auth/claim"],
    [[B], [], [B], "/auth/claim"],
    [[], [], [], "/auth/claim"],
    [[], [], [A], "/no-access"],
  ] as const) {
    state.headers = new Headers({
      host: "a.donor.asymmetric.al",
      "x-asym-account-tenant": A,
    });
    state.operator.mockImplementation(async (name, args) => {
      if (name === "caller_has_donor_history_at") {
        asked.push(args);

        return {
          data: history.some((tenant) => tenant === A),
          error: null,
        };
      }

      return {
        data:
          {
            current_user_assignments: active.map(row),
            current_user_suspended_donor_assignments: suspended.map(row),
            caller_is_platform_operator: false,
            caller_has_donor_history: history.length > 0,
          }[name] ?? null,
        error: null,
      };
    });

    await expect(unassignedDonorRedirect()).resolves.toBe(expected);
  }

  expect(asked).toEqual(asked.map(() => ({ p_tenant_id: A })));
  expect(asked).not.toEqual([]);
  state.headers = new Headers({ host: "localhost:3000" });
  vi.unstubAllEnvs();
});
