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
import { dayIn, releaseRefunds } from "../issue-1091/refunds-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { posted, reversing } from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import {
  bookedMovements,
  LEFT,
  ARRIVED,
  BACK,
  AGAIN,
  onePayout,
  onItsWay,
  atTheBank,
  money,
  bookedSteps,
  givenBack,
  linkedChecking,
  movedByHand,
  newBankAccount,
  paidOn,
  payoutBooks,
  payoutReview,
  releasePayouts,
  retired,
  standing,
  stepsIn,
  waitsIn,
} from "./payouts-harness";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a payout that comes back, is paid again or takes money",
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

    it("gives each Fund its share back when a payout fails on its way", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, processor } = await onItsWay(db, books);
      await processor.takesBack(paid, BACK);

      const review = await payoutReview(db, org);
      expect(stepsIn(review)).toStrictEqual([
        [paid.id, "payout_returned", "in", null, 9700, BACK],
      ]);
      expect(review).toMatchObject({
        payouts: [{ failure_code: "account_closed" }],
      });
      await releasePayouts(db, org);

      expect((await bookedSteps(db, org)).at(-1)).toMatchObject({
        event: "payout_returned",
        date: BACK,
        lines: [
          ["payout_in_transit", "Clean water", -6000],
          ["payout_in_transit", own, -3700],
          ["processor_clearing", "Clean water", 6000],
          ["processor_clearing", own, 3700],
        ],
      });
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
    });

    it("takes the money from the bank again when a payout fails after its arrival", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, processor } = await atTheBank(db, books);
      await processor.takesBack(paid, BACK);
      await releasePayouts(db, org);

      expect((await bookedSteps(db, org)).at(-1)).toMatchObject({
        event: "payout_returned",
        lines: [
          ["bank", "Clean water", -6000],
          ["bank", own, -3700],
          ["processor_clearing", "Clean water", 6000],
          ["processor_clearing", own, 3700],
        ],
      });
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
    });

    it("takes a returned payout out of the retired account it had reached, for each return only while that account holds the money", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const first = await atTheBank(db, books);

      const later = dayIn(-1, 17);

      const second = await onePayout(db, books, {}, [
        dayIn(-1, 11),
        dayIn(-1, 15),
        later,
      ]);

      await bookedMovements(db, org);
      await releasePayouts(db, org);
      const current = await newBankAccount(db, org, first);
      const moved = await movedByHand(db, books, first.ledger, current);

      const early = await movedByHand(db, books, first.ledger, current, later);

      await retired(db, org, first.ledger);
      await posted(db, org, reversing(early, { entry_date: later }));

      await first.processor.takesBack(first.paid, BACK);
      await second.processor.takesBack(second.paid, dayIn(-1, 19));

      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [first.paid.id, "payout_returned", "in", null, 9700, BACK],
        [
          second.paid.id,
          "payout_returned",
          "waits",
          "bank_money_moved",
          9700,
          null,
        ],
      ]);
      await releasePayouts(db, org);
      expect((await bookedSteps(db, org)).at(-1)).toMatchObject({
        event: "payout_returned",
        lines: [
          ["bank", "Clean water", -6000],
          ["bank", own, -3700],
          ["processor_clearing", "Clean water", 6000],
          ["processor_clearing", own, 3700],
        ],
      });
      expect(
        stepsIn(await payoutReview(db, org)).map((step) => step[3]),
      ).toStrictEqual(["bank_money_moved"]);

      await posted(db, org, reversing(moved, { entry_date: dayIn(-1, 20) }));
      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [second.paid.id, "payout_returned", "in", null, 9700, dayIn(-1, 19)],
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 12_000, [own]: 7400 },
        {},
        {},
      ]);
    });

    it("books a cancelled payout that nobody had released yet, out and back", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, processor } = await onePayout(db, books);
      await bookedMovements(db, org);
      await processor.takesBack(paid, LEFT, { status: "canceled" });

      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [paid.id, "payout_left", "in", null, 9700, LEFT],
        [paid.id, "payout_returned", "in", null, 9700, LEFT],
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
    });

    it("dates a return on the day its payout was booked when the month it came back in was closed", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;

      const { paid, processor } = await onePayout(db, books, {}, [
        dayIn(-2, 10),
        dayIn(-2, 14),
        dayIn(-2, 16),
      ]);

      await bookedMovements(db, org, month(-2));
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));
      await releasePayouts(db, org);
      await processor.takesBack(paid, dayIn(-2, 20));

      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [paid.id, "payout_returned", "in", null, 9700, month(-1)],
      ]);
      await releasePayouts(db, org);
      await expect(bookedSteps(db, org)).resolves.toMatchObject([
        { event: "payout_left", date: month(-1) },
        { event: "payout_returned", date: month(-1) },
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
    });

    it("pays the returned money out again with the shares it came back with", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, processor } = await atTheBank(db, books);
      const back = await processor.takesBack(paid, BACK);
      const again = paidOn(AGAIN, AGAIN, 9700);
      await processor.pays(again, [back]);

      const review = await payoutReview(db, org);
      expect(stepsIn(review)).toStrictEqual([
        [paid.id, "payout_returned", "in", null, 9700, BACK],
        [again.id, "payout_left", "waits", "movements_waiting", 9700, null],
        [again.id, "payout_arrived", "waits", "payout_not_left", 9700, null],
      ]);
      expect(waitsIn(review)[1]).toStrictEqual([
        ["payout_not_released", 1, 9700],
      ]);

      await releasePayouts(db, org);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, [own]: 3700 },
      ]);
    });

    it("turns the shares of the payout that another one reverses", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, processor } = await onePayout(db, books);
      await linkedChecking(db, org);
      await bookedMovements(db, org);

      const reversal = paidOn(BACK, AGAIN, -9700, {
        original_payout: paid.id,
      });

      await processor.pays(reversal, []);
      await processor.says(paid, { reversed_by: reversal.id });

      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [paid.id, "payout_left", "in", null, 9700, LEFT],
        [paid.id, "payout_arrived", "in", null, 9700, ARRIVED],
        [
          reversal.id,
          "payout_left",
          "waits",
          "original_not_released",
          -9700,
          null,
        ],
        [
          reversal.id,
          "payout_arrived",
          "waits",
          "payout_not_left",
          -9700,
          null,
        ],
      ]);
      await releasePayouts(db, org);
      await releasePayouts(db, org);
      expect((await bookedSteps(db, org)).slice(-2)).toMatchObject([
        {
          event: "payout_left",
          lines: [
            ["payout_in_transit", "Clean water", -6000],
            ["payout_in_transit", own, -3700],
            ["processor_clearing", "Clean water", 6000],
            ["processor_clearing", own, 3700],
          ],
        },
        {
          event: "payout_arrived",
          lines: [
            ["bank", "Clean water", -6000],
            ["bank", own, -3700],
            ["payout_in_transit", "Clean water", 6000],
            ["payout_in_transit", own, 3700],
          ],
        },
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
    });

    it("leaves a reversal of another amount to a person", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, processor } = await onItsWay(db, books);

      const reversal = paidOn(BACK, AGAIN, -9000, {
        original_payout: paid.id,
      });

      await processor.pays(reversal, []);

      expect(stepsIn(await payoutReview(db, org)).slice(1)).toStrictEqual([
        [reversal.id, "payout_left", "waits", "amount_differs", -9000, null],
        [
          reversal.id,
          "payout_arrived",
          "waits",
          "payout_not_left",
          -9000,
          null,
        ],
      ]);
    });

    it("leaves the return of another amount than the payout's alone", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, processor } = await onItsWay(db, books);
      await processor.takesBack(paid, BACK, { amount: 9600 });
      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [paid.id, "payout_returned", "waits", "amount_differs", 9700, null],
      ]);
    });

    it("books a payout that takes money from the bank", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { gift, processor } = await atTheBank(db, books);
      const refund = await givenBack(db, org, gift, 5000, BACK);
      const taken = paidOn(AGAIN, AGAIN, -5000);
      await processor.pays(taken, [refund]);

      const early = await payoutReview(db, org);
      expect(waitsIn(early)[0]).toStrictEqual([
        ["refund_not_released", 1, -5000],
      ]);
      await releaseRefunds(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({
        "Clean water": -3000,
        [own]: -2000,
      });
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 3000, [own]: 1700 },
      ]);
    });
  },
);
