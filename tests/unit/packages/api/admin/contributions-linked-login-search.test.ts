import { describe, expect, it } from "vitest";

import { donorIdsLinkedToMatchingLogins } from "../../../../../packages/api/src/admin/contributions/linked-login-search";

type Row = Record<string, string | null>;

type Result = { data: Row[]; error: null };

const MAX_ROWS = 1000;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function searchClient(tables: Record<string, Row[]>) {
  const reads: { table: string; ids: number | null }[] = [];

  return {
    reads,
    from(table: string) {
      const rows = tables[table];

      if (!rows) {
        throw new Error(`unknown table "${table}"`);
      }

      const filters: ((row: Row) => boolean)[] = [];
      let sortBy: string | null = null;
      let max = MAX_ROWS;
      let ids: number | null = null;

      const query = {
        select: () => query,
        eq(column: string, value: string) {
          filters.push((row) => row[column] === value);

          return query;
        },
        gt(column: string, value: string) {
          filters.push((row) => byText(row[column] ?? "", value) > 0);

          return query;
        },
        in(column: string, values: readonly string[]) {
          ids = values.length;
          filters.push((row) => values.includes(row[column] ?? ""));

          return query;
        },
        or(filter: string) {
          const terms = filter.split(",").map((part) => {
            const match = /^(\w+)\.ilike\.%(.*)%$/.exec(part);

            if (!match) {
              throw new Error(`unexpected or() part "${part}"`);
            }

            return [match[1]!, match[2]!.toLowerCase()] as const;
          });

          filters.push((row) =>
            terms.some(([column, term]) =>
              (row[column] ?? "").toLowerCase().includes(term),
            ),
          );

          return query;
        },
        order(column: string) {
          sortBy = column;

          return query;
        },
        limit(count: number) {
          max = Math.min(count, MAX_ROWS);

          return query;
        },
        then<A = Result, B = never>(
          resolve?: ((value: Result) => A | PromiseLike<A>) | null,
          reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
        ): PromiseLike<A | B> {
          reads.push({ table, ids });
          const kept = rows.filter((row) => filters.every((keep) => keep(row)));
          const column = sortBy;

          const sorted = column
            ? [...kept].sort((a, b) => byText(a[column] ?? "", b[column] ?? ""))
            : kept;

          return Promise.resolve({
            data: sorted.slice(0, max),
            error: null,
          } as Result).then(resolve, reject);
        },
      };

      return query;
    },
  };
}

const pad = (n: number) => String(n).padStart(4, "0");

function login(tenant: string, key: string, name: string, donor = true) {
  return {
    profile: { id: `user-${key}`, display_name: name, email: `${key}@x.test` },
    link: {
      tenant_id: tenant,
      user_id: `user-${key}`,
      party_id: `party-${key}`,
    },
    donor: donor
      ? { id: `donor-${key}`, tenant_id: tenant, party_id: `party-${key}` }
      : null,
  };
}

function client(people: ReturnType<typeof login>[]) {
  return searchClient({
    profiles: people.map((p) => p.profile),
    account_links: people.map((p) => p.link),
    donors: people.flatMap((p) => (p.donor ? [p.donor] : [])),
  });
}

describe("admin contributions search: donors linked to a matching login (AL-2678 WP5-Expand)", () => {
  it("finds this organization's linked donor although more than 200 other organizations' logins match the term, and never returns theirs", async () => {
    const mock = client([
      ...Array.from({ length: 450 }, (_, i) =>
        login("tenant-2", `a-${pad(i)}`, `Pat Foreign ${i}`),
      ),
      login("tenant-1", "m-other", "Sam Other"),
      login("tenant-1", "z-local", "Pat Local"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock as never, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-local"]);
  });

  it("pages the organization's links past one response and reads their profiles 150 ids at a time", async () => {
    const mock = client([
      ...Array.from({ length: 1200 }, (_, i) =>
        login("tenant-1", `t-${pad(i)}`, `Sam ${i}`),
      ),
      login("tenant-1", "z-last", "Pat Last"),
      ...Array.from({ length: 30 }, (_, i) =>
        login("tenant-2", `a-${pad(i)}`, `Pat Foreign ${i}`),
      ),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock as never, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-last"]);
    expect(
      mock.reads.filter((r) => r.table === "profiles").map((r) => r.ids),
    ).toEqual([150, 150, 150, 150, 150, 150, 100, 150, 51]);
  });

  it("keeps the result capped at 200 donors", async () => {
    const mock = client(
      Array.from({ length: 250 }, (_, i) =>
        login("tenant-1", `p-${pad(i)}`, `Pat ${i}`),
      ),
    );

    const found = await donorIdsLinkedToMatchingLogins(
      mock as never,
      "tenant-1",
      "pat",
    );

    expect(found).toHaveLength(200);
    expect(new Set(found).size).toBe(200);
    expect(found.every((id) => id.startsWith("donor-p-"))).toBe(true);
  });

  it("counts donors, not Parties: 200 matching logins whose Parties hold no donor do not hide a later matching donor", async () => {
    const mock = client([
      ...Array.from({ length: 200 }, (_, i) =>
        login("tenant-1", `w-${pad(i)}`, `Pat Worker ${i}`, false),
      ),
      login("tenant-1", "z-donor", "Pat Donor"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock as never, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-z-donor"]);
  });

  it("returns a donor once when two matching logins on different pages link its Party", async () => {
    const shared = login("tenant-1", "a-shared", "Pat Shared");
    const second = login("tenant-1", "z-shared", "Pat Shared Too", false);

    const mock = client([
      shared,
      ...Array.from({ length: 1000 }, (_, i) =>
        login("tenant-1", `t-${pad(i)}`, `Sam ${i}`),
      ),
      { ...second, link: { ...second.link, party_id: shared.link.party_id } },
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock as never, "tenant-1", "pat"),
    ).resolves.toEqual(["donor-a-shared"]);
  });

  it("returns nothing when no login of the organization matches", async () => {
    const mock = client([
      login("tenant-1", "m-other", "Sam Other"),
      login("tenant-2", "a-0001", "Pat Foreign"),
    ]);

    await expect(
      donorIdsLinkedToMatchingLogins(mock as never, "tenant-1", "pat"),
    ).resolves.toEqual([]);
  });
});
