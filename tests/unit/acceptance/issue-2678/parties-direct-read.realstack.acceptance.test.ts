import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody, read } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  caller,
  checkSql,
  fixtureIds,
  fixtureSql,
} from "./harness";

const FORWARD =
  "supabase/migrations/20270331010000_al2671_parties_own_row_narrowing.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270331010000_al2671_parties_own_row_narrowing.sql";

const EARLIER =
  "supabase/migrations/20261127040000_wp2c_rest_no_super_admin.sql";

const PARTIES = ["pDA", "pDAB", "pDC", "pD2", "pMA", "pMB", "pM2"] as const;

const POLICIES = `select tablename, policyname, permissive, roles::text, cmd, qual, with_check
  from pg_policies where schemaname in ('public', 'private', 'storage') order by 1, 2`;

type Answer = { rows: number; content: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: public.parties is read directly by staff of the request's organization",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id = fixtureIds();
    const alsoStaff = randomUUID();
    const queryAs = asRole(db, id);

    const name = new Map(
      Object.entries(id).map(([key, value]) => [value, key]),
    );

    const own = {
      backfilledDonor: [caller(id, "UDA", "mDA", "TA"), "pDA"],
      donorInB: [caller(id, "UDA", "mDAB", "TB"), "pDAB"],
      claimedDonor: [caller(id, "UDC", "mDC", "TA"), "pDC"],
      secondDonor: [caller(id, "UD2", "mD2", "TA"), "pD2"],
      missionary: [caller(id, "UM", "mM", "TA"), "pMA"],
      missionaryInB: [caller(id, "UM", "mMB", "TB"), "pMB"],
      secondMissionary: [caller(id, "UM2", "mM2", "TA"), "pM2"],
    } satisfies Record<
      string,
      [ReturnType<typeof caller>, (typeof PARTIES)[number]]
    >;

    const staff = caller(id, "US", "mS", "TA");
    const staffInB = caller(id, "UBS", "mBS", "TB");

    async function rowsAs(who: ReturnType<typeof caller>, sql: string) {
      const result = await queryAs("authenticated", who, sql);
      expect(result.code, `${sql}: ${result.message}`).toBeNull();

      return result.rows;
    }

    async function partiesOf(who: ReturnType<typeof caller>, where = "true") {
      const rows = await rowsAs(
        who,
        `select id from public.parties
          where id in (${PARTIES.map((key) => `'${id[key]}'`).join(", ")}) and ${where}`,
      );

      return rows
        .map((row) => readText(name.get(readText(readColumn(row, "id")))))
        .sort();
    }

    async function kept<Value>(work: () => Promise<Value>) {
      await db.query("savepoint kept");

      try {
        return await work();
      } finally {
        await db.query("rollback to savepoint kept");
        await db.query("release savepoint kept");
      }
    }

    async function committed() {
      const answer = await db.query(checkSql(FORWARD));

      return readColumn(answer.rows[0], "committed");
    }

    const policies = async () => readRows((await db.query(POLICIES)).rows);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ($1, $2, $3, 'staff', 'development', true)",
        [alsoStaff, id.UDA, id.TA],
      );
      await db.query(
        "update public.parties set security_level = 'restricted', do_not_publish = true, public_alias = 'Alias ' || left(id::text, 8) where id = any($1::uuid[])",
        [[id.pDC, id.pMA]],
      );
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it.each(Object.entries(own))(
      "%s reads no Party, not even the one linked to their login: not whole, not counted, not by a filter on a column",
      async (_label, [who, party]) => {
        const link = await rowsAs(
          who,
          `select party_id from public.account_links where user_id = '${id[who.sub]}'`,
        );

        expect(link).toEqual([{ party_id: id[party] }]);

        await expect(partiesOf(who)).resolves.toEqual([]);
        await expect(
          rowsAs(who, "select * from public.parties"),
        ).resolves.toEqual([]);
        await expect(
          rowsAs(who, "select count(*)::int as n from public.parties"),
        ).resolves.toEqual([{ n: 0 }]);

        for (const filter of [
          "security_level in ('standard', 'sensitive', 'restricted', 'high_risk')",
          "do_not_publish in (true, false)",
          "security_level_source is not null",
          "public_alias is not null",
        ]) {
          await expect(partiesOf(who, filter), filter).resolves.toEqual([]);
        }
      },
    );

    it("staff read every Party of the request's organization with its safety columns, and none of another organization's", async () => {
      await expect(partiesOf(staff)).resolves.toEqual([
        "pD2",
        "pDA",
        "pDC",
        "pM2",
        "pMA",
      ]);
      await expect(partiesOf(staffInB)).resolves.toEqual(["pDAB", "pMB"]);
      await expect(
        partiesOf(staff, "security_level = 'restricted' and do_not_publish"),
      ).resolves.toEqual(["pDC", "pMA"]);

      for (const [who, tenant] of [
        [staff, id.TA],
        [staffInB, id.TB],
      ] as const) {
        await expect(
          rowsAs(who, "select distinct tenant_id from public.parties"),
        ).resolves.toEqual([{ tenant_id: tenant }]);
      }
    });

    it("a person who gives and works for the same organization reads Parties as staff, and none as a donor; a header that names another organization reads none", async () => {
      const asStaff = {
        sub: "UDA" as const,
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": alsoStaff },
      };

      await expect(partiesOf(asStaff)).resolves.toEqual([
        "pD2",
        "pDA",
        "pDC",
        "pM2",
        "pMA",
      ]);
      await expect(partiesOf(caller(id, "UDA", "mDA", "TA"))).resolves.toEqual(
        [],
      );

      for (const forged of [
        caller(id, "UDA", "mDAB", "TA"),
        caller(id, "UM", "mM", "TB"),
        caller(id, "US", "mS", "TB"),
        caller(id, "US", "mBS", "TB"),
      ]) {
        await expect(partiesOf(forged)).resolves.toEqual([]);
      }
    });

    it("only staff readers use public.parties directly, with search, party lists and merge visibility gated by staff assignment, admin.crm.manage and the selected organization", async () => {
      const readers = await db.query(`
        select 'policy' as kind, p.polrelid::regclass::text || ' ' || p.polname as name
          from pg_policy p
         where p.polrelid <> 'public.parties'::regclass
           and concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) ~ '\\mparties\\M'
        union all
        select 'view', c.oid::regclass::text
          from pg_depend d
          join pg_rewrite r on d.classid = 'pg_rewrite'::regclass and r.oid = d.objid
          join pg_class c on c.oid = r.ev_class
         where d.refobjid = 'public.parties'::regclass
           and has_table_privilege('authenticated', c.oid, 'SELECT')
        union all
        select 'function', f.oid::regprocedure::text
          from pg_proc f
          join pg_namespace n on n.oid = f.pronamespace
         where n.nspname not in ('pg_catalog', 'information_schema')
           and not f.prosecdef
           and has_function_privilege('authenticated', f.oid, 'EXECUTE')
           and concat_ws(' ', f.prosrc, pg_get_function_sqlbody(f.oid)) ~ '\\mparties\\M'
         order by name`);

      expect(readers.rows).toEqual([
        { kind: "function", name: "authz.staff_named_merges(uuid)" },
        { kind: "function", name: "crm_party_rows(uuid,text,boolean)" },
        {
          kind: "function",
          name: "crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)",
        },
        {
          kind: "function",
          name: "search_crm_records(uuid,text,integer,uuid[])",
        },
      ]);
    });

    it("every other table, and every reader that needs no argument, answers each donor, missionary and staff member the same with the own-row branch and without it", async () => {
      const tables = readRows(
        (
          await db.query(`
            select c.relname as name, string_agg(format('%I', a.attname), ', ' order by a.attnum) as columns
              from pg_class c
              join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
             where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
               and has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')
             group by c.relname order by c.relname`)
        ).rows,
      ).map((row) => ({
        table: readText(readColumn(row, "name")),
        columns: readText(readColumn(row, "columns")),
      }));

      const readerNames = readRows(
        (
          await db.query(`
            select f.proname as name from pg_proc f
             where f.pronamespace = 'public'::regnamespace and f.prokind = 'f'
               and f.pronargs = f.pronargdefaults and f.provolatile <> 'v'
               and has_function_privilege('authenticated', f.oid, 'EXECUTE')
             order by f.proname`)
        ).rows,
      ).map((row) => readText(readColumn(row, "name")));

      const everything = tables
        .map(
          ({ table, columns }) =>
            `select '${table}' as name, count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as content
               from (select ${columns} from public.${table}) t`,
        )
        .join(" union all ");

      const people = {
        ...Object.fromEntries(
          Object.entries(own).map(([label, [who]]) => [label, who]),
        ),
        staff,
        staffInB,
      };

      async function answers() {
        const out: Record<string, Record<string, Answer>> = {};

        for (const [label, who] of Object.entries(people)) {
          const seen: Record<string, Answer> = {};

          for (const row of readRows(await rowsAs(who, everything))) {
            seen[readText(readColumn(row, "name"))] = {
              rows: readInteger(readColumn(row, "n")),
              content: readText(readColumn(row, "content")),
            };
          }

          for (const reader of readerNames) {
            const answer = await queryAs(
              "authenticated",
              who,
              `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as content from public.${reader}() t`,
            );

            seen[`${reader}()`] = {
              rows: answer.rows.length,
              content:
                answer.code ?? readText(readColumn(answer.rows[0], "content")),
            };
          }

          out[label] = seen;
        }

        return out;
      }

      await db.query("set local jit = off");

      const now = await answers();

      const before = await kept(async () => {
        await db.query(migrationBody(ROLLBACK));

        return await answers();
      });

      const changed = Object.keys(people).flatMap((label) =>
        Object.keys(before[label] ?? {})
          .filter(
            (key) =>
              JSON.stringify(before[label]?.[key]) !==
              JSON.stringify(now[label]?.[key]),
          )
          .map((key) => `${label} ${key}`),
      );

      expect(changed).toEqual(
        Object.keys(own).map((label) => `${label} parties`),
      );

      for (const label of Object.keys(own)) {
        expect(before[label]?.parties, label).toMatchObject({ rows: 1 });
        expect(now[label]?.parties, label).toMatchObject({ rows: 0 });
        expect(now[label]?.account_links, label).toMatchObject({ rows: 1 });
      }

      for (const table of ["follows", "donor_feed_preferences"]) {
        expect(now.claimedDonor?.[table], table).toMatchObject({ rows: 1 });
      }

      const nothing = createHash("md5").digest("hex");
      const record = now.claimedDonor?.["donor_own_record()"]?.content;
      expect(now.claimedDonor?.donors).toMatchObject({ rows: 0 });
      expect(record).toMatch(/^[0-9a-f]{32}$/);
      expect(record).not.toBe(nothing);

      expect(now.missionary?.missionaries).toMatchObject({ rows: 1 });
      expect(readerNames.length).toBeGreaterThan(10);
      expect(tables.length).toBeGreaterThan(50);
    });

    it("the rollback restores the policy exactly as 20261127040000 wrote it, the forward file runs twice, the recovery check tells which of the two is in force, and no other policy changes", async () => {
      const others = (rows: Awaited<ReturnType<typeof policies>>) =>
        rows.filter((row) => readColumn(row, "tablename") !== "parties");

      const forward = await policies();
      await expect(committed()).resolves.toBe(true);

      await kept(async () => {
        await db.query(migrationBody(ROLLBACK));
        await expect(committed()).resolves.toBe(false);
        const rolledBack = await policies();
        expect(rolledBack).not.toEqual(forward);
        expect(others(rolledBack)).toEqual(others(forward));

        const earlier =
          /ALTER POLICY "parties staff or own read" ON public\.parties[^;]*;/.exec(
            read(EARLIER),
          )?.[0];

        const written = await kept(async () => {
          await db.query(readText(earlier));

          return await policies();
        });

        expect(rolledBack).toEqual(written);

        for (const run of ["first", "second"]) {
          await db.query(migrationBody(FORWARD));
          await expect(committed(), run).resolves.toBe(true);
          await expect(policies(), run).resolves.toEqual(forward);
        }

        await db.query(migrationBody(ROLLBACK));
        await expect(committed()).resolves.toBe(false);
        await expect(policies()).resolves.toEqual(written);
      });

      await expect(policies()).resolves.toEqual(forward);
    });
  },
);
