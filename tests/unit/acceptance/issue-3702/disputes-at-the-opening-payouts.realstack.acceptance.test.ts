import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { dayIn, releaseRefunds } from "../issue-1091/refunds-harness";
import { confirmFeeRule } from "../issue-1099/fees-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { disputeTold } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { AFTER, disputeHeld } from "./disputes-at-the-opening-harness";
import {
  atTheEndOf,
  disputeMoved,
  linkedChecking,
  money,
  paidOn,
  processorFor,
  releaseAll,
} from "./payouts-harness";
import { leftUnexplained, moneyOf } from "./processor-money-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const LEFT = dayIn(-3, 14);

const ARRIVED = dayIn(-3, 16);

const FUND = "R1a fund";

const UNLISTED = {
  automatic: false,
  reconciliation_status: "not_applicable",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "#3702 books in Asym: money that a dispute from before the opening gives back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(() => db.end());

    const ended = async (status: DisputeStatus) => {
      const { org, gift, id } = await disputeHeld(db);
      await confirmFeeRule(db, org);
      await disputeTold(db, org, gift, {
        status,
        cents: 10_000,
        on: AFTER,
        id,
      });

      return {
        org,
        back: disputeMoved(gift, id, AFTER, 10_000, { back: true }),
      };
    };

    it.each([["by a list", true] as const, ["without a list", false] as const])(
      "reaches the bank with a payout %s, and the books agree with the processor at each step",
      async (_, listed) => {
        const { org, back } = await ended("won");
        const paid = paidOn(LEFT, ARRIVED, 10_000, listed ? {} : UNLISTED);
        await processorFor(db, org).pays(paid, [back]);
        await linkedChecking(db, org);
        const start = month(-3);

        await expect(moneyOf(db, org)).resolves.toMatchObject({
          there: {
            books: 0,
            processor: 0,
            explained: {
              dispute_not_released: [1, 10_000],
              payout_not_released: [1, -10_000],
            },
          },
        });
        await expect(atTheEndOf(db, org, start)).resolves.toMatchObject({
          state: "open",
        });
        await releaseRefunds(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(moneyOf(db, org)).resolves.toMatchObject({
          there: {
            books: 10_000,
            explained: { payout_not_released: [1, -10_000] },
          },
        });
        await releaseAll(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { [FUND]: 30_000 },
        ]);
        await expect(moneyOf(db, org)).resolves.toStrictEqual({
          there: { books: 0, processor: 0, explained: {}, unexplained: 0 },
          onItsWay: { books: 0, processor: 0, explained: {}, unexplained: 0 },
        });
        await expect(atTheEndOf(db, org, start)).resolves.toStrictEqual(CLEAR);
      },
    );
  },
);
