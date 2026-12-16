import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findWorkspaceRecord,
  findOwnDonor,
  findProfileById,
  findProfileByUserId,
  linkedLoginsByParty,
  missionariesWithLoginProfiles,
} from "../../../../../packages/api/src/shared/queries";
import { TENANT_MEMBER_PAGE_SIZE } from "../../../../../packages/api/src/shared/tenant-members";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  StrictTableQuery,
  strictTableClient,
} from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  memberPages,
  memberRow,
} from "../../../../fixtures/fake-service-client";

function createSingleChainMock<T>(result: {
  data: T | null;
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
const memberRead = (args: Record<string, unknown>) => [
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
    extra: Record<string, unknown> = {},
  ) => ({ id, tenant_id, party_id, name: `name of ${id}`, ...extra });

  const elsewhere = {
    links: [link("tenant-2", "user-1", "party-elsewhere")],
    donors: [donorRow("donor-elsewhere", "tenant-2", "party-elsewhere")],
  };

  const world = (
    links: ReturnType<typeof link>[],
    donors: ReturnType<typeof donorRow>[],
  ) =>
    strictTableClient({
      account_links: [...elsewhere.links, ...links],
      donors: [...elsewhere.donors, ...donors],
    });

  it("finds the signed-in person's own donor through their own account link and its Party in the tenant: another login's donor there, a donor naming the login by the retired profile_id, and the login's link in another organization never answer", async () => {
    const client = world(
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
      findOwnDonor(client as never, person, "id, name"),
    ).resolves.toEqual({
      status: "found",
      donor: { id: "donor-1", name: "name of donor-1" },
    });
    await expect(
      findOwnDonor(client as never, { ...person, userId: "user-2" }),
    ).resolves.toEqual({ status: "found", donor: { id: "donor-2" } });
  });

  it("answers none, reading no donor, for a login with no account link in the tenant, although another login's lone link there names a donor and the login's own link in another organization names one", async () => {
    const client = world(
      [link("tenant-1", "user-2", "party-2")],
      [donorRow("donor-2", "tenant-1", "party-2")],
    );

    await expect(findOwnDonor(client as never, person)).resolves.toEqual({
      status: "none",
    });
    expect(client.calls).toEqual(["from:account_links"]);
  });

  it("answers none for a link whose Party has a donor only in another organization, and multiple, naming neither, for two donors on one Party, while another login is linked in the tenant", async () => {
    const otherLogin = link("tenant-1", "user-2", "party-2");
    const otherDonor = donorRow("donor-2", "tenant-1", "party-2");
    await expect(
      findOwnDonor(
        world(
          [link("tenant-1", "user-1", "party-elsewhere"), otherLogin],
          [otherDonor],
        ) as never,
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
        ) as never,
        person,
      ),
    ).resolves.toEqual({ status: "multiple" });
  });

  it("answers none for a relinked login whose new Party has no donor, although the old Party's donor still names the login by its legacy profile reference and another login now owns it", async () => {
    const client = world(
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

    await expect(findOwnDonor(client as never, person)).resolves.toEqual({
      status: "none",
    });
    await expect(
      findOwnDonor(client as never, { ...person, userId: "user-2" }),
    ).resolves.toEqual({ status: "found", donor: { id: "donor-old" } });
  });

  it("throws when the link or the donor read fails", async () => {
    const tables = {
      account_links: [link("tenant-1", "user-1", "party-1")],
      donors: [donorRow("donor-1", "tenant-1", "party-1")],
    };

    await expect(
      findOwnDonor(
        strictTableClient(tables, {
          failures: { account_links: { message: "link down" } },
        }) as never,
        person,
      ),
    ).rejects.toThrow("link down");
    await expect(
      findOwnDonor(
        strictTableClient(tables, {
          failures: { donors: { message: "donors down" } },
        }) as never,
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
      client: strictTableClient({ account_links: rows }),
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

    const logins = await linkedLoginsByParty(mock.client as never, "tenant-1", [
      "party-sole",
      "party-shared",
      "party-none",
      "party-foreign",
      "party-sole",
    ]);

    expect([...logins]).toEqual([["party-sole", "user-sole"]]);
    expect(mock.client.calls).toEqual(["from:account_links"]);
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

    const logins = await linkedLoginsByParty(
      mock.client as never,
      "tenant-1",
      parties,
    );

    expect(mock.chunks().map((ids) => ids.length)).toEqual([150, 1]);
    expect(mock.client.calls).toEqual([
      "from:account_links",
      "from:account_links",
    ]);
    expect(logins.size).toBe(151);
    expect(logins.get("party-150")).toBe("user-party-150");
  });
});

describe("api/shared/queries missionariesWithLoginProfiles", () => {
  type Row = Record<string, string | null>;

  const profile = (id: string, name: string) => ({
    id,
    user_id: id,
    display_name: name,
    full_name: `${name} Worker`,
    first_name: name,
    last_name: "Worker",
    email: `${id}@example.test`,
  });

  const tables = new Map<string, Row[]>([
    [
      "missionaries",
      [
        { tenant_id: "tenant-1", id: "worker-sole", party_id: "party-sole" },
        {
          tenant_id: "tenant-1",
          id: "worker-shared",
          party_id: "party-shared",
        },
        { tenant_id: "tenant-1", id: "worker-unlinked", party_id: null },
        {
          tenant_id: "tenant-1",
          id: "worker-nameless",
          party_id: "party-nameless",
        },
        {
          tenant_id: "tenant-2",
          id: "worker-elsewhere",
          party_id: "party-sole",
        },
      ],
    ],
    [
      "account_links",
      [
        { tenant_id: "tenant-1", party_id: "party-shared", user_id: "user-a" },
        { tenant_id: "tenant-1", party_id: "party-shared", user_id: "user-b" },
        {
          tenant_id: "tenant-2",
          party_id: "party-sole",
          user_id: "user-elsewhere",
        },
        {
          tenant_id: "tenant-1",
          party_id: "party-nameless",
          user_id: "user-nameless",
        },
        { tenant_id: "tenant-1", party_id: "party-sole", user_id: "user-sole" },
      ],
    ],
    [
      "profiles",
      [
        profile("user-a", "A"),
        profile("user-b", "B"),
        profile("user-elsewhere", "Elsewhere"),
        profile("user-sole", "Sole"),
      ],
    ],
  ]);

  const failure = {
    code: "XX000",
    message: "read down",
    details: null,
    hint: null,
  };

  function holds(row: Row, column: string, filter: string) {
    if (filter.startsWith("eq.")) {
      return row[column] === filter.slice("eq.".length);
    }

    return filter
      .slice("in.(".length, -1)
      .split(",")
      .includes(row[column] ?? "");
  }

  function answer(url: URL, failing: string | undefined): Response {
    const table = url.pathname.slice("/rest/v1/".length);
    const rows = tables.get(table);

    const filters = [...url.searchParams].filter(
      ([name]) => name !== "select" && name !== "order",
    );

    if (table === failing) {
      return Response.json(failure, { status: 400 });
    }

    if (
      !rows ||
      filters.some(
        ([, filter]) =>
          !filter.startsWith("eq.") &&
          !(filter.startsWith("in.(") && filter.endsWith(")")),
      )
    ) {
      return Response.json(
        { ...failure, message: `unmodelled read ${url.search}` },
        { status: 400 },
      );
    }

    const columns = (url.searchParams.get("select") ?? "").split(",");

    return Response.json(
      rows
        .filter((row) =>
          filters.every(([column, filter]) => holds(row, column, filter)),
        )
        .map((row) =>
          Object.fromEntries(
            columns.map((column) => [column, row[column] ?? null]),
          ),
        ),
    );
  }

  function labelsClient(failing?: string) {
    const requests: URL[] = [];

    const client = createFakeSupabaseClient((input) => {
      const url = postgrestRequestUrl(input);
      requests.push(url);

      return Promise.resolve(answer(url, failing));
    });

    return {
      client,
      reads: () =>
        requests.map((url) => ({
          table: url.pathname.slice("/rest/v1/".length),
          params: Object.fromEntries(url.searchParams),
        })),
    };
  }

  const label = (name: string, id: string) => ({
    display_name: name,
    full_name: `${name} Worker`,
    first_name: name,
    last_name: "Worker",
    email: `${id}@example.test`,
  });

  it("labels each worker read in the organization with the profile of its Party's sole login there, in the order the workers were read; a Party with two logins, a worker with no Party, a login with no profile and another organization's worker, link and profile name no one", async () => {
    const { client, reads } = labelsClient();

    await expect(
      missionariesWithLoginProfiles(client, "tenant-1", [
        "worker-sole",
        "worker-shared",
        "worker-unlinked",
        "worker-nameless",
        "worker-elsewhere",
      ]),
    ).resolves.toEqual({
      data: [
        { id: "worker-sole", profile: label("Sole", "user-sole") },
        { id: "worker-shared", profile: null },
        { id: "worker-unlinked", profile: null },
        { id: "worker-nameless", profile: null },
      ],
      error: null,
    });

    expect(reads()).toEqual([
      {
        table: "missionaries",
        params: {
          select: "id,party_id",
          tenant_id: "eq.tenant-1",
          id: "in.(worker-sole,worker-shared,worker-unlinked,worker-nameless,worker-elsewhere)",
        },
      },
      {
        table: "account_links",
        params: {
          select: "party_id,user_id",
          tenant_id: "eq.tenant-1",
          party_id: "in.(party-sole,party-shared,party-nameless)",
          order: "user_id.asc",
        },
      },
      {
        table: "profiles",
        params: {
          select: "id,display_name,full_name,first_name,last_name,email",
          id: "in.(user-nameless,user-sole)",
        },
      },
    ]);
  });

  it("labels another organization's worker by its own login there, and reads no profile when no worker read has a sole login", async () => {
    const elsewhere = labelsClient();

    await expect(
      missionariesWithLoginProfiles(elsewhere.client, "tenant-2", [
        "worker-elsewhere",
        "worker-sole",
      ]),
    ).resolves.toEqual({
      data: [
        {
          id: "worker-elsewhere",
          profile: label("Elsewhere", "user-elsewhere"),
        },
      ],
      error: null,
    });

    const unnamed = labelsClient();

    await expect(
      missionariesWithLoginProfiles(unnamed.client, "tenant-1", [
        "worker-shared",
        "worker-unlinked",
      ]),
    ).resolves.toEqual({
      data: [
        { id: "worker-shared", profile: null },
        { id: "worker-unlinked", profile: null },
      ],
      error: null,
    });
    expect(unnamed.reads().map(({ table }) => table)).toEqual([
      "missionaries",
      "account_links",
    ]);
  });

  it.each([
    ["missionaries", failure, ["missionaries"]],
    [
      "account_links",
      { message: "Failed to load account links: read down" },
      ["missionaries", "account_links"],
    ],
    ["profiles", failure, ["missionaries", "account_links", "profiles"]],
  ])(
    "answers no worker and the failure of the %s read, reading nothing after it",
    async (failing, error, read) => {
      const { client, reads } = labelsClient(failing);

      await expect(
        missionariesWithLoginProfiles(client, "tenant-1", ["worker-sole"]),
      ).resolves.toEqual({ data: [], error });
      expect(reads().map(({ table }) => table)).toEqual(read);
    },
  );
});
