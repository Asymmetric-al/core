import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import { donorIdsLinkedToMatchingLogins } from "../../../../../packages/api/src/admin/contributions/linked-login-search";

type Row = Record<string, string | null>;

const MAX_ROWS = 1000;

const byText = (a: string, b: string) => {
  if (a < b) {
    return -1;
  }

  return a > b ? 1 : 0;
};

type Login = {
  id: string;
  display_name: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email: string | null;
  liveIn: string[];
};

const trimmed = (value: string | null | undefined) => value?.trim() || null;

function directoryName(login: Login) {
  return (
    trimmed(login.display_name) ??
    trimmed(login.full_name) ??
    trimmed([login.first_name, login.last_name].filter(Boolean).join(" "))
  );
}

function sessionClient(
  sessionTenant: string,
  tables: { account_links: Row[]; donors: Row[] },
  logins: Login[],
  directoryTenant = sessionTenant,
) {
  const reads: { table: string; ids: number | null }[] = [];
  const directoryCalls: number[] = [];

  function directory(
    fn: string,
    args: { p_tenant_id: string; p_profile_ids: string[] },
  ) {
    if (fn !== "tenant_member_directory") {
      throw new Error(`unexpected rpc "${fn}"`);
    }

    if (args.p_tenant_id !== directoryTenant) {
      return {
        data: null,
        error: { code: "42501", message: "member directory refused" },
      };
    }

    if (args.p_profile_ids.length > 150) {
      return {
        data: null,
        error: { code: "22023", message: "at most 150 profile IDs" },
      };
    }

    directoryCalls.push(args.p_profile_ids.length);

    return {
      data: logins.flatMap((login) =>
        args.p_profile_ids.includes(login.id) &&
        login.liveIn.includes(args.p_tenant_id)
          ? [
              {
                profile_id: login.id,
                display_name: directoryName(login),
                email: login.email,
              },
            ]
          : [],
      ),
      error: null,
    };
  }

  const session = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table.startsWith("rpc/")) {
      const args = await parsePostgrestJsonBody(
        init,
        z.object({
          p_tenant_id: z.string(),
          p_profile_ids: z.array(z.string()),
        }),
      );

      const { data, error } = directory(table.slice(4), args);

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    }

    if (table !== "account_links" && table !== "donors") {
      throw new Error(`unexpected table "${table}"`);
    }

    let rows = tables[table].filter((row) => row.tenant_id === sessionTenant);
    let ids: number | null = null;

    for (const [column, filter] of searchParams) {
      if (filter.startsWith("eq.")) {
        rows = rows.filter((row) => row[column] === filter.slice(3));
      }

      if (filter.startsWith("gt.")) {
        rows = rows.filter(
          (row) => byText(row[column] ?? "", filter.slice(3)) > 0,
        );
      }

      if (filter.startsWith("in.(")) {
        const values = filter.slice(4, -1).split(",");
        ids = values.length;
        rows = rows.filter((row) => values.includes(row[column] ?? ""));
      }
    }

    reads.push({ table, ids });
    const column = searchParams.get("order")?.split(".")[0];

    if (column) {
      rows.sort((a, b) => byText(a[column] ?? "", b[column] ?? ""));
    }

    const limit = searchParams.get("limit");

    return Response.json(
      rows.slice(
        0,
        limit === null ? MAX_ROWS : Math.min(Number(limit), MAX_ROWS),
      ),
    );
  });

  return { reads, directoryCalls, session };
}

const pad = (n: number) => String(n).padStart(4, "0");

type Person = {
  login: Login;
  link: Row & { party_id: string };
  donor: Row | null;
};

function person(
  tenant: string,
  key: string,
  name: string,
  options: { donor?: boolean; login?: Partial<Login> } = {},
): Person {
  return {
    login: {
      id: `user-${key}`,
      display_name: name,
      email: `${key}@x.test`,
      liveIn: [tenant],
      ...options.login,
    },
    link: {
      tenant_id: tenant,
      user_id: `user-${key}`,
      party_id: `party-${key}`,
    },
    donor:
      options.donor === false
        ? null
        : { id: `donor-${key}`, tenant_id: tenant, party_id: `party-${key}` },
  };
}

function client(people: Person[], sessionTenant = "tenant-1") {
  return sessionClient(
    sessionTenant,
    {
      account_links: people.map((p) => p.link),
      donors: people.flatMap((p) => (p.donor ? [p.donor] : [])),
    },
    people.map((p) => p.login),
  );
}

