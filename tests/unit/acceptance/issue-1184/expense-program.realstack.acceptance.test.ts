import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/expenses/program";
import {
  expenseProgramAnswerSchema,
  expenseProgramSavedSchema,
} from "../../../../packages/api/src/field-accounts/expenses/program-answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  adding,
  linkLogin,
  missionary,
  plantAssociation,
  plantEnd,
  supportAssignment,
  withdrawing,
} from "../issue-1133/people-harness";
import {
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  RULES,
  TABLE,
  ZONE,
  auditsOf,
  committedExpenseOrg,
  confirmEuros,
  dayIn,
  environment,
  expenseOrg,
  moveRight,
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

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };
const STALE = { outcome: "stale" };
const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };
const blocked = (reason: string) => ({ outcome: "blocked", reason });
const NOT_ELIGIBLE = blocked("reviewer_not_eligible");
const COULD_CLAIM = blocked("reviewer_could_claim");

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357366774_al1184_expense_program.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const saveArguments = (
  org: { tenant: string; entity: string; reviewer: { assignment: string } },
  startsOn: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_expected_version: 0,
  p_expected_time_zone: ZONE,
  p_expected_currency: "usd",
  p_state: "on",
  p_starts_on: startsOn,
  p_reviewer_id: org.reviewer.assignment,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: the optional Expense Program, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const URL =
      "https://admin.example.test/api/admin/field-accounts/expense-program";

    const read = async (query = "") =>
      await GET(
        new NextRequest(`${URL}?${query}`, { headers: requests.headers() }),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest(URL, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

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

    it.each([
      ["expenses.manage_program", { read: false, on: false, off: false }],
      ["expenses.activate_program", { read: true, on: false, off: true }],
      ["expenses.assign_reviewer", { read: true, on: false, off: true }],
      ["expenses.cancel_program", { read: true, on: true, off: false }],
    ] as const)(
      "needs %s for what it covers, also for a repeated command, whoever else holds it",
      async (right, allowed) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          const colleague = await staff(db, org, "development");
          await grantAllEntities(db, colleague);
          const today = await dayIn(db, ZONE);
          const on = turningOn(org, today);
          const off = turningOff(org, 1);
          await save(db, org.finance, on);
          await db.query("SAVEPOINT turned_on");
          await save(db, org.finance, off);
          await moveRight(db, right, "staff_development");
          const { service } = fieldAccountsFor(db, org.finance);

          for (const [command, permitted] of [
            [on, allowed.on],
            [off, allowed.off],
          ] as const) {
            await expect(
              save(db, org.finance, command),
              `repeated ${command.state}`,
            ).resolves.toMatchObject(
              permitted ? { outcome: "exact_replay" } : NOT_FOUND,
            );
            await expect(save(db, colleague, command)).resolves.toEqual(
              NOT_FOUND,
            );
          }

          await expect(service.readExpenseProgram({})).resolves.toMatchObject(
            allowed.read ? { outcome: "found" } : NOT_FOUND,
          );
          await db.query("ROLLBACK TO SAVEPOINT turned_on");
          await moveRight(db, right, "staff_development");
          await expect(
            save(
              db,
              org.finance,
              turningOn(org, await dayIn(db, ZONE, 3), { expectedVersion: 1 }),
            ),
          ).resolves.toMatchObject(
            allowed.on ? { outcome: "applied" } : NOT_FOUND,
          );
          await expect(
            save(db, org.finance, turningOff(org, allowed.on ? 2 : 1)),
          ).resolves.toMatchObject(
            allowed.off ? { outcome: "applied" } : NOT_FOUND,
          );
          await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(
            1 + Number(allowed.on) + Number(allowed.off),
          );
        });
      },
    );

    it.each([false, true])(
      "needs cancellation to replace a pending start, including a reviewer change (running %s)",
      async (running) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          const next = await reviewerFor(db, org);
          const start = await dayIn(db, ZONE, 5);

          if (running) {
            await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));
          }

          const version = running ? 2 : 1;

          const pending = turningOn(org, start, {
            expectedVersion: version - 1,
            reviewerId: next.assignment,
          });

          await expect(save(db, org.finance, pending)).resolves.toMatchObject({
            outcome: "applied",
            version,
          });

          const versions = await storedVersions(db, org.tenant);
          const audits = await auditsOf(db, org.tenant);

          await moveRight(db, "expenses.cancel_program", "staff_development");
          await expect(save(db, org.finance, pending)).resolves.toMatchObject({
            outcome: "exact_replay",
          });

          for (const days of [60, 5, 0]) {
            const replacement = turningOn(org, await dayIn(db, ZONE, days), {
              expectedVersion: version,
            });

            await expect(save(db, org.finance, replacement)).resolves.toEqual(
              NOT_FOUND,
            );
          }

          await expect(storedVersions(db, org.tenant)).resolves.toEqual(
            versions,
          );
          await expect(auditsOf(db, org.tenant)).resolves.toEqual(audits);
          await expect(versionOn(db, org, start)).resolves.toBe(version);
          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            planned: { startsOn: start, reviewerId: next.assignment },
          });
        });
      },
    );

    it.each([
      ["2026-03-10T03:59:59Z", NOT_FOUND],
      ["2026-03-10T04:00:00Z", { outcome: "exact_replay" }],
    ] as const)(
      "checks cancellation on replay at the original local instant %s",
      async (recordedAt, expected) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          await plantVersion(db, org, 1, "2026-03-10", {
            recorded_at: "2026-02-20T15:00:00Z",
          });
          await plantVersion(db, org, 2, "2026-03-20", {
            recorded_at: recordedAt,
          });

          const versions = await storedVersions(db, org.tenant);

          const repeat = turningOn(org, "2026-03-20", {
            expectedVersion: 1,
            commandId: readText(readRow(versions[1]).command_id),
          });

          await setZone(db, org.entity, "Pacific/Kiritimati");
          await expect(save(db, org.finance, repeat)).resolves.toMatchObject({
            outcome: "exact_replay",
          });
          await moveRight(db, "expenses.cancel_program");
          await expect(save(db, org.finance, repeat)).resolves.toMatchObject(
            expected,
          );

          await expect(storedVersions(db, org.tenant)).resolves.toEqual(
            versions,
          );
          await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        });
      },
    );

    it("lends no right from an assignment in another organization", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const elsewhere = await expenseOrg(db);
        const who = await staff(db, org, "development");
        await grantAllEntities(db, who);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
           VALUES ($1, $2, 'staff', 'finance', true)`,
          [who.user, elsewhere.tenant],
        );
        await expect(
          save(db, who, turningOn(org, await dayIn(db, ZONE))),
        ).resolves.toEqual(NOT_FOUND);
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("waits for a finance demotion and denies the read before returning entities or reviewers", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "read_expense_program",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
          },
        );

        const wasBlocked = await blockedBy(db, pid);

        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
        expect(wasBlocked).toBe(true);
        await s2.query("ROLLBACK");
      });
    });

    it("saves nothing when the person loses finance work while the command waits", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          saveArguments(org, await dayIn(db, ZONE)),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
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

    it("hides a command ID first used in another legal entity the caller can’t reach", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await setZone(db, second, ZONE);
        await supportAssignment(db, { ...org, entity: second }, "Assignment B");

        const onlyA = await staff(db, org, "finance");
        const reachesB = await reviewerFor(db, org);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants
             (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, onlyA.assignment, org.entity],
        );

        const today = await dayIn(db, ZONE);
        const sharedCommand = randomUUID();

        await expect(
          save(
            db,
            org.finance,
            turningOn({ ...org, entity: second }, today, {
              commandId: sharedCommand,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });

        const onA = turningOn(org, today, { commandId: sharedCommand });

        await expect(save(db, onlyA, onA)).resolves.toEqual(NOT_FOUND);
        await expect(
          save(db, onlyA, turningOn({ ...org, entity: second }, today)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(save(db, reachesB, onA)).resolves.toEqual(REUSED);
        await expect(
          save(db, onlyA, turningOn(org, today)),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(2);
      });
    });

    it("hides a command ID from another unreachable legal entity when both saves race", async () => {
      const users: string[] = [];

      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        await db.query("BEGIN");
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await setZone(db, second, ZONE);
        await supportAssignment(db, { ...org, entity: second }, "Assignment B");
        const onlyA = await staff(db, org, "finance");
        const reachesB = await reviewerFor(db, org);
        users.push(onlyA.user, reachesB.user);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants
             (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, onlyA.assignment, org.entity],
        );
        await db.query("COMMIT");

        const today = await dayIn(db, ZONE);
        const hiddenId = randomUUID();

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments({ ...org, entity: second }, today, {
              p_command_id: hiddenId,
            }),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 1 } });

        const waitingHidden = callFieldAccounts(
          s2,
          onlyA,
          "save_expense_program",
          saveArguments(org, today, { p_command_id: hiddenId }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waitingHidden).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
        await s2.query("ROLLBACK");

        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const sharedId = randomUUID();

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments({ ...org, entity: second }, today, {
              p_expected_version: 1,
              p_state: "off",
              p_starts_on: null,
              p_reviewer_id: null,
              p_expected_time_zone: null,
              p_expected_currency: null,
              p_command_id: sharedId,
            }),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 2 } });

        const waitingShared = callFieldAccounts(
          s2,
          reachesB,
          "save_expense_program",
          saveArguments(org, today, { p_command_id: sharedId }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waitingShared).resolves.toMatchObject({
          data: { outcome: "semantic_conflict", reason: "command_reused" },
          error: null,
        });
        await s2.query("ROLLBACK");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(2);
      });

      await removeTenantsAndLogins(db, { tenants: [], users });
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

    it("requires both reviewed values only for on and never normalizes them", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        signIn(org.finance);

        const legacy = {
          legalEntityId: org.entity,
          expectedVersion: 0,
          state: "on",
          startsOn: await dayIn(db, ZONE, 1),
          reviewerId: org.reviewer.assignment,
          commandId: randomUUID(),
        };

        for (const body of [
          legacy,
          { ...legacy, expectedCurrency: "usd" },
          { ...legacy, expectedTimeZone: ZONE },
          { ...legacy, expectedTimeZone: "", expectedCurrency: "usd" },
          { ...legacy, expectedTimeZone: ZONE, expectedCurrency: "USD" },
          turningOff(org, 0, { expectedTimeZone: ZONE }),
          turningOff(org, 0, { expectedCurrency: "usd" }),
        ]) {
          expect((await send(body)).status).toBe(400);
        }

        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("requires a fresh review when the first day would move across the date line", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db, "Pacific/Honolulu");
        signIn(org.finance);
        const preview = await setupOf(db, org.finance);
        const start = await dayIn(db, "Pacific/Kiritimati");

        const command = turningOn(org, start, {
          expectedTimeZone: preview.timeZone,
          expectedCurrency: preview.currency,
        });

        await setZone(db, org.entity, "Pacific/Kiritimati");

        const refusal = await send(command);
        expect(refusal.status).toBe(409);
        await expect(refusal.json()).resolves.toMatchObject({ code: "stale" });
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        const current = await setupOf(db, org.finance);
        expect(current).toMatchObject({
          version: 0,
          timeZone: "Pacific/Kiritimati",
        });
        await expect(
          save(
            db,
            org.finance,
            turningOn(org, await dayIn(db, "Pacific/Kiritimati", 1), {
              expectedTimeZone: current.timeZone,
              expectedCurrency: current.currency,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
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

    it("gives one answer for every person who can't review here, whether they exist or not", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        const today = await dayIn(db, ZONE);

        const elsewhere = await staff(db, org, "finance");
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [elsewhere.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, elsewhere.assignment, second],
        );

        const development = await staff(db, org, "development");
        await grantAllEntities(db, development);
        const left = await reviewerFor(db, org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [left.assignment],
        );
        const who = await missionary(db, org);

        for (const [label, reviewerId] of Object.entries({
          foreign: foreign.reviewer.assignment,
          unknown: randomUUID(),
          elsewhere: elsewhere.assignment,
          development: development.assignment,
          left: left.assignment,
          missionary: who.assignment,
        })) {
          await expect(
            save(db, org.finance, turningOn(org, today, { reviewerId })),
            label,
          ).resolves.toEqual(NOT_ELIGIBLE);
        }

        const { reviewers } = await setupOf(db, org.finance, org.entity);
        expect(
          reviewers.map(({ reviewerId }) => reviewerId).toSorted(),
        ).toEqual([org.finance.assignment, org.reviewer.assignment].toSorted());
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("refuses a reviewer who takes part in work there, with or without access, by the person and not by the login", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await linkLogin(db, org.tenant, org.reviewer.user, who.party);
        const today = await dayIn(db, ZONE);
        const people = fieldAccountsFor(db, org.finance).service;

        const problem = async () =>
          (await setupOf(db, org.finance)).reviewers.find(
            ({ reviewerId }) => reviewerId === org.reviewer.assignment,
          )?.problem;

        await expect(problem()).resolves.toBeNull();
        await people.saveSupportPerson(
          adding(org.x, who.worker, { associate: false }),
        );
        await expect(problem()).resolves.toBeNull();

        await people.saveSupportPerson(
          adding(org.x, who.worker, { giveAccess: false }),
        );
        await expect(problem()).resolves.toBe("reviewer_could_claim");
        await expect(
          save(db, org.finance, turningOn(org, today)),
        ).resolves.toEqual(COULD_CLAIM);
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);

        const listed = await people.listSupportPeople({
          supportAssignmentId: org.x,
        });

        expect.assert(listed.outcome === "found");

        const grant = listed.page.people
          .flatMap((person) => person.access)
          .find(({ membershipId }) => membershipId === who.assignment);

        expect.assert(grant);
        await expect(
          people.saveSupportPerson(
            withdrawing(org.x, who.assignment, grant.grantVersion),
          ),
        ).resolves.toMatchObject({ outcome: "applied", access: "withdrawn" });
        await expect(problem()).resolves.toBe("reviewer_could_claim");

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [who.assignment],
        );
        await expect(problem()).resolves.toBe("reviewer_could_claim");
      });
    });

    it("counts an association that is still to come, and none that has ended or belongs to another legal entity", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await linkLogin(db, org.tenant, org.reviewer.user, who.party);
        await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
          adding(org.x, who.worker, { associate: false }),
        );

        const problem = async (entity: string) => {
          await role(db, null);

          return readRow(
            (
              await db.query(
                "SELECT private.expense_reviewer_problem($1, $2, $3) AS problem",
                [org.tenant, entity, org.reviewer.assignment],
              )
            ).rows[0],
          ).problem;
        };

        await expect(problem(org.entity)).resolves.toBeNull();

        const past = await plantAssociation(
          db,
          org,
          org.x,
          who.party,
          "2020-01-01T08:00:00Z",
        );

        await expect(problem(org.entity)).resolves.toBe("reviewer_could_claim");
        const second = await addEntity(db, org.tenant);
        await expect(problem(second)).resolves.toBeNull();
        await plantEnd(db, org, org.x, past, "2020-02-01T08:00:00Z");
        await expect(problem(org.entity)).resolves.toBeNull();
        await plantAssociation(
          db,
          org,
          org.x,
          who.party,
          "2099-01-01T08:00:00Z",
        );
        await expect(problem(org.entity)).resolves.toBe("reviewer_could_claim");
      });
    });

    it("names a reviewer who is also a protected worker by their public name, and says when one left", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const secret = await missionary(db, org, "restricted");
        await linkLogin(db, org.tenant, org.reviewer.user, secret.party);
        await named(db, org.reviewer.user, "Real Name");
        await named(db, org.finance.user, " ");
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));

        const before = await setupOf(db, org.finance);
        expect(before.reviewers).toEqual([
          {
            reviewerId: org.reviewer.assignment,
            name: "Field partner",
            problem: null,
          },
          {
            reviewerId: org.finance.assignment,
            name: "Name not set",
            problem: null,
          },
        ]);

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        const after = await setupOf(db, org.finance);
        expect(after.current?.reviewerId).toBe(org.reviewer.assignment);
        expect(after.reviewers[0]).toEqual({
          reviewerId: org.reviewer.assignment,
          name: "Field partner",
          problem: "reviewer_not_eligible",
        });
        expect(JSON.stringify(after)).not.toContain("Real Name");
      });
    });

    it("answers for each legal entity alone, and asks which one when there are several", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));

        await expect(
          fieldAccountsFor(db, org.finance).service.readExpenseProgram({}),
        ).resolves.toEqual({
          outcome: "found",
          answer: {
            legalEntities: [
              { id: org.entity, name: "Quiet Org Inc." },
              { id: second, name: "Second Inc." },
            ],
            setup: null,
          },
        });
        await expect(
          setupOf(db, org.finance, org.entity),
        ).resolves.toMatchObject({ version: 1 });
        await expect(setupOf(db, org.finance, second)).resolves.toMatchObject({
          version: 0,
          current: null,
        });
      });
    });

    it("answers a foreign, unknown, withheld or malformed legal entity alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        const second = await addEntity(db, org.tenant);
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, org.finance.assignment, org.entity],
        );
        const { service } = fieldAccountsFor(db, org.finance);

        for (const legalEntityId of [
          foreign.entity,
          randomUUID(),
          second,
          "nothing",
        ]) {
          await expect(
            service.readExpenseProgram({ legalEntityId }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            service.saveExpenseProgram(
              turningOn(org, today, { legalEntityId }),
            ),
          ).resolves.toEqual(NOT_FOUND);
        }

        const across = fieldAccountsFor(db, org.finance, {
          tenantId: foreign.tenant,
        }).service;

        await expect(
          across.readExpenseProgram({ legalEntityId: foreign.entity }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          across.saveExpenseProgram(turningOn(foreign, today)),
        ).resolves.toEqual(NOT_FOUND);

        for (const tenant of [org.tenant, foreign.tenant]) {
          await expect(storedVersions(db, tenant)).resolves.toEqual([]);
          await expect(auditsOf(db, tenant)).resolves.toEqual([]);
        }
      });
    });

    it("is finance staff's alone: not an administrator's, another team's, a missionary's or a donor's", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        const administrator = await staff(db, org, "admin");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );

        for (const who of [
          administrator,
          await staff(db, org, "development"),
          await missionary(db, org),
          await signedUp(db, org.tenant, "donor"),
        ]) {
          for (const [name, args] of [
            [
              "read_expense_program",
              { p_tenant_id: org.tenant, p_legal_entity_id: org.entity },
            ],
            ["save_expense_program", saveArguments(org, today)],
          ] as const) {
            await expect(
              callFieldAccounts(db, who, name, args),
            ).resolves.toMatchObject({ error: { code: "42501" } });
          }
        }

        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("gives a missionary the same answer from Core whether the program is off, on or off again", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
          adding(org.x, who.worker),
        );

        const seen = async () => {
          await role(db, null);

          const { rows } = await db.query(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [who.assignment],
          );

          const own = await fieldAccountsFor(
            db,
            who,
          ).service.listOwnSupportAccounts();

          expect.assert(
            own.outcome === "found" && own.answer.state === "found",
          );

          return JSON.stringify([rows, own.answer.accounts]);
        };

        const off = await seen();
        expect(off).toContain("field_accounts.view_own");
        expect(off).not.toMatch(/expens/iu);
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));
        await expect(seen()).resolves.toBe(off);
        await save(db, org.finance, turningOff(org, 1));
        await expect(seen()).resolves.toBe(off);
      });
    });

    it("lets no request role near the table or, but for signed-in people, the commands", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const schema of ["public", "tenant_guard"]) {
          await role(db, null);
          await expect(
            db.query("SELECT to_regprocedure($1) AS legacy", [
              `${schema}.save_expense_program(uuid,uuid,bigint,text,date,uuid,uuid,uuid)`,
            ]),
          ).resolves.toMatchObject({ rows: [{ legacy: null }] });
        }

        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const sql of [
            `SELECT * FROM ${TABLE}`,
            `INSERT INTO ${TABLE} DEFAULT VALUES`,
            `UPDATE ${TABLE} SET tenant_id = tenant_id`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE}`,
            "SELECT private.expense_program_can_start(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_program_time_zone(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_program_version_on(gen_random_uuid(), gen_random_uuid(), current_date)",
            "SELECT private.expense_reviewer_problem(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())",
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        for (const denied of ["anon", "service_role"]) {
          for (const schema of ["public", "tenant_guard"]) {
            for (const sql of [
              `SELECT ${schema}.read_expense_program('${org.tenant}', NULL)`,
              `SELECT ${schema}.save_expense_program('${org.tenant}', '${org.entity}', 0, 'off', NULL, NULL, NULL, NULL, gen_random_uuid(), gen_random_uuid())`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }
        }
      });
    });

    it("never changes or removes a version, for the owner of the table either", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await plantVersion(db, org, 1, "2026-03-01");

        for (const mode of ["origin", "replica"]) {
          for (const sql of [
            `UPDATE ${TABLE} SET tenant_id = tenant_id`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE} CASCADE`,
          ]) {
            await role(db, null);
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      });
    });

    it("holds the same limits in the database", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);

        for (const [code, version, day, changes] of [
          ["23514", 0, "2026-03-01", {}],
          ["23514", 1, "infinity", {}],
          ["23514", 1, "10000-01-01", {}],
          ["23514", 1, "2026-03-01", { state: "paused" }],
          ["23514", 1, "2026-03-01", { reviewer: null }],
          ["23514", 1, "2026-03-01", { currency: null }],
          ["23514", 1, "2026-03-01", { rules: null }],
          ["23514", 1, "2026-03-01", { rules: { ...RULES, rules_version: 2 } }],
          ["23514", 1, "2026-03-01", { state: "off" }],
          ["23503", 1, "2026-03-01", { currency: "eur" }],
          ["23503", 1, "2026-03-01", { reviewer: foreign.reviewer.assignment }],
        ] as const) {
          await db.query("SAVEPOINT limits");
          await expect(
            plantVersion(db, org, version, day, changes),
            JSON.stringify([version, day, changes]),
          ).rejects.toMatchObject({ code });
          await db.query("ROLLBACK TO SAVEPOINT limits");
        }
      });
    });

    it.each<[string, JsonObject]>([
      ["no version", { p_expected_version: null }],
      ["a negative version", { p_expected_version: -1 }],
      ["an unknown state", { p_state: "paused" }],
      ["no state", { p_state: null }],
      ["no day", { p_starts_on: null }],
      ["an endless day", { p_starts_on: "infinity" }],
      ["a day no page can read back", { p_starts_on: "10000-01-01" }],
      ["no reviewer", { p_reviewer_id: null }],
      ["no reviewed time zone", { p_expected_time_zone: null }],
      ["a blank reviewed time zone", { p_expected_time_zone: " " }],
      ["no reviewed currency", { p_expected_currency: null }],
      ["an upper-case currency", { p_expected_currency: "USD" }],
      [
        "off with reviewed values",
        { p_state: "off", p_reviewer_id: null, p_starts_on: null },
      ],
      ["off with a day and a reviewer", { p_state: "off" }],
      ["no command", { p_command_id: null }],
      ["no correlation", { p_correlation_id: null }],
    ])("refuses a direct call with %s", async (_label, changes) => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await expect(
          callFieldAccounts(
            db,
            org.finance,
            "save_expense_program",
            saveArguments(org, await dayIn(db, ZONE, 1), changes),
          ),
        ).resolves.toMatchObject({ error: { code: "22023" } });
      });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to save in %s, where it could miss what another session did",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const quiet = await oneEntityTenant(db);
          const org = { ...quiet, reviewer: await reviewerFor(db, quiet) };
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "save_expense_program",
              saveArguments(org, await dayIn(db, ZONE)),
            ),
          ).resolves.toMatchObject({ error: { code: "25001" } });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it.each(["time zone", "currency"])(
      "waits for a concurrent %s change before pinning the first version",
      async (changed) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedExpenseOrg(db, quiet, users);
          const preview = await setupOf(s2, org.finance);
          expect(preview).toMatchObject({
            version: 0,
            timeZone: ZONE,
            currency: "usd",
          });

          const command = turningOn(org, await dayIn(db, ZONE, 3), {
            expectedTimeZone: preview.timeZone,
            expectedCurrency: preview.currency,
          });

          await (changed === "time zone"
            ? setZone(s1, org.entity, "Pacific/Kiritimati")
            : confirmEuros(s1, org.entity));

          const waiting = save(s2, org.finance, command);
          const blockedOnChange = await blockedBy(db, pid);
          await s1.query("COMMIT");
          await expect(waiting).resolves.toEqual(STALE);
          expect(blockedOnChange).toBe(true);
          await s2.query("COMMIT");
          await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
          await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("saves one of two different changes made at once, and tells the other that the page is old", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const today = await dayIn(db, ZONE);

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments(org, today),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          saveArguments(org, today),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual(STALE);
        await s2.query("COMMIT");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(1);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("answers a legal entity outside the person's scope without waiting for its lock", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2 }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const second = await addEntity(db, org.tenant);
        await setZone(db, second, ZONE);

        const args = saveArguments(org, await dayIn(db, ZONE), {
          p_legal_entity_id: second,
        });

        await expect(
          callFieldAccounts(s1, org.reviewer, "save_expense_program", args),
        ).resolves.toMatchObject({
          data: { outcome: "blocked", reason: "currency_not_confirmed" },
        });
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await expect(
          callFieldAccounts(s2, org.finance, "save_expense_program", args),
        ).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("makes one version of a command sent twice at once", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const args = saveArguments(org, await dayIn(db, ZONE));

        await callFieldAccounts(s1, org.finance, "save_expense_program", args);

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          args,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({ outcome: "exact_replay" });
        await s2.query("COMMIT");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(1);
        await expect(auditsOf(db, org.tenant)).resolves.toHaveLength(1);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["reviewer", "finance"] as const)(
      "saves nothing when the membership of the %s ends while the command waits",
      async (leaver) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedExpenseOrg(db, quiet, users);
          const administrator = await staff(db, org, "admin");
          users.push(administrator.user);

          await expect(
            asCaller(
              s1,
              administrator,
              "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
              [org.tenant, org[leaver].assignment],
            ),
          ).resolves.toMatchObject({ ok: true });

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "save_expense_program",
            saveArguments(org, await dayIn(db, ZONE)),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject(
            leaver === "reviewer"
              ? { data: NOT_ELIGIBLE }
              : { error: { code: "42501" } },
          );
          await s2.query("ROLLBACK");
          await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("gives the routes and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        signIn(org.finance);

        const command = turningOn(org, await dayIn(db, ZONE));
        const saved = await send(command);
        expect(saved.status).toBe(200);
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await saved.json();
        expect(expenseProgramSavedSchema.parse(body)).toEqual(body);
        expect(body).toMatchObject({ outcome: "applied", version: 1 });
        await expect((await send(command)).json()).resolves.toMatchObject({
          outcome: "exact_replay",
        });

        for (const query of ["", `legalEntityId=${org.entity}`]) {
          const shown = await read(query);
          expect(shown.status).toBe(200);
          expect(shown.headers.get("cache-control")).toBe("private, no-store");
          const answer: unknown = await shown.json();
          expect(expenseProgramAnswerSchema.parse(answer)).toEqual(answer);
          expect(answer).toMatchObject({
            setup: { version: 1, current: { state: "on" } },
          });
        }
      });
    });

    it("tells finance in plain words why nothing was saved", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        signIn(org.finance);

        const refusal = async (body: JsonObject) => {
          const response = await send(body);
          const { code, error } = readRow(await response.json());

          return [response.status, code, error];
        };

        await expect(refusal(turningOff(org, 0))).resolves.toEqual([
          409,
          "already_off",
          "Expenses are already off. Nothing changed.",
        ]);
        await expect(refusal(turningOff(org, 4))).resolves.toEqual([
          409,
          "stale",
          "Somebody changed this setup in the meantime. Nothing was saved. Look at what it says now, then try again.",
        ]);
        await expect(refusal(turningOn(org, "2026-02-30"))).resolves.toEqual([
          400,
          "invalid",
          "Check your answers, then try again.",
        ]);
        await environment(db, "production");
        await expect(refusal(turningOn(org, today))).resolves.toEqual([
          409,
          "not_available_yet",
          "Not available yet. Expenses can be turned on once a reviewer can approve or decline them in Asym. Nothing was saved.",
        ]);
      });
    });

    it("stops everyone without the right at the route, before any database call, and answers unknown legal entities alike", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const command = turningOn(org, await dayIn(db, ZONE));
        const who = await missionary(db, org);
        const sessions = scopedClient.mock.calls.length;

        signIn(await staff(db, org, "development"), "development");
        expect((await read()).status).toBe(403);
        expect((await send(command)).status).toBe(403);
        signedIn = who;
        requests.select({
          ...fieldAccountCallerOf(who, "finance"),
          role: "missionary",
          staffRole: null,
        });
        expect((await read()).status).toBe(403);
        expect((await send(command)).status).toBe(403);
        requests.select(null);
        expect((await read()).status).toBe(401);
        expect((await send(command)).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);

        signIn(org.finance);
        const said = new Set<string>();

        for (const response of [
          await read(`legalEntityId=${randomUUID()}`),
          await read("legalEntityId=1"),
          await read(`tenantId=${org.tenant}`),
          await send({ ...command, legalEntityId: randomUUID() }),
        ]) {
          expect(response.status).toBe(404);

          const { requestId: _requestId, ...body } = readRow(
            await response.json(),
          );

          said.add(JSON.stringify(body));
        }

        expect([...said]).toEqual([
          JSON.stringify({
            code: "not_permitted_or_not_found",
            error: "Expenses weren’t found.",
          }),
        ]);
      });
    });

    it("runs the rollback on an empty table only, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);

        const allRights = async () => {
          await role(db, null);

          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [org.finance.assignment],
          );

          return rows[0]?.rights ?? [];
        };

        const rights = async () =>
          (await allRights()).filter((right) => right.startsWith("expenses."));

        const financeApprovals = [
          "contributions.approve_corrections",
          "contributions.run_refunds",
        ];

        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );

        await db.query("SAVEPOINT filled");
        await plantVersion(db, org, 1, "2026-03-01");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");

        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(rights()).resolves.toEqual([]);
        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS found FROM pg_proc AS p WHERE p.proname ~ 'expense_(program|reviewer)'
           UNION ALL
           SELECT to_regclass($1)::text WHERE to_regclass($1) IS NOT NULL`,
          [TABLE],
        );

        expect(rows).toEqual([]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );
        await expect(rights()).resolves.toEqual([
          "expenses.activate_program",
          "expenses.assign_reviewer",
          "expenses.cancel_program",
          "expenses.manage_program",
          "expenses.review",
        ]);
      });
    });

    it.each([
      ["rollback", `rollback_${MIGRATION}`],
      ["forward", MIGRATION],
    ] as const)(
      "refuses to replace authz.assignment_capabilities(uuid) when its definition changed (%s)",
      async (direction, sqlFile) => {
        await inTx(db, async () => {
          await role(db, null);

          if (direction === "forward") {
            await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
          }

          const definition = async () => {
            const { rows } = await db.query(
              "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS source",
            );

            return readText(readRow(rows[0]).source);
          };

          const anchor = "('staff_finance', 'contributions.manage_receipts'),";

          const changed = (await definition()).replace(
            anchor,
            `${anchor} ('staff_finance', 'test.extra_capability'),`,
          );

          expect(changed).toContain("test.extra_capability");
          await db.query(changed);
          await db.query("SAVEPOINT before_migration");
          await expect(db.query(insideOneTransaction(sqlFile))).rejects.toThrow(
            "authz.assignment_capabilities(uuid)",
          );
          await db.query("ROLLBACK TO SAVEPOINT before_migration");
          await expect(definition()).resolves.toBe(changed);
        });
      },
    );
  },
);
