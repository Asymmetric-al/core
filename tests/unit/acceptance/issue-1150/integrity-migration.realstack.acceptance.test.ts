import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import {
  balances,
  flush,
  give,
  startEntity,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  INTEGRITY_MIGRATION,
  INTEGRITY_TABLES,
  caseIds,
  casesOf,
  check,
  missedGift,
  occurrenceOf,
  unseen,
} from "./integrity-harness";

const inside = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const FORWARD = inside(INTEGRITY_MIGRATION);

const BACK = inside(`rollback_${INTEGRITY_MIGRATION}`);

const MINE = `      ('staff_finance', 'field_accounts.view_integrity'),
      ('staff_finance', 'field_accounts.repair_integrity'),\n`;

const VIEWS = [
  "private.field_account_integrity_scopes",
  "private.field_account_integrity_state",
  "tenant_guard.field_account_integrity_anchors",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 installs and goes back", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const capabilities = async () => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT pg_get_functiondef(p.oid) AS body, p.proowner::regrole::text AS owner, p.proacl::text AS acl
         FROM pg_proc AS p WHERE p.oid = 'authz.assignment_capabilities(uuid)'::regprocedure`,
    );

    const { body, owner, acl } = readRow(rows[0]);

    return {
      body: readText(body),
      owner: readText(owner),
      acl: readText(acl),
    };
  };

  const everything = async () => {
    const { rows } = await db.query(
      `SELECT v.oid::regclass::text AS name, pg_get_viewdef(v.oid) AS body, v.relacl::text AS acl,
              v.relowner::regrole::text AS owner, v.reloptions::text AS options
         FROM pg_class AS v JOIN pg_namespace AS n ON n.oid = v.relnamespace
        WHERE v.relkind = 'v' AND n.nspname IN ('private', 'tenant_guard') ORDER BY 1`,
    );

    return { catalog: await catalogOf(db), views: readRows(rows) };
  };

  const installed = async () => {
    const { rows } = await db.query(
      `SELECT ARRAY(
         SELECT c.oid::regclass::text FROM pg_class AS c
          WHERE c.relkind IN ('r', 'v') AND c.relname ~ 'field_account_integrity' ORDER BY 1) AS relations`,
    );

    return readRow(rows[0]).relations;
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("goes back while no case was ever opened, and comes again to the same catalog", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      await expect(check(db, org)).resolves.toMatchObject({ opened: [] });
      const counted = await balances(db, org.tenant);
      const held = await capabilities();
      await flush(db);
      const before = await everything();
      const names = [...INTEGRITY_TABLES, ...VIEWS].toSorted();
      await expect(installed()).resolves.toEqual(names);

      await db.query(BACK);
      await expect(installed()).resolves.toEqual([]);
      await expect(capabilities()).resolves.toEqual({
        ...held,
        body: held.body.replace(MINE, ""),
      });
      await expect(balances(db, org.tenant)).resolves.toEqual(counted);

      await db.query(FORWARD);
      await expect(everything()).resolves.toEqual(before);
      await expect(check(db, org)).resolves.toMatchObject({ opened: [] });
    }));

  it("does not go back over a case, not even a cleared one", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      const { gift } = await missedGift(db, started);
      await check(db, org);

      for (const step of ["open", "cleared"]) {
        const kept = await casesOf(db, org.tenant);
        await flush(db);
        expect({
          step,
          back: await attempt(db, BACK),
        }).toMatchObject({
          back: {
            ok: false,
            code: "23514",
            message: "integrity cases are in use: write a follow-up migration",
          },
        });
        await expect(casesOf(db, org.tenant)).resolves.toEqual(kept);
        await db.query(
          "SELECT private.process_field_account_gift($1, $2, true)",
          [org.tenant, gift],
        );
        await check(db, org);
      }
    }));

  it("adds its own two lines to the capabilities that are installed, and takes only those back", () =>
    inTx(db, async () => {
      const held = await capabilities();
      const theirs = `      ('staff_finance', 'field_accounts.of_a_sibling'),\n`;
      const both = held.body.replace(MINE, `${MINE}${theirs}`);
      expect(both).not.toBe(held.body);
      await db.query(BACK);
      await db.query(both.replace(MINE, ""));
      await db.query(FORWARD);
      await expect(capabilities()).resolves.toEqual({ ...held, body: both });
      await db.query(BACK);
      await expect(capabilities()).resolves.toEqual({
        ...held,
        body: both.replace(MINE, ""),
      });
      await db.query(
        both
          .replace(MINE, "")
          .replace("'field_accounts.close_cycles'", "'renamed'"),
      );
      await expect(attempt(db, FORWARD)).resolves.toMatchObject({
        ok: false,
        message: "Unexpected text of authz.assignment_capabilities",
      });
    }));

  it("gives each role what it needs and nobody a table", () =>
    inTx(db, async () => {
      const { rows } = await db.query(
        `SELECT n.nspname || '.' || p.proname AS name,
                array_agg(r.rolname::text ORDER BY r.rolname) FILTER (WHERE has_function_privilege(r.rolname, p.oid, 'EXECUTE')) AS runs
           FROM pg_proc AS p
           JOIN pg_namespace AS n ON n.oid = p.pronamespace
          CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(rolname)
          WHERE n.nspname || '.' || p.proname = ANY ($1::text[])
          GROUP BY 1 ORDER BY 1`,
        [
          [
            ...FORWARD.matchAll(/^CREATE FUNCTION (?<name>[a-z_]+\.\w+)/gmu),
          ].map(({ groups }) => groups?.name),
        ],
      );

      const nobody = null;
      const people = ["authenticated"];
      const worker = ["service_role"];
      const guard = ["tenant_guard"];

      expect(
        Object.fromEntries(
          readRows(rows).map(({ name, runs }) => [name, runs]),
        ),
      ).toEqual({
        "private.add_field_account_integrity_event": nobody,
        "private.check_field_account_integrity": guard,
        "private.field_account_containment": nobody,
        "private.field_account_further_faults": nobody,
        "private.field_account_gift_scope": nobody,
        "private.field_account_integrity_findings": nobody,
        "private.field_account_integrity_objections": nobody,
        "private.field_account_misplaced_gifts": nobody,
        "private.field_account_occurrence_fault": nobody,
        "private.field_account_scope_has_started": worker,
        "private.repair_field_account_integrity_case": guard,
        "private.staff_field_account_integrity": guard,
        "public.check_field_account_integrity": worker,
        "public.due_field_account_integrity_checks": worker,
        "public.read_field_account_integrity": people,
        "public.repair_due_field_account_integrity_case": worker,
        "public.repair_field_account_integrity_case": people,
        "tenant_guard.check_field_account_integrity": [
          "service_role",
          "tenant_guard",
        ],
        "tenant_guard.read_field_account_integrity": [
          "authenticated",
          "tenant_guard",
        ],
        "tenant_guard.repair_due_field_account_integrity_case": [
          "service_role",
          "tenant_guard",
        ],
        "tenant_guard.repair_field_account_integrity_case": [
          "authenticated",
          "tenant_guard",
        ],
      });

      const { rows: held } = await db.query(
        `SELECT c.name, r.rolname || ' ' || p.privilege AS may
           FROM unnest($1::text[]) AS c(name)
          CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(rolname)
          CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(privilege)
          WHERE has_table_privilege(r.rolname, c.name, p.privilege) ORDER BY 1, 2`,
        [[...INTEGRITY_TABLES, ...VIEWS]],
      );

      expect(readRows(held)).toEqual([
        {
          name: "tenant_guard.field_account_integrity_anchors",
          may: "service_role SELECT",
        },
      ]);
    }));

  it("keeps every case and event as it was written, for every role and in replica mode too", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      await missedGift(db, started);
      await check(db, org);
      const kept = await casesOf(db, org.tenant);

      for (const mode of ["origin", "replica"]) {
        await db.query(`SET LOCAL session_replication_role = ${mode}`);

        for (const table of INTEGRITY_TABLES.slice(0, 2)) {
          for (const sql of [
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      }

      await db.query("SET LOCAL session_replication_role = origin");
      await expect(casesOf(db, org.tenant)).resolves.toEqual(kept);
    }));

  it("takes no record that a check would never write", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const elsewhere = await startedOrg(db, from);
      await startEntity(db, org, { from });
      const { gift } = await missedGift(db, started);

      const theirs = await unseen(db, () =>
        give(db, elsewhere.org, elsewhere.ana.fund, 300, "2026-01-08"),
      );

      const other = await give(db, org, ana.fund, 200, "2026-01-09");
      await check(db, org);
      const id = readText((await caseIds(db, org.tenant))[0]);
      const occurrence = await occurrenceOf(db, other.gift);

      const event = (values: Record<string, string>) => {
        const row = {
          tenant_id: `'${org.tenant}'`,
          case_id: `'${id}'`,
          number: "2",
          kind: "'changed'",
          previous_kind: "'opened'",
          codes: "ARRAY['gift_error']",
          check_version: "1",
          fence: "pg_current_snapshot()",
          recorded_at: "now()",
          ...values,
        };

        return `INSERT INTO private.field_account_integrity_events (${Object.keys(row).join(", ")})
                VALUES (${Object.values(row).join(", ")})`;
      };

      const opened = (values: Record<string, string>) => {
        const row = {
          tenant_id: `'${org.tenant}'`,
          legal_entity_id: `'${org.entity}'`,
          currency: "'usd'",
          cause: "'gift_not_counted'",
          recurrence: "1",
          ...values,
        };

        return `INSERT INTO private.field_account_integrity_cases (${Object.keys(row).join(", ")})
                VALUES (${Object.values(row).join(", ")})`;
      };

      const person = `'${randomUUID()}'`;

      for (const [reason, sql, code] of [
        ["a gap in the numbers", event({ number: "3" }), "23503"],
        [
          "a second opening",
          event({ kind: "'opened'", previous_kind: "'opened'" }),
          "23514",
        ],
        [
          "another past than the one that happened",
          event({ previous_kind: "'repaired'" }),
          "23503",
        ],
        [
          "an event after a clearing",
          event({ previous_kind: "'cleared'" }),
          "23514",
        ],
        ["a clearing without a reason", event({ codes: "'{}'" }), "23514"],
        [
          "a person on what only a check may write",
          event({
            kind: "'cleared'",
            recorded_by: person,
            recorded_by_assignment_id: `'${org.finance.assignment}'`,
            command_id: person,
            correlation_id: person,
          }),
          "23514",
        ],
        [
          "half a person",
          event({ kind: "'repaired'", recorded_by: person }),
          "23514",
        ],
        [
          "an event of another organization",
          event({ tenant_id: `'${elsewhere.org.tenant}'` }),
          "23503",
        ],
        [
          "a gift of another organization",
          opened({ posted_gift_id: `'${theirs.gift}'` }),
          "23503",
        ],
        [
          "a gift in another currency",
          opened({ posted_gift_id: `'${other.gift}'`, currency: "'eur'" }),
          "23503",
        ],
        ["a case without its gift", opened({}), "23514"],
        [
          "a case about two things",
          opened({
            posted_gift_id: `'${other.gift}'`,
            occurrence_id: `'${occurrence}'`,
          }),
          "23514",
        ],
        [
          "a second case for one fault",
          opened({ posted_gift_id: `'${gift}'` }),
          "23505",
        ],
        [
          "a return without a first time",
          opened({ posted_gift_id: `'${other.gift}'`, recurrence: "2" }),
          "23503",
        ],
        [
          "a cause that nobody defined",
          opened({ cause: "'anything'", field_account_id: `'${ana.account}'` }),
          "23514",
        ],
      ] as const) {
        const { ok, code: answered } = await attempt(db, sql);

        expect({ reason, ok, code: answered }).toEqual({
          reason,
          ok: false,
          code,
        });
      }

      await flush(db);
      await expect(
        attempt(db, event({ kind: "'repaired'" })),
      ).resolves.toMatchObject({ ok: true });
    }));

  it("refuses a tenant that was not entered, a foreign scope and a frozen snapshot", () =>
    inTx(db, async () => {
      const { org } = await startedOrg(db, from);
      const elsewhere = await oneEntityTenant(db);

      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        elsewhere.tenant,
      ]);
      await role(db, "tenant_guard");

      for (const call of [
        "private.check_field_account_integrity($1, $2, 'usd')",
        "private.repair_field_account_integrity_case($1, ARRAY[$2]::uuid[], gen_random_uuid(), 'usd')",
        "private.staff_field_account_integrity($1, ARRAY[$2]::uuid[], 'open', NULL)",
      ]) {
        await expect(
          attempt(db, `SELECT ${call}`, [org.tenant, org.entity]),
        ).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message: "wrong_field_account_tenant",
        });
      }

      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");

      for (const call of [
        "tenant_guard.check_field_account_integrity($1, $2, 'usd')",
        "tenant_guard.repair_due_field_account_integrity_case($1, $2, 'usd', gen_random_uuid())",
      ]) {
        await expect(
          attempt(db, `SELECT ${call}`, [org.tenant, elsewhere.entity]),
        ).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message: "unknown_field_account_scope",
        });
      }

      await role(db, null);
      await db.query("ROLLBACK");
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const again = await oneEntityTenant(db);
      await expect(
        asCaller(
          db,
          again.finance,
          "SELECT public.repair_field_account_integrity_case($1, $2, 1, $3, $4)",
          [again.tenant, randomUUID(), randomUUID(), randomUUID()],
        ),
      ).resolves.toMatchObject({ ok: false, code: "25001" });
    }));
});
