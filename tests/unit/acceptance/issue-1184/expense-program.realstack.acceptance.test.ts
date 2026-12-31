import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { storedRows } from "../issue-1133/field-accounts-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  REUSED,
  RULES,
  STALE,
  TABLE,
  ZONE,
  auditsOf,
  blocked,
  confirmEuros,
  dayIn,
  environment,
  expenseOrg,
  named,
  plantVersion,
  reviewerFor,
  save,
  setZone,
  setupOf,
  storedVersions,
  turningOff,
  turningOn,
  versionOn,
} from "./expense-program-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: the optional Expense Program, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("is off for everybody without a row, and reading it writes nothing", async () => {
      await inTx(db, async () => {
        await role(db, null);
        await expect(
          db.query(`SELECT count(*)::int AS rows FROM ${TABLE}`),
        ).resolves.toMatchObject({ rows: [{ rows: 0 }] });
        const org = await expenseOrg(db);
        const before = await storedRows(db, [org.tenant]);

        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          legalEntityId: org.entity,
          version: 0,
          current: null,
          planned: null,
          canStart: true,
          timeZone: ZONE,
          currency: "usd",
        });
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
      });
    });

    it("appends one version with everything a claim will need, one audit row of identities, and moves nothing else", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await named(db, org.reviewer.user, "Rita Reviewer");
        const today = await dayIn(db, ZONE);
        const before = await storedRows(db, [org.tenant]);
        const command = turningOn(org, today);

        await expect(save(db, org.finance, command)).resolves.toEqual({
          outcome: "applied",
          state: "on",
          version: 1,
          startsOn: today,
          superseded: false,
        });
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([
          {
            legal_entity_id: org.entity,
            version: 1,
            state: "on",
            starts_on: today,
            time_zone: ZONE,
            currency: "usd",
            currency_version: 1,
            rules: RULES,
            reviewer_assignment_id: org.reviewer.assignment,
            recorded_by: org.finance.user,
            recorded_by_assignment_id: org.finance.assignment,
            command_id: command.commandId,
          },
        ]);

        const audits = await auditsOf(db, org.tenant);
        const correlationId = readRow(audits[0]?.details).correlation_id;
        expect(correlationId).toMatch(/^[0-9a-f-]{36}$/u);
        expect(audits).toEqual([
          {
            user_id: org.finance.user,
            action: "expense_program_turned_on",
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              assignment_id: org.finance.assignment,
              legal_entity_id: org.entity,
              version: 1,
              starts_on: today,
              reviewer_assignment_id: org.reviewer.assignment,
              command_id: command.commandId,
              correlation_id: correlationId,
            },
          },
        ]);

        const { [TABLE]: versions, ...after } = await storedRows(db, [
          org.tenant,
        ]);

        expect(versions).toBe(1);
        expect(after).toEqual({
          ...before,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 1,
        });
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          version: 1,
          current: {
            state: "on",
            startsOn: today,
            currency: "usd",
            reviewerId: org.reviewer.assignment,
          },
          planned: null,
          reviewers: [
            {
              reviewerId: org.finance.assignment,
              name: "Name not set",
              problem: null,
            },
            {
              reviewerId: org.reviewer.assignment,
              name: "Rita Reviewer",
              problem: null,
            },
          ],
        });
      });
    });

    it.each(["production", null])(
      "can't be turned on when the environment is %s, and can still be turned off there",
      async (kind) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          const today = await dayIn(db, ZONE);
          await environment(db, kind);

          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            canStart: false,
          });
          await expect(
            save(db, org.finance, turningOn(org, today)),
          ).resolves.toEqual(blocked("not_available_yet"));
          await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
          await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);

          await plantVersion(db, org, 1, today);
          await expect(
            save(db, org.finance, turningOff(org, 1)),
          ).resolves.toMatchObject({ outcome: "applied", state: "off" });
        });
      },
    );

    it("can be turned on in a shared environment", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await environment(db, "shared");
        await expect(
          save(db, org.finance, turningOn(org, await dayIn(db, ZONE))),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it.each(["Etc/GMT+12", "Pacific/Kiritimati"])(
      "takes the day of the legal entity in %s, not the day in UTC, as the earliest first day",
      async (zone) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db, zone);

          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            today: await dayIn(db, zone),
            timeZone: zone,
          });
          await expect(
            save(db, org.finance, turningOn(org, await dayIn(db, zone, -1))),
          ).resolves.toEqual(blocked("starts_too_early"));
          await expect(
            save(db, org.finance, turningOn(org, await dayIn(db, zone))),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            current: { state: "on" },
            planned: null,
          });
        });
      },
    );

    it("counts, for each day, the newest version that had begun", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);

        const off = {
          state: "off",
          currency: null,
          currency_version: null,
          rules: null,
          reviewer: null,
        };

        await plantVersion(db, org, 1, "2026-03-01");
        await plantVersion(db, org, 2, "2026-06-01");
        await plantVersion(db, org, 3, "2026-05-01");
        await plantVersion(db, org, 4, "2026-08-10", off);

        for (const [day, version] of [
          ["2026-02-28", null],
          ["2026-03-01", 1],
          ["2026-04-30", 1],
          ["2026-05-01", 3],
          ["2026-06-01", 3],
          ["2026-08-09", 3],
          ["2026-08-10", 4],
        ] as const) {
          await expect(versionOn(db, org, day), day).resolves.toBe(version);
        }

        const other = await expenseOrg(db);
        await expect(versionOn(db, other, "2026-08-10")).resolves.toBeNull();
      });
    });

    it("shows a change that begins later beside the version that counts today, and turns both off at once", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const next = await reviewerFor(db, org);
        const today = await dayIn(db, ZONE);
        const later = await dayIn(db, ZONE, 10);
        await save(db, org.finance, turningOn(org, today));

        await expect(
          save(
            db,
            org.finance,
            turningOn(org, later, {
              expectedVersion: 1,
              reviewerId: next.assignment,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          version: 2,
          current: { startsOn: today, reviewerId: org.reviewer.assignment },
          planned: { startsOn: later, reviewerId: next.assignment },
        });

        await expect(
          save(db, org.finance, turningOff(org, 2)),
        ).resolves.toEqual({
          outcome: "applied",
          state: "off",
          version: 3,
          startsOn: today,
          superseded: false,
        });
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          version: 3,
          current: { state: "off", currency: null, reviewerId: null },
          planned: null,
        });
        await expect(versionOn(db, org, later)).resolves.toBe(3);
        await expect(auditsOf(db, org.tenant)).resolves.toMatchObject([
          { action: "expense_program_turned_on" },
          { action: "expense_program_changed" },
          {
            action: "expense_program_turned_off",
            details: { reviewer_assignment_id: null },
          },
        ]);

        await expect(
          save(db, org.finance, turningOff(org, 3)),
        ).resolves.toEqual(blocked("already_off"));
        await expect(
          save(db, org.finance, turningOn(org, today, { expectedVersion: 3 })),
        ).resolves.toMatchObject({ outcome: "applied", version: 4 });
      });
    });

    it("turns off a program that hasn't begun, and has nothing to turn off without one", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await expect(
          save(db, org.finance, turningOff(org, 0)),
        ).resolves.toEqual(blocked("already_off"));

        const later = await dayIn(db, ZONE, 30);
        await save(db, org.finance, turningOn(org, later));
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          current: null,
          planned: { state: "on", startsOn: later },
        });
        await expect(
          save(db, org.finance, turningOff(org, 1)),
        ).resolves.toMatchObject({ outcome: "applied", state: "off" });
        await expect(versionOn(db, org, later)).resolves.toBe(2);
      });
    });

    it("never begins a plan that was replaced before its first day, however often it moves", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const day = async (plus: number) => await dayIn(db, ZONE, plus);

        const plan = async (expectedVersion: number, plus: number) =>
          await expect(
            save(
              db,
              org.finance,
              turningOn(org, await day(plus), { expectedVersion }),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });

        const counts = async (days: Record<number, number | null>) => {
          for (const [plus, version] of Object.entries(days)) {
            await expect(
              versionOn(db, org, await day(Number(plus))),
              `day ${plus}`,
            ).resolves.toBe(version);
          }
        };

        await plan(0, 5);
        await counts({ 4: null, 5: 1 });
        await plan(1, 10);
        await counts({ 5: null, 9: null, 10: 2 });
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          version: 2,
          current: null,
          planned: { state: "on", startsOn: await day(10) },
        });
        await plan(2, 3);
        await counts({ 2: null, 3: 3, 10: 3 });
        await plan(3, 8);
        await counts({ 3: null, 5: null, 7: null, 8: 4, 10: 4 });
        await save(db, org.finance, turningOff(org, 4));
        await counts({ 0: 5, 8: 5, 10: 5 });
        await plan(5, 4);
        await counts({ 0: 5, 3: 5, 4: 6, 10: 6 });
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          current: { state: "off" },
          planned: { state: "on", startsOn: await day(4) },
        });

        const audits = await auditsOf(db, org.tenant);
        expect(audits.map(({ action }) => action)).toEqual([
          "expense_program_turned_on",
          "expense_program_changed",
          "expense_program_changed",
          "expense_program_changed",
          "expense_program_turned_off",
          "expense_program_turned_on",
        ]);
      });
    });

    it("keeps the reviewer of a running program until the day a moved change begins", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const next = await reviewerFor(db, org);
        const reviewerId = next.assignment;
        const today = await dayIn(db, ZONE);
        const first = await dayIn(db, ZONE, 5);
        const moved = await dayIn(db, ZONE, 10);
        await save(db, org.finance, turningOn(org, today));
        await save(
          db,
          org.finance,
          turningOn(org, first, { expectedVersion: 1, reviewerId }),
        );
        await save(
          db,
          org.finance,
          turningOn(org, moved, { expectedVersion: 2, reviewerId }),
        );

        for (const [day, version] of [
          [today, 1],
          [first, 1],
          [await dayIn(db, ZONE, 9), 1],
          [moved, 3],
        ] as const) {
          await expect(versionOn(db, org, day), day).resolves.toBe(version);
        }

        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          current: { reviewerId: org.reviewer.assignment, startsOn: today },
          planned: { reviewerId, startsOn: moved },
        });
      });
    });

    it("leaves the days of a plan that did begin as they were when a change is saved after it", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await plantVersion(db, org, 1, "2026-03-01", {
          recorded_at: "2026-02-20T15:00:00Z",
        });
        await plantVersion(db, org, 2, "2026-03-10", {
          recorded_at: "2026-03-05T15:00:00Z",
        });
        await save(
          db,
          org.finance,
          turningOn(org, await dayIn(db, ZONE, 10), { expectedVersion: 2 }),
        );

        for (const [day, version] of [
          ["2026-03-09", 1],
          ["2026-03-10", 2],
          [await dayIn(db, ZONE, 9), 2],
          [await dayIn(db, ZONE, 10), 3],
        ] as const) {
          await expect(versionOn(db, org, day), day).resolves.toBe(version);
        }
      });
    });

    it("decides whether a plan had begun by the day in the program's time zone", async () => {
      await inTx(db, async () => {
        for (const [recordedAt, begun] of [
          ["2026-03-10T03:59:59Z", null],
          ["2026-03-10T04:00:00Z", 1],
        ] as const) {
          const org = await expenseOrg(db);
          await plantVersion(db, org, 1, "2026-03-10", {
            recorded_at: "2026-02-20T15:00:00Z",
          });
          await plantVersion(db, org, 2, "2026-03-20", {
            recorded_at: recordedAt,
          });
          await expect(versionOn(db, org, "2026-03-15")).resolves.toBe(begun);
        }
      });
    });

    it.each([
      ["Pacific/Kiritimati", "Etc/GMT+12"],
      ["Etc/GMT+12", "Pacific/Kiritimati"],
      ["Pacific/Kiritimati", null],
    ])(
      "keeps counting in %s after the legal entity moves to %s, so off stays off and no day moves",
      async (zone, moved) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db, zone);
          const today = await dayIn(db, zone);
          await save(db, org.finance, turningOn(org, today));
          await save(db, org.finance, turningOff(org, 1));
          await setZone(db, org.entity, moved);

          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            timeZone: zone,
            today,
            current: { state: "off", startsOn: today },
            planned: null,
          });
          await expect(
            save(
              db,
              org.finance,
              turningOn(org, await dayIn(db, zone, -1), { expectedVersion: 2 }),
            ),
          ).resolves.toEqual(blocked("starts_too_early"));

          const later = await dayIn(db, zone, 1);
          await expect(
            save(
              db,
              org.finance,
              turningOn(org, later, { expectedVersion: 2 }),
            ),
          ).resolves.toMatchObject({ outcome: "applied", startsOn: later });
          await expect(versionOn(db, org, today)).resolves.toBe(2);
          await expect(versionOn(db, org, later)).resolves.toBe(3);
          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            current: { state: "off" },
            planned: { state: "on", startsOn: later },
          });
          await expect(
            save(db, org.finance, turningOff(org, 3)),
          ).resolves.toMatchObject({ outcome: "applied", startsOn: today });

          const versions = await storedVersions(db, org.tenant);
          expect(versions.map(({ time_zone }) => time_zone)).toEqual(
            Array.from({ length: 4 }, () => zone),
          );
        });
      },
    );

    it("says of a repeated command whether somebody changed the setup after it", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const next = await reviewerFor(db, org);
        const today = await dayIn(db, ZONE);
        const command = turningOn(org, today);
        await save(db, org.finance, command);
        await expect(save(db, org.finance, command)).resolves.toMatchObject({
          outcome: "exact_replay",
          superseded: false,
        });
        await save(
          db,
          next,
          turningOn(org, today, {
            expectedVersion: 1,
            reviewerId: next.assignment,
          }),
        );
        await expect(save(db, org.finance, command)).resolves.toMatchObject({
          outcome: "exact_replay",
          version: 1,
          superseded: true,
        });
      });
    });

    it("answers the same command again with what it did, refuses it for anything else, and refuses an old page", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const next = await reviewerFor(db, org);
        const today = await dayIn(db, ZONE);
        const command = turningOn(org, today);
        const first = await save(db, org.finance, command);

        await expect(save(db, org.finance, command)).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
        });

        for (const [who, changed] of [
          [org.finance, { ...command, reviewerId: next.assignment }],
          [org.finance, { ...command, startsOn: await dayIn(db, ZONE, 1) }],
          [org.finance, { ...command, expectedVersion: 1 }],
          [org.finance, { ...command, expectedTimeZone: "US/Eastern" }],
          [org.finance, { ...command, expectedCurrency: "eur" }],
          [org.finance, turningOff(org, 0, { commandId: command.commandId })],
          [next, command],
        ] as const) {
          await expect(save(db, who, changed)).resolves.toEqual(REUSED);
        }

        await expect(
          save(db, org.finance, turningOn(org, today)),
        ).resolves.toEqual(STALE);
        await expect(
          save(db, org.finance, turningOff(org, 0)),
        ).resolves.toEqual(STALE);
        await expect(
          save(db, org.finance, turningOff(org, 2)),
        ).resolves.toEqual(STALE);

        await save(db, org.finance, turningOff(org, 1));
        await expect(save(db, org.finance, command)).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
          superseded: true,
        });
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(2);
        await expect(auditsOf(db, org.tenant)).resolves.toHaveLength(2);
      });
    });

    it("replays PostgreSQL command IDs for both on and off", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);

        for (const command of [
          turningOn(org, today, {
            commandId: "10000000-0000-0000-0000-000000000001",
          }),
          turningOff(org, 1, {
            commandId: "10000000-0000-0000-0000-000000000002",
          }),
        ]) {
          await expect(save(db, org.finance, command)).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(save(db, org.finance, command)).resolves.toMatchObject({
            outcome: "exact_replay",
          });
        }
      });
    });

    it("checks the latest currency on a replacement and the saved one on a retry", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const start = await dayIn(db, ZONE, 1);
        const original = turningOn(org, start);
        await expect(save(db, org.finance, original)).resolves.toMatchObject({
          outcome: "applied",
        });
        const preview = await setupOf(db, org.finance);
        await confirmEuros(db, org.entity);
        await expect(save(db, org.finance, original)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(
          save(db, org.finance, { ...original, expectedCurrency: "eur" }),
        ).resolves.toEqual(REUSED);
        await expect(
          save(
            db,
            org.finance,
            turningOn(org, start, {
              expectedVersion: preview.version,
              expectedCurrency: preview.currency,
            }),
          ),
        ).resolves.toEqual(STALE);
        await expect(auditsOf(db, org.tenant)).resolves.toHaveLength(1);
        const current = await setupOf(db, org.finance);
        expect(current).toMatchObject({ version: 1, currency: "eur" });
        await expect(
          save(
            db,
            org.finance,
            turningOn(org, start, {
              expectedVersion: current.version,
              expectedCurrency: current.currency,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        await expect(storedVersions(db, org.tenant)).resolves.toMatchObject([
          { currency: "usd", currency_version: 1 },
          { currency: "eur", currency_version: 2 },
        ]);
      });
    });

    it("needs a time zone and a confirmed currency first, and assumes neither", async () => {
      await inTx(db, async () => {
        const quiet = await oneEntityTenant(db);
        const org = { ...quiet, reviewer: await reviewerFor(db, quiet) };
        const today = await dayIn(db, "UTC", 2);

        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          timeZone: null,
          today: null,
          currency: null,
        });
        await expect(
          save(db, org.finance, turningOn(org, today)),
        ).resolves.toEqual(blocked("time_zone_missing"));
        await setZone(db, org.entity, ZONE);
        await expect(
          save(db, org.finance, turningOn(org, today)),
        ).resolves.toEqual(blocked("currency_not_confirmed"));
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });
  },
);
