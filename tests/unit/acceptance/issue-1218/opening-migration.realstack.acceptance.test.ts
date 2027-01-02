import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-1133/field-files";
import { MIGRATIONS, openingOrg, prepared } from "./opening-harness";

const LINE = "      ('staff_finance', 'field_accounts.prepare_opening'),\n";

const [MANIFEST, WITHDRAWAL, SETUP, WORKER_FUNDS] = MIGRATIONS;

const LATER = "20270357366926_al1219_opening_shadow.sql";

const SAVE =
  "function tenant_guard.save_field_account_opening(uuid,uuid,text,bigint,text,date,text,boolean,uuid,uuid)";

const ADDED = [
  "function private.field_account_earlier_facts(uuid,uuid,text,date,text)",
  "function private.field_account_opening_manifest_faults(uuid,uuid,text,uuid,text)",
  "function private.field_account_opening_manifest_whole()",
  "function private.field_account_opening_package(uuid,uuid,text,date)",
  "function private.field_account_opening_position_belongs()",
  "function private.field_account_opening_statement()",
  "function read_field_account_openings(uuid)",
  "function review_field_account_opening(uuid,uuid,text,date)",
  "function save_field_account_opening(uuid,uuid,text,bigint,text,date,text,boolean,uuid,uuid)",
  "function tenant_guard.read_field_account_openings(uuid)",
  "function tenant_guard.review_field_account_opening(uuid,uuid,text,date)",
  SAVE,
  "table private.field_account_opening_manifest_positions",
  "table private.field_account_opening_manifests",
];

