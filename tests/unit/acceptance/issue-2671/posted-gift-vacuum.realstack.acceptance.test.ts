import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

const TABLES = ["posted_gift_lines", "posted_gifts"];

const ROWS_BEFORE_A_VACUUM = `
  SELECT c.relname AS name,
         (setting.threshold + setting.scale * $2::numeric)::integer AS new_rows
    FROM pg_class c
    CROSS JOIN LATERAL (
      SELECT coalesce(max(o.option_value) FILTER (
               WHERE o.option_name = 'autovacuum_vacuum_insert_threshold'),
               current_setting('autovacuum_vacuum_insert_threshold'))::numeric AS threshold,
             coalesce(max(o.option_value) FILTER (
               WHERE o.option_name = 'autovacuum_vacuum_insert_scale_factor'),
               current_setting('autovacuum_vacuum_insert_scale_factor'))::numeric AS scale
        FROM pg_options_to_table(c.reloptions) o
    ) AS setting
   WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)
   ORDER BY c.relname`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect.fail("Set TENANT_GUARD_IT_ADMIN_DATABASE_URL"),
);

describe.runIf(Boolean(ADMIN_URL))(
  "FR-147: the posted gift tables after a large import (real stack)",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each([50_000, 5_000_000])(
      "are vacuumed after the same 1,000 new rows when they hold %i (red on develop: a fifth of the table came on top)",
      async (rows) => {
        const answer = await db.query(ROWS_BEFORE_A_VACUUM, [TABLES, rows]);

        expect(answer.rows).toEqual(
          TABLES.map((name) => ({ name, new_rows: 1000 })),
        );
      },
    );
  },
);
