import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import * as route from "../../src/auth/cleanup-demo-users";

/**
 * TDD — finding 06 Gap 1: the cleanup-demo-users endpoint deletes users via the
 * admin (RLS-bypass) client and middleware exempts /api/*. It MUST fail CLOSED:
 * if CRON_SECRET is unset/empty it must refuse, never fall through to deletion.
 */

const { serverEnvMock, getAdminClientMock } = vi.hoisted(() => ({
  serverEnvMock: { CRON_SECRET: undefined as string | undefined },
  getAdminClientMock: vi.fn(),
}));

vi.mock("@asym/env", () => ({ serverEnv: serverEnvMock }));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

const responseBody = z.looseObject({});

const membershipArgs = z.object({ p_user_id: z.string() });

const donorlessArgs = z.object({
  p_tenant_id: z.string(),
  p_user_id: z.string(),
});

test("exposes the destructive cleanup only as POST", () => {
  expect(Object.keys(route)).toEqual(["POST"]);
});

function req(headers?: HeadersInit): Request {
  return new Request("https://example.com/api/auth/cleanup-demo-users", {
    method: "POST",
    headers,
  });
}

function mockAdminNoUsers() {
  const deleteUser = vi.fn().mockResolvedValue({ error: null });
  getAdminClientMock.mockReturnValue({
    client: {
      auth: {
        admin: {
          listUsers: vi
            .fn()
            .mockResolvedValue({ data: { users: [] }, error: null }),
          deleteUser,
        },
      },
    },
    error: null,
  });

  return { deleteUser };
}

