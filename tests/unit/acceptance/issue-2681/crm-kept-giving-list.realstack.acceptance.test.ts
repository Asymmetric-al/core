import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ANONYMOUS_HIDDEN,
  ANONYMOUS_SEEN,
  FIGURES,
  GIVING_SORTS,
  crmKeptGivingKit,
} from "./crm-kept-giving-kit";
import { steadiest } from "../shared/steady-blocks";
import { crmListClient } from "./crm-list-client";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  requiredFixture,
} from "./wp8a-rest2a-harness";

const SEES_ANONYMOUS = new Set(["finance", "admin"]);

const OTHER_SORTS = [
  { sort: "updatedAt", dir: "desc", order: "updatedAt desc" },
  { sort: "name", dir: "asc", order: "name asc" },
] as const;

const KEPT_INDEXES = {
  lifetimeGiving: "crm_donor_giving_given_idx",
  lastGiftAt: "crm_donor_giving_last_gift_idx",
} as const;

const PAGE_BUFFERS = 2000;

const PAGE_GROWTH_BUFFERS = 300;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-41: the CRM people list sorts by lifetime given and last gift from kept rows, and its search totals one page, with the figures, the people and the order it showed before",
  { timeout: 600_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const {
      figures,
      donor,
      post,
      world,
      usd,
      member,
      team,
      walk,
      postedLineList,
      people,
      seedDonors,
      seedGifts,
      analyze,
      measured,
    } = crmKeptGivingKit(db);

    it("shows every staff role the same people, lifetime given, last gift and order as the posted-line list, page by page, and no one of another organization", () =>
      inTx(db, async () => {
        const { A, B, ids, idsB } = await people();

        for (const [name, who] of await team(A)) {
          for (const { sort, dir } of GIVING_SORTS) {
            const listed = await walk(who, { sort, dir }, 4);

            expect(figures(ids, listed), `${name} ${sort} ${dir}`).toEqual({
              ...FIGURES,
              ...(SEES_ANONYMOUS.has(name) ? ANONYMOUS_SEEN : ANONYMOUS_HIDDEN),
            });
            expect(listed, `${name} ${sort} ${dir}`).toEqual(
              await postedLineList(who, `${sort} ${dir}`),
            );
          }
        }

        for (const [name, who] of await team(B)) {
          for (const { sort, dir } of GIVING_SORTS) {
            const listed = await walk(who, { sort, dir }, 4);

            expect(
              figures(idsB, listed),
              `${name} of the second organization`,
            ).toEqual({
              same: [124_455, "2026-12-12T00:00:00.000Z"],
              none: [0, null],
            });
            expect(listed).toEqual(await postedLineList(who, `${sort} ${dir}`));
          }
        }
      }));

    it("keeps the people, figures and order of the posted-line readers under a search, a status, a tag and a portal filter, in every sort the list offers with them", () =>
      inTx(db, async () => {
        const { A } = await people();
        const found = "public.search_crm_donors($1, $2)";
        const all = "public.crm_donors_list($1)";
        const lapsed = "status IN ('lapsed', 'Lapsed')";

        const cases = [
          [{ q: "LEGACY" }, "true", found, ["legacy"], 3],
          [{ q: "e", status: "lapsed" }, lapsed, found, ["e"], 2],
          [{ q: "%" }, "true", found, ["%"], 0],
          [{ status: "lapsed" }, lapsed, all, [], 2],
          [{ tag: "partner" }, "tags && '{partner}'", all, [], 1],
          [{ hasPortal: "true" }, "profile_id IS NOT NULL", all, [], 1],
          [{ hasPortal: "false" }, "profile_id IS NULL", all, [], 16],
        ] as const;

        for (const who of [
          await member(A, "staff", "finance"),
          await member(A, "staff", "development"),
        ]) {
          for (const [query, where, source, params, count] of cases) {
            const sorts = [
              ...GIVING_SORTS.map(({ sort, dir }) => ({
                sort,
                dir,
                order: `${sort} ${dir}` as const,
                reader: "crm_donors_by_giving",
              })),
              ...("q" in query || "hasPortal" in query ? OTHER_SORTS : []).map(
                (other) => ({ ...other, reader: "crm_donor_rows" }),
              ),
            ];

            for (const { sort, dir, order, reader } of sorts) {
              const listed = await walk(
                who,
                { ...query, sort, dir },
                2,
                reader,
              );

              expect(listed).toHaveLength(count);
              expect(listed, `${JSON.stringify(query)} ${order}`).toEqual(
                await postedLineList(who, order, where, source, [...params]),
              );
            }
          }
        }
      }));

    it("neither repeats nor drops a person when gifts post between two pages: who gave stays or moves ahead, everyone else keeps their place", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const finance = await member(w.A, "staff", "finance");
        const order: string[] = [];

        for (const [n, cents] of [900, 800, 700, 700, 600, 500].entries()) {
          const id = await donor(w.A, `Giver ${n}`);
          await post(w.A, books, id, `2026-03-0${9 - n}`, [{ amount: cents }]);
          order.push(id);
        }

        const quiet = await donor(w.A, "Never Gave");

        for (const { sort, dir } of GIVING_SORTS) {
          await db.query("SAVEPOINT page_one");
          const list = crmListClient(db, finance);
          const page = { sort, dir, limit: "3" };
          const before = await postedLineList(finance, `${sort} ${dir}`);
          const first = await list.page(page);
          expect(first.rows.map((row) => row.id)).toEqual(
            before.slice(0, 3).map((row) => row.id),
          );

          const top = before[0]?.id;
          const [stays, jumps] = before.slice(4).map((row) => row.id);

          await post(w.A, books, requiredFixture(top), "2026-03-01", [
            { amount: 1 },
          ]);
          await post(w.A, books, requiredFixture(stays), "2026-02-01", [
            { amount: 1 },
          ]);

          if (dir === "desc") {
            await post(w.A, books, requiredFixture(jumps), "2026-04-01", [
              { amount: 5000 },
            ]);
          }

          const rest: string[] = [];
          let after = first.nextCursor;

          while (after) {
            const next = await list.page(page, after);
            rest.push(...next.rows.map((row) => row.id));
            after = next.nextCursor;
          }

          const expected = (await postedLineList(finance, `${sort} ${dir}`))
            .map((row) => row.id)
            .filter(
              (id) =>
                !before.slice(0, 3).some((row) => row.id === id) &&
                (dir === "asc" || id !== jumps),
            );

          expect(rest, `${sort} ${dir}`).toEqual(expected);
          expect(rest).toHaveLength(dir === "desc" ? 3 : 4);
          expect([...order, quiet]).toEqual(expect.arrayContaining(rest));
          await db.query("ROLLBACK TO SAVEPOINT page_one");
        }
      }));

    it("shows a donor, a worker and staff of another organization no one", () =>
      inTx(db, async () => {
        const { A, B } = await people();

        const outsiders = [
          await member(A, "donor", null),
          await member(A, "missionary", null),
          {
            ...(await member(B, "staff", "finance", true)),
            tenant: A.tenant,
          },
        ];

        for (const who of outsiders) {
          for (const { sort, dir } of GIVING_SORTS) {
            await expect(walk(who, { sort, dir }, 50)).resolves.toEqual([]);
          }

          await expect(
            walk(who, { q: "Gift" }, 50, "crm_donor_rows"),
          ).resolves.toEqual([]);
        }
      }));

    it("reads a page sorted by lifetime given or by last gift through the kept rows' sort index, without one posted gift, in buffers that do not move when both organizations' histories grow tenfold", async () => {
      const sizes = (giftsEach: number) =>
        inTx(db, async () => {
          const w = await world();
          const finance = await member(w.A, "staff", "finance");
          const development = await member(w.A, "staff", "development");

          for (const [side, givers] of [
            [w.A, 300],
            [w.B, 100],
          ] as const) {
            await seedDonors(side, givers * 10, "Kept Reader");
            await seedGifts(side, await usd(side), givers, giftsEach);
          }

          await analyze();
          const pages = [];

          const steady = (who: typeof finance, query: Record<string, string>) =>
            steadiest(
              async () => {
                const page = await measured(who, query);

                expect(
                  page.history,
                  `reads no posted gift: ${page.detail}`,
                ).toBe(0);

                return page;
              },
              (page) => page.buffers,
            );

          for (const { sort, dir } of GIVING_SORTS) {
            pages.push(
              {
                label: `finance ${sort} ${dir}`,
                index: KEPT_INDEXES[sort],
                ...(await steady(finance, { sort, dir })),
              },
              {
                label: `development ${sort} ${dir}`,
                index: KEPT_INDEXES[sort].replace("giving_", "giving_named_"),
                ...(await steady(development, { sort, dir })),
              },
            );
          }

          return pages;
        });

      const small = await sizes(1);
      const large = await sizes(10);

      for (const [n, page] of large.entries()) {
        const { label, detail } = page;
        const before = requiredFixture(small[n]);

        expect(page.rows, label).toHaveLength(50);
        expect(before.indexes, `${label}: ${before.detail}`).toContain(
          page.index,
        );
        expect(page.indexes, `${label}: ${detail}`).toContain(page.index);
        expect(page.buffers, `${label}: ${detail}`).toBeLessThan(PAGE_BUFFERS);
        expect(
          page.buffers - before.buffers,
          `${label} stays flat: ${before.detail} -> ${detail}`,
        ).toBeLessThan(PAGE_GROWTH_BUFFERS);
      }
    });

    it("totals at most the page and one more person when a search matches far more, and lists the people and figures the old search listed", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const booksB = await usd(w.B);
        const finance = await member(w.A, "staff", "finance");
        await seedDonors(w.A, 300, "Common Surname");
        await seedDonors(w.B, 300, "Common Surname");
        await seedGifts(w.A, books, 300, 1);
        await seedGifts(w.B, booksB, 300, 1);
        await analyze();

        for (const { sort, dir, order } of OTHER_SORTS) {
          const page = await measured(finance, {
            q: "common",
            sort,
            dir,
            limit: "20",
          });

          expect(page.totalled, page.detail).toBeGreaterThan(0);
          expect(page.totalled, page.detail).toBeLessThanOrEqual(21);

          expect(page.rows).toEqual(
            (
              await postedLineList(
                finance,
                order,
                "true",
                "public.search_crm_donors($1, $2)",
                ["common"],
              )
            ).slice(0, 20),
          );
        }
      }));
  },
);
