import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../../packages/api/src/auth/cleanup-demo-users";

const h = vi.hoisted(() => ({
  users: [] as { id: string; email: string; created_at: string }[],
  deleteUser: vi.fn(),
  rpc: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock("@asym/database/supabase/admin", () => {
  const LINKED_ID = "00000000-0000-4000-8000-0000000000c1";

  const query = (table: string) => {
    const q = {
      select: () => q,
      eq: (column: string, value: unknown) =>
        Promise.resolve({
          data:
            table === "account_links" &&
            column === "user_id" &&
            value === LINKED_ID
              ? [
                  {
                    party_id: "00000000-0000-4000-8000-0000000000d1",
                    tenant_id: "00000000-0000-4000-8000-0000000000e1",
                  },
                ]
              : [],
          error: null,
        }),
      in: () => Promise.resolve({ data: [], count: 0, error: null }),
    };

    return q;
  };

  return {
    getAdminClient: () => ({
      client: {
        auth: {
          admin: {
            listUsers: async () => ({ data: { users: h.users }, error: null }),
            deleteUser: h.deleteUser,
          },
        },
        from: (table: string) => query(table),
        rpc: h.rpc,
      },
      error: null,
    }),
  };
});

const LINKED = "00000000-0000-4000-8000-0000000000c1";
const UNLINKED = "00000000-0000-4000-8000-0000000000c2";

const REFUSAL =
  'update or delete on table "users" violates foreign key constraint "account_links_user_id_fkey" on table "account_links"';

describe("the demo clean-up and a demo login with an account link (AL-2678 WP5 rest, Q7 guard; AL-2681 part C-2b reads the link's donorless intakes first)", () => {
  beforeEach(() => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    h.users = [
      { id: LINKED, email: "demo-linked@example.test", created_at: old },
      { id: UNLINKED, email: "demo-unlinked@example.test", created_at: old },
    ];
    h.deleteUser.mockReset().mockImplementation(async (id: string) => ({
      error: id === LINKED ? { message: REFUSAL } : null,
    }));
    h.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  });

  it("records the refused delete of the linked login without leaking database constraint text and goes on to delete the next (AL-2671)", async () => {
    const response = await POST(
      new Request("http://localhost/api/auth/cleanup-demo-users", {
        method: "POST",
        headers: { authorization: "Bearer cron-secret" },
      }),
    );

    expect(h.deleteUser.mock.calls).toEqual([[LINKED], [UNLINKED]]);
    expect(h.rpc.mock.calls).toEqual([
      ["user_membership_tenants", { p_user_id: LINKED }],
      [
        "actor_gifts_without_donor",
        {
          p_tenant_id: "00000000-0000-4000-8000-0000000000e1",
          p_user_id: LINKED,
        },
      ],
      ["user_membership_tenants", { p_user_id: UNLINKED }],
    ]);
    expect(response.status).toBe(500);
    const body: unknown = await response.json();
    expect(body).toEqual({
      success: false,
      deletedCount: 1,
      deletedIds: [UNLINKED],
      errors: [{ id: LINKED, error: "Failed to delete demo user." }],
    });
    expect(JSON.stringify(body)).not.toContain("account_links_user_id_fkey");
  });
});
