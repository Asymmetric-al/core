import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  chosenOn,
  closedRows,
  cycleOrg,
  cyclesFor,
  daysAfter,
  determinationRows,
  give,
  lineRows,
  monthStart,
  startEntity,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1148 keeps cycles without a gap", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("changes between monthly and every two weeks, and gives each month to one close", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, "2026-01-01");

      const late = await supportAccount(db, org, "New in June", {
        first: false,
        openedOn: "2026-06-03",
      });

      await chosenOn(db, org, 1, "biweekly", "2026-01-10");
      await chosenOn(db, org, 2, "monthly", "2026-03-20");
      await chosenOn(db, org, 3, "biweekly", "2026-04-20");
      await give(db, org, ana.fund, 100, "2026-05-30");
      await give(db, org, late.fund, 40, "2026-06-05");

      for (let number = 1; number <= 10; number += 1) {
        await cycles.closeNext();
      }

      const closed = await closedRows(db, org.tenant);

      expect(
        closed.map(({ cycle_start, cycle_end }) => [cycle_start, cycle_end]),
      ).toEqual([
        ["2026-01-01", "2026-02-01"],
        ["2026-02-01", "2026-02-15"],
        ["2026-02-15", "2026-03-01"],
        ["2026-03-01", "2026-03-15"],
        ["2026-03-15", "2026-03-29"],
        ["2026-03-29", "2026-04-01"],
        ["2026-04-01", "2026-05-01"],
        ["2026-05-01", "2026-05-15"],
        ["2026-05-15", "2026-05-29"],
        ["2026-05-29", "2026-06-12"],
      ]);

      const months = [
        ["2026-01-01", 1],
        ["2026-02-01", 3],
        ["2026-03-01", 6],
        ["2026-04-01", 7],
        ["2026-05-01", 10],
      ] as const;

      await expect(determinationRows(db, org.tenant)).resolves.toEqual(
        months.flatMap(([month, number]) =>
          [ana.account, water.account].sort().map((account) => ({
            number,
            account,
            month,
            covers_from: month,
            method: "no_assessment",
            assessed: 0,
          })),
        ),
      );
      await expect(lineRows(db, org.tenant, 10)).resolves.toMatchObject([
        { account: ana.account, closing: "100" },
        { account: late.account, closing: "40" },
        { account: water.account, closing: "0" },
      ]);
    }));

  it.each([
    ["before a cycle begins", "-1 microsecond", "2026-02-15"],
    ["at the moment it begins", "0 seconds", "2026-03-01"],
  ])(
    "ends the cycle by the choice that stood when it began: one %s",
    (_when, shift, end) =>
      inTx(db, async () => {
        const { org, cycles } = await startedOrg(db, "2026-01-01");
        await chosenOn(db, org, 1, "biweekly", "2026-02-01", shift);
        await cycles.closeNext();
        await cycles.closeNext();
        await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
          { cycle_start: "2026-01-01", cycle_end: "2026-02-01" },
          { cycle_start: "2026-02-01", cycle_end: end },
        ]);
      }),
  );

  it("covers a first month that began in the middle from the day it began", () =>
    inTx(db, async () => {
      const org = await cycleOrg(db);

      const ana = await supportAccount(db, org, "Ana", {
        openedOn: "2026-01-02",
      });

      await startEntity(db, org, { from: "2026-01-15" });
      await chosenOn(db, org, 1, "biweekly", "2026-01-10");
      const cycles = cyclesFor(db, org);
      await cycles.closeNext();
      await expect(determinationRows(db, org.tenant)).resolves.toEqual([]);

      const reviewed = await cycles.review();

      expect(reviewed.review).toMatchObject({
        startsOn: "2026-01-29",
        through: "2026-02-11",
        assessment: {
          startsOn: "2026-01-15",
          through: "2026-01-31",
          accounts: 1,
          method: "no_assessment",
        },
      });
      await cycles.closeNext();
      await expect(determinationRows(db, org.tenant)).resolves.toMatchObject([
        {
          number: 2,
          account: ana.account,
          month: "2026-01-01",
          covers_from: "2026-01-15",
        },
      ]);
    }));

  it("lets finance choose for the cycles that begin later, once for each request", () =>
    inTx(db, async () => {
      const current = monthStart(0);
      const { org, cycles } = await startedOrg(db, current);
      const { service } = cycles;
      const commandId = randomUUID();

      const choice = {
        cadence: "biweekly",
        expectedVersion: 0,
        commandId,
      };

      const before = await cycles.read();

      expect(before).toMatchObject({
        answer: {
          cadence: { version: 0, cadence: "monthly", canChoose: true },
          cycle: { state: "collecting", reviewedSha256: null },
        },
      });
      await expect(service.chooseSupportCadence(choice)).resolves.toEqual({
        outcome: "applied",
        version: 1,
      });
      await expect(service.chooseSupportCadence(choice)).resolves.toEqual({
        outcome: "exact_replay",
        version: 1,
      });
      await expect(
        service.chooseSupportCadence({ ...choice, cadence: "monthly" }),
      ).resolves.toEqual({ outcome: "semantic_conflict" });
      await expect(
        service.chooseSupportCadence({ ...choice, commandId: randomUUID() }),
      ).resolves.toEqual({ outcome: "stale" });
      await expect(
        service.chooseSupportCadence({ ...choice, cadence: "weekly" }),
      ).resolves.toEqual({ outcome: "invalid" });
      await expect(cycles.read()).resolves.toMatchObject({
        answer: {
          cadence: { version: 1, cadence: "biweekly" },
          cycle: {
            review: {
              cadence: "monthly",
              startsOn: current,
              through: daysAfter(monthStart(-1), -1),
            },
          },
        },
      });

      const { rows } = await db.query(
        `SELECT action, resource_type, resource_id, user_id, details - 'correlation_id' AS details
           FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'field_account_cadence%'`,
        [org.tenant],
      );

      expect(rows).toEqual([
        {
          action: "field_account_cadence_chosen",
          resource_type: "tenant",
          resource_id: org.tenant,
          user_id: org.finance.user,
          details: {
            assignment_id: org.finance.assignment,
            cadence: "biweekly",
            command_id: commandId,
            version: 1,
          },
        },
      ]);
    }));
});
