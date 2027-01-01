import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { startedOrg } from "../issue-1148/support-cycle-harness";
import type { CycleScope } from "../issue-1148/support-cycle-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  check,
  checkAndRepair,
  damage,
  forget,
  missedGift,
} from "./integrity-harness";

const MIGRATION = "20270357366928_al1150_integrity_records.sql";

const inside = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 the records of the account checks", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const recordsOf = async (
    { tenant, entity }: Pick<CycleScope, "tenant" | "entity">,
    purpose = "integrity_case",
  ) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT r.record_key AS key, r.in_use AS "inUse", r.started_at::text AS "startedAt",
              to_jsonb(r.support_assignment_ids) AS assignments, to_jsonb(r.party_ids) AS people,
              r.currency, r.rule
         FROM private.field_records($1, $2, $3) AS r`,
      [tenant, entity, purpose],
    );

    return Object.fromEntries(
      readRows(rows).map(({ key, ...record }) => [readText(key), record]),
    );
  };

  const provedSolved = async (id: string) => {
    const { rows } = await db.query(
      `SELECT e.recorded_at::text AS at FROM private.field_account_integrity_events AS e
        WHERE e.case_id = $1 AND e.kind = 'cleared'`,
      [id],
    );

    return readRows(rows).map(({ at }) => readText(at));
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("starts the period of a problem with the check that proved it solved, and still needs it when the same problem came back", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const { gift } = await missedGift(db, started);
      await check(db, org);
      const [first = ""] = (await caseIds(db, org.tenant)).map(readText);

      const open = {
        inUse: true,
        startedAt: null,
        assignments: [ana.assignment],
        people: [],
        currency: "usd",
        rule: "gift_not_counted",
      };

      await expect(recordsOf(org)).resolves.toEqual({ [first]: open });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        repairs: ["applied"],
      });
      await expect(recordsOf(org)).resolves.toEqual({ [first]: open });
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });

      const [solvedAt] = await provedSolved(first);
      const solved = { ...open, inUse: false, startedAt: solvedAt };

      expect(solvedAt).toBeDefined();
      await expect(recordsOf(org)).resolves.toEqual({ [first]: solved });
      await forget(db, gift);
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      const [, second = ""] = (await caseIds(db, org.tenant)).map(readText);

      await expect(recordsOf(org)).resolves.toEqual({
        [first]: { ...solved, inUse: true },
        [second]: open,
      });
    }));

  it("is about everybody whose account it ever held", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water } = started;
      await missedGift(db, started);
      await check(db, org);
      const [id = ""] = (await caseIds(db, org.tenant)).map(readText);
      await role(db, null);
      await db.query(
        `SELECT private.add_field_account_integrity_event($1, $2, 'changed', pg_current_snapshot(), 1,
                  ARRAY['gift_missing'], NULL, NULL, ARRAY[$3]::uuid[])`,
        [org.tenant, id, water.account],
      );

      const { [id]: record } = await recordsOf(org);

      expect(record?.assignments).toHaveLength(2);
      expect(record?.assignments).toEqual(
        expect.arrayContaining([ana.assignment, water.assignment]),
      );
    }));

  it("is about somebody unknown when nobody can tell whose a gift is, and about nobody when it is about a whole currency", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      await missedGift(db, started);
      await damage(
        db,
        "DELETE FROM private.field_account_assessment_policies WHERE tenant_id = $1",
        [org.tenant],
      );
      await db.query(
        `CREATE OR REPLACE FUNCTION private.field_account_gift_scope(
           p_tenant_id uuid, p_gift_id uuid, p_missing boolean)
         RETURNS uuid[] LANGUAGE sql STABLE SET search_path = '' AS 'SELECT NULL::uuid[]'`,
      );
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted", "policy_missing"],
      });

      expect(
        Object.values(await recordsOf(org)).map(
          ({ rule, assignments, people }) => [rule, assignments, people],
        ),
      ).toEqual(
        expect.arrayContaining([
          ["gift_not_counted", [], [null]],
          ["policy_missing", [], []],
        ]),
      );
    }));

  it("shows nothing of another Legal Entity or organization, and the notes of a check as work that goes on", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      await missedGift(db, started);
      await check(db, org);
      const other = await addEntity(db, org.tenant);
      const [id = ""] = (await caseIds(db, org.tenant)).map(readText);

      await expect(recordsOf(org)).resolves.toHaveProperty(id);
      await expect(recordsOf(org, "integrity_work")).resolves.toEqual({
        usd: {
          inUse: true,
          startedAt: null,
          assignments: [],
          people: [],
          currency: "usd",
          rule: null,
        },
      });

      for (const scope of [
        { ...org, entity: other },
        { ...org, tenant: randomUUID() },
      ]) {
        await expect(recordsOf(scope)).resolves.toEqual({});
        await expect(recordsOf(scope, "integrity_work")).resolves.toEqual({});
      }
    }));

  it("goes back only while no schedule names its kinds, and comes again to the same catalog", () =>
    inTx(db, async () => {
      const back = inside(`rollback_${MIGRATION}`);

      const state = async () => {
        const { rows } = await db.query(
          "SELECT p AS kind FROM private.field_records_purposes AS p ORDER BY p.purpose",
        );

        return { kinds: rows, catalog: await catalogOf(db) };
      };

      const before = await state();
      await db.query("SAVEPOINT unused");
      await db.query(
        `INSERT INTO private.field_records_schedules
           (version, purpose, starts_from, jurisdiction, period_unit, floor_length, keep_lengths,
            kept_because, use_limits, copies, sources, reviewed_by, reviewed_on, review_due_on,
            effective_from, earlier_results)
         VALUES (1, 'integrity_case', 'case_cleared', 'US', 'year', 7, '{7}', 'Test', 'Test', 'Test',
                 '{Test}', 'Test', '2026-01-01', '2027-01-01', '2026-01-01T00:00:00Z', 'keep')`,
      );
      await expect(attempt(db, back)).resolves.toMatchObject({
        ok: false,
        code: "23503",
      });
      await db.query("ROLLBACK TO SAVEPOINT unused");

      await db.query(back);

      const after = await state();

      expect(after.kinds).toHaveLength(before.kinds.length - 2);
      expect(
        after.catalog.filter((one) =>
          JSON.stringify(one).includes("field_records_of_integrity"),
        ),
      ).toEqual([]);

      await db.query(inside(MIGRATION));
      await expect(state()).resolves.toEqual(before);
    }));
});
