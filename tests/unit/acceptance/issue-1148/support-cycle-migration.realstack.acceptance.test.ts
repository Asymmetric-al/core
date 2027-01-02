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
import {
  CLOSE_MIGRATION,
  CLOSE_TABLES,
  balances,
  capture,
  chosenOn,
  flush,
  frozen,
  give,
  startEntity,
  startedOrg,
} from "./support-cycle-harness";

const MIGRATIONS = "supabase/migrations";

const inside = (file: string) =>
  readFileSync(`${MIGRATIONS}/${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const FORWARD = inside(CLOSE_MIGRATION);

const BACK = inside(`rollback_${CLOSE_MIGRATION}`);

const CAPABILITIES = "authz.assignment_capabilities(uuid)";

const MINE = "      ('staff_finance', 'field_accounts.close_cycles'),";

const FUNCTIONS = [
  ...FORWARD.matchAll(/^CREATE FUNCTION (?<name>[a-z_]+\.\w+)/gmu),
].map(({ groups }) => groups?.name);

const NAMES = [
  ...new Set(
    [...CLOSE_TABLES, ...FUNCTIONS].map((name) =>
      readText(name?.split(".")[1]),
    ),
  ),
];

const LATER = filesFrom(CLOSE_MIGRATION).filter(
  (file) => file !== CLOSE_MIGRATION,
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1148 installs and goes back", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const linesOf = (text: unknown) => readText(text).split("\n").toSorted();

  const capabilities = async () => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT pg_get_functiondef(p.oid) AS text, p.proowner::regrole::text AS owner, p.proacl::text AS acl
         FROM pg_proc AS p WHERE p.oid = $1::regprocedure`,
      [CAPABILITIES],
    );

    const { text, owner, acl } = readRow(rows[0]);

    return {
      lines: linesOf(text),
      owner: readText(owner),
      acl: readText(acl),
    };
  };

  const catalog = async () =>
    (await catalogOf(db)).map((entry) =>
      entry.name === CAPABILITIES
        ? { ...entry, text: linesOf(entry.text) }
        : entry,
    );

  const installed = async () => {
    const { rows } = await db.query(
      `SELECT (SELECT count(*)::int FROM pg_class
                WHERE oid = ANY (ARRAY(SELECT to_regclass(t) FROM unnest($1::text[]) AS t))) AS tables,
              (SELECT count(*)::int FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
                WHERE n.nspname || '.' || p.proname = ANY ($2::text[])) AS functions`,
      [[...CLOSE_TABLES], FUNCTIONS],
    );

    return readRow(rows[0]);
  };

  const withoutLaterOnes = async () => {
    await flush(db);

    for (const file of undoing(LATER)) {
      await db.query(inside(file));
    }
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("goes back while unused and comes again to the same catalog, with gifts already counted", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      await flush(db);
      const counted = await balances(db, org.tenant);
      await withoutLaterOnes();
      await startEntity(db, org, { from });
      const before = await catalog();
      const held = await capabilities();
      await expect(installed()).resolves.toEqual({
        tables: CLOSE_TABLES.length,
        functions: FUNCTIONS.length,
      });
      await db.query(BACK);
      await expect(installed()).resolves.toEqual({ tables: 0, functions: 0 });
      await expect(capabilities()).resolves.toEqual({
        ...held,
        lines: held.lines.filter((line) => line !== MINE),
      });
      await expect(balances(db, org.tenant)).resolves.toEqual(counted);
      await db.query(FORWARD);
      await startEntity(db, org, { from });
      await expect(catalog()).resolves.toEqual(before);
      await cycles.closeNext();
    }));

  it("does not go back over a place, a cadence or a close", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");

      for (const use of [
        () => capture(db, org),
        () => chosenOn(db, org, 1, "biweekly", "2026-01-10"),
        () => cycles.closeNext(),
      ]) {
        await flush(db);
        await db.query("SAVEPOINT used");
        await use();
        const kept = await frozen(db, org.tenant);
        await flush(db);
        await expect(attempt(db, BACK)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "support cycles are in use: write a follow-up migration",
        });
        await expect(frozen(db, org.tenant)).resolves.toEqual(kept);
        await db.query("ROLLBACK TO SAVEPOINT used");
      }
    }));

  it("does not go back under a later migration that still uses it", () =>
    inTx(db, async () => {
      await withoutLaterOnes();

      const naming = (name: string) =>
        db.query(
          `CREATE FUNCTION private.of_a_sibling() RETURNS integer LANGUAGE sql AS $$ SELECT 1 AS ${name} $$`,
        );

      expect(NAMES).toContain("field_account_opening_sha256");

      for (const name of NAMES) {
        await db.query("SAVEPOINT used");
        await naming(name);
        await expect(attempt(db, BACK), name).resolves.toMatchObject({
          ok: false,
          code: "2BP01",
          message:
            "a later migration still uses the support cycles, take it back first: private.of_a_sibling()",
        });
        await db.query("ROLLBACK TO SAVEPOINT used");
      }

      await naming("field_account_opening_manifest");
      await db.query(BACK);
      await expect(installed()).resolves.toEqual({ tables: 0, functions: 0 });
    }));

  it("adds its own line to the capabilities that are installed, and takes only that back", () =>
    inTx(db, async () => {
      await withoutLaterOnes();
      const held = await capabilities();
      const theirs = "      ('staff_finance', 'field_accounts.of_a_sibling'),";
      const others = held.lines.filter((line) => line !== MINE);

      const { rows } = await db.query(
        "SELECT pg_get_functiondef($1::regprocedure) AS text",
        [CAPABILITIES],
      );

      const text = readText(readRow(rows[0]).text);
      await db.query(BACK);
      await db.query(text.replace(MINE, theirs));
      await db.query(FORWARD);
      await expect(capabilities()).resolves.toEqual({
        ...held,
        lines: [...held.lines, theirs].toSorted(),
      });
      await db.query(BACK);
      await expect(capabilities()).resolves.toEqual({
        ...held,
        lines: [...others, theirs].toSorted(),
      });
      await db.query(
        text
          .replace(`${MINE}\n`, "")
          .replace("'field_accounts.manage_publication'", "'renamed'"),
      );
      await expect(attempt(db, FORWARD)).resolves.toMatchObject({
        ok: false,
        message: "Unexpected text of authz.assignment_capabilities",
      });
    }));

  it("lets nobody but the owner run what the guard and signed-in people do not need", () =>
    inTx(db, async () => {
      const { rows } = await db.query(
        `SELECT n.nspname || '.' || p.proname AS name, array_agg(r.rolname::text ORDER BY r.rolname) AS runs
           FROM pg_proc AS p
           JOIN pg_namespace AS n ON n.oid = p.pronamespace
           JOIN pg_roles AS r ON r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
            AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
          WHERE n.nspname || '.' || p.proname = ANY ($1::text[])
          GROUP BY 1 ORDER BY 1`,
        [FUNCTIONS],
      );

      const people = ["authenticated"];
      const owned = ["authenticated", "tenant_guard"];
      const guard = ["tenant_guard"];

      expect(
        Object.fromEntries(
          readRows(rows).map(({ name, runs }) => [name, runs]),
        ),
      ).toEqual({
        "private.record_field_account_close": guard,
        "private.staff_field_account_cycles": guard,
        "private.staff_field_account_statements": guard,
        "public.choose_field_account_cadence": people,
        "public.close_field_account_cycle": people,
        "public.read_field_account_close": people,
        "public.read_field_account_cycles": people,
        "tenant_guard.choose_field_account_cadence": owned,
        "tenant_guard.close_field_account_cycle": owned,
        "tenant_guard.read_field_account_close": owned,
        "tenant_guard.read_field_account_cycles": owned,
      });
    }));
});
