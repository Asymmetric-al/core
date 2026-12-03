import { beforeEach, describe, expect, it, vi } from "vitest";

// WP7 4a's addition 5 for N5 part 2 (AL-2671): with no `next`, a person the
// donor app cannot serve lands on `/no-access` in one step, never on `/`.
const held = vi.hoisted(() => ({ roles: [] as string[] }));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({ error: null }),
      getUser: async () => ({
        data: { user: { id: "44444444-4444-4444-4444-444444444444" } },
      }),
    },
  }),
}));

vi.mock("@asym/auth/principal", () => ({
  createRpcAssignmentReader: () => ({
    listActiveAssignments: async () =>
      held.roles.map((role) => ({
        tenant_id: "00000000-0000-0000-0000-000000000001",
        role,
      })),
  }),
}));

const { GET } = await import("../../../packages/api/src/auth/callback");

function callback(path: string): Request {
  return new Request(`https://give.asymmetric.al${path}`, {
    headers: { host: "give.asymmetric.al", "x-asym-role-class": "donor" },
  });
}

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  held.roles = [];
});

describe("the donor app's sign-in callback landing", () => {
  it("a person with no live membership lands on /no-access", async () => {
    const response = await GET(callback("/auth/callback?code=abc"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/no-access");
  });

  it.each([["staff"], ["missionary"]])(
    "a person whose only class is %s lands on /no-access while paths are off",
    async (role) => {
      held.roles = [role];
      const response = await GET(callback("/auth/callback?code=abc"));
      expect(response.headers.get("location")).toBe("/no-access");
    },
  );

  it("a donor lands on the dashboard (guard)", async () => {
    held.roles = ["donor"];
    const response = await GET(callback("/auth/callback?code=abc"));
    expect(response.headers.get("location")).toBe("/donor-dashboard");
  });
});
