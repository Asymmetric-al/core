import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  missionary,
  peopleOrg,
  plantAssociation,
  plantEnd,
} from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  auditsOf,
  endedOn,
  held,
  impactsOf,
  keysDigest,
  kindOf,
  monthsAgo,
  plantSchedule,
  recordedResults,
  recording,
  releasingHold,
  utcMoment,
} from "./records-harness";

const KIND = "support_participant";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 the result of a record", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const resultsOf = async (tenant: string) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT record_key, sequence::int, schedule, schedule_version::int AS version, choice_version::int AS choice,
              ${utcMoment("started_at")} AS from, ${utcMoment("keep_until")} AS until, ${utcMoment("keep_no_longer_than")} AS most, held
         FROM private.field_records_results WHERE tenant_id = $1 ORDER BY started_at, sequence`,
      [tenant],
    );

    return readRows(rows);
  };

  it("is fixed for every period that has started, with the schedule and dates of that moment", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);

      const [first = "", second = ""] = await endedOn(db, org, party, [
        "2016-02-29T12:00:00Z",
        "2019-05-06T07:08:09Z",
      ]);

      const running = await plantAssociation(
        db,
        org,
        org.x,
        party,
        "2020-01-01T00:00:00Z",
      );

      await plantSchedule(db, KIND, { floor: 1, ceiling: 99, lengths: [2] });
      const { next, due, fixed } = await kindOf(db, org.finance, KIND);
      expect({ due, fixed, records: next.records, moves: next.moves }).toEqual({
        due: 2,
        fixed: 0,
        records: 2,
        moves: 0,
      });

      const body = recording(org, next.sha256);

      await expect(
        fieldAccountsFor(db, org.finance).service.recordFieldRecordResults(
          body,
        ),
      ).resolves.toEqual({ outcome: "applied", recorded: 2, remaining: 0 });

      const shared = {
        sequence: 1,
        schedule: "support_participant.US",
        version: 1,
        choice: null,
        held: false,
      };

      await expect(resultsOf(org.tenant)).resolves.toEqual([
        {
          ...shared,
          record_key: first,
          from: "2016-02-29T12:00:00+00:00",
          until: "2018-02-28T12:00:00+00:00",
          most: "2115-02-28T12:00:00+00:00",
        },
        {
          ...shared,
          record_key: second,
          from: "2019-05-06T07:08:09+00:00",
          until: "2021-05-06T07:08:09+00:00",
          most: "2118-05-06T07:08:09+00:00",
        },
      ]);
      await expect(kindOf(db, org.finance, KIND)).resolves.toMatchObject({
        due: 0,
        fixed: 2,
        next: { records: 0, moves: 0 },
        states: { not_started: 1, kept: 2 },
      });
      await expect(impactsOf(db, org.tenant)).resolves.toMatchObject([
        {
          change: "results_recorded",
          purpose: KIND,
          digest_matches: true,
          content: {
            total: 3,
            cohorts: [
              {
                outcome: "not_started",
                records: 1,
                keys_sha256: keysDigest([running]),
              },
              {
                outcome: "record",
                records: 2,
                keys_sha256: keysDigest([first, second]),
              },
            ],
          },
        },
      ]);
      await expect(auditsOf(db, org.tenant)).resolves.toMatchObject([
        {
          user_id: org.finance.user,
          action: "field_records_results_recorded",
          resource_type: "legal_entity",
          resource_id: org.entity,
          details: {
            assignment_id: org.finance.assignment,
            command_id: body.commandId,
            purpose: KIND,
            recorded: 2,
            remaining: 0,
          },
        },
      ]);
    }));

  it("changes only by a later version that moves earlier results, waits while it is held and stays readable", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);
      const { service } = fieldAccountsFor(db, org.finance);

      const [free = ""] = await endedOn(db, org, party, [
        "2016-01-01T00:00:00Z",
      ]);

      const underHold = await plantEnd(
        db,
        org,
        org.x,
        await plantAssociation(db, org, org.x, party, "2010-01-01T00:00:00Z"),
        "2017-01-01T00:00:00Z",
      );

      const holdId = await held(db, org, { supportAssignmentId: org.x });

      const until = async () => {
        const answers = await answersAfter(db, org, KIND);

        return [free, underHold].map((key) => {
          const { step, keep_until: at } = answers[key] ?? {};

          return [step, at instanceof Date ? at.getUTCFullYear() : null];
        });
      };

      const version = async (
        number: number,
        length: number,
        moves: boolean,
      ) => {
        const at = await monthsAgo(db, 0);
        await plantSchedule(db, KIND, {
          version: number,
          floor: 1,
          lengths: [length],
          moves,
          effectiveFrom: at,
          previousEffectiveFrom: previous,
          recordedAt: at,
        });
        previous = at;
      };

      let previous = "2000-01-01T00:00:00Z";
      await plantSchedule(db, KIND, { floor: 1, lengths: [2] });
      await expect(until()).resolves.toEqual([
        ["record", 2018],
        ["record", 2019],
      ]);
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 2,
      });

      await version(2, 5, false);
      await expect(until()).resolves.toEqual([
        ["keeps_result", 2018],
        ["keeps_result", 2019],
      ]);

      await version(3, 6, true);
      await expect(until()).resolves.toEqual([
        ["move", 2022],
        ["stays_held", 2019],
      ]);
      await expect(kindOf(db, org.finance, KIND)).resolves.toMatchObject({
        due: 1,
        fixed: 2,
        held: 1,
        next: { records: 1, moves: 1 },
      });
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 1,
        remaining: 0,
      });
      await expect(until()).resolves.toEqual([
        ["keeps_result", 2022],
        ["stays_held", 2019],
      ]);

      await service.releaseFieldRecordsHold(releasingHold(org, holdId));
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 1,
      });

      const results = await resultsOf(org.tenant);

      expect(
        results.map(
          ({ record_key: key, sequence, version: used, held: was }) => [
            key,
            sequence,
            used,
            was,
          ],
        ),
      ).toEqual([
        [free, 1, 1, false],
        [free, 2, 3, false],
        [underHold, 1, 1, true],
        [underHold, 2, 3, false],
      ]);

      const impacts = await impactsOf(db, org.tenant);

      expect(impacts[1]).toMatchObject({
        content: {
          cohorts: [
            { outcome: "move", schedule_version: 3, records: 1 },
            { outcome: "stays_held", schedule_version: 1, records: 1 },
          ],
        },
      });
    }));

  it("stays and asks for review when the event that started the period turns out to be earlier", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);

      const [key = ""] = await endedOn(db, org, party, [
        "2016-01-01T00:00:00Z",
      ]);

      await plantSchedule(db, KIND, { floor: 1, lengths: [2] });
      await recordedResults(db, org);
      await plantEnd(db, org, org.y, key, "2015-01-01T00:00:00Z");

      await expect(answersAfter(db, org, KIND)).resolves.toMatchObject({
        [key]: {
          state: "needs_review",
          cause: "start_changed",
          keep_until: new Date("2018-01-01T00:00:00Z"),
        },
      });
      await expect(kindOf(db, org.finance, KIND)).resolves.toMatchObject({
        due: 0,
        fixed: 1,
        causes: { start_changed: 1 },
      });
      await expect(resultsOf(org.tenant)).resolves.toHaveLength(1);
    }));

  it("is not recorded from a review that is out of date or has nothing to record", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);
      const { service } = fieldAccountsFor(db, org.finance);
      await endedOn(db, org, party, ["2016-01-01T00:00:00Z"]);

      const nothing = await kindOf(db, org.finance, KIND);

      await expect(
        service.recordFieldRecordResults(recording(org, nothing.next.sha256)),
      ).resolves.toEqual({ outcome: "stale" });

      await plantSchedule(db, KIND);
      const reviewed = await kindOf(db, org.finance, KIND);
      await held(db, org);

      await expect(
        service.recordFieldRecordResults(recording(org, reviewed.next.sha256)),
      ).resolves.toEqual({ outcome: "stale" });
      await expect(
        service.recordFieldRecordResults(recording(org, "0".repeat(63))),
      ).resolves.toEqual({ outcome: "invalid" });
      await expect(resultsOf(org.tenant)).resolves.toEqual([]);
      await expect(impactsOf(db, org.tenant)).resolves.toEqual([]);
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 1,
      });
    }));

  it("is recorded for 5,000 records at a time, and the answer says how many are left", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      await role(db, null);
      await db.query(
        `CREATE OR REPLACE FUNCTION private.field_records_of_support_participant(p_tenant_id UUID, p_legal_entity_id UUID)
         RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
         AS $$
           SELECT 'made-up-' || n, '2010-01-01Z'::timestamptz, '2011-01-01Z'::timestamptz + make_interval(secs => n), FALSE,
                  NULL::text, '{}'::uuid[], '{}'::uuid[], NULL::bigint, NULL::text, NULL::text
             FROM generate_series(1, 5001) AS n;
         $$`,
      );
      await plantSchedule(db, KIND);

      await expect(kindOf(db, org.finance, KIND)).resolves.toMatchObject({
        total: 5001,
        due: 5001,
        next: { records: 5000 },
      });
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 5000,
        remaining: 1,
      });
      await expect(recordedResults(db, org)).resolves.toMatchObject({
        recorded: 1,
        remaining: 0,
      });
      await expect(impactsOf(db, org.tenant)).resolves.toMatchObject([
        {
          content: {
            total: 5001,
            cohorts: [
              { outcome: "record", records: 5000 },
              {
                outcome: "waits",
                records: 1,
                keys_sha256: keysDigest(["made-up-5001"]),
              },
            ],
          },
        },
        {
          content: {
            cohorts: [
              { outcome: "keeps_result", records: 5000 },
              { outcome: "record", records: 1 },
            ],
          },
        },
      ]);
    }));

  it.each([true, false])(
    "is recorded once when two sessions do it together (same command %s)",
    async (same) => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        try {
          const holdId = await held(s1, org);
          await fieldAccountsFor(
            s1,
            org.finance,
          ).service.releaseFieldRecordsHold(releasingHold(org, holdId));
          await plantSchedule(s1, "records_hold");
          await s1.query("COMMIT");
          await s1.query("BEGIN");

          const { next } = await kindOf(s1, org.finance, "records_hold");
          expect(next.records).toBe(1);

          const body = () =>
            recording(org, next.sha256, { purpose: "records_hold" });

          const first = body();

          await expect(
            fieldAccountsFor(s1, org.finance).service.recordFieldRecordResults(
              first,
            ),
          ).resolves.toEqual({ outcome: "applied", recorded: 1, remaining: 0 });

          const waiting = fieldAccountsFor(
            s2,
            org.finance,
          ).service.recordFieldRecordResults(same ? first : body());

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("COMMIT");
          await expect(waiting).resolves.toEqual(
            same
              ? { outcome: "exact_replay", recorded: 1, remaining: 0 }
              : { outcome: "stale" },
          );
          await s2.query("COMMIT");
          await expect(resultsOf(org.tenant)).resolves.toHaveLength(1);
        } finally {
          await s1.query("ROLLBACK");
          await s2.query("ROLLBACK");
          await db.query("BEGIN");
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            "ALTER TABLE private.field_records_results DISABLE TRIGGER field_records_results_no_mutate",
          );
          await db.query(
            "ALTER TABLE private.field_records_schedules DISABLE TRIGGER field_records_schedules_no_mutate",
          );
          await db.query(
            "DELETE FROM private.field_records_results WHERE tenant_id = $1",
            [org.tenant],
          );
          await db.query(
            "DELETE FROM private.field_records_schedules WHERE kept_because = 'Fixture, not a law.'",
          );
          await db.query(
            "ALTER TABLE private.field_records_results ENABLE ALWAYS TRIGGER field_records_results_no_mutate",
          );
          await db.query(
            "ALTER TABLE private.field_records_schedules ENABLE ALWAYS TRIGGER field_records_schedules_no_mutate",
          );
          await db.query("COMMIT");
        }
      });
    },
  );
});
