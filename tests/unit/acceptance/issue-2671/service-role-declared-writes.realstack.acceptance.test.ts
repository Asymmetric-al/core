import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import { inTx } from "../issue-2681/wp8a-p2r1a-harness";

const FORWARD =
  "supabase/migrations/20270357366200_al2671_service_role_declared_writes.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366200_al2671_service_role_declared_writes.sql";

const DECLARED = {
  contribution_refund_attempts: ["INSERT", "SELECT", "UPDATE"],
  eve_model_budget_overrides: ["SELECT"],
  eve_model_policies: ["SELECT"],
  eve_shared_context_claims: ["INSERT", "SELECT"],
  eve_shared_context_conflicts: ["INSERT", "SELECT"],
  eve_shared_context_resolutions: ["INSERT", "SELECT"],
};

const TABLES = Object.keys(DECLARED);
const ON_TABLES = TABLES.map((table) => `public.${table}`).join(", ");

const DEFAULTS = "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public";

const PROFILES = [
  {
    profile: "hosted default privileges",
    start: [
      `${DEFAULTS} GRANT INSERT, UPDATE, DELETE ON TABLES TO service_role`,
      `GRANT INSERT, UPDATE, DELETE ON TABLE ${ON_TABLES} TO service_role`,
    ],
    before: Object.fromEntries(
      TABLES.map((table) => [table, ["DELETE", "INSERT", "SELECT", "UPDATE"]]),
    ),
  },
  {
    profile: "plain default privileges",
    start: [
      `${DEFAULTS} REVOKE INSERT, UPDATE, DELETE ON TABLES FROM service_role`,
    ],
    before: DECLARED,
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: on refund attempts, Eve's model policies and overrides, and Eve's shared context, the service role holds the writes each table's own migration grants it and no others (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const held = async () => {
      const { rows } = await db.query(
        `SELECT name, array_agg(privilege ORDER BY privilege) AS privileges
           FROM unnest($1::text[]) AS name,
                unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS privilege
          WHERE has_table_privilege('service_role', 'public.' || name, privilege)
             OR (privilege IN ('SELECT', 'INSERT', 'UPDATE')
                 AND has_any_column_privilege('service_role', 'public.' || name, privilege))
          GROUP BY name`,
        [TABLES],
      );

      return Object.fromEntries(
        readRows(rows).map((row) => [readText(row.name), row.privileges]),
      );
    };

    const accessLists = async () => {
      const { rows } = await db.query(
        `SELECT c.relname AS name, ARRAY(SELECT entry::text FROM unnest(c.relacl) AS entry ORDER BY 1) AS entries
           FROM pg_class AS c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])
          ORDER BY c.relname`,
        [TABLES],
      );

      return readRows(rows);
    };

    it("the migrated database gives the service role exactly the declared privileges", async () => {
      await expect(held()).resolves.toEqual(DECLARED);
    });

    it.each(PROFILES)(
      "with $profile, the migration leaves exactly the declared privileges and its rollback returns every access list as it was",
      ({ start, before }) =>
        inTx(db, async () => {
          for (const statement of start) {
            await db.query(statement);
          }

          await expect(held()).resolves.toEqual(before);
          const lists = await accessLists();
          expect(lists).toHaveLength(TABLES.length);

          await db.query(migrationBody(FORWARD));
          await expect(held()).resolves.toEqual(DECLARED);

          await db.query(migrationBody(ROLLBACK));
          await expect(accessLists()).resolves.toEqual(lists);
        }),
    );
  },
);
