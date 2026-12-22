import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readInteger, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, asRole, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  callerNames,
  callers,
  fixtureIds,
  seedPrivateRecords,
} from "./private-reads-fixture";
import {
  CARE_IMAGE_ROWS,
  FUNCTION_READS,
  NO_MONEY_OR_MEDIA_ANSWER,
  PUBLIC_REFERENCE_TABLES,
  TABLE_READERS,
  TABLE_ROWS,
} from "./private-reads-readers";

import type { Outcome } from "../issue-2674/harness";
import type { CallerName } from "./private-reads-fixture";

const RECORDS = `array(select unnest(array['donations', 'staged_gifts', 'posted_gifts',
  'donor_pledges', 'media_assets', 'assets'])::regclass)`;

const MONEY_OR_MEDIA_COLUMN =
  "(amount|cents|currency|storage_(bucket|path|key)|master_key|stripe|provider_account|payment|receipt|tax_id)";

const MONEY_OR_MEDIA_BODY =
  "(donation|gift|pledge|receipt|media|funds|donors|donor_activit|recurring|assets|legal_entit|payment_)";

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
      (await db.query<{ name: string }>(sql, values)).rows.map(({ name }) =>
        readText(name),
      );

    const tablesReadableBy = async (role: "anon" | "authenticated") =>
      await names(
        `select case n.nspname when 'public' then '' else n.nspname || '.' end || c.relname as name
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p', 'v', 'm', 'f')
            and n.nspname !~ '^(pg_.*|information_schema|auth|extensions|realtime|storage|vault|supabase_.*)$'
            and has_schema_privilege($1, n.oid, 'usage')
            and has_any_column_privilege($1, c.oid, 'select')
            and (c.oid = any (${RECORDS})
              or exists (select 1 from pg_constraint f
                          where f.contype = 'f' and f.conrelid = c.oid
                            and f.confrelid = any (${RECORDS}))
              or exists (select 1 from pg_attribute a
                          where a.attrelid = c.oid and a.attnum > 0
                            and not a.attisdropped and a.attname ~ $2))
          order by 1`,
        [role, MONEY_OR_MEDIA_COLUMN],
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
        expect([null, "42501"], `${name}: ${answer.message}`).toContain(
          answer.code,
        );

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

    it("names every table of money or media a signed-in person may query, taken from the catalog", async () => {
      await expect(tablesReadableBy("authenticated")).resolves.toEqual(
        [...Object.keys(TABLE_READERS), ...PUBLIC_REFERENCE_TABLES].toSorted(),
      );
    });

    it("gives a signed-out visitor no table of money or media but the list of currencies", async () => {
      await expect(tablesReadableBy("anon")).resolves.toEqual(
        PUBLIC_REFERENCE_TABLES,
      );
    });

    it("names every function that answers a signed-in person about money or media, taken from the catalog", async () => {
      const found = await names(
        `select distinct p.proname::text as name from pg_proc p
          where p.pronamespace = 'public'::regnamespace
            and p.provolatile <> 'v'
            and has_function_privilege('authenticated', p.oid, 'execute')
            and not has_function_privilege('anon', p.oid, 'execute')
            and p.proname || ' ' || p.prosrc ~ $1
          order by 1`,
        [MONEY_OR_MEDIA_BODY],
      );

      const listed = new Set([
        ...FUNCTION_READS.map(({ routine }) => routine),
        ...Object.keys(NO_MONEY_OR_MEDIA_ANSWER),
      ]);

      expect(found).toEqual([...listed].toSorted());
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