describe("admin contributions search: donors linked to a matching login, read through the staff member directory (AL-2678 WP5-Expand; AL-2681 Q3 second ruling)", () => {
  it("finds this organization's linked donor although more than 200 other organizations' logins match the term, and never returns theirs", async () => {
    const mock = client([
      ...Array.from({ length: 450 }, (_, i) =>
        person("tenant-2", `a-${pad(i)}`, `Pat Foreign ${i}`),
      ),
      person("tenant-1", "m-other", "Sam Other"),
      person("tenant-1", "z-local", "Pat Local"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-local"]);
  });

  it("finds a login's name without its accents (FR-76)", async () => {
    const mock = client([
      person("tenant-1", "a", "Ana Quiñones"),
      person("tenant-1", "b", "Ana Quintero"),
      person("tenant-2", "c", "Eva Quiñones"),
    ]);

    for (const term of ["quinones", "Quiñones"]) {
      await expect(
        donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", term),
      ).resolves.toEqual(["donor-a"]);
    }
  });

  it("pages the organization's links past one response and asks the directory 150 ids at a time", async () => {
    const mock = client([
      ...Array.from({ length: 1200 }, (_, i) =>
        person("tenant-1", `t-${pad(i)}`, `Sam ${i}`),
      ),
      person("tenant-1", "z-last", "Pat Last"),
      ...Array.from({ length: 30 }, (_, i) =>
        person("tenant-2", `a-${pad(i)}`, `Pat Foreign ${i}`),
      ),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-last"]);
    expect(mock.directoryCalls).toEqual([
      150, 150, 150, 150, 150, 150, 100, 150, 51,
    ]);
    expect(mock.reads.some((read) => read.table === "profiles")).toBe(false);
  });

  it("keeps the result capped at 200 donors", async () => {
    const mock = client(
      Array.from({ length: 250 }, (_, i) =>
        person("tenant-1", `p-${pad(i)}`, `Pat ${i}`),
      ),
    );

    const found = await donorIdsLinkedToMatchingLogins(
      mock.session,
      "tenant-1",
      "pat",
    );

    expect(found).toHaveLength(200);
    expect(new Set(found).size).toBe(200);
    expect(found.every((id) => id.startsWith("donor-p-"))).toBe(true);
  });

  it("reads up to the room the caller gives, so the search can tell that more than 200 donors matched", async () => {
    const mock = client(
      Array.from({ length: 250 }, (_, i) =>
        person("tenant-1", `p-${pad(i)}`, `Pat ${i}`),
      ),
    );

    const found = await donorIdsLinkedToMatchingLogins(
      mock.session,
      "tenant-1",
      "pat",
      201,
    );

    expect(found).toHaveLength(201);
    expect(new Set(found).size).toBe(201);
  });

  it("counts donors, not Parties: 200 matching logins whose Parties hold no donor do not hide a later matching donor", async () => {
    const mock = client([
      ...Array.from({ length: 200 }, (_, i) =>
        person("tenant-1", `w-${pad(i)}`, `Pat Worker ${i}`, { donor: false }),
      ),
      person("tenant-1", "z-donor", "Pat Donor"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-donor"]);
  });

  it("returns a donor once when two matching logins on different pages link its Party", async () => {
    const shared = person("tenant-1", "a-shared", "Pat Shared");

    const second = person("tenant-1", "z-shared", "Pat Shared Too", {
      donor: false,
    });

    const mock = client([
      shared,
      ...Array.from({ length: 1000 }, (_, i) =>
        person("tenant-1", `t-${pad(i)}`, `Sam ${i}`),
      ),
      { ...second, link: { ...second.link, party_id: shared.link.party_id } },
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-a-shared"]);
  });

  it("returns nothing when no login of the organization matches", async () => {
    const mock = client([
      person("tenant-1", "m-other", "Sam Other"),
      person("tenant-2", "a-0001", "Pat Foreign"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual([]);
  });

  it("matches the directory email and the directory name, case-insensitively and literally", async () => {
    const mock = client([
      person("tenant-1", "by-email", "Sam Other", {
        login: { email: "PAT.Mail@X.test" },
      }),
      person("tenant-1", "by-full", "", {
        login: { display_name: null, full_name: "Pat Full" },
      }),
      person("tenant-1", "by-parts", "", {
        login: { display_name: " ", first_name: "Pat", last_name: "Parts" },
      }),
      person("tenant-1", "wildcard", "Pxt Wild"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-by-email", "donor-by-full", "donor-by-parts"]);
    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "p_t"),
    ).resolves.toEqual([]);
  });

  it("named difference (a): a login is no longer matched on a first, last or full name that its display name hides", async () => {
    const mock = client([
      person("tenant-1", "hidden", "Bobby", {
        login: {
          first_name: "Robert",
          last_name: "Hidden",
          full_name: "Robert Hidden",
        },
      }),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "robert"),
    ).resolves.toEqual([]);
    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "bobby"),
    ).resolves.toEqual(["donor-hidden"]);
  });

  it("named difference (b): a login with no live membership in the organization is no longer matched", async () => {
    const mock = client([
      person("tenant-1", "left", "Pat Left", { login: { liveIn: [] } }),
      person("tenant-1", "elsewhere", "Pat Elsewhere", {
        login: { liveIn: ["tenant-2"] },
      }),
      person("tenant-1", "stayed", "Pat Stayed"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock.session, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-stayed"]);
  });

  it("fails the search when the directory refuses, instead of answering fewer donors", async () => {
    const refused = sessionClient(
      "tenant-1",
      {
        account_links: [
          { tenant_id: "tenant-1", user_id: "user-z", party_id: "party-z" },
        ],
        donors: [{ id: "donor-z", tenant_id: "tenant-1", party_id: "party-z" }],
      },
      [
        {
          id: "user-z",
          display_name: "Pat Z",
          email: "z@x.test",
          liveIn: ["tenant-1"],
        },
      ],
      "tenant-2",
    );

    await expect(
      donorIdsLinkedToMatchingLogins(refused.session, "tenant-1", "pat"),
    ).rejects.toMatchObject({ status: 500 });
  });
});
