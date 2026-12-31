import { beforeEach, describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({
  roles: new Array<string>(),
  suspended: new Array<string>(),
  operator: false,
  history: false,
  rows: new Array<{ role: string; tenant: string }>(),
  historyAt: new Array<string>(),
  link: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Donor landing runs under the giving host with an empty incoming cookie jar. Neither is available from Next outside a callback request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "give.asymmetric.al" }),
  cookies: async () => ({ getAll: () => [] }),
}));

async function callerAnswer(name: string, args?: { p_tenant_id?: string }) {
  if (name === "caller_has_donor_history_at") {
    return {
      data: held.historyAt.includes(args?.p_tenant_id ?? ""),
      error: null,
    };
  }

  if (name === "current_user_suspended_donor_assignments") {
    return {
      data: held.suspended.map((tenant) => ({
        id: "00000000-0000-4000-8000-000000000003",
        user_id: "44444444-4444-4444-8444-444444444444",
        tenant_id: tenant,
        role: "donor",
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-01-01T00:00:00Z",
      })),
      error: null,
    };
  }

  if (name === "current_user_assignments") {
    return {
      data: [
        ...held.roles.map((role) => ({
          role,
          tenant: "00000000-0000-0000-0000-000000000001",
        })),
        ...held.rows,
      ].map(({ role, tenant }) => ({
        id: "00000000-0000-4000-8000-000000000002",
        user_id: "44444444-4444-4444-8444-444444444444",
        tenant_id: tenant,
        role,
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-01-01T00:00:00Z",
      })),
      error: null,
    };
  }

  return {
    data: name === "caller_has_donor_history" ? held.history : held.operator,
    error: null,
  };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The landing choice combines exchange, operator status, revoked history and account links. Vary these independently without creating a donor session or reading live records.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: held.link,
      };

      if (table !== "account_links") {
        throw new Error(table);
      }

      return query;
    },
    rpc: (name: string, args?: { p_tenant_id?: string }) => {
      if (name === "donor_own_record") {
        return {
          maybeSingle: async () => ({ data: { id: "donor" }, error: null }),
        };
      }

      return callerAnswer(name, args);
    },
    auth: {
      exchangeCodeForSession: async () => ({ error: null }),
      getUser: async () => ({
        data: { user: { id: "44444444-4444-4444-8444-444444444444" } },
      }),
    },
  }),
}));

const { GET } = await import("../../../packages/api/src/auth/callback");

function callbackRequest(path: string): Request {
  return new Request(`https://give.asymmetric.al${path}`, {
    headers: { host: "give.asymmetric.al", "x-asym-role-class": "donor" },
  });
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  held.link
    .mockReset()
    .mockResolvedValue({ data: { party_id: "party" }, error: null });
  held.roles = [];
  held.suspended = [];
  held.operator = false;
  held.history = false;
  held.rows = [];
  held.historyAt = [];

  return () => vi.unstubAllEnvs();
});