const sql = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const down = (file: string) => sql(`rollback_${file}`);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 rolling the migrations back", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const capabilities = async () =>
    readText(
      readRow(
        (
          await db.query(
            "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS body",
          )
        ).rows[0],
      ).body,
    );

  const withoutLater = (run: () => Promise<void>) =>
    inTx(db, async () => {
      for (const later of undoing(filesFrom(LATER))) {
        await db.query(sql(later));
      }

      await run();
    });

  const apply = async () => {
    for (const file of MIGRATIONS) {
      await db.query(sql(file));
    }
  };

  const undo = async () => {
    for (const file of MIGRATIONS.toReversed()) {
      await db.query(down(file));
    }
  };

  const catalog = async () =>
    new Map(
      (await catalogOf(db)).map(({ kind, name, text }) => [
        `${readText(kind)} ${readText(name)}`,
        text,
      ]),
    );

  it.each(MIGRATIONS)("refuses %s while its successor is installed", (file) =>
    inTx(db, async () => {
      for (const later of undoing(filesFrom(LATER))) {
        if (later === `rollback_${LATER}` && file === WORKER_FUNDS) {
          break;
        }

        await db.query(sql(later));
      }

      for (const next of MIGRATIONS.slice(
        MIGRATIONS.indexOf(file) + 2,
      ).toReversed()) {
        await db.query(down(next));
      }

      await expect(attempt(db, down(file))).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
    }),
  );

  it.each([
    "private.field_account_closes",
    "private.field_account_close_lines",
    "private.field_account_opening_corrections",
    "private.field_account_opening_successors",
    "private.field_account_starts",
  ])("names every reader and writer of %s", async (table) => {
    const registry = readFileSync(
      "docs/security/rls-deny-by-default-exceptions.json",
      "utf-8",
    );

    const { rows } = await db.query(
      `SELECT ARRAY(SELECT DISTINCT format('%s.%s (SECURITY %s, owner %s)',p.pronamespace::regnamespace,p.proname,
           CASE WHEN p.prosecdef THEN 'DEFINER' ELSE 'INVOKER' END,pg_get_userbyid(p.proowner)) AS path
           FROM pg_proc p WHERE strpos(p.prosrc,$1)>0 ORDER BY path) AS actual,
        ARRAY(SELECT jsonb_array_elements_text(e->'code_paths') AS path FROM jsonb_array_elements($2::jsonb->'entries') e WHERE e->>'table'=$1 ORDER BY path) AS named`,
      [table, registry],
    );

    const { actual, named } = readRow(rows[0]);
    expect(named).toEqual(actual);
  });

  it("removes everything it added, and only that", () =>
    withoutLater(async () => {
      const applied = await catalog();
      await undo();
      const removed = await catalog();

      expect(
        [...applied.keys()].filter(
          (name) => /^(?:function|table) /u.test(name) && !removed.has(name),
        ),
      ).toEqual(ADDED);

      expect(
        [...removed.keys()].filter(
          (name) => removed.get(name) !== applied.get(name),
        ),
      ).toEqual(["function authz.assignment_capabilities(uuid)"]);

      await apply();

      await expect(catalog()).resolves.toEqual(applied);
    }));

  it("puts back the exact text of what each later migration changed", () =>
    withoutLater(async () => {
      const changed = async (file: string) => {
        const before = await catalog();
        await db.query(down(file));
        const after = await catalog();

        return {
          restored: after,
          names: [...after.keys()].filter(
            (name) => after.get(name) !== before.get(name),
          ),
        };
      };

      const withWorkerFunds = await changed(WORKER_FUNDS);

      expect(withWorkerFunds.names).toEqual([
        "function private.field_account_opening_package(uuid,uuid,text,date)",
      ]);

      const withoutSetup = await changed(SETUP);

      expect(withoutSetup.names).toEqual([
        "function review_field_account_opening(uuid,uuid,text,date)",
        "function save_field_account_opening(uuid,uuid,text,bigint,text,date,text,boolean,uuid,uuid)",
        SAVE,
      ]);

      const withoutRepair = await changed(WITHDRAWAL);

      expect(withoutRepair.names).toEqual([SAVE]);

      await db.query(down(MANIFEST));
      await db.query(sql(MANIFEST));

      await expect(catalog()).resolves.toEqual(withoutRepair.restored);

      await db.query(sql(WITHDRAWAL));

      await expect(catalog()).resolves.toEqual(withoutSetup.restored);

      await db.query(sql(SETUP));

      await expect(catalog()).resolves.toEqual(withWorkerFunds.restored);
    }));

  it("runs each check that waits for the commit as its owner, and lets nobody else call it", async () => {
    const { rows } = await db.query(
      `SELECT t.tgname AS name, p.prosecdef AS as_owner, pg_get_userbyid(p.proowner) AS owner,
              p.proconfig AS settings,
              ARRAY(SELECT a.grantee::regrole::text
                      FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
                     WHERE a.grantee <> p.proowner) AS others
         FROM pg_trigger AS t
         JOIN pg_proc AS p ON p.oid = t.tgfoid
         JOIN pg_class AS c ON c.oid = t.tgrelid
        WHERE t.tginitdeferred AND NOT t.tgisinternal
          AND c.relnamespace = 'private'::regnamespace AND c.relname LIKE 'field\\_%'`,
    );

    const checks = readRows(rows);

    expect(checks.map(({ name }) => name)).toContain(
      "field_account_opening_manifests_whole",
    );

    for (const { name, ...rights } of checks) {
      expect(rights, readText(name)).toEqual({
        as_owner: true,
        owner: "postgres",
        settings: ['search_path=""'],
        others: [],
      });
    }
  });

  it("keeps the line that another branch adds at the same place", () =>
    withoutLater(async () => {
      const anchor =
        "      ('staff_finance', 'field_accounts.manage_publication'),\n";

      const other = "      ('staff_finance', 'field_accounts.close_cycles'),\n";

      await undo();
      const before = await capabilities();
      const joined = before.replace(anchor, `${anchor}${other}`);
      await db.query(joined);
      await apply();

      await expect(capabilities()).resolves.toBe(
        before.replace(anchor, `${anchor}${LINE}${other}`),
      );

      await undo();

      await expect(capabilities()).resolves.toBe(joined);
    }));

  it("refuses to roll back over a prepared opening, and to run twice", () =>
    inTx(db, async () => {
      await prepared(db, await openingOrg(db));
      await role(db, null);

      await expect(attempt(db, down(MANIFEST))).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });

      await expect(attempt(db, sql(MANIFEST))).resolves.toMatchObject({
        ok: false,
        code: "42P07",
      });
    }));
});
