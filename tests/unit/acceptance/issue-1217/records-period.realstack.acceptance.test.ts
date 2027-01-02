import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import { missionary, peopleOrg } from "../issue-1133/people-harness";
import { named } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  administrator,
  answersAfter,
  auditsOf,
  denied,
  endedOn,
  impactsOf,
  keysDigest,
  kindOf,
  monthsAgo,
  period,
  plantSchedule,
  statesAfter,
  yearsKept,
} from "./records-harness";

const CHOSEN_AT: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1217 the period an organization chooses",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("counts for records whose period starts after it, and says what it did to every record of the kind", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { party } = await missionary(db, org);
        await named(db, org.finance.user, "Fay Finance");
        await plantSchedule(db, "support_participant", {
          floor: 2,
          lengths: [2, 5],
        });

        const [before] = await endedOn(db, org, party, [
          await monthsAgo(db, 3),
        ]);

        const { service } = fieldAccountsFor(db, org.finance);
        const chosen = period(org, 5);

        await expect(service.saveFieldRecordsPeriod(chosen)).resolves.toEqual({
          outcome: "applied",
          version: 1,
          superseded: false,
        });

        await expect(impactsOf(db, org.tenant)).resolves.toMatchObject([
          {
            change: "period_chosen",
            purpose: "support_participant",
            digest_matches: true,
            content: {
              legal_entity_id: org.entity,
              total: 1,
              cohorts: [
                {
                  outcome: "waits",
                  cause: null,
                  schedule: "support_participant.US",
                  schedule_version: 1,
                  choice_version: null,
                  records: 1,
                  keys_sha256: keysDigest([before ?? ""]),
                },
              ],
            },
          },
        ]);

        await expect(
          kindOf(db, org.finance, "support_participant"),
        ).resolves.toMatchObject({
          choices: [
            {
              schedule: "support_participant.US",
              version: 1,
              length: 5,
              unit: "year",
              reason: "Our auditors ask for it",
              effectiveAt: CHOSEN_AT,
              chosenBy: "Fay Finance",
            },
          ],
        });

        const colleague = await missionary(db, org);

        const [after] = await endedOn(db, org, colleague.party, [
          await monthsAgo(db, 0),
        ]);

        const answers = await answersAfter(db, org, "support_participant");

        expect(
          [before, after].map((key) => yearsKept(answers[key ?? ""])),
        ).toEqual([2, 5]);
        await expect(auditsOf(db, org.tenant)).resolves.toMatchObject([
          {
            user_id: org.finance.user,
            action: "field_records_period_chosen",
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              assignment_id: org.finance.assignment,
              command_id: chosen.commandId,
              schedule: "support_participant.US",
              schedule_version: 1,
              version: 1,
              keep_length: 5,
            },
          },
        ]);
      }));

    it("asks for a new choice when the next version of the schedule stops offering it", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { party } = await missionary(db, org);
        const { service } = fieldAccountsFor(db, org.finance);
        await plantSchedule(db, "support_participant", {
          floor: 2,
          lengths: [2, 5],
        });
        await expect(
          service.saveFieldRecordsPeriod(period(org, 5)),
        ).resolves.toMatchObject({ outcome: "applied" });

        const next = await monthsAgo(db, 0);
        await plantSchedule(db, "support_participant", {
          version: 2,
          floor: 3,
          lengths: [3, 7],
          effectiveFrom: next,
          previousEffectiveFrom: "2000-01-01T00:00:00Z",
          recordedAt: next,
        });

        const [key = ""] = await endedOn(db, org, party, [
          await monthsAgo(db, 0),
        ]);

        await expect(
          answersAfter(db, org, "support_participant"),
        ).resolves.toMatchObject({
          [key]: { cause: "choice_not_supported", keep_until: null },
        });
        await expect(
          service.saveFieldRecordsPeriod(
            period(org, 7, { expectedVersion: 1, scheduleVersion: 1 }),
          ),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(
          service.saveFieldRecordsPeriod(
            period(org, 7, { expectedVersion: 1, scheduleVersion: 2 }),
          ),
        ).resolves.toEqual({
          outcome: "applied",
          version: 2,
          superseded: false,
        });

        const { [key]: answer } = await answersAfter(
          db,
          org,
          "support_participant",
        );

        expect(answer).toMatchObject({ state: "kept", cause: null });
        expect(yearsKept(answer)).toBe(7);
      }));

    it("stays after a newer choice, because records whose period started before that still follow it", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { service } = fieldAccountsFor(db, org.finance);
        const [first, second] = [randomUUID(), randomUUID()];
        await plantSchedule(db, "support_participant", {
          floor: 2,
          lengths: [2, 5],
        });

        for (const chosen of [
          period(org, 5, { commandId: first }),
          period(org, 2, { commandId: second, expectedVersion: 1 }),
        ]) {
          await expect(
            service.saveFieldRecordsPeriod(chosen),
          ).resolves.toMatchObject({ outcome: "applied" });
        }

        await plantSchedule(db, "records_decision", {
          unit: "day",
          floor: 7,
          lengths: [7],
        });
        await expect(
          statesAfter(db, org, "records_decision", "8 days"),
        ).resolves.toEqual({ [first]: "kept", [second]: "not_started" });
      }));

    it("takes only a period the schedule offers, for a kind the person may read, and leaves no trace of a refusal", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { service } = fieldAccountsFor(db, org.finance);

        const admin = fieldAccountsFor(
          db,
          await administrator(db, org),
        ).service;

        await plantSchedule(db, "support_participant", {
          floor: 2,
          ceiling: 5,
          lengths: [2, 5],
        });
        await plantSchedule(db, "support_participant", { jurisdiction: "CA" });
        await plantSchedule(db, "expense_claim", { lengths: [7, 8] });
        const before = await storedRows(db, [org.tenant]);

        for (const [body, outcome] of [
          [period(org, 1), "invalid"],
          [period(org, 3), "invalid"],
          [period(org, 7), "invalid"],
          [period(org, 0), "invalid"],
          [period(org, 5, { reason: " " }), "invalid"],
          [period(org, 5, { reason: "x".repeat(301) }), "invalid"],
          [period(org, 5, { reason: "One\nTwo" }), "invalid"],
          [period(org, 5, { scheduleVersion: 2 }), "stale"],
          [period(org, 5, { expectedVersion: 1 }), "stale"],
          [
            period(org, 7, { schedule: "support_participant.CA" }),
            "not_permitted_or_not_found",
          ],
          [
            period(org, 7, { schedule: "support_cycle.US" }),
            "not_permitted_or_not_found",
          ],
          [
            period(org, 5, { legalEntityId: randomUUID() }),
            "not_permitted_or_not_found",
          ],
        ] as const) {
          await expect(
            service.saveFieldRecordsPeriod(body),
            JSON.stringify(body),
          ).resolves.toEqual({ outcome });
        }

        await expect(
          admin.saveFieldRecordsPeriod(
            period(org, 8, { schedule: "expense_claim.US" }),
          ),
        ).resolves.toEqual(denied);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
        await expect(
          admin.saveFieldRecordsPeriod(period(org, 5)),
        ).resolves.toMatchObject({ outcome: "applied" });
      }));
  },
);
