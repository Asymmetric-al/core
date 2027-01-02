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
import {
  dayIn,
  giftOn,
  refundFailed,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { findingOf } from "./hard-close-harness";
import { balancesOf, releaseCosts } from "../issue-1099/fees-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  disputeTold,
  disputesIn,
  owedByTheProvider,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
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
  firstPayout,
  linkedChecking,
  money,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  releaseAll,
  standing,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const SECOND_ARRIVED = dayIn(-1, 24);

const ENDED = dayIn(-1, 25);

const LAST_LEFT = dayIn(-1, 26);

const LAST_ARRIVED = dayIn(-1, 27);

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: money that a dispute took or gave back goes with the payout that has it",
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

    async function disputed(
      org: Books,
      gift: Gift,
      steps: [status: DisputeStatus, on: string, cents: number][],
    ) {
      let id: string | undefined;

      for (const [status, on, cents] of steps) {
        id = await disputeTold(db, org, gift, { status, cents, on, id });
      }

      return id ?? "";
    }

    const linesOf = async (org: Books, payout: string) =>
      (await bookedSteps(db, org)).find(
        (step) => step.payout === payout && step.event === "payout_left",
      )?.lines;

    async function secondPayout(books: PayoutBooks, says: number) {
      const { org, water, meals, teachers } = books;
      const { gifts, processor } = await firstPayout(db, books);

      const third = await giftOn(db, org, BACK, [
        { amount: 4000, fund: meals },
      ]);

      const fifth = await giftOn(db, org, BACK, [
        { amount: 5501, fund: teachers },
        { amount: 2499, fund: water },
      ]);

      const refund = await refunded(db, org, gifts[0], 1000, BACK);

      const dispute = await disputed(org, gifts[2], [
        ["needs_response", BACK, 2500],
        ["lost", ENDED, 2500],
      ]);

      const paid = paidOn(AGAIN, SECOND_ARRIVED, says);
      await processor.pays(paid, [
        chargeOf(third, BACK, 4000, 146),
        chargeOf(fifth, BACK, 8000, 262, 1),
        refundOf(gifts[0], refund, BACK, 1000),
        disputeMoved(gifts[2], dispute, BACK, 2500, { fee: 1500 }),
      ]);

      return { paid };
    }

    it("books the second payout of the paper figures: two gifts, a refund and a lost dispute", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid } = await secondPayout(books, 6592);
      await linkedChecking(db, org);
      await releaseAll(db, org);

      await expect(linesOf(org, paid.id)).resolves.toStrictEqual([
        ["payout_in_transit", "Clean water", -601],
        ["payout_in_transit", own, -1908],
        ["payout_in_transit", "School meals", 3600],
        ["payout_in_transit", "Teacher training", 5501],
        ["processor_clearing", "Clean water", 601],
        ["processor_clearing", own, 1908],
        ["processor_clearing", "School meals", -3600],
        ["processor_clearing", "Teacher training", -5501],
      ]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        {
          "Clean water": 7899,
          "School meals": 7600,
          "Teacher training": 10_501,
          [own]: -2706,
        },
      ]);
      await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books nothing of the second payout when the provider says one cent more than it lists", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid } = await secondPayout(books, 6593);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([
        [paid.id, "payout_left", "waits", "payout_differs", 6593, null],
        [paid.id, "payout_arrived", "waits", "payout_not_left", 6593, null],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
        found: 1,
        amount: 1,
        items: [
          { kind: "payout", id: paid.id, state: "differs", difference: 1 },
        ],
      });
    });

    it.each<[string, [DisputeStatus, string, number][]]>([
      ["won", [["won", ENDED, 10_000]]],
      ["called off", [["prevented", ENDED, 10_000]]],
      [
        "lost and then won",
        [
          ["lost", AGAIN, 10_000],
          ["won", ENDED, 10_000],
        ],
      ],
    ])(
      "takes the money out with one payout and back with a later one when the dispute was %s",
      async (_, ends) => {
        const books = await payoutBooks(db);
        const { org, water, own } = books;
        const { gift, processor } = await onePayout(db, books);

        const other = await giftOn(db, org, BACK, [
          { amount: 20_000, fund: water },
        ]);

        const dispute = await disputed(org, gift, [
          ["needs_response", BACK, 10_000],
          ...ends,
        ]);

        const without = paidOn(AGAIN, SECOND_ARRIVED, 8500);
        await processor.pays(without, [
          chargeOf(other, BACK, 20_000, 0),
          disputeMoved(gift, dispute, BACK, 10_000, { fee: 1500 }),
        ]);
        const again = paidOn(LAST_LEFT, LAST_ARRIVED, 10_000);
        await processor.pays(again, [
          disputeMoved(gift, dispute, ENDED, 10_000, { back: true }),
        ]);
        await linkedChecking(db, org);
        await releaseAll(db, org);

        await expect(linesOf(org, without.id)).resolves.toStrictEqual([
          ["payout_in_transit", "Clean water", 14_000],
          ["payout_in_transit", own, -5500],
          ["processor_clearing", "Clean water", -14_000],
          ["processor_clearing", own, 5500],
        ]);
        await expect(linesOf(org, again.id)).resolves.toStrictEqual([
          ["payout_in_transit", "Clean water", 6000],
          ["payout_in_transit", own, 4000],
          ["processor_clearing", "Clean water", -6000],
          ["processor_clearing", own, -4000],
        ]);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 26_000, [own]: 2200 },
        ]);
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    describe.each<[string, [DisputeStatus, string, number][]]>([
      ["lost after all", [["lost", dayIn(-1, 19), 10_000]]],
      [
        "opened again and lost",
        [
          ["needs_response", dayIn(-1, 19), 10_000],
          ["lost", AGAIN, 10_000],
        ],
      ],
    ])("a dispute that was called off and then %s", (_, ends) => {
      const taken = dayIn(-1, 15);
      const back = dayIn(-1, 17);
      const takenAgain = dayIn(-1, 19);

      async function calledOff(books: PayoutBooks) {
        const { org, water } = books;
        const { gift, processor } = await onePayout(db, books);

        const first = await giftOn(db, org, taken, [
          { amount: 20_000, fund: water },
        ]);

        const second = await giftOn(db, org, takenAgain, [
          { amount: 12_000, fund: water },
        ]);

        const dispute = await disputed(org, gift, [
          ["needs_response", taken, 10_000],
          ["prevented", back, 10_000],
          ...ends,
        ]);

        return {
          processor,
          movements: [
            [
              chargeOf(first, taken, 20_000, 0),
              disputeMoved(gift, dispute, taken, 10_000),
            ],
            [disputeMoved(gift, dispute, back, 10_000, { back: true })],
            [
              chargeOf(second, takenAgain, 12_000, 0),
              disputeMoved(gift, dispute, takenAgain, 10_000),
            ],
          ],
        };
      }

      it("goes out, back and out again with three payouts", async () => {
        const books = await payoutBooks(db);
        const { org, own } = books;
        const { processor, movements } = await calledOff(books);

        const payouts = [
          paidOn(dayIn(-1, 16), dayIn(-1, 17), 10_000),
          paidOn(dayIn(-1, 18), dayIn(-1, 19), 10_000),
          paidOn(dayIn(-1, 20), dayIn(-1, 21), 2000),
        ];

        for (const [index, paid] of payouts.entries()) {
          await processor.pays(paid, movements[index] ?? []);
        }

        await linkedChecking(db, org);
        await releaseAll(db, org);
        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);

        const left = await Promise.all(
          payouts.map(async (paid) => await linesOf(org, paid.id)),
        );

        expect(left).toStrictEqual([
          [
            ["payout_in_transit", "Clean water", 14_000],
            ["payout_in_transit", own, -4000],
            ["processor_clearing", "Clean water", -14_000],
            ["processor_clearing", own, 4000],
          ],
          [
            ["payout_in_transit", "Clean water", 6000],
            ["payout_in_transit", own, 4000],
            ["processor_clearing", "Clean water", -6000],
            ["processor_clearing", own, -4000],
          ],
          [
            ["payout_in_transit", "Clean water", 6000],
            ["payout_in_transit", own, -4000],
            ["processor_clearing", "Clean water", -6000],
            ["processor_clearing", own, 4000],
          ],
        ]);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 32_000, [own]: -300 },
        ]);
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("is counted each time while its money is still at the processor", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { processor, movements } = await calledOff(books);
        await processor.counts(...movements.flat());
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });
    });

    it.each<[string, boolean, unknown[][]]>([
      ["twice", false, [["repeated", 2, -10_000]]],
      ["twice before it came back", true, [["repeated", 2, -10_000]]],
    ])(
      "lets no payout go when the processor took the money of one dispute %s",
      async (_, returned, waits) => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { gift, processor } = await onePayout(db, books);

        const ends: [DisputeStatus, string, number][] = returned
          ? [["won", ENDED, 5000]]
          : [];

        const dispute = await disputed(org, gift, [
          ["needs_response", BACK, 5000],
          ...ends,
        ]);

        const other = await giftOn(db, org, BACK, [{ amount: 20_000 }]);

        const taken = [
          disputeMoved(gift, dispute, BACK, 5000),
          disputeMoved(gift, dispute, AGAIN, 5000),
        ];

        if (returned) {
          await processor.counts(
            disputeMoved(gift, dispute, ENDED, 5000, { back: true }),
          );
        }

        const paid = paidOn(AGAIN, SECOND_ARRIVED, 10_000);
        await processor.pays(paid, [
          chargeOf(other, BACK, 20_000, 0),
          ...taken,
        ]);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual(waits);
        await processor.counts(...taken);
        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
        });
      },
    );

    it("waits when the processor gave the money back and Giving knows no end of the dispute", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const gift = await giftOn(db, org, GIVEN, [{ amount: 9000 }]);

      const dispute = await disputed(org, gift, [
        ["needs_response", BACK, 5000],
      ]);

      await processorFor(db, org).pays(paidOn(AGAIN, SECOND_ARRIVED, 9000), [
        chargeOf(gift, GIVEN, 9000, 0),
        disputeMoved(gift, dispute, BACK, 5000),
        disputeMoved(gift, dispute, AGAIN, 5000, { back: true }),
      ]);
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["not_in_giving", 1, 5000],
      ]);
    });

    it("waits for a step of the dispute that nobody has released, and says so", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const other = await giftOn(db, org, GIVEN, [{ amount: 9000 }]);

      const dispute = await disputed(org, gift, [
        ["needs_response", LEFT, 5000],
      ]);

      const paid = paidOn(BACK, BACK, 4000);
      await processorFor(db, org).pays(paid, [
        chargeOf(gift, GIVEN, 5000, 0),
        chargeOf(other, GIVEN, 9000, 0, 1),
        disputeMoved(gift, dispute, LEFT, 5000, { fee: 5000 }),
      ]);
      await bookedMovements(db, org);
      await expect(balancesOf(db, org)).resolves.toMatchObject({
        dispute_fee: 5000,
        processor_clearing: 9000,
      });
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["dispute_not_released", 1, -5000],
      ]);
      await releaseRefunds(db, org);
      expect(stepsIn(await payoutReview(db, org))[0]).toStrictEqual([
        paid.id,
        "payout_left",
        "in",
        null,
        4000,
        BACK,
      ]);
    });

    async function aboveTheGift(books: PayoutBooks, withdrawn = 10_000) {
      const { org, water } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const other = await giftOn(db, org, GIVEN, [
        { amount: 30_000, fund: water },
      ]);

      const refund = await refunded(db, org, gift, 4000, LEFT);
      await released(db, org, {}, month(-1));
      await releaseRefunds(db, org);

      const dispute = await disputed(org, gift, [
        ["needs_response", ARRIVED, 10_000],
      ]);

      const processor = processorFor(db, org);

      const listed = [
        chargeOf(gift, GIVEN, 10_000, 0),
        chargeOf(other, GIVEN, 30_000, 0, 1),
        refundOf(gift, refund, LEFT, 4000),
        disputeMoved(gift, dispute, ARRIVED, withdrawn),
      ];

      await processor.counts(...listed);
      await releaseAll(db, org);

      return { gift, refund, dispute, processor, listed };
    }

    it("counts a later loss with the original withdrawal, and a win with the return", async () => {
      const books = await payoutBooks(db);
      const { org } = books;

      const { gift, refund, dispute, processor, listed } =
        await aboveTheGift(books);

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: BACK,
        id: dispute,
      });
      await releaseAll(db, org);
      await refundFailed(db, org, gift, 4000, AGAIN, refund);
      const pending = () => findingOf(db, org, month(-1), "ended_disputes");
      const changes = () => findingOf(db, org, month(-1), "gift_changes");
      await expect(pending()).resolves.toMatchObject({
        state: "open",
        found: 1,
        amount: 4000,
        items: [{ what: "step_not_booked", amount: 4000, date: AGAIN }],
      });
      await expect(changes()).resolves.toMatchObject({
        state: "open",
        found: 1,
        items: [{ what: "dispute" }],
      });
      const returned = refundOf(gift, refund, AGAIN, 4000, true);
      const paid = paidOn(SECOND_ARRIVED, SECOND_ARRIVED, 30_000);
      await processor.pays(paid, [...listed, returned]);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(pending()).resolves.toMatchObject({
        state: "clear",
        found: 0,
      });
      await expect(changes()).resolves.toMatchObject({
        state: "clear",
        found: 0,
      });
      await expect(linesOf(org, paid.id)).resolves.toStrictEqual([
        ["payout_in_transit", "Clean water", 30_000],
        ["processor_clearing", "Clean water", -30_000],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      const next = paidOn(LAST_LEFT, LAST_ARRIVED, 10_000);
      await processor.pays(next, [
        disputeMoved(gift, dispute, ENDED, 10_000, { back: true }),
      ]);
      await releaseAll(db, org);
      await expect(linesOf(org, next.id)).resolves.toStrictEqual([
        ["payout_in_transit", "Clean water", 10_000],
        ["processor_clearing", "Clean water", -10_000],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("waits while a dispute is above what was left of its gift, until the books take all of it", async () => {
      const books = await payoutBooks(db);
      const { org } = books;

      const { gift, refund, dispute, processor, listed } =
        await aboveTheGift(books);

      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 4000,
        items: [
          {
            kind: "entry",
            what: "dispute_opened",
            amount: -6000,
            difference: 4000,
            state: "amount_differs",
          },
        ],
      });

      const paid = paidOn(AGAIN, AGAIN, 26_000);
      await processor.pays(paid, listed);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["dispute_above_gift", 1, -10_000],
      ]);

      await refundFailed(db, org, gift, 4000, AGAIN, refund);
      const failed = refundOf(gift, refund, AGAIN, 4000, true);
      await processor.counts(failed);
      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(linesOf(org, paid.id)).resolves.toStrictEqual([
        ["payout_in_transit", "Clean water", 26_000],
        ["processor_clearing", "Clean water", -26_000],
      ]);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "Clean water": 4000 });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names what a dispute took above a gift that nothing was left of, when the month ends", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const refund = await refunded(db, org, gift, 5000, LEFT);
      await released(db, org, {}, month(-1));
      await releaseRefunds(db, org);

      const dispute = await disputed(org, gift, [
        ["needs_response", ARRIVED, 5000],
      ]);

      const taken = disputeMoved(gift, dispute, ARRIVED, 5000);
      const processor = processorFor(db, org);
      await processor.counts(
        chargeOf(gift, GIVEN, 5000, 0),
        refundOf(gift, refund, LEFT, 5000),
        taken,
      );
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          {
            kind: "provider_movement",
            id: taken.id,
            what: "dispute",
            state: "dispute_above_gift",
          },
        ],
      });

      const other = await giftOn(db, org, GIVEN, [{ amount: 9000 }]);
      await processor.pays(paidOn(BACK, BACK, 4000), [
        taken,
        chargeOf(other, GIVEN, 9000, 0),
      ]);
      await released(db, org, {}, month(-1));
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["dispute_above_gift", 1, -5000],
      ]);
    });

    it("finds a booked dispute that the processor never counted, and one it has given back", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);

      const dispute = await disputed(org, gift, [
        ["needs_response", LEFT, 5000],
      ]);

      const processor = processorFor(db, org);
      await processor.counts(chargeOf(gift, GIVEN, 5000, 0));
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [{ what: "dispute_opened", state: "not_at_the_processor" }],
      });
      await processor.counts(disputeMoved(gift, dispute, LEFT, 5000));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      const back = disputeMoved(gift, dispute, BACK, 5000, { back: true });
      await processor.counts(back);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          { kind: "provider_movement", id: back.id, state: "not_in_giving" },
        ],
      });
      await disputeTold(db, org, gift, {
        status: "won",
        cents: 5000,
        on: BACK,
        id: dispute,
      });
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("keeps the month open when a loss exceeds the withdrawal already paid out", async () => {
      const books = await payoutBooks(db);
      const { org } = books;

      const { gift, refund, dispute, processor, listed } = await aboveTheGift(
        books,
        6000,
      );

      await processor.pays(paidOn(AGAIN, AGAIN, 30_000), listed);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await refundFailed(db, org, gift, 4000, AGAIN, refund);
      await processor.counts(refundOf(gift, refund, AGAIN, 4000, true));
      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      await releaseAll(db, org);
      await expect(disputesIn(db, org)).resolves.toStrictEqual([
        ["dispute_lost", "waits", "booked_by_core", 10_000, 10_000, 0],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(
        findingOf(db, org, month(-1), "ended_disputes"),
      ).resolves.toMatchObject({
        state: "open",
        found: 1,
        items: [{ what: "step_not_booked", amount: 10_000, date: ENDED }],
      });
      await expect(
        findingOf(db, org, month(-1), "gift_changes"),
      ).resolves.toMatchObject({
        state: "open",
        found: 1,
        items: [{ what: "dispute" }],
      });
    });

    it("tells of a dispute only its amount and its reason", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { gift, dispute, processor, listed } = await aboveTheGift(books);
      await processor.pays(paidOn(AGAIN, AGAIN, 26_000), listed);
      const review = await payoutReview(db, org);
      expect(listOf(review.payouts)).toHaveLength(2);
      const told = JSON.stringify([review, await atTheEndOf(db, org)]);
      expect(told).not.toContain(gift.gift);
      expect(told).not.toContain(dispute);
    });

    it("takes the fee for a dispute with the payout that has it", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await giftOn(db, org, GIVEN, [{ amount: 9000 }]);

      const dispute = await disputed(org, gift, [
        ["needs_response", LEFT, 5000],
      ]);

      const paid = paidOn(ARRIVED, ARRIVED, 2500);
      await processorFor(db, org).pays(paid, [
        chargeOf(gift, GIVEN, 9000, 0),
        disputeMoved(gift, dispute, LEFT, 5000, { fee: 1500 }),
      ]);
      await released(db, org, {}, month(-1));
      await releaseRefunds(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["cost_not_released", 1, -6500],
      ]);
      await releaseCosts(db, org);
      await releaseAll(db, org);
      await expect(
        standing(db, org, "payout_in_transit"),
      ).resolves.toStrictEqual({ [own]: 2500 });
    });
  },
);
