import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  change,
  closedRows,
  cycleOrg,
  cyclesFor,
  daysAfter,
  flush,
  give,
  itemRows,
  lineRows,
  monthStart,
  startEntity,
  supportAccount,
} from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1148 closes one support cycle", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const first = monthStart(3);
  const second = monthStart(2);

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("locks one period's statements and leaves the live balance alone", () =>
    inTx(db, async () => {
      const org = await cycleOrg(db);

      const ana = await supportAccount(db, org, "Ana and Bo", {
        openedOn: daysAfter(first, 3),
      });

      const water = await supportAccount(db, org, "Clean water", {
        first: false,
        openedOn: daysAfter(first, 3),
      });

      await startEntity(db, org, { from: first });
      const cycles = cyclesFor(db, org);
      const gift = await give(db, org, ana.fund, 10_000, daysAfter(first, 9));
      await flush(db);
      await change(db, org, gift, -2500, daysAfter(first, 12));
      await flush(db);
      const before = await balances(db, org.tenant);
      const reviewed = await cycles.review();

      expect(reviewed).toMatchObject({
        state: "ready_for_close",
        holds: [],
        laterItems: 0,
        review: {
          number: 1,
          cadence: "monthly",
          startsOn: first,
          through: daysAfter(second, -1),
          accounts: 2,
          items: 2,
          lateItems: 0,
          accountSide: {
            opening: "0",
            increase: "10000",
            decrease: "-2500",
            closing: "7500",
          },
          controlSide: {
            opening: "0",
            increase: "2500",
            decrease: "-10000",
            closing: "-7500",
          },
          advisories: [],
        },
      });
      await expect(cycles.close(reviewed)).resolves.toMatchObject({
        outcome: "applied",
        number: 1,
        through: daysAfter(second, -1),
      });
      await expect(closedRows(db, org.tenant)).resolves.toEqual([
        {
          number: 1,
          cycle_start: first,
          cycle_end: second,
          previous_cursor: 0,
          captured_cursor: 2,
          account_opening: "0",
          account_increase: "10000",
          account_decrease: "-2500",
          account_closing: "7500",
          control_closing: "-7500",
        },
      ]);
      await expect(lineRows(db, org.tenant, 1)).resolves.toEqual([
        {
          account: ana.account,
          opening: "0",
          increase: "10000",
          decrease: "-2500",
          closing: "7500",
          items: 2,
          late: 0,
          late_minor: "0",
        },
        {
          account: water.account,
          opening: "0",
          increase: "0",
          decrease: "0",
          closing: "0",
          items: 0,
          late: 0,
          late_minor: "0",
        },
      ]);
      await expect(itemRows(db, org.tenant)).resolves.toEqual([
        {
          number: 1,
          position: 1,
          timing: "in_cycle",
          kind: "gift",
          day: daysAfter(first, 9),
        },
        {
          number: 1,
          position: 2,
          timing: "in_cycle",
          kind: "gift_correction",
          day: daysAfter(first, 12),
        },
      ]);
      await flush(db);
      await expect(balances(db, org.tenant)).resolves.toEqual(before);
      expect(before).toEqual({ [ana.account]: "7500", [water.account]: "0" });
    }));
});
