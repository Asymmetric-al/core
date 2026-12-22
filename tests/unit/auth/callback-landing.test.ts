import { beforeEach, describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({
  roles: new Array<string>(),
  suspended: new Array<string>(),
  operator: false,
  history: false,
  link: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Donor landing runs under the giving host with an empty incoming cookie jar. Neither is available from Next outside a callback request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "give.asymmetric.al" }),
  cookies: async () => ({ getAll: () => [] }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The landing choice combines exchange, operator status, revoked history and account links. Vary these independently without creating a donor session or reading live records.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: held.link,
        limit: async () => ({ data: [{ id: "donor" }], error: null }),
      };

      if (table !== "account_links" && table !== "donors") {
        throw new Error(table);
      }

      return query;
    },
    rpc: async (name: string) => {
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
          data: held.roles.map((role) => ({
            id: "00000000-0000-4000-8000-000000000002",
            user_id: "44444444-4444-4444-8444-444444444444",
            tenant_id: "00000000-0000-0000-0000-000000000001",
            role,
            staff_role: null,
            is_tenant_admin: false,
            updated_at: "2026-01-01T00:00:00Z",
          })),
          error: null,
        };
      }

      return {
        data:
          name === "caller_has_donor_history" ? held.history : held.operator,
        error: null,
      };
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
