import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  capture,
  change,
  closedRows,
  daysAfter,
  faultyParts,
  flush,
  frozen,
  give,
  itemRows,
  lineRows,
  monthStart,
  startedOrg,
  uncovered,
} from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1148 covers every item in one cycle", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const first = monthStart(4);
  const second = monthStart(3);
  const third = monthStart(2);
  const fourth = monthStart(1);

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("puts what comes late into the next cycle and never into the closed one", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, first);
      const gift = await give(db, org, ana.fund, 10_000, daysAfter(first, 9));
      await cycles.closeNext();
      const locked = await frozen(db, org.tenant);
      const [closed] = await closedRows(db, org.tenant);

      await change(db, org, gift, -4000, daysAfter(first, 20));
      await give(db, org, water.fund, 1500, daysAfter(first, 11));
      await flush(db);

      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "6000",
        [water.account]: "1500",
      });
      await expect(frozen(db, org.tenant)).resolves.toEqual(locked);
      expect(closed).toMatchObject({ account_closing: "10000" });

      const reviewed = await cycles.review();

      expect(reviewed.review).toMatchObject({
        number: 2,
        startsOn: second,
        items: 2,
        lateItems: 2,
        accountSide: {
          opening: "10000",
          increase: "1500",
          decrease: "-4000",
          closing: "7500",
        },
      });
      await cycles.closeNext();
      await expect(lineRows(db, org.tenant, 2)).resolves.toEqual([
        {
          account: ana.account,
          opening: "10000",
          increase: "0",
          decrease: "-4000",
          closing: "6000",
          items: 1,
          late: 1,
          late_minor: "-4000",
        },
        {
          account: water.account,
          opening: "0",
          increase: "1500",
          decrease: "0",
          closing: "1500",
          items: 1,
          late: 1,
          late_minor: "1500",
        },
      ]);

      const [unchanged] = await closedRows(db, org.tenant);

      expect(unchanged).toEqual(closed);
      await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
        { number: 1, position: 1, timing: "in_cycle" },
        { number: 2, position: 2, timing: "late" },
        { number: 2, position: 3, timing: "late" },
      ]);
    }));

  it("keeps an item that is dated ahead for the cycle of its day", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, first);
      await give(db, org, ana.fund, 5000, daysAfter(third, 2));
      await give(db, org, ana.fund, 700, daysAfter(second, 0));
      await give(db, org, water.fund, 90, daysAfter(second, -1));
      await flush(db);

      const reviewed = await cycles.review();

      expect(reviewed).toMatchObject({
        laterItems: 2,
        review: {
          items: 1,
          accountSide: { closing: "90" },
          kinds: [{ kind: "gift", items: 1, increase: "90", decrease: "0" }],
        },
      });
      await cycles.closeNext();
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "5700",
        [water.account]: "90",
      });
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { captured_cursor: 3, account_closing: "90" },
      ]);
      await expect(uncovered(db, org.tenant)).resolves.toEqual([
        { day: second, position: 2 },
        { day: daysAfter(third, 2), position: 1 },
      ]);

      await give(db, org, water.fund, 10, daysAfter(second, 5));
      await cycles.closeNext();
      await cycles.closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { cycle_end: second, previous_cursor: 0, captured_cursor: 3 },
        {
          cycle_end: third,
          previous_cursor: 3,
          captured_cursor: 4,
          account_closing: "800",
        },
        {
          cycle_end: fourth,
          previous_cursor: 4,
          captured_cursor: 4,
          account_closing: "5800",
        },
      ]);
      await expect(itemRows(db, org.tenant)).resolves.toEqual([
        expect.objectContaining({
          position: 1,
          number: 3,
          timing: "in_cycle",
          day: daysAfter(third, 2),
        }),
        expect.objectContaining({
          position: 2,
          number: 2,
          timing: "in_cycle",
          day: second,
        }),
        expect.objectContaining({
          position: 3,
          number: 1,
          timing: "in_cycle",
          day: daysAfter(second, -1),
        }),
        expect.objectContaining({
          position: 4,
          number: 2,
          timing: "in_cycle",
          day: daysAfter(second, 5),
        }),
      ]);
      await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
    }));

  it("refuses a review that a gift of the same cycle made stale, with no effect", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, first);
      await give(db, org, ana.fund, 5000, daysAfter(first, 2));

      const seen = await cycles.review();

      await give(db, org, ana.fund, 250, daysAfter(first, 3));
      await flush(db);
      await expect(cycles.close(seen)).resolves.toEqual({ outcome: "stale" });
      await expect(frozen(db, org.tenant)).resolves.toEqual([]);

      const again = await cycles.review();

      expect(again.reviewedSha256).not.toBe(seen.reviewedSha256);
      await give(db, org, ana.fund, 60, daysAfter(second, 3));
      await flush(db);
      await expect(cycles.close(again)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { captured_cursor: 3, account_closing: "5250" },
      ]);
      await expect(uncovered(db, org.tenant)).resolves.toEqual([
        { day: daysAfter(second, 3), position: 3 },
      ]);
    }));

  it("closes just the same when items got their places before, even after the review", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, first);
      await give(db, org, water.fund, 70, daysAfter(second, 2));
      await give(db, org, ana.fund, 5000, daysAfter(first, 2));
      await expect(capture(db, org)).resolves.toBe(2);
      await give(db, org, ana.fund, 250, daysAfter(first, 3));

      const reviewed = await cycles.review();

      await expect(capture(db, org)).resolves.toBe(3);
      await expect(capture(db, org)).resolves.toBe(3);
      await expect(cycles.close(reviewed)).resolves.toMatchObject({
        outcome: "applied",
      });
      await give(db, org, water.fund, 9, daysAfter(first, 4));
      await expect(capture(db, org)).resolves.toBe(4);
      await cycles.closeNext();
      await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
        { previous_cursor: 0, captured_cursor: 3, account_closing: "5250" },
        { previous_cursor: 3, captured_cursor: 4, account_closing: "5329" },
      ]);
      await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
        { number: 2, timing: "in_cycle", day: daysAfter(second, 2) },
        { number: 1, timing: "in_cycle", day: daysAfter(first, 2) },
        { number: 1, timing: "in_cycle", day: daysAfter(first, 3) },
        { number: 2, timing: "late", day: daysAfter(first, 4) },
      ]);
      await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      await expect(faultyParts(db, org)).resolves.toEqual([]);
    }));
});
