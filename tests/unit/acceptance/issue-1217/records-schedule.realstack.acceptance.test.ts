import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { missionary, peopleOrg } from "../issue-1133/people-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  endedOn,
  kindOf,
  listOf,
  monthsAgo,
  plantSchedule,
  withdrawnOn,
} from "./records-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 how a record gets its schedule", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("counts calendar time in UTC with the version of the day the period started, wherever the reader is", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);

      const keys = await endedOn(db, org, party, [
        "2016-02-29T12:00:00Z",
        "2017-12-31T23:59:59.999999Z",
        "2018-01-01T00:00:00Z",
        "2019-01-31T23:30:00Z",
        "2019-03-01T00:00:00Z",
      ]);

      await plantSchedule(db, "support_participant", {
        floor: 1,
        lengths: [1],
      });
      await plantSchedule(db, "support_participant", {
        version: 2,
        unit: "month",
        floor: 1,
        lengths: [1],
        effectiveFrom: "2018-01-01T00:00:00Z",
        previousEffectiveFrom: "2000-01-01T00:00:00Z",
        recordedAt: "2017-12-01T00:00:00Z",
      });
      await plantSchedule(db, "support_participant", {
        version: 3,
        unit: "day",
        floor: 30,
        lengths: [30],
        effectiveFrom: "2019-02-15T00:00:00Z",
        previousEffectiveFrom: "2018-01-01T00:00:00Z",
        recordedAt: "2019-02-01T00:00:00Z",
      });
      await db.query("SET LOCAL TIME ZONE 'Pacific/Auckland'");

      const { records } = await listOf(
        db,
        org.finance,
        org.entity,
        "support_participant",
      );

      expect(
        Object.fromEntries(
          records.map(({ key, keepUntil }) => [key, keepUntil]),
        ),
      ).toEqual({
        [keys[0] ?? ""]: "2017-02-28T12:00:00+00:00",
        [keys[1] ?? ""]: "2018-12-31T23:59:59.999999+00:00",
        [keys[2] ?? ""]: "2018-02-01T00:00:00+00:00",
        [keys[3] ?? ""]: "2019-02-28T23:30:00+00:00",
        [keys[4] ?? ""]: "2019-03-31T00:00:00+00:00",
      });
    }));

  it("keeps a record for the recommended period, says when that is over and asks for review past the limit", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);

      const [pastLimit, over, kept] = await withdrawnOn(db, org, org.y, [
        await monthsAgo(db, 40),
        await monthsAgo(db, 25),
        await monthsAgo(db, 23),
      ]);

      await plantSchedule(db, "support_access", {
        floor: 1,
        ceiling: 3,
        lengths: [2, 1, 3],
      });

      await expect(
        answersAfter(db, org, "support_access"),
      ).resolves.toMatchObject({
        [pastLimit ?? ""]: { state: "needs_review", cause: "past_limit" },
        [over ?? ""]: { state: "period_over", cause: null, held: false },
        [kept ?? ""]: { state: "kept", cause: null, held: false },
      });

      await expect(
        kindOf(db, org.finance, "support_access"),
      ).resolves.toMatchObject({
        total: 3,
        held: 0,
        fixed: 0,
        due: 3,
        states: { needs_review: 1, period_over: 1, kept: 1 },
        causes: { past_limit: 1 },
        schedules: [
          {
            schedule: "support_access.US",
            version: 1,
            inEffect: true,
            unit: "year",
            keepAtLeast: 1,
            keepAtMost: 3,
            lengths: [2, 1, 3],
            relationship: null,
          },
        ],
        choices: [],
      });
    }));

  it("says that a period is over only for a record that is known to be out of use", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      await role(db, null);
      await db.query(
        `CREATE OR REPLACE FUNCTION private.field_records_of_support_participant(p_tenant_id UUID, p_legal_entity_id UUID)
         RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
         AS $$
           SELECT r.key, '2009-01-01Z'::timestamptz, '2010-01-01Z'::timestamptz, r.in_use, NULL::text,
                  '{}'::uuid[], '{}'::uuid[], NULL::bigint, NULL::text, NULL::text
             FROM (VALUES ('used', TRUE), ('unused', FALSE), ('unknown', NULL)) AS r (key, in_use);
         $$`,
      );
      await plantSchedule(db, "support_participant");

      await expect(
        answersAfter(db, org, "support_participant"),
      ).resolves.toMatchObject({
        used: { state: "kept", cause: null },
        unused: { state: "period_over", cause: null },
        unknown: { state: "kept", cause: null },
      });
    }));

  it("finds no schedule that is for another country or not in effect yet", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);

      const [key] = await endedOn(db, org, party, ["2016-01-01T00:00:00Z"]);
      await plantSchedule(db, "support_participant", { jurisdiction: "CA" });
      await plantSchedule(db, "support_participant", {
        effectiveFrom: "2016-01-01T00:00:01Z",
      });

      await expect(
        answersAfter(db, org, "support_participant"),
      ).resolves.toMatchObject({
        [key ?? ""]: { cause: "no_reviewed_schedule", keep_until: null },
      });

      const { schedules } = await kindOf(
        db,
        org.finance,
        "support_participant",
      );

      expect(schedules.map(({ schedule }) => schedule)).toEqual([
        "support_participant.US",
      ]);
    }));

  it("prefers the schedule of the work relationship, and asks for review while that is not known", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      await role(db, null);
      await db.query(
        `CREATE OR REPLACE FUNCTION private.field_records_of_support_participant(p_tenant_id UUID, p_legal_entity_id UUID)
         RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
         AS $$
           SELECT r, '2019-01-01Z'::timestamptz, '2020-01-01Z'::timestamptz, FALSE, r, '{}'::uuid[], '{}'::uuid[],
                  NULL::bigint, NULL::text, NULL::text
             FROM unnest(ARRAY['employee', 'contractor', 'unresolved']) AS r;
         $$`,
      );
      await plantSchedule(db, "support_participant");

      const until = async () => {
        const answers = await answersAfter(db, org, "support_participant");

        return Object.fromEntries(
          Object.entries(answers).map(([key, { keep_until: at, cause }]) => [
            key,
            at instanceof Date ? at.toISOString().slice(0, 10) : cause,
          ]),
        );
      };

      await expect(until()).resolves.toEqual({
        employee: "2027-01-01",
        contractor: "2027-01-01",
        unresolved: "2027-01-01",
      });

      await plantSchedule(db, "support_participant", {
        relationship: "employee",
        floor: 3,
        lengths: [3],
      });

      await expect(until()).resolves.toEqual({
        employee: "2023-01-01",
        contractor: "2027-01-01",
        unresolved: "relationship_not_known",
      });
    }));
});
