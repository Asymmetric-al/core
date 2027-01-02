import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { chargeOn, costReview, costsIn } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { begun, lastDay, settle } from "./bank-reconciliation-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  AGAIN,
  ARRIVED,
  GIVEN,
  LEFT,
  atTheEndOf,
  checking,
  payoutBooks,
  processorFor,
  releaseAll,
  standing,
} from "./payouts-harness";
import {
  asCost,
  bookedAsCost,
  costAccount,
  decidedBy,
  goingTo,
  linesOfRelease,
  moneyOf,
  onlyMoney,
  previewedMoney,
  refusalsOf,
  settledIn,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
  withoutAGift,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const topUp = (date: string, cents: number) =>
  withoutAGift(date, cents, {
    type: cents > 0 ? "topup" : "topup_reversal",
    reporting_category: cents > 0 ? "topup" : "topup_reversal",
    source_id: "tu_1",
    source_kind: "topup",
  });

const reserve = (date: string, cents: number, later = 0) =>
  withoutAGift(
    date,
    cents,
    { type: "reserved_funds", reporting_category: "risk_reserved_funds" },
    later,
  );

const heldBack = async (db: Client, org: Books) => {
  const list = await moneyOf(db, org);

  return "error" in list ? list : listOf(list.held_back);
};

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: movements at the processor that no gift explains",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("books an adjustment that Core doesn't know as a cost, and the list of costs asks no more", async () => {
      const { org, operating } = await payoutBooks(db);
      await processorFor(db, org).counts(withoutAGift(GIVEN, -2500));
      expect(costsIn(await costReview(db, org))).toHaveLength(1);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "movement",
          amount: -2500,
          class: null,
          category: "other_adjustment",
          contribution_id: null,
          happened_on: GIVEN,
          roles: ["expense", "other_asset"],
          fund_is_fixed: false,
          confirm: false,
          reason: null,
        },
      ]);

      const release = await bookedAsCost(db, org, operating);

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: GIVEN,
          lines: [
            ["expense", "R1a fund", 2500],
            ["processor_clearing", "R1a fund", -2500],
          ],
        },
      ]);
      expect(costsIn(await costReview(db, org))).toStrictEqual([]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books money that came in as other income or as money owed to somebody, never as a gift", async () => {
      const { org, water } = await payoutBooks(db);
      await processorFor(db, org).counts(withoutAGift(GIVEN, 1200));
      const money = await onlyMoney(db, org);

      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { amount: 1200, roles: ["other_income", "other_liability"] },
      ]);

      const { id: gifts } = await accountFor(db, org, "contribution_income");
      await db.query("SAVEPOINT asked");
      await expect(
        previewedMoney(
          db,
          org,
          goingTo(money, "contribution_income", gifts, water),
        ),
      ).resolves.toStrictEqual({ error: "22023" });
      await db.query("ROLLBACK TO SAVEPOINT asked");
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            asCost(money, await costAccount(db, org), water),
          ),
        ),
      ).toStrictEqual(["account_not_allowed"]);

      for (const accountRole of ["other_income", "other_liability"]) {
        const { id } = await accountFor(db, org, accountRole);

        const release = await settledMoney(
          db,
          org,
          goingTo(money, accountRole, id, water),
        );

        await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
          {
            on: GIVEN,
            lines: [
              ["processor_clearing", "Clean water", 1200],
              [accountRole, "Clean water", -1200],
            ],
          },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await settledMoney(db, org, takingMoneyBack(money));
      }

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", 1200, null],
      ]);
    });

    it("books a charge from outside Core without its fee, which is a cost already", async () => {
      const { org, own, water } = await payoutBooks(db);
      await processorFor(db, org).counts(
        chargeOn(GIVEN, 5000, 175, { payment_intent: "pi_outside" }),
      );
      await releaseAll(db, org);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", 5000, null],
      ]);
      const { id } = await accountFor(db, org, "other_liability");
      await settledMoney(
        db,
        org,
        goingTo(await onlyMoney(db, org), "other_liability", id, water),
      );
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "Clean water": 5000, [own]: -175 });
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("books a kind that Core doesn't know with its fee, which no list has", async () => {
      const { org, operating } = await payoutBooks(db);
      await processorFor(db, org).counts(
        withoutAGift(GIVEN, -2500, { fee: 100, net: -2600 }),
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -2600, null],
      ]);
      await bookedAsCost(db, org, operating);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "R1a fund": 2600,
      });
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("asks nothing about a payment that failed after the processor had counted it, nor about another currency", async () => {
      const { org } = await payoutBooks(db);
      const failed = chargeOn(GIVEN, 5000, 0, { payment_intent: "pi_failed" });
      await processorFor(db, org).counts(
        failed,
        chargeOn(LEFT, -5000, 0, {
          type: "payment_failure_refund",
          reporting_category: "charge_failure",
          source_id: failed.source_id,
          payment_intent: "pi_failed",
        }),
        withoutAGift(GIVEN, -700, { currency: "eur" }, 1),
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
    });

    it("leaves the money of a test account out where real money moves", async () => {
      const { org } = await payoutBooks(db);
      await processorFor(db, org).counts(withoutAGift(GIVEN, -2500));
      await expect(waitingMoney(db, org)).resolves.toHaveLength(1);
      await role(db, null);
      await db.query("UPDATE platform.environment SET kind = 'production'");
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
    });

    it("finds the gift that Giving hears of later, and the person takes the entry back", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const charge = chargeOn(GIVEN, 5000, 0, { payment_intent: null });
      await processor.counts(charge);
      const money = await onlyMoney(db, org);
      const { id } = await accountFor(db, org, "other_liability");
      await settledMoney(db, org, goingTo(money, "other_liability", id, water));

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      await processor.counts({
        ...charge,
        payment_intent: gift.stage.pi,
        sha256: "e".repeat(64),
      });
      await releaseAll(db, org);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(
        standing(db, org, "contribution_income"),
      ).resolves.toStrictEqual({});
      await expect(settledIn(db, org)).resolves.toMatchObject([
        { money_id: money, state: "gift_found" },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await releaseAll(db, org);
      await expect(
        standing(db, org, "contribution_income"),
      ).resolves.toStrictEqual({ "Clean water": -5000 });
      await expect(standing(db, org, "other_liability")).resolves.toStrictEqual(
        {},
      );
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books a top-up from the bank account it came from, while the bank's balance of the day is open", async () => {
      const { org, operating } = await payoutBooks(db);
      await processorFor(db, org).counts(topUp(GIVEN, 4000));
      const { bank, ledger } = await checking(db, org);

      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          class: "topup",
          roles: ["other_income", "other_liability", "bank"],
        },
      ]);

      const money = await onlyMoney(db, org);
      const asked = goingTo(money, "bank", ledger, operating);
      const release = await settledMoney(db, org, asked);

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: GIVEN,
          lines: [
            ["processor_clearing", "R1a fund", 4000],
            ["bank", "R1a fund", -4000],
          ],
        },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await settledMoney(db, org, takingMoneyBack(money));

      const work = await begun(db, org, bank, {
        end_date: lastDay(-1),
        closing_balance: 0,
      });

      await expect(settle(db, org, work, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(previewedMoney(db, org, asked)).resolves.toMatchObject({
        refusals: [{ reason: "bank_balance_reconciled", until: lastDay(-1) }],
        review_sha256: null,
      });
    });

    it("shows what the provider keeps back, asks for nothing and books nothing", async () => {
      const { org } = await payoutBooks(db);
      const processor = processorFor(db, org);
      await processor.counts(reserve(LEFT, -3000));
      await expect(heldBack(db, org)).resolves.toStrictEqual([
        { class: "reserve", amount: 3000 },
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await processor.counts(reserve(AGAIN, 3000));
      await expect(heldBack(db, org)).resolves.toStrictEqual([]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
    });

    it("forgets what was kept back once the provider calls that movement something else", async () => {
      const { org, operating } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const kept = reserve(LEFT, -3000);
      await processor.counts(kept);
      await expect(heldBack(db, org)).resolves.toStrictEqual([
        { class: "reserve", amount: 3000 },
      ]);
      await processor.counts({
        ...withoutAGift(LEFT, -3000),
        id: kept.id,
        sha256: "e".repeat(64),
      });
      await expect(heldBack(db, org)).resolves.toStrictEqual([]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -3000, null],
      ]);
      await bookedAsCost(db, org, operating);
      await expect(heldBack(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "clear",
      });
    });

    it("lists first what this person can do now, and counts what waits for somebody else", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const wentAndCame = Array.from({ length: 100 }, (_, index) => {
        const source = {
          source_id: `outside_${index}`,
          source_kind: "refund",
        } as const;

        return [
          withoutAGift(
            GIVEN,
            -5000,
            { ...source, type: "refund", reporting_category: "refund" },
            index,
          ),
          withoutAGift(
            LEFT,
            4900,
            {
              ...source,
              type: "refund_failure",
              reporting_category: "refund_failure",
            },
            index,
          ),
        ];
      });

      await processor.counts(
        ...wentAndCame.flat(),
        withoutAGift(ARRIVED, -500),
      );
      const list = await moneyOf(db, org);
      expect(list).toMatchObject({ decide: { count: 201, waiting: 100 } });
      const rows = await decidedBy(db, org);
      expect(rows).toHaveLength(200);
      expect(
        rows.slice(0, 101).every(({ reason }) => reason === null),
      ).toBeTruthy();
      expect(
        rows
          .slice(101)
          .every(({ reason }) => reason === "decide_the_other_first"),
      ).toBeTruthy();
      expect(rows[100]).toMatchObject({ amount: -500 });
      await bookedAsCost(db, org, water, readText(rows[100]?.money_id));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "Clean water": 500,
      });
    });

    it("leaves a movement from before the opening to the opening balances", async () => {
      const { org } = await payoutBooks(db);
      await processorFor(db, org).counts(withoutAGift(dayIn(-4, 10), -2500));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      const list = await moneyOf(db, org);
      expect(readRow(list)).toMatchObject({ decide: { amount: 0 } });
    });
  },
);
