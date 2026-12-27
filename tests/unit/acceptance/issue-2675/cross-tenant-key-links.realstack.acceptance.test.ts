import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  readColumn,
  readInteger,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const GIVEHOPE = "00000000-0000-0000-0000-000000000001";
const HARBOR = "00000000-0000-0000-0000-000000000002";
const HARBOR_ADMIN = "33333333-3333-3333-3333-333333333333";
const TWO_ORG_DONOR = "44444444-4444-4444-4444-444444444444";

const recordedExceptions = z
  .object({
    entries: z.array(
      z.object({
        child: z.string(),
        constraint: z.string(),
        column: z.string(),
        parent: z.string(),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync("docs/security/same-tenant-key-exceptions.json", "utf-8"),
    ),
  ).entries;

async function tenantLinks(db: Client) {
  const keys = readRows(
    (
      await db.query(
        `WITH tenant_tables AS (
           SELECT c.oid, pg_catalog.format('%I.%I', n.nspname, c.relname) AS name
             FROM pg_catalog.pg_class AS c
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
             JOIN pg_catalog.pg_attribute AS a
               ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
            WHERE c.relkind IN ('r', 'p')
         )
         SELECT child.name || ' ' || k.conname || ' ' || ca.attname || ' ' || parent.name AS key,
                pg_catalog.format(
                  'SELECT %L AS key, pg_catalog.count(*)::int AS linked,
                          pg_catalog.count(*) FILTER (WHERE child.tenant_id <> parent.tenant_id %s)::int AS crossed
                     FROM %s AS child JOIN %s AS parent ON parent.%I = child.%I',
                  child.name || ' ' || k.conname || ' ' || ca.attname || ' ' || parent.name,
                  CASE WHEN parent.name = 'public.profiles' THEN
                    'AND NOT EXISTS (SELECT 1 FROM authz.memberships AS m
                                      WHERE m.tenant_id = child.tenant_id AND m.user_id IN (parent.id, parent.user_id))'
                  ELSE '' END,
                  child.name, parent.name, pa.attname, ca.attname
                ) AS sql
           FROM pg_catalog.pg_constraint AS k
           JOIN tenant_tables AS child ON child.oid = k.conrelid
           JOIN tenant_tables AS parent ON parent.oid = k.confrelid
           JOIN pg_catalog.pg_attribute AS ca ON ca.attrelid = k.conrelid AND ca.attnum = k.conkey[1]
           JOIN pg_catalog.pg_attribute AS pa ON pa.attrelid = k.confrelid AND pa.attnum = k.confkey[1]
          WHERE k.contype = 'f' AND pg_catalog.cardinality(k.conkey) = 1
          ORDER BY 1`,
      )
    ).rows,
  );

  const { rows } = await db.query(
    keys.map((row) => readText(readColumn(row, "sql"))).join(" UNION ALL "),
  );

  return readRows(rows).map((row) => ({
    key: readText(readColumn(row, "key")),
    linked: readInteger(readColumn(row, "linked")),
    crossed: readInteger(readColumn(row, "crossed")),
  }));
}

const crossedKeys = (links: Awaited<ReturnType<typeof tenantLinks>>) =>
  links
    .filter(({ crossed }) => crossed > 0)
    .map(({ key, crossed }) => `${key}: ${crossed}`);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-40: no single-column key between two tenant tables links a row to another organization's record",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("finds no crossed link in the populated database, across every such key and every recorded exception", async () => {
      const links = await tenantLinks(db);
      const checked = links.map(({ key }) => key);

      expect(recordedExceptions.length).toBeGreaterThan(0);
      expect(checked).toEqual(
        expect.arrayContaining(
          recordedExceptions.map(
            ({ child, constraint, column, parent }) =>
              `${child} ${constraint} ${column} ${parent}`,
          ),
        ),
      );

      const used = links.filter(({ linked }) => linked > 0);

      console.info(
        `${links.length} single-column keys between tenant tables, ${recordedExceptions.length} of them recorded exceptions; ${used.length} hold linked rows here: ${used.map(({ key, linked }) => `${key.split(" ")[1]} ${linked}`).join(", ")}`,
      );

      expect(used.length).toBeGreaterThan(0);
      expect(crossedKeys(links)).toEqual([]);
    });

    it("names the key when one organization's fund is pointed at another's missionary", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL session_replication_role = replica");

        const planted = await db.query(
          `UPDATE public.funds SET fund_kind = 'missionary', missionary_id = (SELECT id FROM public.missionaries WHERE tenant_id = $1 ORDER BY id LIMIT 1)
            WHERE id = (SELECT id FROM public.funds WHERE tenant_id = $2 ORDER BY id LIMIT 1)`,
          [GIVEHOPE, HARBOR],
        );

        expect(planted.rowCount).toBe(1);
        expect(crossedKeys(await tenantLinks(db))).toEqual([
          expect.stringMatching(
            /^public\.funds \S+ missionary_id public\.missionaries: 1$/,
          ),
        ]);
      }));

    it("judges a person by membership: another organization's administrator is a crossed link, a member of both is not", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL session_replication_role = replica");

        const nameCreator = (user: string) =>
          db.query(
            `UPDATE public.campaigns SET created_by = (SELECT id FROM public.profiles WHERE user_id = $1)
              WHERE id = (SELECT id FROM public.campaigns WHERE tenant_id = $2 ORDER BY id LIMIT 1)`,
            [user, GIVEHOPE],
          );

        await nameCreator(TWO_ORG_DONOR);
        expect(crossedKeys(await tenantLinks(db))).toEqual([]);

        await nameCreator(HARBOR_ADMIN);
        expect(crossedKeys(await tenantLinks(db))).toEqual([
          "public.campaigns campaigns_created_by_fkey created_by public.profiles: 1",
        ]);
      }));
  },
);
