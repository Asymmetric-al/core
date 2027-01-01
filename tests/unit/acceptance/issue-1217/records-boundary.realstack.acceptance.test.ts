import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { missionary, peopleOrg } from "../issue-1133/people-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";
import {
  MIGRATION,
  endedOn,
  held,
  migration,
  period,
  plantSchedule,
  recordedResults,
  releasingHold,
} from "./records-harness";

const OPENING_RECORDS = "20270357366927_al1217_opening_records.sql";

const FACTS = {
  field_records_schedules: "kept_because",
  field_records_impacts: "content",
  field_records_choices: "reason",
  field_records_results: "record_key",
  field_records_holds: "reference",
  field_records_hold_releases: "reason",
} as const;

const NOT_A_SCHEDULE = [
  [
    "keeps for less than its own floor",
    { floor: 7, lengths: [8, 6] },
    "field_records_schedules_lengths_check",
  ],
  [
    "keeps for longer than its own limit",
    { floor: 1, ceiling: 3, lengths: [2, 4] },
    "field_records_schedules_lengths_check",
  ],
  [
    "offers no period",
    { lengths: [] },
    "field_records_schedules_lengths_check",
  ],
  [
    "is for a work relationship that nobody settled",
    { relationship: "unresolved" },
    "field_records_schedules_relationship_check",
  ],
  [
    "was due for review before it was reviewed",
    { reviewDueOn: "1999-12-31" },
    "field_records_schedules_review_check",
  ],
  [
    "moves results from before the first version",
    { moves: true },
    "field_records_schedules_order_check",
  ],
  [
    "is a later version without an earlier one",
    { version: 2, effectiveFrom: "2999-01-01T00:00:00Z" },
    "field_records_schedules_order_check",
  ],
  [
    "is a later version that reaches back to before it was recorded",
    {
      version: 2,
      effectiveFrom: "2020-01-01T00:00:00Z",
      previousEffectiveFrom: "2000-01-01T00:00:00Z",
    },
    "field_records_schedules_order_check",
  ],
  [
    "is a later version that starts before the earlier one",
    {
      version: 2,
      effectiveFrom: "2001-01-01T00:00:00Z",
      previousEffectiveFrom: "2002-01-01T00:00:00Z",
      recordedAt: "2000-06-01T00:00:00Z",
    },
    "field_records_schedules_order_check",
  ],
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 what guards the records tables", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("changes and removes no schedule, choice, result, hold or release, even with ordinary triggers off", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);
      const { service } = fieldAccountsFor(db, org.finance);
      await endedOn(db, org, party, ["2016-02-29T12:00:00Z"]);
      await plantSchedule(db, "support_participant", { lengths: [7, 8] });
      await service.saveFieldRecordsPeriod(period(org, 8));
      await recordedResults(db, org);
      await service.releaseFieldRecordsHold(
        releasingHold(org, await held(db, org)),
      );
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      for (const triggers of ["origin", "replica"]) {
        await db.query(`SET LOCAL session_replication_role = ${triggers}`);

        for (const [table, column] of Object.entries(FACTS)) {
          const { rows } = await db.query(
            `SELECT EXISTS (SELECT 1 FROM private.${table}) AS recorded`,
          );

          expect(readRow(rows[0]), table).toEqual({ recorded: true });

          for (const sql of [
            `UPDATE private.${table} SET ${column} = ${column}`,
            `DELETE FROM private.${table}`,
            `TRUNCATE private.${table} CASCADE`,
          ]) {
            await expect(attempt(db, sql), sql).resolves.toMatchObject({
              ok: false,
              code: "23514",
            });
          }
        }
      }
    }));

  it("gives no signed-in role, server job or visitor a table, a kind or a schedule to write", async () => {
    const { rows } = await db.query(
      `SELECT c.relname AS "table", c.relrowsecurity AND c.relforcerowsecurity AS "rowSecurity",
              ARRAY(SELECT a.grantee::regrole || ' ' || a.privilege_type
                      FROM aclexplode(c.relacl) AS a
                     WHERE a.grantee <> c.relowner
                     ORDER BY 1) AS grants
         FROM pg_class AS c
        WHERE c.relnamespace = 'private'::regnamespace AND c.relkind = 'r'
          AND c.relname LIKE 'field\\_records\\_%'
        ORDER BY 1`,
    );

    const reads = ["tenant_guard SELECT"];
    const adds = ["tenant_guard INSERT", "tenant_guard SELECT"];

    expect(readRows(rows)).toEqual(
      Object.entries({
        field_records_choices: adds,
        field_records_hold_releases: adds,
        field_records_holds: adds,
        field_records_impacts: adds,
        field_records_purposes: reads,
        field_records_results: adds,
        field_records_schedules: reads,
      }).map(([table, grants]) => ({ table, rowSecurity: true, grants })),
    );
  });

  it.each(NOT_A_SCHEDULE)(
    "refuses a schedule that %s",
    (_why, changes, constraint) =>
      inTx(db, async () => {
        const { version, previousEffectiveFrom } = {
          version: 1,
          previousEffectiveFrom: "2000-01-01T00:00:00Z",
          ...changes,
        };

        if (version > 1) {
          await plantSchedule(db, "support_participant", {
            effectiveFrom: previousEffectiveFrom,
          });
        }

        await expect(
          plantSchedule(db, "support_participant", {
            ...changes,
            lengths: "lengths" in changes ? [...changes.lengths] : [7],
          }),
        ).rejects.toMatchObject({ code: "23514", constraint });
      }),
  );

  it("goes back only while there is no schedule and no hold, and forward again gives the same catalogue", () =>
    inTx(db, async () => {
      const down = migration("rollback_");
      const files = filesFrom(MIGRATION);
      const before = await catalogOf(db);
      const org = await peopleOrg(db);
      await role(db, null);

      for (const later of undoing(files).slice(0, -1)) {
        await db.query(migration("", later));
      }

      await db.query("SAVEPOINT unused");
      await held(db, org);
      await role(db, null);
      await expect(attempt(db, down)).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
      await db.query("ROLLBACK TO SAVEPOINT unused");
      await plantSchedule(db, "support_participant");
      await expect(attempt(db, down)).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
      await db.query("ROLLBACK TO SAVEPOINT unused");

      await db.query(down);

      expect(
        (await catalogOf(db)).filter((one) =>
          /field_record|manage_records/u.test(JSON.stringify(one)),
        ),
      ).toEqual([]);

      for (const each of redoing(files)) {
        await db.query(migration("", each));
      }

      await expect(catalogOf(db)).resolves.toEqual(before);
    }));

  it("takes the kinds of an opening back before the rest, and only while no schedule names one of them", () =>
    inTx(db, async () => {
      const down = migration("rollback_", OPENING_RECORDS);
      const earlier = undoing(filesFrom(OPENING_RECORDS)).slice(0, -1);

      const state = async () => {
        const { rows } = await db.query(
          "SELECT p AS kind FROM private.field_records_purposes AS p ORDER BY p.purpose",
        );

        return { kinds: rows, catalogue: await catalogOf(db) };
      };

      for (const later of earlier) {
        await db.query(migration("", later));
      }

      const before = await state();
      await expect(attempt(db, migration("rollback_"))).resolves.toMatchObject({
        ok: false,
        code: "2BP01",
      });

      await db.query("SAVEPOINT unused");
      await plantSchedule(db, "support_notice_choice");
      await expect(attempt(db, down)).resolves.toMatchObject({
        ok: false,
        code: "23503",
      });
      await db.query("ROLLBACK TO SAVEPOINT unused");

      await db.query(down);
      const after = await state();

      expect(after.kinds).toHaveLength(before.kinds.length - 4);
      expect(
        after.catalogue.filter((one) =>
          /field_records_(?:of_(?:opening|support_notice)|opening|workers)/u.test(
            JSON.stringify(one),
          ),
        ),
      ).toEqual([]);
      await db.query(migration("", OPENING_RECORDS));
      await expect(state()).resolves.toEqual(before);
    }));
});
