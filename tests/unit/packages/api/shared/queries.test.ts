import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findWorkspaceRecord,
  findOwnDonor,
  findProfileById,
  findProfileByUserId,
  linkedLoginsByParty,
} from "../../../../../packages/api/src/shared/queries";
import { TENANT_MEMBER_PAGE_SIZE } from "../../../../../packages/api/src/shared/tenant-members";
import {
  StrictTableQuery,
  strictTableClient,
} from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  memberPages,
  memberRow,
} from "../../../../fixtures/fake-service-client";

function donorReader<Row extends JsonObject>(
  tables: ReturnType<typeof strictTableClient<Row>>,
) {
  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const query = tables.from(pathname.slice("/rest/v1/".length));

    for (const [column, term] of searchParams) {
      if (column === "select") {
        query.select(term);
      } else if (column === "order") {
        const [field, direction] = term.split(".");

        if (!field) {
          throw new Error("Missing donor order column");
        }

        query.order(field, { ascending: direction !== "desc" });
      } else if (column === "limit") {
        query.limit(Number(term));
      } else if (term.startsWith("eq.")) {
        query.eq(column, term.slice(3));
      } else if (term.startsWith("in.(")) {
        query.in(column, term.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected donor filter ${column}`);
      }
    }

    const { data, error } = await query;

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  });

  return { client, calls: tables.calls };
}

function createSingleChainMock(result: {
  data: { id: string } | null;
  error: { message: string } | null;
}) {
  const single = vi.fn().mockResolvedValue(result);
  const eq = vi.fn().mockReturnThis();
  const select = vi.fn().mockReturnThis();
  const query = { select, eq, single };
  const from = vi.fn().mockReturnValue(query);
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  const supabase = { from, rpc };

  return { supabase, from, query, select, eq, single, rpc };
}

/**
 * AL-2675 (WP2a sweep; NR-68): the profile lookups decide tenant membership
 * through `tenant_member_profiles`, never by filtering profiles on
 * `tenant_id`; the old assertions on that filter become assertions on the
 * membership read and on profiles read by id alone.
 */
const memberRead = (args: { p_profile_ids?: string[] }) => [
  "tenant_member_profiles",
  {
    p_tenant_id: "tenant-1",
    p_profile_ids: null,
    p_user_ids: null,
    p_include_revoked: false,
    p_role: null,
    p_tenant_admin: null,
    p_after_membership_id: null,
    p_limit: TENANT_MEMBER_PAGE_SIZE,
    ...args,
  },
];

describe("api/shared/queries", () => {
  // Council round 1 on WP2a, F12: every caller passes the signed-in person's
  // login, whose membership the resolver has checked, so the lookup reads no
  // membership again and filters profiles on user_id alone.
  it("returns the signed-in person's profile id by login, reading no membership again", async () => {
    const result = { data: { id: "profile-1" }, error: null };
    const mock = createSingleChainMock(result);

    const response = await findProfileByUserId(
      mock.supabase as never,
      "user-1",
    );

    expect(response).toEqual(result);
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.from).toHaveBeenCalledWith("profiles");
    expect(mock.select).toHaveBeenCalledWith("id");
    expect(mock.eq.mock.calls).toEqual([["user_id", "user-1"]]);
    expect(mock.single).toHaveBeenCalledOnce();
  });

  it("returns null data when profile is not found", async () => {
    const result = { data: null, error: { message: "No rows found" } };
    const mock = createSingleChainMock(result);
    mock.rpc.mockImplementation(
      memberPages([memberRow({ profileId: "profile-404" })]),
    );

    const response = await findProfileById(
      mock.supabase as never,
      "profile-404",
      "tenant-1",
    );

    expect(response).toEqual(result);
    expect(mock.rpc).toHaveBeenCalledWith(
      ...memberRead({ p_profile_ids: ["profile-404"] }),
    );
    expect(mock.from).toHaveBeenCalledWith("profiles");
    expect(mock.select).toHaveBeenCalledWith("*");
    expect(mock.eq.mock.calls).toEqual([["id", "profile-404"]]);
  });

  const person = { userId: "user-1", tenantId: "tenant-1" };

  const link = (tenant_id: string, user_id: string, party_id: string) => ({
    tenant_id,
    user_id,
    party_id,
  });

  const donorRow = (
    id: string,
    tenant_id: string,
    party_id: string | null,
    extra: { profile_id?: string } = {},
  ) => ({ id, tenant_id, party_id, name: `name of ${id}`, ...extra });

  const elsewhere = {
    links: [link("tenant-2", "user-1", "party-elsewhere")],
    donors: [donorRow("donor-elsewhere", "tenant-2", "party-elsewhere")],
  };

  type LookupRow = ReturnType<typeof link> | ReturnType<typeof donorRow>;

  const world = (
    links: ReturnType<typeof link>[],
    donors: ReturnType<typeof donorRow>[],
  ) =>
    donorReader(
      strictTableClient<LookupRow>({
        account_links: [...elsewhere.links, ...links],
        donors: [...elsewhere.donors, ...donors],
      }),
    );

  it("finds the signed-in person's own donor through their own account link and its Party in the tenant: another login's donor there, a donor naming the login by the retired profile_id, and the login's link in another organization never answer", async () => {
    const reader = world(
      [
        link("tenant-1", "user-1", "party-1"),
        link("tenant-1", "user-2", "party-2"),
      ],
      [
        donorRow("donor-1", "tenant-1", "party-1"),
        donorRow("donor-2", "tenant-1", "party-2"),
        donorRow("donor-legacy", "tenant-1", null, { profile_id: "user-1" }),
      ],
    );

    await expect(
      findOwnDonor(reader.client, person, "id, name"),
    ).resolves.toEqual({
      status: "found",
      donor: { id: "donor-1", name: "name of donor-1" },
    });
    await expect(
      findOwnDonor(reader.client, { ...person, userId: "user-2" }),
    ).resolves.toEqual({ status: "found", donor: { id: "donor-2" } });
  });

  it("answers none, reading no donor, for a login with no account link in the tenant, although another login's lone link there names a donor and the login's own link in another organization names one", async () => {
    const reader = world(
      [link("tenant-1", "user-2", "party-2")],
      [donorRow("donor-2", "tenant-1", "party-2")],
    );

    await expect(findOwnDonor(reader.client, person)).resolves.toEqual({
      status: "none",
    });
    expect(reader.calls).toEqual(["from:account_links"]);
  });

  it("answers none for a link whose Party has a donor only in another organization, and multiple, naming neither, for two donors on one Party, while another login is linked in the tenant", async () => {
    const otherLogin = link("tenant-1", "user-2", "party-2");
    const otherDonor = donorRow("donor-2", "tenant-1", "party-2");
    await expect(
      findOwnDonor(
        world(
          [link("tenant-1", "user-1", "party-elsewhere"), otherLogin],
          [otherDonor],
        ).client,
        person,
      ),
    ).resolves.toEqual({ status: "none" });
    await expect(
      findOwnDonor(
        world(
          [link("tenant-1", "user-1", "party-1"), otherLogin],
          [
            donorRow("donor-1", "tenant-1", "party-1"),
            donorRow("donor-1b", "tenant-1", "party-1"),
            otherDonor,
          ],
        ).client,
        person,
      ),
    ).resolves.toEqual({ status: "multiple" });
  });

  it("answers none for a relinked login whose new Party has no donor, although the old Party's donor still names the login by its legacy profile reference and another login now owns it", async () => {
    const reader = world(
      [
        link("tenant-1", "user-1", "party-new"),
        link("tenant-1", "user-2", "party-old"),
      ],
      [
        donorRow("donor-old", "tenant-1", "party-old", {
          profile_id: "user-1",
        }),
      ],
    );

    await expect(findOwnDonor(reader.client, person)).resolves.toEqual({
      status: "none",
    });
    await expect(
      findOwnDonor(reader.client, { ...person, userId: "user-2" }),
    ).resolves.toEqual({ status: "found", donor: { id: "donor-old" } });
  });

  it("throws when the link or the donor read fails", async () => {
    const tables = {
      account_links: [link("tenant-1", "user-1", "party-1")],
      donors: [donorRow("donor-1", "tenant-1", "party-1")],
    };

    await expect(
      findOwnDonor(
        donorReader(
          strictTableClient<LookupRow>(tables, {
            failures: { account_links: { message: "link down" } },
          }),
        ).client,
        person,
      ),
    ).rejects.toThrow("link down");
    await expect(
      findOwnDonor(
        donorReader(
          strictTableClient<LookupRow>(tables, {
            failures: { donors: { message: "donors down" } },
          }),
        ).client,
        person,
      ),
    ).rejects.toThrow("donors down");
  });

  it("reads the caller's worker row through caller-token missionary_own_workspace_record (AL-2677 WP4b Wave 2A)", async () => {
    const result = { data: { id: "missionary-1" }, error: null };
    const mock = createSingleChainMock(result);

    mock.rpc.mockReturnValue({ ...mock.query, maybeSingle: mock.single });
    const response = await findWorkspaceRecord(mock.supabase as never);

    expect(response).toEqual(result);
    expect(mock.rpc).toHaveBeenCalledWith("missionary_own_workspace_record");
    expect(mock.select).toHaveBeenCalledWith(
      "id, bio, tagline, location, phone, cover_url, social_links",
    );
  });
});

describe("api/shared/queries linkedLoginsByParty (AL-2678 WP5-Expand)", () => {
  const link = (tenant_id: string, party_id: string, user_id: string) => ({
    tenant_id,
    party_id,
    user_id,
  });

  function linksClient(rows: ReturnType<typeof link>[]) {
    const chunks = vi.spyOn(StrictTableQuery.prototype, "in");

    return {
      ...donorReader(strictTableClient({ account_links: rows })),
      chunks: () => chunks.mock.calls.map(([, ids]) => [...ids]),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names a Party's login only while it is the Party's sole account link in the organization, as the SQL readers do; another organization's link never names a login nor hides one", async () => {
    const mock = linksClient([
      link("tenant-1", "party-sole", "user-sole"),
      link("tenant-1", "party-shared", "user-a"),
      link("tenant-1", "party-shared", "user-b"),
      link("tenant-2", "party-sole", "user-elsewhere"),
      link("tenant-2", "party-foreign", "user-foreign"),
      link("tenant-2", "party-none", "user-foreign"),
    ]);

    const logins = await linkedLoginsByParty(mock.client, "tenant-1", [
      "party-sole",
      "party-shared",
      "party-none",
      "party-foreign",
      "party-sole",
    ]);

    expect([...logins]).toEqual([["party-sole", "user-sole"]]);
    expect(mock.calls).toEqual(["from:account_links"]);
    expect(mock.chunks()).toEqual([
      ["party-sole", "party-shared", "party-none", "party-foreign"],
    ]);
  });

  it("reads the links in chunks of 150 Parties", async () => {
    const parties = Array.from({ length: 151 }, (_, i) => `party-${i}`);

    const mock = linksClient([
      ...parties.map((party) => link("tenant-1", party, `user-${party}`)),
      link("tenant-2", "party-150", "user-elsewhere"),
    ]);

    const logins = await linkedLoginsByParty(mock.client, "tenant-1", parties);

    expect(mock.chunks().map((ids) => ids.length)).toEqual([150, 1]);
    expect(mock.calls).toEqual(["from:account_links", "from:account_links"]);
    expect(logins.size).toBe(151);
    expect(logins.get("party-150")).toBe("user-party-150");
  });
});
