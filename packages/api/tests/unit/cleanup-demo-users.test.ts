import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { offlineFetch } from "./offline-supabase";
import { strictTableClient } from "../fixtures/strict-table-client";
import { defined } from "../fixtures/defined";

/**
 * TDD — finding 06 Gap 1: the cleanup-demo-users endpoint deletes users via the
 * admin (RLS-bypass) client and middleware exempts /api/*. It MUST fail CLOSED:
 * if CRON_SECRET is unset/empty it must refuse, never fall through to deletion.
 */

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
});

afterEach(() => vi.unstubAllEnvs());

async function post(request: Request) {
  const route = await import("../../src/auth/cleanup-demo-users");

  return await route.POST(request);
}

const responseBody = z.looseObject({});

const membershipArgs = z.object({ p_user_id: z.string() });

const donorlessArgs = z.object({
  p_tenant_id: z.string(),
  p_user_id: z.string(),
});

test("exposes the destructive cleanup only as POST", async () => {
  const route = await import("../../src/auth/cleanup-demo-users");
  expect(Object.keys(route)).toEqual(["POST"]);
});

function req(headers?: HeadersInit): Request {
  return new Request("https://example.com/api/auth/cleanup-demo-users", {
    method: "POST",
    headers,
  });
}

function mockAdminNoUsers() {
  const requests = offlineFetch((url, request) => {
    expect(url.pathname).toBe("/auth/v1/admin/users");
    expect(request.method).toBe("GET");

    return Response.json({ users: [] });
  });

  return requests;
}

describe("api/auth/cleanup-demo-users — fail-closed auth (finding 06 Gap 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", undefined);
  });

  it("REFUSES and never touches the admin client when CRON_SECRET is unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "invalid-origin");
    const requests = mockAdminNoUsers();

    const res = await post(req());

    expect(res.status).toBe(503);
    expect(requests).toHaveLength(0);
    const { getAdminClient } = await import("@asym/database/supabase/admin");
    expect(getAdminClient).toThrow(/supabaseUrl/i);
    await expect(res.json()).resolves.toEqual({
      error: "Endpoint not configured",
    });
  });

  it("REFUSES when CRON_SECRET is an empty string", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "invalid-origin");
    vi.stubEnv("CRON_SECRET", "");
    const requests = mockAdminNoUsers();

    const res = await post(req({ authorization: "Bearer " }));

    expect(res.status).toBe(503);
    expect(requests).toHaveLength(0);
    const { getAdminClient } = await import("@asym/database/supabase/admin");
    expect(getAdminClient).toThrow(/supabaseUrl/i);
    await expect(res.json()).resolves.toEqual({
      error: "Endpoint not configured",
    });
  });

  it("returns 401 when CRON_SECRET is set but the token is missing or wrong", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const requests = mockAdminNoUsers();

    expect((await post(req())).status).toBe(401);
    expect((await post(req({ authorization: "Bearer wrong" }))).status).toBe(
      401,
    );
    expect(requests).toHaveLength(0);
  });

  it("PROCEEDS on the legitimate cron path (correct Bearer token)", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const requests = mockAdminNoUsers();

    const res = await post(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.deletedCount).toBe(0);
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });
});

