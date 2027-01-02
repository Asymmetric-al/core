import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readInteger, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, asRole, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  callerNames,
  callers,
  fixtureIds,
  GIFT_CENTS,
  seedPrivateRecords,
} from "./private-reads-fixture";
import {
  CARE_IMAGE_ROWS,
  CHANGES_SOMETHING,
  FIELD_ACCOUNT_WORKER_FUNCTIONS,
  FUNCTION_READS,
  NO_MONEY_OR_MEDIA_ANSWER,
  NOT_A_GIFT_OR_A_PRIVATE_IMAGE,
  PUBLIC_ANSWERS,
  PUBLIC_REFERENCE_TABLES,
  TABLE_READERS,
  TABLE_ROWS,
} from "./private-reads-readers";

import type { Outcome } from "../issue-2674/harness";
import type { CallerName } from "./private-reads-fixture";

const RECORDS = `array(select unnest(array['donations', 'staged_gifts', 'posted_gifts',
  'donor_pledges', 'media_assets', 'assets'])::regclass)`;

const MONEY_OR_MEDIA_COLUMN =
  "(amount|cents|currency|storage_(bucket|path|key)|master_key|stripe|provider_account|payment|receipt|tax_id|goal|funding|url|image|photo|avatar|media|attachment)";

const MONEY_OR_MEDIA_WORD =
  "(donation|donor|gift|giving|pledge|receipt|contribution|recurring|payment|fund|legal_entit|field_account_integrity|media|asset|image|photo|avatar|attachment|artifact|upload)";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3552: who can read one gift and one private image through the Data API, in the gift's organization and outside it (real database, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const as = asRole(db, fixtureIds);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedPrivateRecords(db);
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const names = async (sql: string, values: unknown[] = []) =>
      (await db.query<{ name: string }>(sql, values)).rows
        .map(({ name }) => readText(name))
        .toSorted();

    const SERVED_TABLE = `c.relkind in ('r', 'p', 'v', 'm', 'f')
            and n.nspname !~ '^(pg_.*|information_schema|auth|extensions|realtime|storage|vault|supabase_.*)$'
            and has_schema_privilege($1, n.oid, 'usage')
            and has_any_column_privilege($1, c.oid, 'select')`;

    const MATCHING_COLUMN = `a.attnum > 0 and not a.attisdropped
            and (a.attname ~ $2 or a.atttypid in ('json'::regtype, 'jsonb'::regtype))`;

    const matchingColumnsOf = async (table: string) =>
      await names(
        `select a.attname as name from pg_attribute a
          where a.attrelid = $3::regclass and ${MATCHING_COLUMN}
            and has_column_privilege($1, a.attrelid, a.attnum, 'select')`,
        ["authenticated", MONEY_OR_MEDIA_COLUMN, `public.${table}`],
      );

    const tablesOfAVisitor = async () =>
      await names(
        `select n.nspname || '.' || c.relname as name
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where ${SERVED_TABLE}`,
        ["anon"],
      );

    const tablesOfAPerson = async () =>
      await names(
        `select case n.nspname when 'public' then '' else n.nspname || '.' end || c.relname as name
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where ${SERVED_TABLE}
            and (c.oid = any (${RECORDS})
              or exists (select 1 from pg_constraint f
                          where f.contype = 'f' and f.conrelid = c.oid
                            and f.confrelid = any (${RECORDS}))
              or exists (select 1 from pg_attribute a
                          where a.attrelid = c.oid and ${MATCHING_COLUMN}))`,
        ["authenticated", MONEY_OR_MEDIA_COLUMN],
      );

    async function readersOf(
      sql: string,
      reveals: (rows: Outcome["rows"]) => boolean,
    ) {
      const readers: CallerName[] = [];

      for (const name of callerNames) {
        const caller = callers[name];
        const role = caller.sub === null ? "anon" : "authenticated";
        const answer = await as(role, caller, sql);
        expect(
          [null, "42501", "P0002"],
          `${name}: ${answer.message}`,
        ).toContain(answer.code);

        if (reveals(answer.rows)) {
          readers.push(name);
        }
      }

      return readers;
    }

    const tableReaders = async (table: string, rows = "true") =>
      await readersOf(
        `select count(*)::int as n from public.${table} where ${rows}`,
        ([row]) => row !== undefined && readInteger(row.n) > 0,
      );

    it("names every table a signed-in person may query that is or points to a gift, pledge or image record, or has a column of money, of a picture or file address, or of JSON (taken from the catalog)", async () => {
      await expect(tablesOfAPerson()).resolves.toEqual(
        [
          ...Object.keys(TABLE_READERS),
          ...Object.keys(NOT_A_GIFT_OR_A_PRIVATE_IMAGE),
          ...PUBLIC_REFERENCE_TABLES,
        ].toSorted(),
      );
    });

    it.each(Object.entries(NOT_A_GIFT_OR_A_PRIVATE_IMAGE))(
      "public.%s shows a signed-in person only the columns of money, of an address or of JSON that its entry names",
      async (table, { columns }: { readonly columns: readonly string[] }) => {
        await expect(matchingColumnsOf(table)).resolves.toEqual(
          columns.toSorted(),
        );
      },
    );

    it("gives a signed-out visitor no table at all but the list of currencies", async () => {
      await expect(tablesOfAVisitor()).resolves.toEqual(
        PUBLIC_REFERENCE_TABLES.map((table) => `public.${table}`),
      );
    });

    it.each(FIELD_ACCOUNT_WORKER_FUNCTIONS)(
      "reserves public.%s for the service role",
      async (signature) => {
        const readers = await names(
          `select r.name from unnest(array['anon','authenticated','service_role']) r(name)
            where has_function_privilege(r.name, $1::regprocedure, 'execute')`,
          [`public.${signature}`],
        );

        expect(readers).toEqual(["service_role"]);
      },
    );

    it("names every public function a person or a visitor may call whose name, arguments, answer or body speaks of a gift, a giver, a fund, a payment, a Field Account integrity check, an image or a file (taken from the catalog)", async () => {
      const found = await names(
        `select distinct p.proname::text as name from pg_proc p
          where p.pronamespace = 'public'::regnamespace
            and (has_function_privilege('authenticated', p.oid, 'execute')
              or has_function_privilege('anon', p.oid, 'execute'))
            and concat_ws(' ', p.proname, pg_get_function_arguments(p.oid),
                  pg_get_function_result(p.oid), p.prosrc) ~* $1`,
        [MONEY_OR_MEDIA_WORD],
      );

      const listed = [
        ...new Set(FUNCTION_READS.map(({ routine }) => routine)),
        ...Object.keys(NO_MONEY_OR_MEDIA_ANSWER),
        ...Object.keys(PUBLIC_ANSWERS),
        ...Object.keys(CHANGES_SOMETHING),
      ];

      expect(found).toEqual(listed.toSorted());
    });

    it("lets a visitor call only the functions listed as public", async () => {
      const open = await names(
        `select distinct p.proname::text as name from pg_proc p
          where p.pronamespace = 'public'::regnamespace
            and has_function_privilege('anon', p.oid, 'execute')
            and concat_ws(' ', p.proname, pg_get_function_arguments(p.oid),
                  pg_get_function_result(p.oid), p.prosrc) ~* $1`,
        [MONEY_OR_MEDIA_WORD],
      );

      expect(open).toEqual(Object.keys(PUBLIC_ANSWERS).toSorted());
    });

    it("keeps a worker's funding goal out of the table for everyone", async () => {
      const stored = await db.query(
        `select 1 from public.missionaries where id = '${fixtureIds.workerRecord}' and funding_goal = ${GIFT_CENTS}`,
      );

      expect(stored.rowCount).toBe(1);

      await expect(
        readersOf(
          `select funding_goal from public.missionaries where id = '${fixtureIds.workerRecord}'`,
          (rows) => rows.length > 0,
        ),
      ).resolves.toEqual([]);
    });

    it.each(Object.entries(TABLE_READERS))(
      "public.%s gives the row to %j and to nobody else",
      async (table, readers) => {
        const rows = Object.entries(TABLE_ROWS).find(
          ([name]) => name === table,
        );

        await expect(tableReaders(table, rows?.[1])).resolves.toEqual(readers);
      },
    );

    it.each(Object.entries(CARE_IMAGE_ROWS))(
      "public.%s gives a Member Care image's row to nobody, Member Care staff included",
      async (table, rows) => {
        const stored = await db.query(
          `select 1 from public.${table} where ${rows}`,
        );

        expect(stored.rowCount).toBe(1);
        await expect(tableReaders(table, rows)).resolves.toEqual([]);
      },
    );

    it.each(
      FUNCTION_READS.map((call) => ({
        ...call,
        name: [call.routine, call.subject].filter(Boolean).join(", "),
      })),
    )(
      "public.$name answers $readers and nobody else",
      async ({ routine, given, readers, reveals }) => {
        await expect(
          readersOf(
            `select to_jsonb(answer) as answer from public.${routine}(${given}) as answer`,
            (rows) => reveals.test(JSON.stringify(rows)),
          ),
        ).resolves.toEqual(readers);
      },
    );
  },
);
