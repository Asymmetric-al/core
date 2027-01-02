import { Client } from "pg";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { debitOf } from "../issue-1081/payout-story";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { secondsOn } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  NEXT,
  NO_LIST,
  advance,
  afterInstant,
  instant,
  loanOrders,
  nextGift,
  sameSecond,
} from "./instant-payouts-harness";
import {
  GIVEN,
  LEFT,
  BACK,
  ARRIVED,
  AGAIN,
  atTheEndOf,
  bookedSteps,
  chargeOf,
  failureOf,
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
import { faultsIn } from "./restore-check-harness";

const LAST = dayIn(-1, 26);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the available balance by Fund",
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

    it.each(loanOrders)(
      "books the recorded 7000 advance and funding with the 9000 debit in order %s",
      (order) =>
        inTx(db, async () => {
          const { org, water, meals } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const pending = await giftOn(db, org, GIVEN, [
            { amount: 10_000, fund: water },
          ]);

          const ready = await giftOn(db, org, GIVEN, [
            { amount: 2000, fund: meals },
          ]);

          const due = secondsOn(AGAIN);

          const { paid, loan, funding } = sameSecond(
            LEFT,
            9000,
            7000,
            due,
            order,
          );

          const fast = { ...paid, status: "pending" };
          await processor.counts(
            {
              ...chargeOf(pending, GIVEN, 10_000, 0),
              available_on: due,
              status: "pending",
            },
            chargeOf(ready, GIVEN, 2000, 0, 1),
            loan,
            { ...funding, status: "pending" },
          );
          await processor.pays(fast, [], {
            ...debitOf(fast),
            available_on: fast.created,
            status: "available",
          });
          await linkedChecking(db, org);
          await releaseAll(db, org);
          expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);

          const other = await giftOn(db, org, BACK, [
            { amount: 20_000, fund: meals },
          ]);

          await processor.counts(chargeOf(other, BACK, 20_000, 0));
          await processor.pays(paidOn(NEXT, NEXT, 20_000, NO_LIST), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({
            "Clean water": 3000,
          });
          await processor.pays(paidOn(LAST, LAST, 3000, NO_LIST), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
        }),
      60_000,
    );

    it(
      "leaves exactly the signed balances of the gifts due later",
      () =>
        inTx(db, async () => {
          const { org, water, teachers } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const a = await giftOn(db, org, GIVEN, [
            { amount: 10_000, fund: water },
          ]);

          const b = await giftOn(db, org, GIVEN, [
            { amount: 5000, fund: teachers },
          ]);

          const first = {
            ...chargeOf(a, GIVEN, 10_000, 0),
            available_on: secondsOn(ARRIVED),
          };

          const second = {
            ...chargeOf(b, GIVEN, 5000, 0, 1),
            available_on: secondsOn(AGAIN),
          };

          const { paid, loan, funding } = sameSecond(
            LEFT,
            6000,
            6000,
            secondsOn(ARRIVED),
            "LFD",
          );

          await processor.counts(first, second, loan, funding);
          const debit = await processor.pays(paid, []);
          await linkedChecking(db, org);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({
            "Clean water": 6000,
            "Teacher training": 3000,
          });
          const auto = paidOn(BACK, BACK, 4000);
          await processor.pays(auto, [first, loan, funding, debit]);
          await releaseAll(db, org);
          expect(
            (await bookedSteps(db, org)).find(
              (step) => step.payout === auto.id && step.event === "payout_left",
            )?.lines,
          ).toStrictEqual([
            ["payout_in_transit", "Clean water", 6000],
            ["payout_in_transit", "Teacher training", -2000],
            ["processor_clearing", "Clean water", -6000],
            ["processor_clearing", "Teacher training", 2000],
          ]);
          expect((await money(db, org))[0]).toStrictEqual({
            "Teacher training": 5000,
          });
          await processor.pays(paidOn(LAST, LAST, 5000), [second]);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it.each([true, false])(
      "takes a whole balance one hour early, earlier instant payout %s",
      (earlier) =>
        inTx(db, async () => {
          const { org, water, meals } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const first = await giftOn(db, org, GIVEN, [
            { amount: 5000, fund: water },
          ]);

          await processor.counts(chargeOf(first, GIVEN, 5000, 0));
          await processor.pays(
            earlier ? instant(LEFT, 5000) : paidOn(LEFT, LEFT, 5000, NO_LIST),
            [],
          );
          await linkedChecking(db, org);
          await releaseAll(db, org);

          const next = await giftOn(db, org, BACK, [
            { amount: 7000, fund: meals },
          ]);

          await processor.counts({
            ...chargeOf(next, BACK, 7000, 0),
            available_on: secondsOn(NEXT, 3600),
          });
          const paid = paidOn(NEXT, NEXT, 7000, NO_LIST);
          await processor.pays(paid, []);
          await releaseAll(db, org);

          await db.query("SELECT set_config('app.current_tenant_id',$1,true)", [
            org.tenant,
          ]);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT w.unavailable FROM private.accounting_posting_intents AS i
         JOIN private.settlement_components AS d
           ON i.settlement_account_id=d.settlement_account_id AND d.component_id=$3
         CROSS JOIN LATERAL private.accounting_payout_window(
           i.tenant_id,i.legal_entity_id,$4::date,d,TRUE,NULL,FALSE,'{}','{}','{}','[]') AS w
        WHERE i.tenant_id=$1 AND i.source_event='payout_left' AND i.payout_id=$2`,
            [org.tenant, paid.id, paid.balance_transaction, dayIn(-3, 1)],
          );

          expect(rows).toStrictEqual([
            { unavailable: earlier ? "7000" : null },
          ]);

          expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
        }),
      60_000,
    );

    it(
      "sweeps all 20680 even before the 680 becomes available",
      () =>
        inTx(db, async () => {
          const books = await afterInstant(db);
          const { org, processor } = books;
          await nextGift(db, books);
          await processor.pays(paidOn(NEXT, NEXT, 20_680, NO_LIST), []);
          await releaseAll(db, org);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it(
      "matches the swapped, unnamed reversals one second after a failure",
      () =>
        inTx(db, async () => {
          const { org, water } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const first = await giftOn(db, org, GIVEN, [
            { amount: 5000, fund: water },
          ]);

          const due = secondsOn(AGAIN);

          const { paid, loan, funding } = sameSecond(
            LEFT,
            300,
            300,
            due,
            "FDL",
          );

          const later = secondsOn(LEFT, 1);
          await processor.counts(
            { ...chargeOf(first, GIVEN, 5000, 0), available_on: due },
            loan,
            { ...funding, status: "pending" },
          );
          await processor.pays({ ...paid, status: "pending" }, []);

          const back = {
            ...failureOf(paid, LEFT, 300),
            created: later,
            available_on: later,
          };

          await processor.counts(
            back,
            {
              ...advance(LEFT, -300, "advance_funding", later),
              created: later,
            },
            {
              ...advance(LEFT, 300, "advance", due),
              created: later,
              status: "pending",
            },
          );
          await processor.says(paid, {
            status: "failed",
            failure_code: "account_closed",
            failure_balance_transaction: back.id,
          });
          await linkedChecking(db, org);
          await processor.pays(paidOn(LAST, LAST, 5000, NO_LIST), []);
          await releaseAll(db, org);
          expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
      60_000,
    );

    it(
      "keeps the Teachers gift and its fee untouched until its own list, history 304",
      () =>
        inTx(db, async () => {
          const { org, water, meals, teachers, own } = await payoutBooks(db);
          const processor = processorFor(db, org);
          const members: ComponentFacts[] = [];
          const on = (d: number) => dayIn(-1, d);

          async function gift(
            day: number,
            due: number,
            fund: string,
            amount: number,
            fee: number,
          ) {
            const posted = await giftOn(db, org, on(day), [{ fund, amount }]);

            const charge = {
              ...chargeOf(posted, on(day), amount, fee),
              available_on: secondsOn(on(due)),
            };

            members.push(charge);
            await processor.counts(charge);

            return posted;
          }

          async function refund(
            day: number,
            given: Awaited<ReturnType<typeof gift>>,
            amount: number,
          ) {
            await releaseAll(db, org);
            const at = secondsOn(on(day), 5000);

            const back = {
              ...(await givenBack(db, org, given, amount, on(day))),
              created: at,
              available_on: at,
            };

            members.push(back);
            await processor.counts(back);
          }

          async function take(
            day: number,
            cents: number,
            borrowed: number,
            due: number,
          ) {
            const { paid, loan, funding } = sameSecond(
              on(day),
              cents,
              borrowed,
              secondsOn(on(due)),
              "LFD",
              7200,
            );

            await processor.counts(loan, funding);
            members.push(loan, funding, await processor.pays(paid, []));

            if (day === 3) {
              await linkedChecking(db, org);
            }

            await releaseAll(db, org);
          }

          async function automatic(day: number, amount: number) {
            const created = secondsOn(on(day), 3600);
            const ready = members.filter((x) => x.available_on <= created);

            for (const item of ready) {
              members.splice(members.indexOf(item), 1);
            }

            await processor.pays(
              paidOn(on(day), on(day), amount, { created }),
              ready,
            );
            await releaseAll(db, org);
            expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
          }

          const first = await gift(3, 7, teachers, 14_513, 256);
          await take(3, 14_257, 14_257, 7);
          const second = await gift(4, 7, water, 7468, 193);
          await refund(4, first, 7256);
          const third = await gift(7, 7, meals, 11_648, 279);
          await refund(7, second, 3734);
          await automatic(8, 7654);
          await refund(8, third, 5824);
          const fourth = await gift(10, 13, water, 7212, 223);
          await gift(13, 15, water, 17_143, 16);

          const manual = paidOn(on(13), on(13), 917, {
            ...NO_LIST,
            automatic: false,
            created: secondsOn(on(13), 9000),
          });

          members.push(await processor.pays(manual, []));
          await releaseAll(db, org);
          await gift(14, 17, teachers, 9255, 296);
          await take(14, 3756, 3508, 15);
          await automatic(15, 13_619);
          expect((await money(db, org))[0]).toStrictEqual({
            "Teacher training": 9255,
            [own]: -296,
          });
          await gift(20, 22, water, 14_678, 143);
          await refund(20, fourth, 3606);
          await automatic(24, 19_888);
          expect((await money(db, org))[0]).toStrictEqual({});
          await expect(atTheEndOf(db, org)).resolves.toMatchObject({
            state: "clear",
          });
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
      60_000,
    );
  },
);
