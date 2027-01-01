import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  change,
  changedReview,
  cycleOrg,
  flush,
  give,
  startEntities,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  casesOf,
  check,
  checkAndRepair,
  checkpointOf,
  dayLater,
  dueChecks,
  forget,
  missedGift,
  setCheckpoint,
  without,
  writtenBefore,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 checks in rounds", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const right = {
    outcome: "checked",
    opened: [],
    cleared: 0,
    rebuilt: false,
    repairable: [],
  };

  const undone = async (run: () => Promise<void>) => {
    await flush(db);
    await db.query("SAVEPOINT undone");
    await run();
    await db.query("ROLLBACK TO SAVEPOINT undone; RELEASE SAVEPOINT undone");
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("asks the whole review only when an earlier proof no longer stands", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await expect(check(db, org)).resolves.toEqual({
        ...right,
        complete: true,
      });

      const light = { ...right, complete: false };
      const asked = { outcome: "failed", code: "P0001" };

      const whenAsked = () =>
        changedReview(db, "RAISE EXCEPTION 'asked' USING ERRCODE = 'P0001'");

      await undone(async () => {
        await whenAsked();
        await expect(check(db, org)).resolves.toEqual(light);
        await give(db, org, ana.fund, 200, "2026-01-06");
        await expect(check(db, org)).resolves.toEqual(light);
        await setCheckpoint(
          db,
          org.tenant,
          "proved_at = proved_at - interval '23 hours'",
        );
        await expect(check(db, org)).resolves.toEqual(light);
      });

      for (const run of [
        () => dayLater(db, org.tenant),
        () => setCheckpoint(db, org.tenant, "check_version = 2"),
        () => setCheckpoint(db, org.tenant, "through = NULL, sums = NULL"),
        () => setCheckpoint(db, org.tenant, "through = '9000000000000000000'"),
        async () => {
          await cycles.closeNext();
        },
      ]) {
        await undone(async () => {
          await run();
          await undone(async () => {
            await expect(check(db, org)).resolves.toEqual({
              ...right,
              complete: true,
            });
            await expect(casesOf(db, org.tenant)).resolves.toEqual([]);
          });
          await whenAsked();
          await expect(check(db, org)).resolves.toEqual(asked);
        });
      }
    }));

  it("makes its own figures again when only they are wrong, and proves them at the next check", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await writtenBefore(db, org.tenant);
      await check(db, org);
      const [first] = await checkpointOf(db, org.tenant);

      expect(first).toMatchObject({ sums: { [ana.account]: "1000" } });
      await setCheckpoint(
        db,
        org.tenant,
        `sums = jsonb_set(sums, '{${ana.account}}', '"999"')`,
      );
      await expect(check(db, org)).resolves.toEqual({
        ...right,
        complete: true,
        opened: ["figures_differ"],
        rebuilt: true,
      });
      await expect(checkpointOf(db, org.tenant)).resolves.toEqual([first]);
      await expect(check(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          cause: "figures_differ",
          subject: "",
          events: [
            "opened figures_differ",
            "repaired figures_differ",
            "cleared figures_differ",
          ],
        },
      ]);
    }));

  it("blames nothing but the gift when a counted gift disappears, also after it is back", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      const { gift } = await give(db, org, ana.fund, 700, "2026-01-05");
      await give(db, org, ana.fund, 30, "2026-01-06");
      await writtenBefore(db, org.tenant);
      await expect(check(db, org)).resolves.toMatchObject(right);
      await forget(db, gift);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
        rebuilt: false,
        repairs: ["applied"],
      });
      await expect(check(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(check(db, org)).resolves.toMatchObject(right);
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { cause: "gift_not_counted", subject: gift },
      ]);
    }));

  it("blames only the gift when its refund is missing and its own figures are wrong as well", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      const given = await give(db, org, ana.fund, 1000, "2026-01-05");
      await writtenBefore(db, org.tenant);
      await expect(check(db, org)).resolves.toMatchObject(right);
      await without(
        db,
        "public.posted_gift_entries",
        "posted_gift_entries_field_account",
        () => change(db, org, given, -400, "2026-01-19"),
      );
      await setCheckpoint(
        db,
        org.tenant,
        `sums = jsonb_set(sums, '{${ana.account}}', '"999"')`,
      );
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
        rebuilt: false,
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          cause: "gift_not_counted",
          subject: given.gift,
          events: ["opened gift_missing"],
        },
      ]);
    }));

  it("records a check that failed or ran too long, keeps what was proved before, and goes on afterwards", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      const never = { error: "P0001", checked: false, proved: false };

      await undone(async () => {
        await changedReview(db, "RAISE EXCEPTION 'broken'");
        await expect(check(db, org)).resolves.toEqual({
          outcome: "failed",
          code: "P0001",
        });
        await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
          never,
        ]);
        await expect(dueChecks(db)).resolves.toEqual([]);
      });
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await writtenBefore(db, org.tenant);
      await check(db, org);
      const [proved] = await checkpointOf(db, org.tenant);
      await dayLater(db, org.tenant);

      await undone(async () => {
        await changedReview(db, "PERFORM pg_sleep(20)");
        await db.query("SET LOCAL statement_timeout = '1s'");
        await expect(check(db, org)).resolves.toEqual({
          outcome: "failed",
          code: "57014",
        });
        await db.query("SET LOCAL statement_timeout = 0");
        await expect(checkpointOf(db, org.tenant)).resolves.toEqual([
          { ...proved, error: "57014" },
        ]);
        await changedReview(db, "NULL");
        await expect(check(db, org)).resolves.toEqual({
          ...right,
          complete: true,
        });
        await expect(checkpointOf(db, org.tenant)).resolves.toEqual([proved]);
      });
    }));

  it("lists what is due, one scope of each organization at a time, and never one that has not started", () =>
    inTx(db, async () => {
      const large = await startedOrg(db, from);
      const small = await startedOrg(db, from);
      const waiting = await cycleOrg(db);
      await supportAccount(db, waiting, "Not started", { openedOn: from });

      const second = {
        ...large.org,
        entity: await addEntity(db, large.org.tenant),
      };

      await grantAllEntities(db, large.org.finance);
      await supportAccount(db, second, "North", { openedOn: from });
      await startEntities(db, [
        [large.org, { from }],
        [second, { from }],
        [small.org, { from }],
      ]);

      const all = await dueChecks(db);

      expect(all.toSorted()).toEqual(
        [large.org.entity, second.entity, small.org.entity].toSorted(),
      );
      expect(all.slice(0, 2)).toContain(small.org.entity);
      await expect(dueChecks(db, 2)).resolves.toEqual(all.slice(0, 2));
      await expect(dueChecks(db, 0)).resolves.toEqual([]);

      await expect(check(db, waiting)).resolves.toBeNull();
      await expect(checkpointOf(db, waiting.tenant)).resolves.toEqual([]);

      for (const scope of [large.org, second, small.org]) {
        await expect(check(db, scope)).resolves.toMatchObject(right);
      }

      await expect(dueChecks(db)).resolves.toEqual([]);
      await setCheckpoint(
        db,
        small.org.tenant,
        "attempted_at = attempted_at - interval '20 minutes'",
      );
      await expect(dueChecks(db)).resolves.toEqual([small.org.entity]);

      await setCheckpoint(
        db,
        large.org.tenant,
        "attempted_at = attempted_at - interval '2 hours'",
      );

      const waitedLonger = await dueChecks(db);

      expect(waitedLonger).toHaveLength(3);
      expect(waitedLonger[1]).toBe(small.org.entity);
    }));

  it("keeps at most a hundred cases of one cause open, counts the rest, and works through all of them", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;

      for (let made = 0; made < 102; made += 1) {
        await missedGift(db, started, 100 + made);
      }

      const hundred = (word: string) => Array.from({ length: 100 }, () => word);

      await expect(check(db, org)).resolves.toMatchObject({
        cleared: 0,
        opened: hundred("gift_not_counted"),
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        cleared: 0,
        opened: [],
        repairs: hundred("applied"),
      });
      await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
        { more: { gift_not_counted: 2 } },
      ]);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        cleared: 100,
        opened: ["gift_not_counted", "gift_not_counted"],
        repairs: ["applied", "applied"],
      });
      await expect(check(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 2,
      });
      await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
        { more: {} },
      ]);
    }));
});
