import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { GIVING_SORTS, crmKeptGivingKit } from "./crm-kept-giving-kit";
import { KEPT_GIVING } from "./crm-kept-giving-layer";
import { crmListClient } from "./crm-list-client";
import { main } from "../../../../scripts/db/backfill-donor-giving.mjs";
import { readInteger, readRow, readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  pidOf,
  refusal,
  requiredFixture,
  role,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";

const MIGRATION =
  "supabase/migrations/20270276230000_al2671_crm_kept_giving_list.sql";

const TABLES = [
  "private.crm_donor_giving",
  "private.crm_donor_giving_pending",
] as const;

const OWNER_FUNCTIONS = [
  ["private.crm_donor_last_designated_on(uuid,uuid,text,boolean)", false, "s"],
  ["private.crm_donor_giving_figures(uuid,uuid[])", false, "s"],
  ["private.refresh_crm_donor_giving(uuid,uuid[])", false, "v"],
  ["private.crm_donor_giving_after_donor_giving()", true, "v"],
  ["private.crm_donor_giving_after_donors()", true, "v"],
  ["private.crm_donor_giving_after_donor_update()", true, "v"],
  ["private.record_crm_donor_giving(uuid)", false, "v"],
] as const;

const STAFF_FUNCTIONS = [
  ["public.crm_donor_rows(uuid,text)", false, "s"],
  [
    "public.crm_donor_giving_keys(uuid,text,boolean,integer,text,uuid)",
    true,
    "s",
  ],
  [
    "public.crm_donors_by_giving(uuid,text,boolean,integer,text,uuid,text,text[],text[],text[],boolean)",
    false,
    "s",
  ],
] as const;

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const NOTHING_MISSING = {
  complete: true,
  missing_keys: "0",
  extra_keys: "0",
  unready_keys: "0",
  mismatched_keys: "0",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-41: the CRM list's kept rows follow every money command, are used only once recorded complete, and are closed to every request role",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const {
      figures,
      world,
      usd,
      donor,
      post,
      member,
      people,
      walk,
      postedLineList,
      stage,
      approve,
      autoPost,
      event,
      directCorrections,
      correct,
    } = crmKeptGivingKit(db);

    async function agreed(readers: Staff[], donorId: string) {
      const given: number[] = [];

      for (const who of readers) {
        for (const { sort, dir } of GIVING_SORTS) {
          const listed = await walk(who, { sort, dir }, 50);
          expect(listed, `${sort} ${dir}`).toEqual(
            await postedLineList(who, `${sort} ${dir}`),
          );
          given.push(
            requiredFixture(listed.find((row) => row.id === donorId)).given,
          );
        }
      }

      expect(new Set(given.slice(0, 4)).size).toBe(1);
      expect(new Set(given.slice(4)).size).toBe(1);

      return { all: given[0], named: given[4] };
    }

    async function record(tenant: string) {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT * FROM private.record_crm_donor_giving($1)",
        [tenant],
      );

      return readRow(rows[0]);
    }

    async function pending(tenant: string) {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT count(*)::int AS n FROM private.crm_donor_giving_pending WHERE tenant_id = $1",
        [tenant],
      );

      return readInteger(readRow(rows[0]).n) > 0;
    }

    async function targets(who: Staff, query: Record<string, string>) {
      const list = crmListClient(db, who);
      const page = await list.page(query);

      return {
        rows: page.rows.map((row) => ({
          id: row.id,
          given: row.lifetimeGiving,
          last: row.lastGiftAt,
        })),
        calls: list.calls.map((call) => call.target),
      };
    }

    it("shows the posted-line list's figures after a posting, an automatic posting, partial, failed and full refunds, a dispute lost and won, amount and anonymity corrections, an imported void and a change of the old totals", () =>
      inTx(db, async () => {
        const w = await world();

        const readers = [
          await member(w.A, "staff", "finance"),
          await member(w.A, "staff", "development"),
        ];

        const s = await stage(w.A, w.admin);
        const id = s.giver.id;
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 0,
          named: 0,
        });

        const gift = (await approve(s)).posted_gift_id;
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 9900,
          named: 9900,
        });

        const second = await stage(w.A, w.admin, { giver: s.giver });
        await autoPost(second);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 19_800,
          named: 19_800,
        });

        const refund = await event(s, "refund", "succeeded", 3000);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 16_830,
          named: 16_830,
        });
        await event(s, "refund", "failed", 3000, refund.id);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 19_800,
          named: 19_800,
        });
        await event(second, "refund", "succeeded", 10_000);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 9900,
          named: 9900,
        });

        const third = await stage(w.A, w.admin, {
          giver: s.giver,
          lines: [{ amount: 700 }],
        });

        await approve(third);
        const dispute = `dp_${randomUUID().replaceAll("-", "")}`;
        await event(third, "dispute", "lost", 700, dispute);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 9900,
          named: 9900,
        });
        await event(third, "dispute", "won", 700, dispute);
        await expect(agreed(readers, id)).resolves.toEqual({
          all: 10_600,
          named: 10_600,
        });

        await directCorrections(w.admin);
        await correct(w.admin, gift, "amount_correction", {
          amountCents: 6000,
        });
        const corrected = await agreed(readers, id);
        expect(corrected.all).toBeLessThan(10_600);
        expect(corrected.all).toBeGreaterThan(700);
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await expect(agreed(readers, id)).resolves.toEqual({
          all: corrected.all,
          named: 700,
        });
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: false,
        });
        await expect(agreed(readers, id)).resolves.toEqual(corrected);

        const imported = await post(
          w.A,
          await usd(w.A),
          id,
          "2026-12-30",
          [{ amount: 4200 }],
          { imported: true },
        );

        await expect(agreed(readers, id)).resolves.toMatchObject({
          all: requiredFixture(corrected.all) + 4200,
        });
        await correct(w.admin, imported.id, "imported_void", {});
        await expect(agreed(readers, id)).resolves.toEqual(corrected);

        await role(db, null);
        await db.query(
          "UPDATE public.donors SET total_given = 1000, last_gift_date = '2027-01-01T05:06:07Z' WHERE id = $1",
          [id],
        );
        await expect(agreed(readers, id)).resolves.toEqual({
          all: requiredFixture(corrected.all) + 1000,
          named: requiredFixture(corrected.named) + 1000,
        });
      }));

    it("keeps the list on the posted-line readers while the organization is pending, with the same people and at most four calls, and moves it once the rows are recorded complete", () =>
      inTx(db, async () => {
        const { A, B, ids } = await people();
        const finance = await member(A, "staff", "finance");
        const other = await member(B, "staff", "finance");
        const newest = { sort: "lifetimeGiving", dir: "desc" };
        const found = { ...newest, q: "legacy" };
        const kept = await targets(finance, newest);
        const matched = await targets(finance, found);
        expect(kept.calls).toEqual(["crm_donors_by_giving"]);
        expect(matched.calls).toEqual(["crm_donors_by_giving"]);

        await role(db, null);
        await db.query(
          "INSERT INTO private.crm_donor_giving_pending (tenant_id) VALUES ($1)",
          [A.tenant],
        );
        await db.query(
          "DELETE FROM private.crm_donor_giving WHERE tenant_id = $1 AND donor_id = ANY($2::uuid[])",
          [A.tenant, [ids.feeCovered, ids.none]],
        );
        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
          [A.tenant, ids.movedTo],
        );

        await expect(targets(finance, newest)).resolves.toEqual({
          rows: kept.rows,
          calls: ["crm_donors_by_giving", "crm_donors_list"],
        });
        await expect(targets(finance, found)).resolves.toEqual({
          rows: matched.rows,
          calls: ["crm_donors_by_giving", "search_crm_donors"],
        });
        expect((await targets(other, newest)).calls).toEqual([
          "crm_donors_by_giving",
        ]);

        const answer = await record(A.tenant);
        expect(answer.complete, "a donor giving row is missing").toBe(false);
        await expect(pending(A.tenant)).resolves.toBe(true);

        await db.query("SELECT private.rebuild_donor_giving($1, NULL, 1000)", [
          A.tenant,
        ]);
        await expect(record(A.tenant)).resolves.toMatchObject(NOTHING_MISSING);
        await expect(pending(A.tenant)).resolves.toBe(false);
        await expect(targets(finance, newest)).resolves.toEqual(kept);
        await expect(record(A.tenant)).resolves.toMatchObject(NOTHING_MISSING);
      }));

    it("puts an organization back on the posted-line readers when a kept row differs from its figures, so the list never shows the wrong one", () =>
      inTx(db, async () => {
        const { A, ids } = await people();
        const finance = await member(A, "staff", "finance");
        const newest = { sort: "lifetimeGiving", dir: "desc" };
        const kept = await targets(finance, newest);

        for (const change of [
          "given_cents = given_cents + 1",
          "named_given_cents = named_given_cents + 1",
          "last_gift_at = NULL",
          "named_last_gift_at = named_last_gift_at + interval '1 day'",
        ]) {
          await db.query("SAVEPOINT stale");
          await role(db, null);
          await db.query(
            `UPDATE private.crm_donor_giving SET ${change} WHERE tenant_id = $1 AND donor_id = $2`,
            [A.tenant, ids.sameDate],
          );
          await expect(record(A.tenant), change).resolves.toMatchObject({
            complete: false,
            mismatched_keys: "1",
          });
          await expect(pending(A.tenant)).resolves.toBe(true);
          await expect(targets(finance, newest)).resolves.toEqual({
            rows: kept.rows,
            calls: ["crm_donors_by_giving", "crm_donors_list"],
          });
          await db.query("ROLLBACK TO SAVEPOINT stale");
        }
      }));

    it("lists as pending exactly the organizations that have people when it is applied, creates their rows when recorded, and needs no recording for one without people", () =>
      inTx(db, async () => {
        const w = await world();
        const finance = await member(w.A, "staff", "finance");
        const financeB = await member(w.B, "staff", "finance");
        const giver = await donor(w.A, "Before The File", { given: 300 });
        await post(w.A, await usd(w.A), giver, "2026-03-03", [{ amount: 200 }]);
        await db.query("DELETE FROM public.donors WHERE tenant_id = $1", [
          w.B.tenant,
        ]);

        await db.query(KEPT_GIVING.down);
        await db.query(KEPT_GIVING.up);
        await expect(pending(w.A.tenant)).resolves.toBe(true);
        await expect(pending(w.B.tenant)).resolves.toBe(false);

        await post(w.A, await usd(w.A), giver, "2026-03-04", [{ amount: 50 }]);
        await expect(record(w.A.tenant)).resolves.toMatchObject(
          NOTHING_MISSING,
        );
        expect(
          figures(
            { giver },
            await walk(finance, { sort: "lastGiftAt", dir: "desc" }, 5),
          ).giver,
        ).toEqual([550, "2026-03-04T00:00:00.000Z"]);

        const first = await donor(w.B, "After The File", { given: 70 });
        await expect(
          walk(financeB, { sort: "lifetimeGiving", dir: "desc" }, 5),
        ).resolves.toEqual([{ id: first, given: 70, last: null }]);
      }));

    it("drops every object it adds on Down, changes nothing else, and applies again to the same catalog", () =>
      inTx(db, async () => {
        await role(db, null);

        const catalog = async () => {
          const { rows } = await db.query<{ x: string }>(
            `SELECT x FROM (
               SELECT 'class ' || c.oid::regclass::text || ' ' || c.relkind::text || ' ' || COALESCE(c.relacl::text, '')
                      || ' ' || c.relrowsecurity::text || c.relforcerowsecurity::text || ' ' || COALESCE(pg_get_indexdef(c.oid), '')
                 FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace) AND c.relkind IN ('r', 'i', 'v')
               UNION ALL
               SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                      || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                 FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
               UNION ALL
               SELECT 'constraint ' || con.conrelid::regclass::text || ' ' || con.conname || ' ' || pg_get_constraintdef(con.oid)
                 FROM pg_constraint con WHERE con.connamespace IN ('public'::regnamespace, 'private'::regnamespace)
               UNION ALL
               SELECT 'trigger ' || pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE NOT t.tgisinternal
             ) AS s(x) ORDER BY x COLLATE "C"`,
          );

          return rows.map((row) => row.x);
        };

        const ours =
          /crm_donor_giving|crm_donor_rows|crm_donors_by_giving|crm_donor_last_designated_on|donors_crm_giving|donor_giving_crm_giving/;

        await db.query(KEPT_GIVING.laterDown);
        const applied = await catalog();
        expect(applied.filter((x) => ours.test(x)).length).toBeGreaterThan(20);
        await db.query(KEPT_GIVING.down);
        await expect(catalog()).resolves.toEqual(
          applied.filter((x) => !ours.test(x)),
        );
        await db.query(KEPT_GIVING.up);
        await expect(catalog()).resolves.toEqual(applied);
      }));

    it("FR-141: after its Down the backfill script still rebuilds and checks an organization's giving, finds a wrong row, and says the CRM list's rows were not checked (red on develop: every check ended 'not verified' with SQLSTATE 42883)", () =>
      inTx(db, async () => {
        const { A, ids } = await people();
        const books = await usd(A);
        await post(A, books, ids.sameDate, "2026-03-05", [{ amount: 40 }]);

        const runScript = async (...extra: string[]) => {
          const lines: string[] = [];

          const status = await main(
            ["--tenant-id", A.tenant, ...extra],
            { NODE_ENV: "test" },
            {
              run: async (sql: string) => {
                await role(db, null);

                const results: unknown = await db.query(
                  sql
                    .replace(/^BEGIN ISOLATION LEVEL READ COMMITTED;\n/, "")
                    .replace(/\nCOMMIT;$/, ""),
                );

                const answer = z
                  .array(z.object({ rows: z.array(z.unknown()) }))
                  .parse(results)
                  .at(-1);

                return String(
                  Object.values(readRow(requiredFixture(answer).rows[0]))[0],
                );
              },
              log: (line: string) => lines.push(line),
              error: (line: string) => lines.push(line),
              sleep: async () => undefined,
            },
          );

          return { status, lines };
        };

        const listNotChecked = `organization ${A.tenant}: the CRM list's own rows were not checked: this database has no private.record_crm_donor_giving (20270276230000 is not applied).`;

        const applied = await runScript();
        expect(applied.status, applied.lines.join("\n")).toBe(0);
        expect(applied.lines).not.toContain(listNotChecked);

        await role(db, null);
        await db.query(KEPT_GIVING.down);

        const rolledBack = await runScript();
        expect(rolledBack.status, rolledBack.lines.join("\n")).toBe(0);
        expect(rolledBack.lines).toContain(listNotChecked);
        expect(rolledBack.lines.at(-1)).toBe("coverage: complete");

        await role(db, null);

        const damaged = await db.query(
          "UPDATE private.donor_giving SET designated_cents = designated_cents + 1 WHERE tenant_id = $1 AND donor_id = $2",
          [A.tenant, ids.sameDate],
        );

        expect(damaged.rowCount).toBeGreaterThan(0);

        const wrong = await runScript("--verify-only");
        expect(wrong.status, wrong.lines.join("\n")).toBe(1);
        expect(wrong.lines[1]).toContain(" complete=false ");
        expect(
          wrong.lines[1]?.endsWith(` mismatched=${damaged.rowCount}`),
        ).toBe(true);
      }));

    it("answers its recovery check false before the file and true after it, and stops a second run at its first table", () =>
      inTx(db, async () => {
        await role(db, null);

        const check = requiredFixture(
          /-- Check begins\n--\s+(SELECT [\s\S]+?;)\n-- Check ends/.exec(
            readFileSync(MIGRATION, "utf-8"),
          )?.[1],
        );

        const committed = async () =>
          readRow((await db.query(check)).rows[0]).committed;

        await expect(committed()).resolves.toBe(true);
        const again = await attempt(db, KEPT_GIVING.up);
        expect(refusal(again)).toBe(
          '42P07 relation "crm_donor_giving" already exists',
        );
        await db.query(KEPT_GIVING.down);
        await expect(committed()).resolves.toBe(false);
      }));

    it("closes both tables and the owner's functions to every request role, and opens the three readers to signed-in callers only", () =>
      inTx(db, async () => {
        await role(db, null);

        for (const table of TABLES) {
          const { rows } = await db.query(
            `SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
                    c.relacl::text AS acl, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
               FROM pg_class c WHERE c.oid = $1::regclass`,
            [table],
          );

          expect(rows, table).toEqual([
            {
              owner: "postgres",
              rls: true,
              forced: true,
              acl: "{postgres=arwdDxtm/postgres}",
              policies: 0,
            },
          ]);
        }

        for (const [functions, callers] of [
          [OWNER_FUNCTIONS, []],
          [STAFF_FUNCTIONS, ["authenticated"]],
        ] as const) {
          for (const [signature, definer, volatility] of functions) {
            const marks = await db.query(
              `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                      ARRAY(SELECT r FROM unnest($2::text[]) AS r WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS callers,
                      p.proacl::text ~ '(^|[{,])=' AS everyone
                 FROM pg_proc p WHERE p.oid = $1::regprocedure`,
              [signature, REQUEST_ROLES],
            );

            expect(marks.rows, signature).toEqual([
              {
                owner: "postgres",
                definer,
                volatility,
                callers: [...callers],
                everyone: false,
              },
            ]);
          }
        }

        const definers = await db.query(
          `SELECT count(*)::int AS n FROM pg_proc p
            WHERE p.oid = ANY($1::regprocedure[]) AND p.prosecdef AND NOT ('search_path=""' = ANY(p.proconfig))`,
          [
            [...OWNER_FUNCTIONS, ...STAFF_FUNCTIONS].map(
              ([signature]) => signature,
            ),
          ],
        );

        expect(definers.rows).toEqual([{ n: 0 }]);

        const planned = await db.query(
          "SELECT p.proconfig AS config FROM pg_proc p WHERE p.oid = 'private.refresh_crm_donor_giving(uuid,uuid[])'::regprocedure",
        );

        expect(
          planned.rows,
          "a first import into empty tables never reuses a whole-table plan for each person",
        ).toEqual([
          {
            config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
          },
        ]);
      }));

    it("answers the kept keys only to staff of the named organization, with the figures of their role, and refuses an unnamed sort or an unbounded page", () =>
      inTx(db, async () => {
        const { A, B, ids } = await people();

        const keys =
          "SELECT donor_id, given_cents::text AS given FROM public.crm_donor_giving_keys($1, $2, true, $3)";

        const askedBy = (
          who: Staff,
          tenant: string,
          sort = "total_given",
          limit: number | null = 50,
        ) => asCaller(db, who, keys, [tenant, sort, limit]);

        const givenOf = async (who: Staff, id: string) => {
          const answer = await askedBy(who, A.tenant);
          expect(answer.ok, answer.message).toBe(true);

          const row = answer.rows
            .map(readRow)
            .find((found) => found.donor_id === id);

          return readText(requiredFixture(row).given);
        };

        const finance = await member(A, "staff", "finance");
        const development = await member(A, "staff", "development");
        await expect(givenOf(finance, ids.anonymousOnly)).resolves.toBe(
          "80000",
        );
        await expect(givenOf(development, ids.anonymousOnly)).resolves.toBe(
          "0",
        );

        for (const who of [
          await member(A, "donor", null),
          await member(A, "missionary", null),
          await member(B, "staff", "finance", true),
        ]) {
          await expect(askedBy(who, A.tenant)).resolves.toMatchObject({
            ok: true,
            rows: [],
          });
        }

        for (const [sort, limit] of [
          ["name", 50],
          ["total_given; drop table public.donors", 50],
          ["total_given", 0],
          ["total_given", 10_001],
          ["total_given", null],
        ] as const) {
          expect(
            refusal(await askedBy(finance, A.tenant, sort, limit)),
            `${sort} ${limit}`,
          ).toBe(
            "22023 Name a giving sort, a direction and a page of 1 to 10000 people.",
          );
        }

        for (const limit of [0, 102, null]) {
          expect(
            refusal(
              await asCaller(
                db,
                finance,
                "SELECT * FROM public.crm_donors_by_giving($1, 'total_given', true, $2)",
                [A.tenant, limit],
              ),
            ),
          ).toBe("22023 A page holds 1 to 101 people.");
        }
      }));

    it("loses neither change when a gift posts while another session changes the same person's old totals, in either order", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (one, two, fx) => {
        const books = await usd(fx.A);
        const first = crmKeptGivingKit(one);
        const second = crmKeptGivingKit(two);
        const pid = await pidOf(two);

        const oldTotals =
          "UPDATE public.donors SET total_given = 500 WHERE id = $1";

        const givenTo = async (id: string) => {
          const { rows } = await db.query(
            "SELECT given_cents::text AS given FROM private.crm_donor_giving WHERE tenant_id = $1 AND donor_id = $2",
            [fx.A.tenant, id],
          );

          return readText(readRow(rows[0]).given);
        };

        const giver = await donor(fx.A, "Gift First");
        await one.query("BEGIN");
        await first.post(fx.A, books, giver, "2026-04-01", [{ amount: 1000 }]);
        await two.query("BEGIN");
        const update = two.query(oldTotals, [giver]);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await update;
        await two.query("COMMIT");
        await expect(givenTo(giver)).resolves.toBe("1500");

        const changed = await donor(fx.A, "Old Totals First");
        await one.query("BEGIN");
        await one.query(oldTotals, [changed]);
        await two.query("BEGIN");

        const posting = second.post(fx.A, books, changed, "2026-04-02", [
          { amount: 2000 },
        ]);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await posting;
        await two.query("COMMIT");
        await expect(givenTo(changed)).resolves.toBe("2500");
      }));

    it("counts both currencies when gifts of one person in two currencies are counted at the same moment", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (one, two, fx) => {
        const giver = await donor(fx.A, "Two Currencies At Once");
        const pid = await pidOf(two);

        await db.query(
          "INSERT INTO private.donor_giving (tenant_id, donor_id, currency, ready) VALUES ($1, $2, 'cad', true)",
          [fx.A.tenant, giver],
        );

        const counted = (session: Client, currency: string, cents: number) =>
          session.query(
            `UPDATE private.donor_giving
                SET designated_cents = $4, gift_count = 1, last_gift_date = '2026-05-05', last_gift_id = gen_random_uuid(),
                    last_designated_cents = $4, last_fee_cover_cents = 0
              WHERE tenant_id = $1 AND donor_id = $2 AND currency = $3`,
            [fx.A.tenant, giver, currency, cents],
          );

        await one.query("BEGIN");
        await counted(one, "usd", 1000);
        await two.query("BEGIN");
        const second = counted(two, "cad", 300);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await second;
        await two.query("COMMIT");

        const { rows } = await db.query(
          "SELECT given_cents::text AS given, named_given_cents::text AS named FROM private.crm_donor_giving WHERE tenant_id = $1 AND donor_id = $2",
          [fx.A.tenant, giver],
        );

        expect(rows).toEqual([{ given: "1300", named: "0" }]);
      }));
  },
);
