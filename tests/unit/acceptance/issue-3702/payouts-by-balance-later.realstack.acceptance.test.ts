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

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import type { PayoutFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  changed,
  chargeOn,
  providerFeeOn,
  releaseCosts,
  secondsOn,
} from "../issue-1099/fees-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  bookedMovements,
  bookedSteps,
  chargeOf,
  disputeMoved,
  givenBack,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  secondAccount,
  standing,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

const LAST = dayIn(-1, 26);

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const byHand = (
  left: string,
  amount: number,
  over: Partial<PayoutFacts> = {},
) =>
  paidOn(left, left, amount, {
    automatic: false,
    reconciliation_status: "not_applicable",
    ...over,
  });

const heldBack = (date: string, amount: number) =>
  chargeOn(date, amount, 0, {
    type:
      amount < 0
        ? "payout_minimum_balance_hold"
        : "payout_minimum_balance_release",
    reporting_category:
      amount < 0
        ? "payout_minimum_balance_hold"
        : "payout_minimum_balance_release",
    source_id: null,
    source_kind: null,
    payment_intent: null,
  });

async function countedBy(db: Client, org: Books, payout: PayoutFacts) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.component_id, i.source_event
       FROM ${INTENTS} AS p
       JOIN private.accounting_payout_counted AS c
         ON c.tenant_id = p.tenant_id AND c.payout_intent_id = p.id
       JOIN ${INTENTS} AS i ON i.tenant_id = c.tenant_id AND i.id = c.posting_intent_id
      WHERE p.tenant_id = $1 AND p.payout_id = $2`,
    [org.tenant, payout.id],
  );

  return readRows(rows)
    .map((row) => `${readText(row.source_event)} ${readText(row.component_id)}`)
    .toSorted();
}

async function waterAndMeals(
  db: Client,
  { org, water, meals }: PayoutBooks,
  given: string = GIVEN,
) {
  const gifts: [Gift, Gift] = [
    await giftOn(db, org, given, [{ amount: 10_000, fund: water }]),
    await giftOn(db, org, given, [{ amount: 20_000, fund: meals }]),
  ];

  const charges = {
    water: chargeOf(gifts[0], given, 10_000, 320),
    meals: chargeOf(gifts[1], given, 20_000, 550, 1),
  };

  const processor = processorFor(db, org);
  await processor.counts(charges.water, charges.meals);

  return { gifts, charges, processor };
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what comes after a payout that names no gifts",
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

    it.each([true, false])(
      "takes a revised cost into the next payout (released first: %s)",
      async (first) => {
        const books = await payoutBooks(db);
        const { org, own } = books;
        const { charges, processor } = await waterAndMeals(db, books);
        await processor.pays(byHand(LEFT, 15_000), []);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await processor.counts(changed(charges.water, 420));
        await processor.pays(byHand(AGAIN, 14_030), []);

        if (first) {
          await releaseCosts(db, org);
        }

        const review = await payoutReview(db, org);

        expect(waitsIn(review)[0]).toStrictEqual(
          first ? [] : [["cost_not_released", 1, -100]],
        );
        expect(review.review_sha256 === null).toBe(!first);
        await releaseAll(db, org);

        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 10_000, "School meals": 20_000, [own]: -970 },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    async function earlierPayout(listed = false, previousMonth = false) {
      const books = await payoutBooks(db);
      const { org } = books;

      const { charges, processor } = await waterAndMeals(
        db,
        books,
        previousMonth ? dayIn(-2, 10) : GIVEN,
      );

      const left = previousMonth ? dayIn(-2, 14) : LEFT;
      const first = listed ? paidOn(left, left, 9680) : byHand(left, 15_000);

      await processor.pays(first, listed ? [charges.water] : []);
      await linkedChecking(db, org);
      await releaseAll(db, org);

      return {
        ...books,
        processor,
        charge: charges.water,
        leftOver: 29_130 - first.amount,
      };
    }

    type Earlier = Awaited<ReturnType<typeof earlierPayout>>;

    async function lastPayout(
      { org, water, processor }: Earlier,
      rest: number,
    ) {
      const day = dayIn(-1, 24);
      const gift = await giftOn(db, org, day, [{ amount: 5000, fund: water }]);
      await processor.counts(chargeOf(gift, day, 5000, 0));
      await processor.pays(byHand(LAST, 5000 + rest), []);
      await releaseAll(db, org);

      expect((await money(db, org))[0]).toStrictEqual({});
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    }

    describe.each([true, false])(
      "a cost read after the payout (fee released first: %s)",
      (feeFirst) => {
        it.each([
          ["rises", 420, false, false, false],
          ["falls", 200, false, false, false],
          ["disappears", 0, false, false, false],
          ["rises after a partial payout", 420, true, false, false],
          [
            "rises on a gift taken by a payout with a list",
            420,
            false,
            true,
            false,
          ],
          ["rises on a gift of an earlier month", 420, false, false, true],
        ] as const)(
          "leaves the difference for the next payout when the fee %s",
          async (_, fee, partial, listed, previousMonth) => {
            const books = await earlierPayout(listed, previousMonth);
            const { org, processor, charge, leftOver, own } = books;
            const kept = partial ? 3000 : 0;
            const second = byHand(AGAIN, leftOver - kept);
            await processor.pays(second, []);

            const before = await payoutReview(db, org);
            await processor.counts(changed(charge, fee));

            if (feeFirst) {
              await releaseCosts(db, org);
            }

            const after = await payoutReview(db, org);

            expect(before.review_sha256).toBeTypeOf("string");
            expect(after.review_sha256).toBe(before.review_sha256);
            await releasePayouts(db, org);
            await releaseAll(db, org);

            const counted = await countedBy(db, org, second);

            expect(counted.filter((fact) => fact.endsWith(charge.id))).toEqual(
              [],
            );
            expect((await money(db, org))[0]?.[own]).toBe(
              partial ? -550 - fee : 320 - fee,
            );
            await lastPayout(books, kept + 320 - fee);
          },
        );
      },
    );

    it.each([420, 200, 0])(
      "counts a cost first read too late when only it explains a sweep (fee %s)",
      async (fee) => {
        const books = await earlierPayout();
        const { org, processor, charge, leftOver } = books;
        await processor.pays(byHand(AGAIN, leftOver + 320 - fee), []);
        await processor.counts(changed(charge, fee));
        const review = await payoutReview(db, org);
        expect(waitsIn(review)[0]).toStrictEqual([
          ["cost_not_released", 1, 320 - fee],
        ]);
        await releaseAll(db, org);
        expect((await money(db, org))[0]).toStrictEqual({});
        await lastPayout(books, 0);
      },
    );

    it.each([true, false])(
      "counts only the earlier of two changes (booked separately: %s)",
      async (separate) => {
        const books = await earlierPayout();
        const { org, processor, charge, own } = books;
        await processor.counts(changed(charge, 420));

        if (separate) {
          await releaseCosts(db, org);
        }

        await processor.pays(byHand(AGAIN, 14_030), []);
        await processor.counts(changed(charge, 550));

        const review = await payoutReview(db, org);

        expect(review.review_sha256 !== null).toBe(separate);
        await releaseAll(db, org);
        expect((await money(db, org))[0]).toStrictEqual({ [own]: -130 });
        await lastPayout(books, -130);
      },
    );

    it("does not cover an unexplained shortage with a later fee change", async () => {
      const { org, processor, charge } = await earlierPayout();
      await processor.pays(byHand(AGAIN, 14_251), []);
      await processor.counts(changed(charge, 200));
      await releaseCosts(db, org);
      const review = await payoutReview(db, org);

      expect(review.review_sha256).toBeNull();
      expect(listOf(review.payouts)[0]).toMatchObject({
        reason: "balance_differs",
      });
    });

    it("keeps the month open when Funds still owe each other at an empty processor", async () => {
      const books = await payoutBooks(db);
      const { org, water, meals } = books;
      const { processor } = await waterAndMeals(db, books);
      await processor.pays(byHand(LEFT, 29_130), []);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await behindTheGuards(
        db,
        ["private.accounting_entry_lines"],
        `
        UPDATE private.accounting_entry_lines
           SET fund_id = $3
         WHERE tenant_id = $1 AND account_role = 'processor_clearing'
           AND fund_id = $2 AND credit_amount = 10000`,
        [org.tenant, water, meals],
      );
      await expect(standing(db, org, "processor_clearing")).resolves.toEqual({
        "Clean water": 10_000,
        "School meals": -10_000,
      });
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
        found: 1,
        amount: 10_000,
        items: [{ kind: "balance", state: "balance_differs" }],
      });
    });

    it.each([
      ["an earlier release", true],
      ["the same release", false],
    ] as const)(
      "gives the same to every Fund when payouts with a list were booked by %s",
      async (_, earlier) => {
        const books = await payoutBooks(db);
        const { org, own, teachers } = books;
        const { charges, processor } = await waterAndMeals(db, books);
        const listed = paidOn(LEFT, LEFT, 29_130, { status: "in_transit" });
        await processor.pays(listed, [charges.water, charges.meals]);
        await bookedMovements(db, org);

        if (earlier) {
          await releasePayouts(db, org);
        }

        const gift = await giftOn(db, org, ARRIVED, [
          { amount: 5000, fund: teachers },
        ]);

        const charge = chargeOf(gift, ARRIVED, 5000, 0);
        await processor.counts(charge);
        const back = await processor.takesBack(listed, AGAIN);
        const part = byHand(LAST, 17_515, { status: "in_transit" });
        await processor.pays(part, []);
        await releaseAll(db, org);

        await expect(countedBy(db, org, part)).resolves.toStrictEqual(
          [
            `payout_left ${listed.balance_transaction}`,
            `payout_returned ${back.id}`,
            `gift_posted ${charge.id}`,
            ...(earlier
              ? []
              : Object.values(charges).flatMap(({ id }) => [
                  `gift_posted ${id}`,
                  `processor_cost ${id}`,
                ])),
          ].toSorted(),
        );
        expect((await money(db, org))[1]).toStrictEqual({
          "Clean water": 5004,
          "School meals": 10_009,
          "Teacher training": 2502,
        });
        await expect(standing(db, org, "processor_clearing")).resolves.toEqual({
          "Clean water": 4996,
          "School meals": 9991,
          "Teacher training": 2498,
          [own]: -870,
        });
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      },
    );

    it("counts a cost that changed after a payout with a list took its gift", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;
      const { charges, processor } = await waterAndMeals(db, books);
      const listed = paidOn(LEFT, LEFT, 29_130, { status: "in_transit" });
      await processor.pays(listed, [charges.water, charges.meals]);
      await releaseAll(db, org);
      await processor.counts(changed(charges.water, 420));

      const gift = await giftOn(db, org, ARRIVED, [
        { amount: 5000, fund: water },
      ]);

      const charge = chargeOf(gift, ARRIVED, 5000, 0);
      await processor.counts(charge);
      const rest = byHand(AGAIN, 4900, { status: "in_transit" });
      await processor.pays(rest, []);
      await releaseAll(db, org);

      await expect(countedBy(db, org, rest)).resolves.toStrictEqual([
        `gift_posted ${charge.id}`,
        `payout_left ${listed.balance_transaction}`,
        `processor_cost ${charges.water.id}`,
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 15_000, "School meals": 20_000, [own]: -970 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("leaves nothing behind when it counts what the provider gave back of a cost", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const charge = chargeOf(gift, GIVEN, 10_000, 300);
      const processor = processorFor(db, org);
      await processor.pays(paidOn(LEFT, ARRIVED, 9700), [charge]);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await processor.counts(changed(charge, 100));
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { [own]: 200 },
        {},
        { "Clean water": 10_000, [own]: -300 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const next = byHand(AGAIN, 200);
      await processor.pays(next, []);
      await releaseAll(db, org);
      await expect(countedBy(db, org, next)).resolves.toContain(
        `processor_cost_returned ${charge.id}`,
      );
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, [own]: -100 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("counts a changed cost of a gift that an instant payout took before it was available", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;
      const processor = processorFor(db, org);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const charge = {
        ...chargeOf(gift, GIVEN, 10_000, 320),
        available_on: secondsOn(LAST),
      };

      await processor.counts(charge);
      const instant = { method: "instant", status: "in_transit" };
      await processor.pays(byHand(LEFT, 9000, instant), []);
      await releaseAll(db, org);
      await processor.counts(changed(charge, 420));
      await processor.pays(byHand(AGAIN, 580, instant), []);
      await releaseAll(db, org);

      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, [own]: -420 },
        {},
      ]);
    });

    it("waits when a cost changed between the payout of everything and its release", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { charges, processor } = await waterAndMeals(db, books);
      const all = byHand(LEFT, 29_130);
      await processor.pays(all, []);
      await processor.counts(changed(charges.water, 420));
      await bookedMovements(db, org);
      const next = byHand(AGAIN, 100);
      await processor.pays(next, []);

      const { payouts } = await payoutReview(db, org);

      const left = listOf(payouts).filter(
        ({ event }) => event === "payout_left",
      );

      expect(left).toMatchObject([
        { payout_id: all.id, state: "waits", reason: "balance_differs" },
        {
          payout_id: next.id,
          state: "waits",
          reason: "movements_waiting",
          waits: [{ reason: "payout_not_released", count: 1, amount: -29_130 }],
        },
      ]);
    });

    it.each([
      ["lost", false],
      ["won", true],
    ] as const)(
      "counts a dispute that is opened before a payout and %s after it",
      async (status, back) => {
        const books = await payoutBooks(db);
        const { org, own } = books;
        const { gifts, processor } = await waterAndMeals(db, books);

        const dispute = await disputeTold(db, org, gifts[0], {
          status: "needs_response",
          cents: 10_000,
          on: LEFT,
        });

        await processor.counts(
          disputeMoved(gifts[0], dispute, LEFT, 10_000, { fee: 1500 }),
        );
        await processor.pays(byHand(ARRIVED, 5000), []);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(
          standing(db, org, "processor_clearing"),
        ).resolves.toStrictEqual({ "School meals": 15_000, [own]: -2370 });

        await disputeTold(db, org, gifts[0], {
          status,
          cents: 10_000,
          on: BACK,
          id: dispute,
        });

        if (back) {
          await processor.counts(
            disputeMoved(gifts[0], dispute, BACK, 10_000, { back }),
          );
        }

        await processor.pays(byHand(AGAIN, back ? 22_630 : 12_630), []);
        await releaseAll(db, org);
        const kept = { "School meals": 20_000, [own]: -2370 };
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          back ? { "Clean water": 10_000, ...kept } : kept,
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it("books a payout, its return and the next payout in one release", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await waterAndMeals(db, books);
      const first = byHand(LEFT, 9000, { status: "in_transit" });
      await processor.pays(first, []);
      await processor.takesBack(first, ARRIVED, { status: "canceled" });
      const second = byHand(BACK, 6000, { status: "in_transit" });
      await processor.pays(second, []);
      const rest = byHand(AGAIN, 23_130, { status: "in_transit" });
      await processor.pays(rest, []);
      await bookedMovements(db, org);

      expect(
        stepsIn(await payoutReview(db, org)).map((step) => step.slice(0, 4)),
      ).toStrictEqual([
        [first.id, "payout_left", "in", null],
        [first.id, "payout_returned", "in", null],
        [second.id, "payout_left", "in", null],
        [rest.id, "payout_left", "in", null],
      ]);
      await releasePayouts(db, org);
      const steps = await bookedSteps(db, org);
      expect(
        steps.find(({ payout }) => payout === second.id)?.lines,
      ).toStrictEqual([
        ["payout_in_transit", "Clean water", 2000],
        ["payout_in_transit", "School meals", 4000],
        ["processor_clearing", "Clean water", -2000],
        ["processor_clearing", "School meals", -4000],
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("counts what a reversal brought back with the next payout", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await waterAndMeals(db, books);
      const first = byHand(LEFT, 9000);
      await processor.pays(first, []);
      const reversal = byHand(BACK, -9000, { original_payout: first.id });
      await processor.pays(reversal, []);
      await processor.says(first, { reversed_by: reversal.id });
      await processor.pays(byHand(AGAIN, 29_130), []);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("never gives money of a Fund that has none left, or owes", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { gifts, processor } = await waterAndMeals(db, books);
      await processor.pays(byHand(LEFT, 27_000), []);
      await processor.counts(
        await givenBack(db, org, gifts[1], 10_000, ARRIVED),
      );

      const later = await giftOn(db, org, BACK, [
        { amount: 9000, fund: books.teachers },
      ]);

      await processor.counts(chargeOf(later, BACK, 9000, 0));
      await processor.pays(byHand(AGAIN, 1000), []);
      await releaseAll(db, org);
      expect((await bookedSteps(db, org)).at(-1)?.lines).toStrictEqual([
        ["payout_in_transit", "Clean water", 100],
        ["payout_in_transit", "Teacher training", 900],
        ["processor_clearing", "Clean water", -100],
        ["processor_clearing", "Teacher training", -900],
      ]);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({
        "Clean water": 900,
        "School meals": -8000,
        "Teacher training": 8100,
        [own]: -870,
      });
    });

    it("books a payout of a closed month in the first open one, and the next payout goes on from there", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await waterAndMeals(db, books, dayIn(-2, 10));
      await bookedMovements(db, org, month(-2));
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));
      const first = byHand(dayIn(-2, 14), 9000, { status: "in_transit" });
      await processor.pays(first, []);
      const rest = byHand(dayIn(-1, 3), 20_130, { status: "in_transit" });
      await processor.pays(rest, []);
      await releaseAll(db, org);
      await expect(bookedSteps(db, org)).resolves.toMatchObject([
        { payout: first.id, date: month(-1) },
        { payout: rest.id, date: dayIn(-1, 3) },
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("keeps the money of two accounts of the provider apart", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { processor } = await waterAndMeals(db, books);
      const part = byHand(LEFT, 3000, { status: "in_transit" });
      const rest = byHand(AGAIN, 26_130, { status: "in_transit" });
      await processor.pays(part, []);
      await processor.pays(rest, []);

      const other = processorFor(db, await secondAccount(db, org));
      await other.counts(providerFeeOn(GIVEN, 300));

      const owed = byHand(BACK, -300, {
        automatic: true,
        status: "in_transit",
      });

      await other.pays(owed, []);
      await bookedMovements(db, org);
      await releasePayouts(db, org);
      expect(
        (await bookedSteps(db, org)).map(({ payout }) => payout),
      ).toStrictEqual([part.id, owed.id, rest.id]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 10_000, "School meals": 20_000, [own]: -1170 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    describe("at the end of the month", () => {
      it("finds nothing once a part and the rest are booked, nor while a part is still there", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { processor } = await waterAndMeals(db, books);
        await processor.pays(byHand(LEFT, 15_000), []);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await processor.pays(byHand(LAST, 14_130), []);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("says the same of a payout by hand and of the automatic one after an instant one", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { charges, processor } = await waterAndMeals(db, books);
        const fast = byHand(LEFT, 15_000, { method: "instant" });
        const debit = await processor.pays(fast, []);
        const rest = paidOn(AGAIN, AGAIN, 14_130);
        await processor.pays(rest, [charges.water, charges.meals, debit]);
        await bookedMovements(db, org);
        await linkedChecking(db, org);

        const { state, amount, items } = await atTheEndOf(db, org);
        expect({ state, amount }).toStrictEqual({
          state: "open",
          amount: null,
        });
        expect(
          listOf(items).map(({ id, what, state: one, difference }) => [
            id,
            what,
            one,
            difference,
          ]),
        ).toStrictEqual([
          [fast.id, "payout_left", "not_attributable", null],
          [rest.id, "payout_left", "not_attributable", null],
        ]);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("keeps the month open for a processor hold the books cannot explain yet", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { processor } = await waterAndMeals(db, books);
        const hold = heldBack(LEFT, -1000);
        await processor.counts(hold);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 1000,
          items: [{ id: hold.id, state: "movement_not_ready", amount: -1000 }],
        });
      });
    });
  },
);
