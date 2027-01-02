import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  balances,
  change,
  cyclesFor,
  flush,
} from "../issue-1148/support-cycle-harness";
import { plantSchedule } from "../issue-1217/records-harness";
import {
  environment,
  posted,
  scope,
  serviceFor,
  shadowOrg,
} from "../issue-1219/opening-shadow-harness";
import type { OwnScope } from "../issue-1219/opening-shadow-harness";
import { review, reviewed, sampleSchedules } from "../issue-1221/start-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  checkAndRepair,
  containment,
  dueChecks,
  objections,
  occurrencesOf,
  repairDue,
  setCheckpoint,
  unseen,
  writtenBefore,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 after a real start", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  const right = {
    outcome: "checked",
    complete: true,
    opened: [],
    cleared: 0,
    rebuilt: false,
    repairable: [],
  };

  const start = async (org: OwnScope) => {
    await sampleSchedules(db);
    const { command } = await reviewed(db, org);

    await expect(
      serviceFor(db, org.finance).startFieldAccounts(command),
    ).resolves.toMatchObject({ outcome: "applied" });
    await flush(db);
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("checks nothing before the start, then adds the gift that never arrived once and lets the cycle close", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);

      await expect(check(db, org)).resolves.toBeNull();
      await expect(dueChecks(db)).resolves.toEqual([]);
      await expect(objections(db, org)).resolves.toEqual([]);
      await start(org);
      await expect(dueChecks(db)).resolves.toEqual([org.entity]);
      await expect(check(db, org)).resolves.toEqual(right);

      await unseen(db, () =>
        posted(db, org, [{ amount: 4200, fund: org.water }]),
      );
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [org.x]: "0",
        [org.y]: "0",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
        repairs: ["applied"],
      });
      await expect(containment(db, org.tenant, org.y)).resolves.toEqual([
        "gift_not_counted",
      ]);
      await expect(containment(db, org.tenant, org.x)).resolves.toEqual([]);
      await expect(check(db, org)).resolves.toEqual({ ...right, cleared: 1 });
      await expect(containment(db, org.tenant, org.y)).resolves.toEqual([]);
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [org.x]: "0",
        [org.y]: "4200",
      });
      await cyclesFor(db, org).closeNext();
      await expect(check(db, org)).resolves.toEqual(right);
    }));

  it("hides cases, cursors and repairs when a restored practice start is inactive", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const service = serviceFor(db, org.finance);
      await start(org);

      const { gift } = await unseen(db, () =>
        posted(db, org, [{ amount: 4200, fund: org.water }]),
      );

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      const [id] = await caseIds(db, org.tenant);
      const caseId = readText(id);
      const command = { caseId, expectedVersion: 1, commandId: randomUUID() };
      const hidden = { outcome: "not_permitted_or_not_found" };

      const empty = {
        outcome: "found",
        answer: { scopes: [], cases: [], hasMore: false },
      };

      await expect(service.readIntegrityCases({})).resolves.toMatchObject({
        answer: {
          scopes: [{ legalEntityId: org.entity, currency: "usd", open: 1 }],
          cases: [{ id: caseId, repairable: true }],
        },
      });
      await expect(
        service.readIntegrityCases({ before: caseId }),
      ).resolves.toMatchObject({ outcome: "found", answer: { cases: [] } });
      await flush(db);
      await db.query("SAVEPOINT active_start");
      await environment(db, "shared");
      await expect(check(db, org)).resolves.toBeNull();
      await expect(repairDue(db, org, caseId)).resolves.toBeNull();
      expect({
        page: await service.readIntegrityCases({}),
        cursor: await service.readIntegrityCases({ before: caseId }),
        repair: await service.repairIntegrityCase(command),
      }).toEqual({ page: empty, cursor: hidden, repair: hidden });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing"] },
      ]);

      await db.query("ROLLBACK TO SAVEPOINT active_start");
      await expect(service.repairIntegrityCase(command)).resolves.toEqual({
        outcome: "applied",
        version: 2,
      });
      await expect(check(db, org)).resolves.toEqual({ ...right, cleared: 1 });
      await expect(
        service.readIntegrityCases({ list: "cleared" }),
      ).resolves.toMatchObject({ answer: { cases: [{ id: caseId }] } });
      await expect(service.repairIntegrityCase(command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 2,
      });
      await environment(db, "production");
      await expect(
        service.readIntegrityCases({ list: "cleared" }),
      ).resolves.toEqual(empty);
      await expect(
        service.readIntegrityCases({ list: "cleared", before: caseId }),
      ).resolves.toEqual(hidden);
      await expect(service.repairIntegrityCase(command)).resolves.toEqual(
        hidden,
      );
    }));

  it.each([
    ["came late", false],
    ["came late and that no list knows", true],
  ])(
    "leaves a gift from before the start that %s to the correction of the opening, and holds the cycle until then",
    (_, unknown) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const service = serviceFor(db, org.finance);
        const cycles = cyclesFor(db, org);

        const early = () =>
          posted(db, org, [{ amount: 7319, fund: org.water }], {
            on: "2026-02-25",
          });

        await start(org);
        await expect(check(db, org)).resolves.toEqual(right);

        const { gift, lines } = unknown
          ? await unseen(db, early)
          : await early();

        const nothingNew = { ...right, complete: false };

        await expect(checkAndRepair(db, org)).resolves.toMatchObject(
          unknown
            ? {
                opened: ["gift_not_counted"],
                repairs: ["blocked needs_opening"],
              }
            : { opened: [], repairs: [] },
        );
        await expect(check(db, org)).resolves.toEqual(
          unknown ? { ...right, cleared: 1 } : nothingNew,
        );
        await expect(check(db, org)).resolves.toEqual(nothingNew);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "0",
        });
        await expect(cycles.review()).resolves.toMatchObject({
          state: "needs_finance_review",
          holds: [{ code: "gift_before_start" }],
        });

        const list = await service.readOpeningCorrections(scope(org));

        if (list.outcome !== "found" || !list.items[0]?.reviewedSha256) {
          throw new Error(`No early gift to correct: ${JSON.stringify(list)}`);
        }

        expect(list.items.map(({ giftId }) => giftId)).toEqual([gift]);
        await expect(
          service.correctOpening({
            ...scope(org),
            giftId: gift,
            reviewedSha256: list.items[0].reviewedSha256,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(check(db, org)).resolves.toEqual(nothingNew);

        await role(db, null);
        await change(
          db,
          org,
          { gift, line: readText(lines[0]) },
          -1200,
          "2026-03-15",
          "refund_reversal",
        );
        await expect(check(db, org)).resolves.toEqual(nothingNew);
        await expect(balances(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "6119",
        });
        await writtenBefore(db, org.tenant);
        await setCheckpoint(db, org.tenant, "through = NULL, sums = NULL");
        await expect(check(db, org)).resolves.toEqual(right);
        await cycles.closeNext();
        await expect(check(db, org)).resolves.toEqual(right);
      }),
  );

  it("lets a start wait until both kinds of its own records have a reviewed period", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const service = serviceFor(db, org.finance);
      const { command, opening, shadowId } = await reviewed(db, org);

      await role(db, null);

      const { rows } = await db.query(
        `SELECT purpose FROM private.field_records_purposes
          WHERE purpose NOT IN ('expense_program','expense_claim','reimbursement_payment',
                                'reimbursement_package','support_publication','support_notice_choice',
                                'integrity_case','integrity_work')`,
      );

      for (const row of rows) {
        await plantSchedule(db, readText(readRow(row).purpose));
      }

      for (const own of ["integrity_case", "integrity_work"]) {
        await expect(service.startFieldAccounts(command)).resolves.toEqual({
          outcome: "blocked",
          cause: "no_reviewed_schedule",
        });
        await plantSchedule(db, own);
      }

      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "records_rules_changed",
      });
      await expect(
        service.startFieldAccounts(
          await review(db, org, opening.manifestId, shadowId, 1),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));
});
