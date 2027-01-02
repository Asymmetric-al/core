import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { changed, secondsOn } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import { disputeTold } from "./dispute-books-harness";
import { closedForGood, picker } from "./hard-close-harness";
import { loanOrders, sameSecond, NO_LIST } from "./instant-payouts-harness";
import { rowsIn } from "./openings-harness";
import { checkHistory, processorModel } from "./payout-history-harness";
import {
  atTheEndOf,
  bookedMovements,
  booksOpenedWith,
  chargeOf,
  disputeMoved,
  givenBack,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  stepsIn,
} from "./payouts-harness";
import { sqlOf } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const ON_THE_WAY = { status: "in_transit" } as const;
const unlisted = { ...ON_THE_WAY, ...NO_LIST };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: histories of payouts against independent Fund balances",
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

    async function history(seed: number, revise: boolean) {
      const pick = picker(seed);
      await db.query(
        seed % 2 === 0
          ? "SET LOCAL TIME ZONE 'America/New_York'"
          : "SET LOCAL TIME ZONE 'Asia/Bangkok'",
      );
      const books = await payoutBooks(db);
      const { org, water, meals, teachers, operating } = books;
      const processor = processorFor(db, org);
      const model = processorModel(books);
      const together = !revise && seed % 2 === 0;
      const across = !together && seed % 2 === 1;
      const earlier = across ? -2 : -1;
      const given = dayIn(earlier, 3 + pick(3));
      const left = dayIn(earlier, 7 + pick(2));
      const middle = dayIn(-1, 12 + pick(2));
      const later = dayIn(-1, 17 + pick(3));
      const last = dayIn(-1, 20 + pick(2));
      const firstAmount = 9000 + pick(6000);
      const secondAmount = 4000 + pick(14_000);
      const firstFee = 170 + pick(200);
      const secondFee = 100 + pick(80);
      const debit = 4000 + pick(3800);
      const due = revise ? later : middle;
      const other = pick(2) === 0 ? meals : teachers;

      async function gift(
        day: string,
        ready: string,
        fund: string,
        amount: number,
        fee: number,
        offset = 0,
      ) {
        const posted = await giftOn(db, org, day, [{ amount, fund }]);

        const charge = {
          ...chargeOf(posted, day, amount, fee, offset),
          available_on: secondsOn(ready),
        };

        await processor.counts(charge);
        model.move(ready, fund, amount, fee);

        return { posted, charge };
      }

      async function check(finished = false) {
        await releaseAll(db, org);
        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
        await checkHistory(db, books, model, finished);
      }

      const first = await gift(given, due, water, firstAmount, firstFee);

      const newAfter = !revise && seed % 5 === 0;

      let second =
        revise || newAfter
          ? null
          : await gift(given, later, other, secondAmount, secondFee, 1);

      const order = loanOrders[picker(seed + 17)(loanOrders.length)] ?? "LFD";

      const {
        paid: early,
        loan,
        funding,
      } = sameSecond(left, debit, debit, secondsOn(due), order);

      const fast = { ...early, ...ON_THE_WAY };

      await processor.counts(loan, funding);
      await processor.pays(fast, []);
      model.borrow(left, due, debit);
      model.pay(fast.id, left, debit);

      if (across) {
        await bookedMovements(db, org, month(-2));
        await releasePayouts(db, org);
        await checkHistory(db, books, model);
        await closedForGood(db, org, month(-3), month(-2));
      } else if (!together) {
        await check();
      }

      if (revise) {
        await gift(
          dayIn(-1, 10),
          dayIn(-1, 10),
          other,
          secondAmount,
          secondFee,
        );
      }

      if (newAfter) {
        second = await gift(
          dayIn(-1, 10),
          later,
          other,
          secondAmount,
          secondFee,
        );
      }

      const listed = !revise && pick(2) === 0;
      const amount = model.available(middle);
      expect(amount).toBe(
        revise ? secondAmount - secondFee : firstAmount - firstFee - debit,
      );

      const paid = paidOn(
        middle,
        middle,
        amount,
        listed ? ON_THE_WAY : unlisted,
      );

      await processor.pays(paid, listed ? [first.charge, funding] : []);
      model.pay(paid.id, middle);

      if (revise) {
        const change = pick(2) === 0 ? -20 : 30;
        await processor.counts(changed(first.charge, firstFee + change));
        model.move(due, operating, -change);
      }

      if (!together) {
        await check();
      }

      const rest = model.available(last);
      const sweep = paidOn(last, last, rest, second ? ON_THE_WAY : unlisted);
      await processor.pays(sweep, second ? [second.charge] : []);
      model.pay(sweep.id, last);
      await check(true);
      expect(model.funds.size).toBe(0);

      const entered = dayIn(-1, 22);
      const third = other === meals ? teachers : meals;
      const amountIn = 12_000 + pick(10_000);
      const cost = 200 + pick(300);
      const fresh = await gift(entered, entered, third, amountIn, cost);
      const refund = 100 + pick(2000);
      const cents = 500 + pick(2900);
      const challenged = dayIn(-1, 23);
      const ended = dayIn(-1, 24);
      const won = pick(2) === 1;
      const after = pick(2) === 1;
      const refundDate = after ? dayIn(-1, 26) : entered;

      async function giveBack() {
        const back = await givenBack(db, org, first.posted, refund, refundDate);
        await processor.counts(back);
        model.move(refundDate, water, -refund);
      }

      if (!after) {
        await giveBack();
      }

      const id = await disputeTold(db, org, fresh.posted, {
        on: challenged,
        cents,
        status: "needs_response",
      });

      await processor.counts(
        disputeMoved(fresh.posted, id, challenged, cents, { fee: 1500 }),
      );
      model.move(challenged, third, -cents, 1500);
      await disputeTold(db, org, fresh.posted, {
        on: ended,
        id,
        cents,
        status: won ? "won" : "lost",
      });

      if (won) {
        await processor.counts(
          disputeMoved(fresh.posted, id, ended, cents, { back: true }),
        );
        model.move(ended, third, cents);
      }

      const manual = dayIn(-1, 25);
      const part = 100 + pick(model.available(manual) - 2500);

      const sent = paidOn(manual, manual, part, {
        ...unlisted,
        automatic: false,
      });

      await processor.pays(sent, []);
      const shares = model.pay(sent.id, manual, part);
      await check();

      if (after) {
        await giveBack();
      }

      if (pick(2) === 1) {
        await processor.takesBack(sent, dayIn(-1, 27));
        model.returned(shares);
        await check();
      }

      const finish = dayIn(-1, 28);
      const final = paidOn(finish, finish, model.available(finish), unlisted);
      await processor.pays(final, []);
      model.pay(final.id, finish);
      await check(true);
      expect(model.funds.size).toBe(0);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "clear",
      });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await closedForGood(
        db,
        org,
        ...(across ? [] : [month(-3), month(-2)]),
        month(-1),
      );

      return await faultsIn(db, org);
    }

    async function acrossOpening(seed: number, shift = 0) {
      const pick = picker(seed);
      const earlier = (day: number) => dayIn(-4, day);
      const inBooks = (day: number) => dayIn(-3, day);
      const due = inBooks(10 + pick(2));
      const last = inBooks(14 + pick(3));
      const amount = 10_000 + pick(8000);
      const debit = 2000 + pick(2000);
      const refund = 500 + pick(1800);
      const second = 7000 + pick(6000);
      const dispute = 300 + pick(2500);
      const fresh = 1500 + pick(9000);
      const held = amount - refund - debit;
      const later = second - dispute;
      await db.query(
        seed % 2 === 0
          ? "SET LOCAL TIME ZONE 'America/New_York'"
          : "SET LOCAL TIME ZONE 'Asia/Bangkok'",
      );

      const { paid, loan, funding } = sameSecond(
        earlier(20),
        debit,
        debit,
        secondsOn(due),
        loanOrders[pick(loanOrders.length)] ?? "LFD",
      );

      const books = await booksOpenedWith(db, {
        processor: { water: held + shift, meals: later - shift },
        async meanwhile({ org, water, meals }) {
          const processor = processorFor(db, org);

          const one = await giftOn(db, org, earlier(18), [
            { amount, fund: water },
          ]);

          const two = await giftOn(db, org, earlier(21), [
            { amount: second, fund: meals },
          ]);

          const back = await givenBack(db, org, one, refund, earlier(22));

          const id = await disputeTold(db, org, two, {
            on: earlier(23),
            cents: dispute,
            status: "needs_response",
          });

          await disputeTold(db, org, two, {
            on: earlier(25),
            id,
            cents: dispute,
            status: "lost",
          });
          await processor.counts(
            {
              ...chargeOf(one, earlier(18), amount, 0),
              available_on: secondsOn(due),
            },
            loan,
            funding,
            {
              ...chargeOf(two, earlier(21), second, 0),
              available_on: secondsOn(last),
            },
            { ...back, available_on: secondsOn(due) },
            {
              ...disputeMoved(two, id, earlier(23), dispute),
              available_on: secondsOn(last),
            },
          );
          await processor.pays(paid, []);
        },
      });

      const { org, water, meals, teachers } = books;
      const model = processorModel(books);
      model.move(due, water, amount);
      model.borrow(earlier(20), due, debit);
      model.pay(paid.id, earlier(20), debit);
      model.sent.clear();
      model.move(last, meals, second);
      model.move(due, water, -refund);
      model.move(last, meals, -dispute);
      const processor = processorFor(db, org);

      const gift = await giftOn(db, org, inBooks(5), [
        { amount: fresh, fund: teachers },
      ]);

      await processor.counts(chargeOf(gift, inBooks(5), fresh, 0));
      model.move(inBooks(5), teachers, fresh);

      for (const [date, cents] of [
        [inBooks(6), fresh],
        [inBooks(12), held],
        [inBooks(18), later],
      ] as const) {
        expect(model.available(date)).toBe(cents);
        const sent = paidOn(date, date, cents, unlisted);
        await processor.pays(sent, []);
        model.pay(sent.id, date);
        await releaseAll(db, org);

        if (shift) {
          return rowsIn((await payoutReview(db, org)).payouts).flatMap((row) =>
            rowsIn(row.waits),
          );
        }

        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
        await checkHistory(db, books, model, date === inBooks(18));
      }

      expect(model.funds.size).toBe(0);
      await closedForGood(db, org, month(-3));

      return await faultsIn(db, org, 2);
    }

    it(
      "does not use one Fund’s loan to explain another Fund’s short opening",
      () =>
        expect(inTx(db, () => acrossOpening(42, 1))).resolves.toContainEqual(
          expect.objectContaining({ reason: "opening_gift_unknown" }),
        ),
      60_000,
    );

    it.each([263, 42, 270, 4391, 2250])(
      "opens with a loan, refund and dispute still due, seed %i",
      (seed) =>
        expect(inTx(db, () => acrossOpening(seed))).resolves.toStrictEqual([]),
      60_000,
    );

    it.each([263, 42, 270])(
      "carries forward both gifts through a later exact list, seed %i",
      (seed) =>
        expect(inTx(db, () => history(seed, false))).resolves.toStrictEqual([]),
      60_000,
    );

    it.each([4391, 2250])(
      "keeps the fee at the debit on both sides, seed %i",
      (seed) =>
        expect(inTx(db, () => history(seed, true))).resolves.toStrictEqual([]),
      60_000,
    );

    it(
      "keeps an earlier list whole and refuses to undo a later list shared without a loan",
      () =>
        inTx(db, async () => {
          const books = await payoutBooks(db);
          const { org, water, meals, teachers } = books;
          const processor = processorFor(db, org);
          const first = dayIn(-1, 1);

          const newGift = await giftOn(db, org, first, [
            { amount: 2000, fund: teachers },
          ]);

          const sent = paidOn(dayIn(-1, 2), dayIn(-1, 2), 2000, ON_THE_WAY);
          await processor.pays(sent, [chargeOf(newGift, first, 2000, 0)]);
          await releaseAll(db, org);
          const given = dayIn(-1, 3);
          const left = dayIn(-1, 5);
          const last = dayIn(-1, 8);

          const a = await giftOn(db, org, given, [
            { amount: 10_000, fund: water },
          ]);

          const b = await giftOn(db, org, given, [
            { amount: 4000, fund: meals },
          ]);

          const listed = chargeOf(b, given, 4000, 0, 1);
          await processor.counts(chargeOf(a, given, 10_000, 0), listed);
          await processor.pays(
            paidOn(left, left, 10_000, { ...unlisted, automatic: false }),
            [],
          );
          const final = paidOn(last, last, 4000, ON_THE_WAY);
          await processor.pays(final, [listed]);
          await releaseAll(db, org);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT i.payout_id AS id, i.snapshot_revision IS NOT NULL AS listed,
                  private.accounting_payout_goes_by_balance(i.settlement_account_id,i.payout_id,s.state,s.snapshot_revision) AS shared
             FROM private.accounting_posting_intents AS i
             CROSS JOIN LATERAL private.settlement_exact_snapshot(i.settlement_account_id,i.payout_id) AS s
            WHERE i.tenant_id=$1 AND i.source_event='payout_left' AND i.payout_id IN ($2,$3)
            ORDER BY i.accounting_date`,
            [org.tenant, sent.id, final.id],
          );

          expect(rows).toStrictEqual([
            { id: sent.id, listed: true, shared: false },
            { id: final.id, listed: false, shared: true },
          ]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await role(db, null);
          await expect(
            attempt(
              db,
              undoing(filesFrom("20270357366921_al3702_instant_payouts.sql"))
                .map(sqlOf)
                .join("\n"),
            ),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }),
      60_000,
    );
  },
);
