import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  balances,
  changedReview,
  give,
  startEntities,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  accountChecks,
  caseIds,
  casesOf,
  checkpointOf,
  dueChecks,
  missedGift,
  refusingGifts,
  setCheckpoint,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 checks and repairs by itself", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";
  const quiet = { opened: [], failures: [], left: 0 };
  const worker = accountChecks(db);

  const run = (checks = Number.POSITIVE_INFINITY) => {
    let begun = 0;

    return worker.checkDueAccounts(() => {
      begun += 1;

      return begun <= checks;
    });
  };

  const due = (tenant: string) =>
    setCheckpoint(
      db,
      tenant,
      "attempted_at = attempted_at - interval '20 minutes'",
    );

  const opened = async (tenant: string) =>
    (await caseIds(db, tenant)).map((id) => ({
      id,
      cause: "gift_not_counted",
    }));

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("adds a gift that never arrived and proves it in one run, and asks nothing before the next round", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water } = started;
      await give(db, org, ana.fund, 1000, "2026-01-05");
      const missed = await missedGift(db, started, 700, "2026-01-07");
      const answer = await run();

      expect(answer).toEqual({ ...quiet, opened: await opened(org.tenant) });
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "1700",
        [water.account]: "0",
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          subject: missed.gift,
          events: [
            "opened gift_missing",
            "repaired gift_missing",
            "cleared gift_missing",
          ],
        },
      ]);

      await missedGift(db, started, 300, "2026-01-08");
      await expect(run()).resolves.toEqual(quiet);
      await due(org.tenant);
      await expect(run()).resolves.toMatchObject({
        opened: [{ cause: "gift_not_counted" }],
      });
      await expect(balances(db, org.tenant)).resolves.toMatchObject({
        [ana.account]: "2000",
      });
    }));

  it("works through more gifts than one check names", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);

      for (let made = 0; made < 102; made += 1) {
        await missedGift(db, started, 100 + made);
      }

      const answer = await run();

      expect(answer).toMatchObject({ failures: [], left: 0 });
      expect(answer.opened).toHaveLength(102);
      await expect(checkpointOf(db, started.org.tenant)).resolves.toMatchObject(
        [{ more: {} }],
      );
      await expect(balances(db, started.org.tenant)).resolves.toMatchObject({
        [started.ana.account]: "15351",
      });
    }));

  it("goes on past a gift that can't be posted and an organization that can't be checked, and names only the code", () =>
    inTx(db, async () => {
      const broken = await startedOrg(db, from);
      const right = await startedOrg(db, from);
      await startEntities(db, [
        [broken.org, { from }],
        [right.org, { from }],
      ]);
      await missedGift(db, right);
      await changedReview(
        db,
        `IF p_tenant_id = '${broken.org.tenant}' THEN RAISE EXCEPTION 'broken for %', p_tenant_id; END IF`,
      );

      const answer = await refusingGifts(db, () => run());

      expect(answer).toEqual({
        opened: await opened(right.org.tenant),
        failures: ["P0001"],
        left: 0,
      });
      await expect(casesOf(db, right.org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing"] },
      ]);
      await due(right.org.tenant);
      await run();
      await expect(casesOf(db, right.org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing", "changed gift_error 23514"] },
      ]);
    }));

  it("begins no check that it can't finish, and leaves the rest due", () =>
    inTx(db, async () => {
      const one = await startedOrg(db, from);
      const two = await startedOrg(db, from);
      await startEntities(db, [
        [one.org, { from }],
        [two.org, { from }],
      ]);

      const [first, second] = await dueChecks(db);
      await expect(run(0)).resolves.toEqual({ ...quiet, left: 2 });
      await expect(dueChecks(db)).resolves.toEqual([first, second]);
      await expect(run(1)).resolves.toEqual({ ...quiet, left: 1 });
      await expect(dueChecks(db)).resolves.toEqual([second]);
      await expect(run()).resolves.toEqual(quiet);
      await expect(dueChecks(db)).resolves.toEqual([]);
    }));

  it("leaves the proof of a repair to the next run when the time is over", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { tenant } = started.org;
      await missedGift(db, started);
      const answer = await run(1);

      expect(answer).toEqual({
        ...quiet,
        opened: await opened(tenant),
        left: 1,
      });
      await expect(casesOf(db, tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing", "repaired gift_missing"] },
      ]);
      await due(tenant);
      await expect(run()).resolves.toEqual(quiet);
      await expect(casesOf(db, tenant)).resolves.toMatchObject([
        {
          events: [
            "opened gift_missing",
            "repaired gift_missing",
            "cleared gift_missing",
          ],
        },
      ]);
    }));
});
