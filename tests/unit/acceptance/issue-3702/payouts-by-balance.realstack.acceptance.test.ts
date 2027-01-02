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
import { listOf } from "../issue-1041/accounting-release-harness";
import type { PayoutFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn, releaseRefunds } from "../issue-1091/refunds-harness";
import {
  balancesOf,
  chargeOn,
  providerFeeOn,
  releaseCosts,
  secondsOn,
} from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  bookedMovements,
  bookedSteps,
  booksOpenedWith,
  chargeOf,
  givenBack,
  linkedChecking,
  money,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  standing,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const OPENED_WITH = 2;

const byHand = (
  left: string,
  arrives: string,
  amount: number,
  over: Partial<PayoutFacts> = {},
) =>
  paidOn(left, arrives, amount, {
    automatic: false,
    reconciliation_status: "not_applicable",
    ...over,
  });

async function twoGiftsAndFees(db: Client, { org, water, meals }: PayoutBooks) {
  const gifts = [
    await giftOn(db, org, GIVEN, [{ amount: 10_000, fund: water }]),
    await giftOn(db, org, GIVEN, [{ amount: 20_000, fund: meals }]),
  ] as const;

  const charges = [
    chargeOf(gifts[0], GIVEN, 10_000, 320),
    chargeOf(gifts[1], GIVEN, 20_000, 550, 1),
  ];

  const processor = processorFor(db, org);
  await processor.counts(...charges);

  return { gifts, charges, processor };
}

const lentOn = (
  date: string,
  amount: number,
  type: "advance" | "advance_funding",
  available: string,
) =>
  chargeOn(
    date,
    amount,
    0,
    {
      type,
      reporting_category: type,
      source_id: null,
      source_kind: null,
      payment_intent: null,
      available_on: secondsOn(available),
    },
    -60,
  );

const feeOfTheTransfer = (paid: PayoutFacts, cents: number, type: string) =>
  chargeOn(LEFT, -paid.amount, cents, {
    id: paid.balance_transaction ?? "",
    type: "payout",
    reporting_category: "payout",
    source_id: paid.id,
    source_kind: "payout",
    payment_intent: null,
    fee_parts: [{ amount: cents, currency: "usd", type }],
  });

