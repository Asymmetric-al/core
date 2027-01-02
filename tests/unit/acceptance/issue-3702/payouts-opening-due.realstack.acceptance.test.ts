import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { chargeOn, secondsOn } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { rowsIn } from "./openings-harness";
import { faultsIn } from "./restore-check-harness";
import { month } from "./accounting-periods-harness";
import { closedForGood } from "./hard-close-harness";
import { NEXT, NO_LIST, sameSecond } from "./instant-payouts-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  booksOpenedWith,
  chargeOf,
  givenBack,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  stepsIn,
} from "./payouts-harness";

const ON_THE_WAY = { ...NO_LIST, status: "in_transit" } as const;

const day = (date: number) => dayIn(-3, date);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: balances due across the opening",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function opening(two: boolean, known: boolean) {
      const before = dayIn(-4, 26);
      const later = dayIn(-4, 27);

      const first = {
        ...chargeOn(before, 6000, 0),
        available_on: secondsOn(day(10)),
      };

      const last = {
        ...chargeOn(later, 4000, 0),
        available_on: secondsOn(day(14)),
      };

      const { org, teachers } = await booksOpenedWith(db, {
        processor: two ? { water: 6000, meals: 4000 } : { water: 10_000 },
        async meanwhile({ org: entity, water, meals }) {
          if (known) {
            const a = await giftOn(db, entity, before, [
              { amount: 6000, fund: water },
            ]);

            const b = await giftOn(db, entity, later, [
              { amount: 4000, fund: meals },
            ]);

            first.payment_intent = a.stage.pi;
            last.payment_intent = b.stage.pi;
          }
        },
      });

      const processor = processorFor(db, org);

      const { paid, loan, funding } = sameSecond(
        day(3),
        5000,
        5000,
        secondsOn(day(10)),
        "LDF",
      );

      await processor.counts(first, last, loan, funding);
      await processor.pays({ ...paid, status: "in_transit" }, []);
      await releaseAll(db, org);

      const after = two
        ? { "Clean water": 3000, "School meals": 2000 }
        : { "Clean water": 5000 };

      expect((await money(db, org))[0]).toStrictEqual(after);

      const gift = await giftOn(db, org, day(5), [
        { amount: 2000, fund: teachers },
      ]);

      const charge = chargeOf(gift, day(5), 2000, 0);
      await processor.counts(charge);

      return { org, processor, first, last, charge, funding, after };
    }

    it(
      "shares the loan equally over an opening gift and a new gift due on the same day",
      () =>
        inTx(db, async () => {
          const { org, meals } = await booksOpenedWith(db, {
            processor: { water: 5000 },
          });

          const processor = processorFor(db, org);
          const due = secondsOn(day(12));

          const later = await giftOn(db, org, day(3), [
            { amount: 5000, fund: meals },
          ]);

          const ready = await giftOn(db, org, day(3), [
            { amount: 1000, fund: meals },
          ]);

          const { paid, loan, funding } = sameSecond(
            day(4),
            3000,
            2000,
            due,
            "LFD",
          );

          await processor.counts(
            chargeOn(dayIn(-4, 27), 5000, 0, { available_on: due }),
            { ...chargeOf(later, day(3), 5000, 0), available_on: due },
            chargeOf(ready, day(3), 1000, 0, 1),
            loan,
            funding,
          );
          await processor.pays({ ...paid, status: "in_transit" }, []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({
            "Clean water": 3636,
            "School meals": 4364,
          });

          const gift = await giftOn(db, org, day(5), [
            { amount: 700, fund: meals },
          ]);

          await processor.counts(chargeOf(gift, day(5), 700, 0));
          await processor.pays(paidOn(day(7), day(7), 700, ON_THE_WAY), []);
          await releaseAll(db, org);
          expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
          expect((await money(db, org))[0]).toStrictEqual({
            "Clean water": 4000,
            "School meals": 4000,
          });
          await processor.pays(paidOn(day(20), day(20), 8000, ON_THE_WAY), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await closedForGood(db, org, month(-3));
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it.each([true, false])(
      "keeps the fee in the opening, previous loan %s",
      (before) =>
        inTx(db, async () => {
          const early = dayIn(-4, 26);

          const { org, meals } = await booksOpenedWith(db, {
            processor: { water: before ? 680 : 9680 },
          });

          const processor = processorFor(db, org);
          const due = secondsOn(day(12));

          const { paid, loan, funding } = sameSecond(
            before ? dayIn(-4, 27) : day(3),
            9000,
            9000,
            due,
            "DFL",
          );

          await processor.counts(
            chargeOn(early, 10_000, 320, { available_on: due }),
            loan,
            funding,
          );
          await processor.pays(
            before ? paid : { ...paid, status: "in_transit" },
            [],
          );
          await releaseAll(db, org);

          const gift = await giftOn(db, org, day(5), [
            { amount: 20_000, fund: meals },
          ]);

          await processor.counts(chargeOf(gift, day(5), 20_000, 0));
          await processor.pays(paidOn(day(7), day(7), 20_000, ON_THE_WAY), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({
            "Clean water": 680,
          });
          await processor.pays(paidOn(day(20), day(20), 680, ON_THE_WAY), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org, month(-3))).resolves.toMatchObject({
            state: "clear",
          });
          await closedForGood(db, org, month(-3));
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it.each([
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ])(
      "uses the opening once, two Funds %s and exact lists %s",
      (two, listed) =>
        inTx(db, async () => {
          const { org, processor, first, last, charge, funding, after } =
            await opening(two, two);

          const pay = async (
            on: number,
            amount: number,
            parts: ComponentFacts[],
          ) => {
            await processor.pays(
              paidOn(
                day(on),
                day(on),
                amount,
                listed
                  ? { status: "in_transit" }
                  : { status: "in_transit", ...NO_LIST },
              ),
              listed ? parts : [],
            );
            await releaseAll(db, org);
            expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);

            return (await money(db, org))[0];
          };

          await expect(pay(6, 2000, [charge])).resolves.toStrictEqual(
            two && !listed
              ? { "Clean water": 1000, "School meals": 4000 }
              : after,
          );
          await expect(pay(12, 1000, [first, funding])).resolves.toStrictEqual(
            two ? { "School meals": 4000 } : { "Clean water": 4000 },
          );
          await expect(pay(16, 4000, [last])).resolves.toStrictEqual({});
          await expect(atTheEndOf(db, org, month(-3))).resolves.toMatchObject({
            state: "clear",
          });
          await closedForGood(db, org, month(-3));
          await expect(faultsIn(db, org, 2)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it(
      "identifies the movement when the opening and Giving cannot say which Fund owns it",
      () =>
        inTx(db, async () => {
          const { org, processor, first, last } = await opening(true, false);
          await processor.pays(paidOn(day(6), day(6), 2000, NO_LIST), []);
          await releaseAll(db, org);
          const review = await payoutReview(db, org);
          const [wait] = rowsIn(review.payouts);
          expect(wait?.reason).toBe("movements_waiting");

          for (const { id } of [first, last]) {
            expect(wait?.waits).toContainEqual(
              expect.objectContaining({
                reason: "opening_gift_unknown",
                gift: id,
              }),
            );
          }
        }),
      60_000,
    );

    it(
      "carries a short day through a later repayment without moving a refund between Funds",
      () =>
        inTx(db, async () => {
          const { org, water, meals, teachers } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const gift = await giftOn(db, org, GIVEN, [
            { amount: 10_000, fund: water },
          ]);

          const first = sameSecond(LEFT, 9000, 9000, secondsOn(AGAIN), "FDL");
          await processor.counts(
            {
              ...chargeOf(gift, GIVEN, 10_000, 320),
              available_on: secondsOn(AGAIN),
            },
            first.loan,
            first.funding,
          );
          await processor.pays(first.paid, []);
          await linkedChecking(db, org);
          await releaseAll(db, org);
          const next = dayIn(-1, 24);

          const other = await giftOn(db, org, ARRIVED, [
            { amount: 10_000, fund: meals },
          ]);

          const second = sameSecond(BACK, 6000, 6000, secondsOn(next), "DLF");
          await processor.counts(
            {
              ...(await givenBack(db, org, gift, 3000, ARRIVED)),
              available_on: secondsOn(AGAIN),
            },
            {
              ...chargeOf(other, ARRIVED, 10_000, 0, 9),
              available_on: secondsOn(next),
            },
            second.loan,
            second.funding,
          );
          await processor.pays(second.paid, []);
          await releaseAll(db, org);

          const held = {
            "Clean water": -2000,
            "R1a fund": -320,
            "School meals": 4000,
          };

          expect((await money(db, org))[0]).toStrictEqual(held);

          const fresh = await giftOn(db, org, BACK, [
            { amount: 20_000, fund: teachers },
          ]);

          await processor.counts(chargeOf(fresh, BACK, 20_000, 0, 60));
          await processor.pays(paidOn(NEXT, NEXT, 20_000, NO_LIST), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual(held);
          const last = dayIn(-1, 26);
          await processor.pays(paidOn(last, last, 1680, NO_LIST), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
        }),
      60_000,
    );
  },
);
