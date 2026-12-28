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

const ENTERED =
  "(tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id))";

const READS = TABLES.flatMap((table) => [
  `SELECT * FROM ${table}`,
  `SELECT id FROM ${table}`,
]);

const WRITES = TABLES.flatMap((table) => [
  `INSERT INTO ${table} (tenant_id) VALUES (gen_random_uuid())`,
  `UPDATE ${table} SET tenant_id = tenant_id`,
  `DELETE FROM ${table}`,
  `TRUNCATE ${table} CASCADE`,
]);

const AGENT_FIELDS = [
  "id",
  "tenant_id",
  "owner_membership_id",
  "display_name",
  "sender_constraint",
  "created_at",
].map((column) => `UPDATE authz.service_accounts SET ${column} = ${column}`);

const GUARD_COLUMNS: Record<(typeof TABLES)[number], string[]> = {
  "authz.service_accounts": [
    "credential_epoch tenant_guard UPDATE",
    "display_name tenant_guard INSERT",
    "id tenant_guard INSERT",
    "is_active tenant_guard UPDATE",
    "owner_membership_id tenant_guard INSERT",
    "stop_cause tenant_guard UPDATE",
    "stopped_at tenant_guard UPDATE",
    "tenant_id tenant_guard INSERT",
    "updated_at tenant_guard UPDATE",
  ],
  "authz.service_account_capability_grants": [
    "capability tenant_guard INSERT",
    "expires_at tenant_guard INSERT",
    "granted_by_assignment_id tenant_guard INSERT",
    "service_account_id tenant_guard INSERT",
    "tenant_id tenant_guard INSERT",
  ],
};

const DELETE_GRANTS = "DELETE FROM authz.service_account_capability_grants";

const GUARD_WRITERS: Record<(typeof TABLES)[number], string[]> = {
  "authz.service_accounts": [],
  "authz.service_account_capability_grants": ["tenant_guard DELETE"],
};

const REFUSALS = [
  ...REQUEST_ROLES.map((name) => [name, [...READS, ...WRITES]] as const),
  [
    "tenant_guard",
    [
      ...WRITES.filter((sql) => sql !== DELETE_GRANTS),
      ...AGENT_FIELDS,
      "INSERT INTO authz.service_accounts (tenant_id, credential_epoch) VALUES (gen_random_uuid(), 1)",
      "UPDATE authz.service_account_capability_grants SET expires_at = NULL",
      "SELECT id FROM authz.service_account_capability_grants FOR SHARE",
    ],
  ] as const,
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: nobody but the owner and the guard reaches the service account tables",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each(TABLES)(
      "%s forces row security and lets the guard read its own organization, and nobody else",
      async (table) => {
        await expect(
          one(
            db,
            `SELECT c.relowner::regrole::text AS owner, c.relrowsecurity AS rls,
                    c.relforcerowsecurity AS forced,
                    ARRAY(SELECT concat_ws(' ', p.polname, p.polcmd, p.polroles::regrole[], p.polpermissive,
                                           pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
                            FROM pg_policy AS p WHERE p.polrelid = c.oid) AS policies,
                    ARRAY(SELECT concat_ws(' ', a.grantee::regrole, a.privilege_type)
                            FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) AS a
                           WHERE a.grantee <> c.relowner AND a.privilege_type <> 'SELECT') AS writers,
                    ARRAY(SELECT DISTINCT a.grantee::regrole::text
                            FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) AS a
                           WHERE a.grantee <> c.relowner) AS holders,
                    ARRAY(SELECT concat_ws(' ', a.attname, g.grantee::regrole, g.privilege_type)
                            FROM pg_attribute AS a, aclexplode(a.attacl) AS g
                           WHERE a.attrelid = c.oid
                           ORDER BY a.attname COLLATE "C") AS column_grants
               FROM pg_class AS c WHERE c.oid = $1::regclass`,
            [table],
          ),
        ).resolves.toEqual({
          owner: "postgres",
          rls: true,
          forced: true,
          policies: [
            `tenant_guard_isolation * {tenant_guard} t ${ENTERED} ${ENTERED}`,
          ],
          writers: GUARD_WRITERS[table],
          holders: ["tenant_guard"],
          column_grants: GUARD_COLUMNS[table],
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
          "stopped_at",
          "stop_cause",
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

    it.each(REFUSALS)(
      "answers 42501 to %s, for all it may not do",
      (outsider, statements) =>
        inTx(db, async () => {
          const { owner, admin } = await organization(db);
          await grantTo(db, admin, await accountOf(db, owner));
          await enterAs(db, outsider, owner.tenant);

          for (const sql of statements) {
            const { code } = await attempt(db, sql);
            expect([sql, code]).toEqual([sql, "42501"]);
          }
        }),
    );

    it("shows the guard the rows of the organization it entered, and none before it enters", () =>
      inTx(db, async () => {
        const [here, there] = [await organization(db), await organization(db)];

        for (const { owner, admin } of [here, there]) {
          await grantTo(db, admin, await accountOf(db, owner));
        }

        const seen = async () =>
          await Promise.all(
            TABLES.map(async (table) => {
              const { rows } = await db.query(
                `SELECT DISTINCT tenant_id FROM ${table}`,
              );

              return readRows(rows).map(({ tenant_id }) => tenant_id);
            }),
          );

        await enterAs(db, "tenant_guard", here.tenant);
        await expect(seen()).resolves.toEqual([[here.tenant], [here.tenant]]);

        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
        await expect(seen()).resolves.toEqual([[], []]);
      }));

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