const balanceIn = (review: Awaited<ReturnType<typeof payoutReview>>) =>
  listOf(review.payouts).map(({ by_balance }) => by_balance);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a payout that names no gifts is shared by what each Fund has at the processor",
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

    it("shares a part over the Funds that have money there, and gives the exact rest with the last one", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      await bookedMovements(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({
        "Clean water": 10_000,
        "School meals": 20_000,
        [own]: -870,
      });

      const part = byHand(LEFT, ARRIVED, 15_000);
      const rest = byHand(BACK, AGAIN, 14_130);
      await processor.pays(part, []);
      await processor.pays(rest, []);
      const income = (await balancesOf(db, org)).contribution_income;
      const review = await payoutReview(db, org);
      expect(
        stepsIn(review).filter(([, event]) => event === "payout_left"),
      ).toStrictEqual([
        [part.id, "payout_left", "in", null, 15_000, LEFT],
        [rest.id, "payout_left", "in", null, 14_130, BACK],
      ]);
      expect(balanceIn(review).filter(Boolean)).toStrictEqual([
        { held: 29_130, rule: "shared" },
        { held: 14_130, rule: "swept" },
      ]);
      await releasePayouts(db, org);

      const left = (await bookedSteps(db, org)).filter(
        ({ event }) => event === "payout_left",
      );

      expect(left.map(({ lines }) => lines)).toStrictEqual([
        [
          ["payout_in_transit", "Clean water", 5000],
          ["payout_in_transit", "School meals", 10_000],
          ["processor_clearing", "Clean water", -5000],
          ["processor_clearing", "School meals", -10_000],
        ],
        expect.arrayContaining([
          ["payout_in_transit", "Clean water", 5000],
          ["payout_in_transit", "School meals", 10_000],
          ["payout_in_transit", own, -870],
        ]),
      ]);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      expect((await balancesOf(db, org)).contribution_income).toBe(income);
    });

    it("gives the same Funds their money back when the bank sends it back", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      const part = byHand(LEFT, ARRIVED, 15_000);
      await processor.pays(part, []);
      await processor.takesBack(part, BACK);
      await bookedMovements(db, org);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
        {},
        {},
      ]);

      const rest = byHand(AGAIN, dayIn(-1, 24), 29_130);
      await processor.pays(rest, []);
      await linkedChecking(db, org);
      const review = await payoutReview(db, org);
      expect(balanceIn(review)).toStrictEqual([
        { held: 29_130, rule: "swept" },
        null,
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
      ]);
    });

    it("counts only what was there and available, and waits until all of that is booked", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      const { gifts, processor } = await twoGiftsAndFees(db, books);

      const soon = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: books.teachers },
      ]);

      await processor.counts({
        ...chargeOf(soon, GIVEN, 5000, 0, 2),
        available_on: secondsOn(BACK),
      });
      const later = await giftOn(db, org, BACK, [{ amount: 900, fund: water }]);
      await processor.counts(chargeOf(later, BACK, 900, 0));
      await processor.counts(
        await givenBack(db, org, gifts[1], 6000, dayIn(-1, 12)),
      );
      const part = byHand(LEFT, ARRIVED, 2313);
      await processor.pays(part, []);

      const early = await payoutReview(db, org);
      expect(stepsIn(early)[0]).toStrictEqual([
        part.id,
        "payout_left",
        "waits",
        "movements_waiting",
        2313,
        null,
      ]);
      expect(waitsIn(early)[0]).toStrictEqual([
        ["gift_not_released", 2, 29_130],
        ["refund_not_released", 1, -6000],
      ]);

      await released(db, org, {}, month(-1));
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["cost_not_released", 2, 29_130],
        ["refund_not_released", 1, -6000],
      ]);
      await releaseAll(db, org);

      const step = (await bookedSteps(db, org)).find(
        ({ event }) => event === "payout_left",
      );

      expect(step?.lines).toStrictEqual([
        ["payout_in_transit", "Clean water", 964],
        ["payout_in_transit", "School meals", 1349],
        ["processor_clearing", "Clean water", -964],
        ["processor_clearing", "School meals", -1349],
      ]);
    });

    it("counts everything before an instant payout that is more than what was available", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await twoGiftsAndFees(db, books);

      const soon = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: books.teachers },
      ]);

      await processor.counts({
        ...chargeOf(soon, GIVEN, 5000, 0, 2),
        available_on: secondsOn(AGAIN),
      });
      const fast = byHand(LEFT, LEFT, 34_130, { method: "instant" });
      const over = byHand(BACK, BACK, 100, { method: "instant" });
      await processor.counts(
        lentOn(LEFT, 5000, "advance", LEFT),
        lentOn(LEFT, -5000, "advance_funding", AGAIN),
      );
      await processor.pays(fast, []);
      await processor.pays(over, []);
      await bookedMovements(db, org);

      const review = await payoutReview(db, org);
      expect(balanceIn(review).filter(Boolean)).toStrictEqual([
        { held: 34_130, rule: "swept" },
        { held: 0, rule: null },
      ]);
      expect(
        stepsIn(review).find(([payout]) => payout === over.id),
      ).toStrictEqual([
        over.id,
        "payout_left",
        "waits",
        "balance_differs",
        100,
        null,
      ]);
      await releasePayouts(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      await expect(
        standing(db, org, "payout_in_transit"),
      ).resolves.toStrictEqual({
        "Clean water": 10_000,
        "School meals": 20_000,
        "Teacher training": 5000,
        [own]: -870,
      });
    });

    it("takes the cost of an instant payout with it, and passes over what the provider lent for it", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      const fast = byHand(LEFT, LEFT, 28_830, { method: "instant" });
      await processor.counts(
        providerFeeOn(LEFT, 300, -60),
        lentOn(LEFT, 2000, "advance", LEFT),
        lentOn(LEFT, -2000, "advance_funding", AGAIN),
      );
      await processor.pays(fast, []);
      await released(db, org, {}, month(-1));
      const early = await payoutReview(db, org);
      expect(waitsIn(early)[0]).toStrictEqual([
        ["cost_not_released", 3, 28_830],
      ]);

      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -1170 },
        {},
      ]);
    });

    it.each([
      ["stripe_fee", "cost_not_released"],
      ["network_fee", "cost_not_ready"],
    ])(
      "says of a payout's own fee of the kind %s: %s",
      async (type, reason) => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { processor } = await twoGiftsAndFees(db, books);
        await bookedMovements(db, org);
        const fast = byHand(LEFT, LEFT, 28_830, { method: "instant" });
        await processor.pays(fast, []);
        await processor.counts(feeOfTheTransfer(fast, 300, type));
        expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
          [reason, 1, -300],
        ]);
      },
    );

    it("waits for a person while a payout's own movement has a fee that nobody can judge", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      const fast = byHand(LEFT, LEFT, 28_830, { method: "instant" });
      await processor.pays(fast, []);
      await processor.counts(feeOfTheTransfer(fast, 300, "network_fee"));
      await releaseAll(db, org);
      const review = await payoutReview(db, org);
      expect(stepsIn(review)[0]?.slice(0, 4)).toStrictEqual([
        fast.id,
        "payout_left",
        "waits",
        "movements_waiting",
      ]);
      expect(waitsIn(review)[0]).toStrictEqual([["cost_not_ready", 1, -300]]);
    });

    it("moves a payout that the provider makes by itself only when it takes everything", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      const unlisted = { reconciliation_status: "not_applicable" };
      const short = paidOn(LEFT, ARRIVED, 25_130, unlisted);
      await processor.pays(short, []);
      await bookedMovements(db, org);
      const review = await payoutReview(db, org);
      expect(stepsIn(review)[0]).toStrictEqual([
        short.id,
        "payout_left",
        "waits",
        "balance_differs",
        25_130,
        null,
      ]);
      expect(balanceIn(review)[0]).toStrictEqual({ held: 29_130, rule: null });

      await processor.says(short, { amount: 29_130 });
      await processor.counts(
        chargeOn(LEFT, -29_130, 0, {
          id: short.balance_transaction ?? "",
          type: "payout",
          reporting_category: "payout",
          source_id: short.id,
          source_kind: "payout",
          payment_intent: null,
        }),
      );
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
        {},
      ]);
    });

    it("clears the rest with an automatic payout whose list names the instant one before it", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { charges, processor } = await twoGiftsAndFees(db, books);
      const fast = byHand(LEFT, LEFT, 15_000, { method: "instant" });
      const debit = await processor.pays(fast, []);

      const later = await giftOn(db, org, BACK, [
        { amount: 900, fund: books.teachers },
      ]);

      const rest = paidOn(AGAIN, AGAIN, 15_030);
      await processor.pays(rest, [
        ...charges,
        debit,
        chargeOf(later, BACK, 900, 0),
      ]);
      await bookedMovements(db, org);

      const review = await payoutReview(db, org);
      expect(
        stepsIn(review)
          .filter(([, event]) => event === "payout_left")
          .map((step) => step.slice(0, 4)),
      ).toStrictEqual([
        [fast.id, "payout_left", "in", null],
        [rest.id, "payout_left", "in", null],
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {
          "Clean water": 10_000,
          "School meals": 20_000,
          "Teacher training": 900,
          [own]: -870,
        },
        {},
      ]);
    });

    it("clears the rest with an automatic payout that pays back what the provider lent for an instant one", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 6000, fund: water },
        { amount: 4000, fund: books.meals },
      ]);

      const processor = processorFor(db, org);

      const charge = {
        ...chargeOf(gift, GIVEN, 10_000, 300),
        available_on: secondsOn(AGAIN),
      };

      const funding = lentOn(LEFT, -5000, "advance_funding", AGAIN);
      await processor.counts(charge, lentOn(LEFT, 5000, "advance", LEFT));
      await processor.pays(byHand(LEFT, LEFT, 5000, { method: "instant" }), []);
      await processor.pays(paidOn(AGAIN, AGAIN, 4700), [charge, funding]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 6000, "School meals": 4000, [own]: -300 },
        {},
      ]);
    });

    it("takes from the bank what only costs have left behind", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const processor = processorFor(db, org);
      await processor.counts(providerFeeOn(GIVEN, 870));

      const owed = paidOn(LEFT, ARRIVED, -870, {
        reconciliation_status: "not_applicable",
      });

      await processor.pays(owed, []);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { [own]: -870 },
        {},
      ]);
    });

    it("gives no Fund a cent that isn't there, and splits what can't be divided", async () => {
      const books = await payoutBooks(db);
      const { org, water, meals, teachers } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 100, fund: water },
        { amount: 100, fund: meals },
        { amount: 100, fund: teachers },
      ]);

      const processor = processorFor(db, org);
      await processor.counts(chargeOf(gift, GIVEN, 300, 0));
      const cent = byHand(LEFT, ARRIVED, 1);
      const most = byHand(BACK, AGAIN, 298);
      await processor.pays(cent, []);
      await processor.pays(most, []);
      await releaseAll(db, org);
      const rest = await standing(db, org, "processor_clearing");
      expect(Object.values(rest)).toStrictEqual([1]);
      const [first] = await bookedSteps(db, org);
      expect(first?.lines).toHaveLength(2);
    });

    it("comes after the payouts before it, with a list or without", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { gift, paid, processor } = await onePayout(db, books);
      await processor.counts(
        await givenBack(db, org, gift, 1000, dayIn(-1, 15)),
      );

      const second = await giftOn(db, org, dayIn(-1, 15), [
        { amount: 8000, fund: books.meals },
      ]);

      await processor.counts(chargeOf(second, dayIn(-1, 15), 8000, 0, 5));
      const part = byHand(BACK, AGAIN, 6000);
      await processor.pays(part, []);
      await released(db, org, {}, month(-1));
      await releaseCosts(db, org);
      await releaseRefunds(db, org);

      const review = await payoutReview(db, org);
      expect(
        stepsIn(review)
          .filter(([, event]) => event === "payout_left")
          .map((step) => step.slice(0, 4)),
      ).toStrictEqual([
        [paid.id, "payout_left", "in", null],
        [part.id, "payout_left", "in", null],
      ]);
      await releasePayouts(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({
        "Clean water": -600,
        [own]: -400,
        "School meals": 2000,
      });
    });

    it("takes what the opening balances held with what came since", async () => {
      const books = await booksOpenedWith(db, {
        processor: { water: 6000, meals: 3000, operating: -200 },
      });

      const { org, own } = books;
      const processor = processorFor(db, org);
      await processor.counts(
        chargeOn(dayIn(-4, 20), 9000, 200),
        providerFeeOn(dayIn(-4, 2), 500),
        chargeOn(dayIn(-4, 1), 500, 0),
      );

      const gift = await giftOn(db, org, dayIn(-3, 3), [
        { amount: 3000, fund: books.teachers },
      ]);

      await processor.counts(chargeOf(gift, dayIn(-3, 3), 3000, 100));
      const part = byHand(dayIn(-3, 5), dayIn(-3, 7), 4000);
      const rest = byHand(dayIn(-3, 9), dayIn(-3, 11), 7700);
      await processor.pays(part, []);
      await processor.pays(rest, []);
      await releaseAll(db, org);

      const left = (await bookedSteps(db, org)).find(
        ({ event }) => event === "payout_left",
      );

      expect(left?.lines).toStrictEqual([
        ["payout_in_transit", "Clean water", 2000],
        ["payout_in_transit", "School meals", 1000],
        ["payout_in_transit", "Teacher training", 1000],
        ["processor_clearing", "Clean water", -2000],
        ["processor_clearing", "School meals", -1000],
        ["processor_clearing", "Teacher training", -1000],
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {
          "Clean water": 6000,
          "School meals": 3000,
          "Teacher training": 3000,
          [own]: -300,
        },
        {},
      ]);
    });

    it.each([
      ["one after the other", true],
      ["in one release", false],
    ])(
      "takes what a payout with a list left of the opening balances, %s",
      async (_, apart) => {
        const books = await booksOpenedWith(db, {
          processor: { water: 6000, meals: 3000 },
        });

        const { org, teachers } = books;
        const processor = processorFor(db, org);
        const early = chargeOn(dayIn(-4, 20), 3000, 0);
        await processor.counts(early, chargeOn(dayIn(-4, 21), 6000, 0));

        const gift = await giftOn(db, org, dayIn(-3, 3), [
          { amount: 1000, fund: teachers },
        ]);

        const listed = paidOn(dayIn(-3, 5), dayIn(-3, 7), 4000);
        const rest = byHand(dayIn(-3, 9), dayIn(-3, 11), 6000);
        await processor.pays(listed, [
          early,
          chargeOf(gift, dayIn(-3, 3), 1000, 0),
        ]);

        if (apart) {
          await releaseAll(db, org);
        }

        await processor.pays(rest, []);
        await releaseAll(db, org);

        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {
            "Clean water": 6000,
            "School meals": 3000,
            "Teacher training": 1000,
          },
          {},
        ]);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      },
    );

    it("waits until the provider's balance is read up to the payout", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { processor } = await twoGiftsAndFees(db, books);
      const part = byHand(LEFT, ARRIVED, 15_000);
      await processor.pays(part, []);
      await bookedMovements(db, org);
      await db.query(
        `UPDATE private.settlement_accounts SET complete_until = to_timestamp($2)
          WHERE tenant_id = $1`,
        [org.tenant, secondsOn(LEFT)],
      );
      const review = readRow(listOf((await payoutReview(db, org)).payouts)[0]);
      expect(review).toMatchObject({
        payout_id: part.id,
        state: "waits",
        reason: "balance_not_read",
        by_balance: { held: null, rule: null },
      });
    });
  },
);
