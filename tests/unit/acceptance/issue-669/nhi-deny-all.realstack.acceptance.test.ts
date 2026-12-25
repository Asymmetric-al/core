import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import {
  TABLES,
  TOUCH,
  accountOf,
  grantTo,
  one,
  organization,
} from "./nhi-harness";

const REQUEST_ROLES = ["anon", "authenticated", "service_role"] as const;

const OUTSIDERS = [...REQUEST_ROLES, "tenant_guard"] as const;

const STATEMENTS = TABLES.flatMap((table) => [
  `SELECT * FROM ${table}`,
  `SELECT id FROM ${table}`,
  `INSERT INTO ${table} (tenant_id) VALUES (gen_random_uuid())`,
  `UPDATE ${table} SET tenant_id = tenant_id`,
  `DELETE FROM ${table}`,
  `TRUNCATE ${table} CASCADE`,
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: nobody but the owner reaches the service account tables",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each(TABLES)(
      "%s forces row security, has no policy and gives nobody a privilege",
      async (table) => {
        await expect(
          one(
            db,
            `SELECT c.relowner::regrole::text AS owner, c.relrowsecurity AS rls,
                    c.relforcerowsecurity AS forced,
                    (SELECT count(*)::int FROM pg_policy AS p WHERE p.polrelid = c.oid) AS policies,
                    ARRAY(SELECT DISTINCT a.grantee::regrole::text
                            FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) AS a) AS holders,
                    (SELECT count(*)::int FROM pg_attribute AS a
                      WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_grants
               FROM pg_class AS c WHERE c.oid = $1::regclass`,
            [table],
          ),
        ).resolves.toEqual({
          owner: "postgres",
          rls: true,
          forced: true,
          policies: 0,
          holders: ["postgres"],
          column_grants: 0,
        });
      },
    );

    it("have exactly these columns: no role, and nothing that denies", async () => {
      const { rows } = await db.query(
        `SELECT c.oid::regclass::text AS table, array_agg(a.attname::text ORDER BY a.attnum) AS columns
           FROM pg_class AS c JOIN pg_attribute AS a ON a.attrelid = c.oid
          WHERE c.oid = ANY ($1::regclass[]) AND a.attnum > 0 AND NOT a.attisdropped
          GROUP BY c.oid`,
        [`{${TABLES.join(",")}}`],
      );

      expect(
        Object.fromEntries(
          readRows(rows).map(({ table, columns }) => [table, columns]),
        ),
      ).toEqual({
        "authz.service_accounts": [
          "id",
          "tenant_id",
          "owner_membership_id",
          "display_name",
          "is_active",
          "credential_epoch",
          "sender_constraint",
          "created_at",
          "updated_at",
        ],
        "authz.service_account_capability_grants": [
          "id",
          "service_account_id",
          "tenant_id",
          "capability",
          "granted_by_assignment_id",
          "expires_at",
          "created_at",
        ],
      });
    });

    it.each(OUTSIDERS)("answers 42501 to every statement of %s", (outsider) =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        await grantTo(db, admin, await accountOf(db, owner));
        await enterAs(db, outsider, owner.tenant);

        for (const sql of STATEMENTS) {
          const { code } = await attempt(db, sql);
          expect([sql, code]).toEqual([sql, "42501"]);
        }
      }),
    );

    it("answers 42501 to the account's own owner and to an administrator", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        await accountOf(db, owner);

        for (const who of [owner, admin]) {
          await expect(
            asCaller(db, who, "SELECT * FROM authz.service_accounts"),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("lets nobody but its owner execute the trigger function, which runs with the writer's rights", async () => {
      await role(db, null);
      await expect(
        one(
          db,
          `SELECT p.prosecdef AS definer, p.proconfig AS config,
                  ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                          FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a) AS holders
             FROM pg_proc AS p WHERE p.oid = $1::regprocedure`,
          [TOUCH],
        ),
      ).resolves.toEqual({
        definer: false,
        config: ['search_path=""'],
        holders: ["postgres"],
      });
    });
  },
);