describe("api/auth/cleanup-demo-users — accounts with giving history", () => {
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const LOCKED = "11111111-1111-4111-8111-111111111111";
  const PLAIN = "22222222-2222-4222-8222-222222222222";
  const MISSIONARY = "33333333-3333-4333-8333-333333333333";
  const LOCKED_PARTY = "33333333-3333-4333-8333-333333333330";
  const DEFAULT_TENANT = "11111111-1111-4111-8111-111111111110";

  function mockAccounts(spec: {
    accounts: string[];
    failPlain?: boolean;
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
    const deleteUser = vi.fn((id: string) =>
      id === LOCKED || spec.failPlain
        ? Response.json(
            { message: "Database error deleting user" },
            { status: 400 },
          )
        : Response.json({ id }),
    );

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

    const party = (id: string) =>
      spec.links?.[id]?.[0]?.party_id ?? synthParty(id);

    const moneyRows = (table: string) =>
      spec.named
        .filter((row) => row.table === table)
        .map((row) => ({ [row.column]: row.id }));

    const db = strictTableClient<Record<string, string>>({
      account_links: spec.accounts.flatMap((user_id) => {
        const explicit = spec.links?.[user_id] ?? [];

        if (explicit.length > 0) {
          return explicit.map((link) => ({ ...link, user_id }));
        }

        return spec.missionaries?.[user_id] || spec.donors?.[user_id]
          ? [
              {
                user_id,
                party_id: synthParty(user_id),
                tenant_id: DEFAULT_TENANT,
              },
            ]
          : [];
      }),
      profiles: Object.entries(spec.legacyProfileTenants ?? {}).map(
        ([id, tenant_id]) => ({ id, tenant_id }),
      ),
      missionaries: [
        ...Object.entries(spec.legacyMissionaries ?? {}).map(
          ([profile_id, id]) => ({ profile_id, id }),
        ),
        ...Object.entries(spec.missionaries ?? {}).map(([user, id]) => ({
          party_id: party(user),
          id,
        })),
      ],
      donors: [
        ...Object.entries(spec.legacyDonors ?? {}).map(([profile_id, id]) => ({
          profile_id,
          id,
        })),
        ...Object.entries(spec.donors ?? {}).map(([user, id]) => ({
          party_id: party(user),
          id,
        })),
        ...Object.entries(spec.partyDonors ?? {}).map(([party_id, id]) => ({
          party_id,
          id,
        })),
      ],
      donations: moneyRows("donations"),
      donor_pledges: moneyRows("donor_pledges"),
      staged_gifts: moneyRows("staged_gifts"),
      staged_gift_allocations: moneyRows("staged_gift_allocations"),
      donation_saga_outbox: moneyRows("donation_saga_outbox"),
    });

    offlineFetch(async (url, request) => {
      expect(request.headers.get("authorization")).toBe("Bearer offline-admin");

      if (url.pathname === "/auth/v1/admin/users" && request.method === "GET") {
        return Response.json({
          users: spec.accounts.map((id, n) => ({
            id,
            email: `demo-${n}@x.test`,
            created_at: old,
          })),
        });
      }

      if (
        request.method === "DELETE" &&
        url.pathname.startsWith("/auth/v1/admin/users/")
      ) {
        return deleteUser(defined(url.pathname.split("/").at(-1)));
      }

      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const result = await rpc(
          url.pathname.slice("/rest/v1/rpc/".length),
          await request.json(),
        );

        if (result.error) {
          throw new Error(result.error.message);
        }

        return Response.json(result.data);
      }

      const head = request.method === "HEAD";

      const query = db
        .from(url.pathname.replace("/rest/v1/", ""))
        .select(
          defined(url.searchParams.get("select")),
          head ? { count: "exact", head: true } : undefined,
        );

      for (const [column, filter] of url.searchParams) {
        if (column === "select") {
          continue;
        }

        if (filter.startsWith("eq.")) {
          query.eq(column, filter.slice(3));
        } else if (filter.startsWith("in.(") && filter.endsWith(")")) {
          query.in(column, filter.slice(4, -1).split(","));
        } else {
          throw new Error(`Unexpected filter ${filter}`);
        }
      }

      const { data, count } = await query;

      if (head) {
        z.string().includes("count=exact").parse(request.headers.get("prefer"));

        return new Response(null, {
          headers: { "content-range": `*/${defined(count)}` },
        });
      }

      return Response.json(data);
    });

    return { deleteUser, rpc };
  }

  function mockAdmin({ failPlain = false } = {}) {
    return mockAccounts({
      accounts: [LOCKED, PLAIN],
      missionaries: { [LOCKED]: MISSIONARY },
      links: {
        [LOCKED]: [{ party_id: LOCKED_PARTY, tenant_id: DEFAULT_TENANT }],
      },
      named: [{ table: "donations", column: "missionary_id", id: MISSIONARY }],
      failPlain,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "s3cret");
  });

  it("keeps a demo account whose missionary money named, says why, and deletes the rest", async () => {
    const { deleteUser } = mockAdmin();
    const res = await post(req({ authorization: "Bearer s3cret" }));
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

  it("keeps an account whose donor row a pledge names, and never deletes it", async () => {
    const DONOR = "44444444-4444-4444-8444-444444444444";

    const { deleteUser } = mockAccounts({
      accounts: [PLAIN],
      donors: { [PLAIN]: DONOR },
      named: [{ table: "donor_pledges", column: "donor_id", id: DONOR }],
    });

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

      const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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

    const res = await post(req({ authorization: "Bearer s3cret" }));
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
    const res = await post(req({ authorization: "Bearer s3cret" }));
    const body = responseBody.parse(await res.json());
    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.errors).toEqual([
      { id: PLAIN, error: "Failed to delete demo user." },
    ]);
  });
});
