import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, asRole } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CLOSED = [
  "locations",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
  "posts",
] as const;

const WRITES = (table: string) => [
  `insert into public.${table} default values`,
  `update public.${table} set id = id where false`,
  `delete from public.${table} where false`,
];

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4b NA-06: anon reads none of the six content tables, under the role",
  () => {
    let db: Client;
    let as: ReturnType<typeof asRole>;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      as = asRole(db, {});
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    it.each(CLOSED)(
      "anon reading %s is refused with 42501, not answered empty",
      async (table) => {
        const read = await as(
          "anon",
          {},
          `select id from public.${table} limit 1`,
        );

        expect(read.code, read.message).toBe("42501");
      },
    );

    it.each(CLOSED)("anon writing %s is refused with 42501", async (table) => {
      for (const sql of WRITES(table)) {
        const write = await as("anon", {}, sql);
        expect(write.code, `${sql}: ${write.message}`).toBe("42501");
      }
    });

    it("anon holds no table, column or policy grant on the six tables", async () => {
      const grants = await db.query<{ table_name: string; privilege: string }>(
        `select table_name, privilege_type as privilege
           from information_schema.role_table_grants
          where grantee = 'anon' and table_schema = 'public' and table_name = any($1)
         union
         select table_name, privilege_type || ' (' || column_name || ')'
           from information_schema.column_privileges
          where grantee = 'anon' and table_schema = 'public' and table_name = any($1)`,
        [CLOSED],
      );

      expect(grants.rows).toEqual([]);

      const policies = await db.query<{ table: string; policy: string }>(
        `select tablename as table, policyname as policy
           from pg_policies
          where schemaname = 'public' and tablename = any($1)
            and ('anon' = any(roles) or 'public' = any(roles))`,
        [CLOSED],
      );

      expect(policies.rows).toEqual([]);
    });
  },
);