describe("api/auth/cleanup-demo-users — fail-closed auth (finding 06 Gap 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serverEnvMock.CRON_SECRET = undefined;
  });

  it("REFUSES and never touches the admin client when CRON_SECRET is unset", async () => {
    serverEnvMock.CRON_SECRET = undefined;
    const { deleteUser } = mockAdminNoUsers();

    const res = await route.POST(req());

    expect([401, 503]).toContain(res.status);
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("REFUSES when CRON_SECRET is an empty string", async () => {
    serverEnvMock.CRON_SECRET = "";
    const { deleteUser } = mockAdminNoUsers();

    const res = await route.POST(req({ authorization: "Bearer " }));

    expect([401, 503]).toContain(res.status);
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("returns 401 when CRON_SECRET is set but the token is missing or wrong", async () => {
    serverEnvMock.CRON_SECRET = "s3cret";
    mockAdminNoUsers();

    expect((await route.POST(req())).status).toBe(401);
    expect(
      (await route.POST(req({ authorization: "Bearer wrong" }))).status,
    ).toBe(401);
  });

  it("PROCEEDS on the legitimate cron path (correct Bearer token)", async () => {
    serverEnvMock.CRON_SECRET = "s3cret";
    const { deleteUser } = mockAdminNoUsers();

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.deletedCount).toBe(0);
    expect(deleteUser).not.toHaveBeenCalled(); // no demo users to delete
  });
});

describe("api/auth/cleanup-demo-users — accounts with giving history", () => {
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const LOCKED = "11111111-1111-4111-8111-111111111111";
  const PLAIN = "22222222-2222-4222-8222-222222222222";
  const MISSIONARY = "33333333-3333-4333-8333-333333333333";
  const LOCKED_PARTY = "33333333-3333-4333-8333-333333333330";
  const DEFAULT_TENANT = "11111111-1111-4111-8111-111111111110";

  function mockAdmin({ failPlain = false } = {}) {
    const deleteUser = vi.fn(async (id: string) => ({
      error:
        id === LOCKED || failPlain
          ? { message: "Database error deleting user" }
          : null,
    }));

    const rpc = vi.fn(async (fn: string) => {
      if (
        fn === "user_membership_tenants" ||
        fn === "actor_gifts_without_donor"
      ) {
        return { data: [], error: null };
      }

      return { data: null, error: { message: `unexpected ${fn}` } };
    });

    const from = vi.fn((table: string) => {
      const equals = new Map<string, string>();
      const lists = new Map<string, string[]>();

      const compute = () => {
        if (table === "account_links") {
          return {
            data:
              equals.get("user_id") === LOCKED
                ? [{ party_id: LOCKED_PARTY, tenant_id: DEFAULT_TENANT }]
                : [],
            error: null,
          };
        }

        if (table === "missionaries") {
          return {
            data: lists.get("party_id")?.includes(LOCKED_PARTY)
              ? [{ id: MISSIONARY }]
              : [],
            error: null,
          };
        }

        if (table === "donors") {
          return { data: [], error: null };
        }

        const named =
          table === "donations" &&
          lists.get("missionary_id")?.includes(MISSIONARY);

        return { count: named ? 1 : 0, error: null };
      };

      const builder = Object.assign(
        new Promise<ReturnType<typeof compute>>((resolve) => {
          queueMicrotask(() => {
            resolve(compute());
          });
        }),
        {
          select: () => builder,
          eq: (column: string, value: string) => {
            equals.set(column, value);

            return builder;
          },
          in: (column: string, values: string[]) => {
            lists.set(column, values);

            return builder;
          },
        },
      );

      return builder;
    });

    getAdminClientMock.mockReturnValue({
      client: {
        from,
        rpc,
        auth: {
          admin: {
            listUsers: vi.fn().mockResolvedValue({
              data: {
                users: [
                  { id: LOCKED, email: "demo-locked@x.test", created_at: old },
                  { id: PLAIN, email: "demo-plain@x.test", created_at: old },
                ],
              },
              error: null,
            }),
            deleteUser,
          },
        },
      },
      error: null,
    });

    return { deleteUser };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    serverEnvMock.CRON_SECRET = "s3cret";
  });

  it("keeps a demo account whose missionary money named, says why, and deletes the rest", async () => {
    const { deleteUser } = mockAdmin();
    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      deletedCount: 1,
      deletedIds: [PLAIN],
      retained: [{ id: LOCKED, reason: "giving history" }],
    });
    expect(body.errors).toBeUndefined();
    expect(deleteUser).not.toHaveBeenCalledWith(LOCKED);
  });

  function mockAccounts(spec: {
    accounts: string[];
    missionaries?: Record<string, string>;
    donors?: Record<string, string>;
    legacyMissionaries?: Record<string, string>;
    legacyDonors?: Record<string, string>;
    legacyProfileTenants?: Record<string, string>;
    links?: Record<string, { party_id: string; tenant_id: string }[]>;
    partyDonors?: Record<string, string>;
    profileTenants?: Record<string, string>;
    donorless?: Record<string, string[]>;
    named: {
      table: string;
      column: "missionary_id" | "donor_id";
      id: string;
    }[];
  }) {
    const deleteUser = vi.fn(async () => ({ error: null }));
    const synthParty = (userId: string) => `party-for-${userId}`;

    const rpc = vi.fn(async (fn: string, args: unknown) => {
      if (fn === "user_membership_tenants") {
        const tenant =
          spec.profileTenants?.[membershipArgs.parse(args).p_user_id];

        return { data: tenant ? [tenant] : [], error: null };
      }

      if (fn !== "actor_gifts_without_donor") {
        return { data: null, error: { message: `unexpected ${fn}` } };
      }

      const actor = donorlessArgs.parse(args);

      return {
        data: spec.donorless?.[`${actor.p_tenant_id}/${actor.p_user_id}`] ?? [],
        error: null,
      };
    });

    const from = vi.fn((table: string) => {
      const equals = new Map<string, string>();
      const lists = new Map<string, string[]>();

      const compute = () => {
        const userId = equals.get("user_id");
        const profileId = equals.get("profile_id") ?? "";
        const profileRowId = equals.get("id") ?? "";
        const partyIds = lists.get("party_id");

        if (table === "account_links") {
          const explicit =
            (userId === undefined ? undefined : spec.links?.[userId]) ?? [];

          const synthesized =
            userId !== undefined &&
            explicit.length === 0 &&
            (Boolean(spec.missionaries?.[userId]) ||
              Boolean(spec.donors?.[userId]))
              ? [{ party_id: synthParty(userId), tenant_id: DEFAULT_TENANT }]
              : null;

          return { data: synthesized ?? explicit, error: null };
        }

        if (table === "donors" && profileId !== "") {
          const id = spec.legacyDonors?.[profileId];

          return { data: id ? [{ id }] : [], error: null };
        }

        if (table === "missionaries" && profileId !== "") {
          const id = spec.legacyMissionaries?.[profileId];

          return { data: id ? [{ id }] : [], error: null };
        }

        if (table === "profiles" && profileRowId !== "") {
          const tenantId = spec.legacyProfileTenants?.[profileRowId] ?? null;

          return {
            data: tenantId ? [{ tenant_id: tenantId }] : [],
            error: null,
          };
        }

        if (table === "donors" && partyIds) {
          const data = [
            ...partyIds
              .map((party) => spec.partyDonors?.[party])
              .filter(Boolean)
              .map((id) => ({ id })),
            ...Object.entries(spec.donors ?? {})
              .filter(([donorUser]) => partyIds.includes(synthParty(donorUser)))
              .map(([, id]) => ({ id })),
          ];

          return { data, error: null };
        }

        if (table === "missionaries" && partyIds) {
          const data = Object.entries(spec.missionaries ?? {}).flatMap(
            ([missionaryUser, id]) =>
              partyIds.includes(synthParty(missionaryUser)) ? [{ id }] : [],
          );

          return { data, error: null };
        }

        const hit = spec.named.some(
          (n) =>
            n.table === table && (lists.get(n.column) ?? []).includes(n.id),
        );

        return { count: hit ? 1 : 0, error: null };
      };

      const builder = Object.assign(
        new Promise<ReturnType<typeof compute>>((resolve) => {
          queueMicrotask(() => {
            resolve(compute());
          });
        }),
        {
          select: () => builder,
          eq: (column: string, value: string) => {
            equals.set(column, value);

            return builder;
          },
          in: (column: string, values: string[]) => {
            lists.set(column, values);

            return builder;
          },
        },
      );

      return builder;
    });

    getAdminClientMock.mockReturnValue({
      client: {
        from,
        rpc,
        auth: {
          admin: {
            listUsers: vi.fn().mockResolvedValue({
              data: {
                users: spec.accounts.map((id, n) => ({
                  id,
                  email: `demo-${n}@x.test`,
                  created_at: old,
                })),
              },
              error: null,
            }),
            deleteUser,
          },
        },
      },
      error: null,
    });

    return { deleteUser, rpc };
  }

  it("keeps an account whose donor row a pledge names, and never deletes it", async () => {
    const DONOR = "44444444-4444-4444-8444-444444444444";

    const { deleteUser } = mockAccounts({
      accounts: [PLAIN],
      donors: { [PLAIN]: DONOR },
      named: [{ table: "donor_pledges", column: "donor_id", id: DONOR }],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: PLAIN, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps an account whose missionary only the saga outbox names, and never deletes it", async () => {
    const { deleteUser } = mockAccounts({
      accounts: [LOCKED],
      missionaries: { [LOCKED]: MISSIONARY },
      named: [
        {
          table: "donation_saga_outbox",
          column: "missionary_id",
          id: MISSIONARY,
        },
      ],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: LOCKED, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps an account whose donor row only staged_gifts names, and never deletes it", async () => {
    const DONOR = "55555555-5555-4555-8555-555555555555";

    const { deleteUser } = mockAccounts({
      accounts: [PLAIN],
      donors: { [PLAIN]: DONOR },
      named: [{ table: "staged_gifts", column: "donor_id", id: DONOR }],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: PLAIN, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps an account whose donor row only donation_saga_outbox names, and never deletes it", async () => {
    const DONOR = "66666666-6666-4666-8666-666666666666";

    const { deleteUser } = mockAccounts({
      accounts: [PLAIN],
      donors: { [PLAIN]: DONOR },
      named: [{ table: "donation_saga_outbox", column: "donor_id", id: DONOR }],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: PLAIN, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("deletes an account when staged_gifts and donation_saga_outbox name only another donor", async () => {
    const DONOR = "77777777-7777-4777-8777-777777777777";
    const OTHER_DONOR = "88888888-8888-4888-8888-888888888888";

    const { deleteUser } = mockAccounts({
      accounts: [PLAIN],
      donors: { [PLAIN]: DONOR },
      named: [
        { table: "staged_gifts", column: "donor_id", id: OTHER_DONOR },
        { table: "donation_saga_outbox", column: "donor_id", id: OTHER_DONOR },
      ],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      deletedCount: 1,
      deletedIds: [PLAIN],
    });
    expect(body.retained).toBeUndefined();
    expect(deleteUser).toHaveBeenCalledWith(PLAIN);
  });

  it.each(["donations", "donation_saga_outbox"])(
    "AL-2681 part C-2b: keeps an account whose giver is found only through its account link's Party, when %s names that giver",
    async (table) => {
      const PARTY = "99999999-9999-4999-8999-999999999991";
      const LINKED_DONOR = "99999999-9999-4999-8999-999999999992";
      const TENANT = "99999999-9999-4999-8999-999999999993";

      const { deleteUser } = mockAccounts({
        accounts: [PLAIN],
        links: { [PLAIN]: [{ party_id: PARTY, tenant_id: TENANT }] },
        partyDonors: { [PARTY]: LINKED_DONOR },
        named: [{ table, column: "donor_id", id: LINKED_DONOR }],
      });

      const res = await route.POST(req({ authorization: "Bearer s3cret" }));
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        success: true,
        deletedCount: 0,
        retained: [{ id: PLAIN, reason: "giving history" }],
      });
      expect(deleteUser).not.toHaveBeenCalled();
    },
  );

  it("AL-2681 part C-2b: keeps an account whose only gift is a donorless intake it gave, read through actor_gifts_without_donor", async () => {
    const TENANT = "99999999-9999-4999-8999-999999999994";
    const LINK_TENANT = "99999999-9999-4999-8999-999999999995";
    const PARTY = "99999999-9999-4999-8999-999999999996";
    const INTAKE = "99999999-9999-4999-8999-99999999999a";

    const { deleteUser, rpc } = mockAccounts({
      accounts: [PLAIN],
      profileTenants: { [PLAIN]: TENANT },
      links: { [PLAIN]: [{ party_id: PARTY, tenant_id: LINK_TENANT }] },
      donorless: { [`${LINK_TENANT}/${PLAIN}`]: [INTAKE] },
      named: [],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: PLAIN, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("actor_gifts_without_donor", {
      p_tenant_id: LINK_TENANT,
      p_user_id: PLAIN,
    });
  });

  it("AL-2681 part C-2b: deletes an account whose links and donorless intakes name no gift", async () => {
    const TENANT = "99999999-9999-4999-8999-999999999997";
    const PARTY = "99999999-9999-4999-8999-999999999998";

    const { deleteUser, rpc } = mockAccounts({
      accounts: [PLAIN],
      profileTenants: { [PLAIN]: TENANT },
      links: { [PLAIN]: [{ party_id: PARTY, tenant_id: TENANT }] },
      named: [],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, deletedIds: [PLAIN] });
    expect(body.retained).toBeUndefined();
    expect(deleteUser).toHaveBeenCalledWith(PLAIN);
    expect(rpc.mock.calls).toEqual([
      ["user_membership_tenants", { p_user_id: PLAIN }],
      ["actor_gifts_without_donor", { p_tenant_id: TENANT, p_user_id: PLAIN }],
    ]);
  });

  it("A9: retains a demo account with legacy profile_id missionary or donor giving history even when account_links is empty", async () => {
    const LEGACY_DONOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const LEGACY_WORKER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

    const { deleteUser } = mockAccounts({
      accounts: [LOCKED, PLAIN],
      legacyDonors: { [LOCKED]: LEGACY_DONOR },
      legacyMissionaries: { [PLAIN]: LEGACY_WORKER },
      named: [
        { table: "donations", column: "donor_id", id: LEGACY_DONOR },
        { table: "staged_gifts", column: "missionary_id", id: LEGACY_WORKER },
      ],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [
        { id: LOCKED, reason: "giving history" },
        { id: PLAIN, reason: "giving history" },
      ],
    });
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("A9: retains a demo account whose donorless intake belongs to its profile tenant when memberships and account_links are both empty", async () => {
    const LEGACY_TENANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    const INTAKE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";

    const { deleteUser, rpc } = mockAccounts({
      accounts: [PLAIN],
      legacyProfileTenants: { [PLAIN]: LEGACY_TENANT },
      donorless: { [`${LEGACY_TENANT}/${PLAIN}`]: [INTAKE] },
      named: [],
    });

    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      deletedCount: 0,
      retained: [{ id: PLAIN, reason: "giving history" }],
    });
    expect(deleteUser).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("actor_gifts_without_donor", {
      p_tenant_id: LEGACY_TENANT,
      p_user_id: PLAIN,
    });
  });

  it("fails the run with a sanitized error when an account without giving history could not be deleted (AL-2671)", async () => {
    mockAdmin({ failPlain: true });
    const res = await route.POST(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());
    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.errors).toEqual([
      { id: PLAIN, error: "Failed to delete demo user." },
    ]);
  });
});
