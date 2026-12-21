import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST } from "../../../../packages/api/src/auth/cleanup-demo-users";

vi.hoisted(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-cleanup");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const h = {
  users: new Array<{ id: string; email: string; created_at: string }>(),
  deleteUser:
    vi.fn<(id: string) => Promise<{ error: { message: string } | null }>>(),
  rpc: vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: null }>
  >(),
};

const transport = vi.fn<typeof fetch>();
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
    const party = "00000000-0000-4000-8000-0000000000d1";
    const tenant = "00000000-0000-4000-8000-0000000000e1";
    transport.mockImplementation(async (input, init) => {
      const call = new Request(input, init);
      const url = new URL(call.url);
      const { pathname, searchParams } = url;

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        call.headers.get("authorization") !== "Bearer fixture-cleanup"
      ) {
        throw new Error(`Unexpected cleanup client ${url}`);
      }

      if (call.method === "GET" && pathname === "/auth/v1/admin/users") {
        return Response.json({ users: h.users });
      }

      for (const id of [LINKED, UNLINKED]) {
        if (
          call.method === "DELETE" &&
          pathname === `/auth/v1/admin/users/${id}`
        ) {
          const { error } = await h.deleteUser(id);

          return error
            ? Response.json(error, { status: 400 })
            : Response.json({ id });
        }

        if (call.method === "GET" && searchParams.size === 2) {
          if (
            pathname === "/rest/v1/account_links" &&
            searchParams.get("select") === "party_id,tenant_id" &&
            searchParams.get("user_id") === `eq.${id}`
          ) {
            return Response.json(
              id === LINKED ? [{ party_id: party, tenant_id: tenant }] : [],
            );
          }

          if (
            pathname === "/rest/v1/profiles" &&
            searchParams.get("select") === "tenant_id" &&
            searchParams.get("id") === `eq.${id}`
          ) {
            return Response.json([]);
          }

          if (
            (pathname === "/rest/v1/donors" ||
              pathname === "/rest/v1/missionaries") &&
            searchParams.get("select") === "id" &&
            (searchParams.get("profile_id") === `eq.${id}` ||
              searchParams.get("party_id") === `in.(${party})`)
          ) {
            return Response.json([]);
          }
        }
      }

      if (
        call.method === "POST" &&
        (pathname === "/rest/v1/rpc/user_membership_tenants" ||
          pathname === "/rest/v1/rpc/actor_gifts_without_donor")
      ) {
        const { data } = await h.rpc(
          pathname.slice("/rest/v1/rpc/".length),
          await call.json(),
        );

        return Response.json(data);
      }

      throw new Error(`Unexpected cleanup request ${call.method} ${url}`);
    });
    vi.stubGlobal("fetch", transport);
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

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