describe("the donor app's sign-in callback landing", () => {
  it("an unassigned giver lands on the claim page", async () => {
    const response = await GET(callbackRequest("/auth/callback?code=abc"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/auth/claim");
  });

  it("refuses the claim landing for a giver whose only donor membership was revoked", async () => {
    held.history = true;
    const response = await GET(callbackRequest("/auth/callback?code=abc"));
    expect(response.headers.get("location")).toBe("/no-access");
  });

  it("keeps an unassigned operator outside the claim redirect", async () => {
    held.operator = true;
    expect(
      (await GET(callbackRequest("/auth/callback?code=abc"))).headers.get(
        "location",
      ),
    ).toBe("/no-access");
  });

  it.each([["staff"], ["missionary"]])(
    "a person whose only class is %s lands on /no-access while paths are off",
    async (role) => {
      held.roles = [role];
      const response = await GET(callbackRequest("/auth/callback?code=abc"));
      expect(response.headers.get("location")).toBe("/no-access");
    },
  );

  it("sends one unlinked donor to claim and refuses two donor assignments", async () => {
    held.link.mockResolvedValue({ data: null, error: null });
    held.roles = ["donor"];
    expect(
      (
        await GET(
          callbackRequest("/auth/callback?code=abc&next=/donor-dashboard"),
        )
      ).headers.get("location"),
    ).toBe("/auth/claim");
    held.roles = ["donor", "donor"];
    expect(
      (
        await GET(
          callbackRequest("/auth/callback?code=abc&next=/donor-dashboard"),
        )
      ).headers.get("location"),
    ).toBe("/no-access");
    expect(held.link).toHaveBeenCalledOnce();
  });

  it("lands the donor of a suspended organization on the one monthly-gifts page (AL-2671 FR-02)", async () => {
    held.history = true;
    held.suspended = ["00000000-0000-0000-0000-000000000009"];

    for (const path of [
      "/auth/callback?code=abc",
      "/auth/callback?code=abc&next=/donor-dashboard",
      "/auth/callback?code=abc&next=/donor-dashboard/history",
    ]) {
      expect(
        (await GET(callbackRequest(path))).headers.get("location"),
        path,
      ).toBe("/auth/monthly-gifts");
    }

    held.roles = ["donor"];
    expect(
      (await GET(callbackRequest("/auth/callback?code=abc"))).headers.get(
        "location",
      ),
      "a live membership in an active organization wins",
    ).toBe("/donor-dashboard");
  });

  it("a donor lands on the dashboard (guard)", async () => {
    held.roles = ["donor"];
    const response = await GET(callbackRequest("/auth/callback?code=abc"));
    expect(response.headers.get("location")).toBe("/donor-dashboard");
  });
});

describe("the landing on an organization's own donor address", () => {
  const A = "00000000-0000-0000-0000-000000000001";
  const B = "00000000-0000-0000-0000-000000000002";

  const land = async (tenant: string, next?: string) =>
    (
      await GET(
        new Request(
          `https://a.donor.asymmetric.al/auth/callback?code=abc${next ? `&next=${next}` : ""}`,
          {
            headers: {
              host: "a.donor.asymmetric.al",
              "x-asym-role-class": "donor",
              "x-asym-account-tenant": tenant,
            },
          },
        ),
      )
    ).headers.get("location");

  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  });

  it("opens each account of a person who has two", async () => {
    held.rows = [
      { role: "donor", tenant: A },
      { role: "donor", tenant: B },
    ];
    await expect(land(A)).resolves.toBe("/donor-dashboard");
    await expect(land(B, "/donor-dashboard/history")).resolves.toBe(
      "/donor-dashboard/history",
    );
  });

  it("leads to the monthly gifts of the suspended organization although another account is active", async () => {
    held.rows = [{ role: "donor", tenant: A }];
    held.suspended = [B];
    held.historyAt = [A, B];
    await expect(land(B)).resolves.toBe("/auth/monthly-gifts");
    await expect(land(A)).resolves.toBe("/donor-dashboard");
  });

  it.each([
    ["an account only at another organization", "donor", B],
    ["only staff work here", "staff", A],
    ["only missionary work here", "missionary", A],
    ["only staff work elsewhere", "staff", B],
  ])("treats a person with %s as a stranger", async (_label, role, tenant) => {
    const stranger = [
      await land(A),
      await land(A, "/donor-dashboard"),
      await land(A, "/checkout"),
    ];

    held.rows = [{ role, tenant }];
    held.history = true;
    await expect(land(A)).resolves.toBe("/auth/claim");
    expect([
      await land(A),
      await land(A, "/donor-dashboard"),
      await land(A, "/checkout"),
    ]).toEqual(stranger);
  });

  it("refuses a person whose account here was ended", async () => {
    held.historyAt = [A];
    await expect(land(A)).resolves.toBe("/no-access");
  });

  it("reads no organization from the header while no zone is set", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    held.rows = [{ role: "donor", tenant: A }];
    await expect(land(B)).resolves.toBe("/donor-dashboard");
  });

  it("answers a person with two accounts and one with none alike on the bare address", async () => {
    const bare = async () =>
      (await GET(callbackRequest("/auth/callback?code=abc"))).headers.get(
        "location",
      );

    await expect(bare()).resolves.toBe("/no-access");
    held.rows = [
      { role: "donor", tenant: A },
      { role: "donor", tenant: B },
    ];
    held.history = true;
    await expect(bare()).resolves.toBe("/no-access");
  });
});
