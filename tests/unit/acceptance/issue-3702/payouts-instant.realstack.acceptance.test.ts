import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { secondsOn } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import { YEAR_END_MIGRATION } from "./hard-close-harness";
import {
  NEXT,
  NO_LIST,
  advance,
  afterInstant,
  instant,
  nextGift,
} from "./instant-payouts-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  bookedMovements,
  chargeOf,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  stepsIn,
} from "./payouts-harness";
import { sqlOf } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const LATER = dayIn(-1, 24);
const LAST = dayIn(-1, 26);
const UNDO = "rollback_20270357366896_al3702_instant_payouts.sql";

async function recorded(db: Client, org: Books, payout: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT intent_content::jsonb #> '{payout,balance}' AS balance
     FROM private.accounting_posting_intents
    WHERE tenant_id=$1 AND payout_id=$2 AND source_event='payout_left'`,
    [org.tenant, payout],
  );

  const { balance } = readRow(rows[0]);

  if (balance === null) {
    return null;
  }

  const { rule, unavailable } = readRow(balance);

  return { rule, unavailable };
}

async function clear(db: Client, org: Books) {
  expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
  expect((await money(db, org))[0]).toStrictEqual({});
  await expect(atTheEndOf(db, org)).resolves.toMatchObject({
    state: "clear",
    found: 0,
    amount: null,
  });
  await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: instant payouts and advances",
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

    describe.each(["gifts only", "instant too", "no list"] as const)(
      "%s",
      (list) => {
        const listed = list !== "no list";

        const scenarios = [
          [0, 9000, true],
          [0, 9000, false],
          [0, 9680, true],
          [0, 9680, false],
          ...(list === "gifts only"
            ? []
            : ([
                [5000, 9000, true],
                [5000, 9000, false],
                [12_000, 9000, false],
              ] as const)),
        ] as const;

        it.each(scenarios)(
          "with %i available, takes %i (advance names payout: %s)",
          (available, take, named) =>
            inTx(db, async () => {
              const books = await afterInstant(db, { available, take, named });

              const {
                org,
                processor,
                teachers,
                extras,
                pending,
                funding,
                borrowed,
              } = books;

              expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
              const charge = await nextGift(db, books);

              const members =
                list === "instant too" ? [charge, ...extras] : [charge];

              const amount = 20_000 + Math.max(0, available - take);
              const paid = paidOn(NEXT, NEXT, amount, listed ? {} : NO_LIST);
              await processor.pays(paid, listed ? members : []);
              await releaseAll(db, org);
              expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);

              const rest = 9680 - borrowed;
              const balance = await recorded(db, org, paid.id);
              const unavailable = borrowed > 0 && rest > 0 ? rest : undefined;
              const rule = unavailable === undefined ? "swept" : "shared";
              expect(balance).toStrictEqual(
                list === "gifts only" ? null : { rule, unavailable },
              );

              const gift = await giftOn(db, org, LATER, [
                { amount: 5000, fund: teachers },
              ]);

              const last = chargeOf(gift, LATER, 5000, 0);
              await processor.counts(last);
              await processor.pays(
                paidOn(LAST, LAST, 5000 + rest, listed ? {} : NO_LIST),
                listed ? [pending, last, ...funding] : [],
              );
              await releaseAll(db, org);
              await clear(db, org);
            }),
        );
      },
    );

    it.each([19_999, 20_001])(
      "waits for %i when exactly 20000 is available",
      (amount) =>
        inTx(db, async () => {
          const books = await afterInstant(db);
          await nextGift(db, books);
          const paid = paidOn(NEXT, NEXT, amount, NO_LIST);
          await books.processor.pays(paid, []);
          await releaseAll(db, books.org);
          expect(stepsIn(await payoutReview(db, books.org))).toContainEqual([
            paid.id,
            "payout_left",
            "waits",
            "balance_differs",
            amount,
            null,
          ]);
          await expect(atTheEndOf(db, books.org)).resolves.toMatchObject({
            state: "open",
          });
        }),
    );

    it("never uses a new gift due later to make an automatic payout fit", () =>
      inTx(db, async () => {
        const books = await afterInstant(db);
        const { org, processor, teachers } = books;

        await nextGift(db, books);

        const gift = await giftOn(db, org, BACK, [
          { amount: 700, fund: teachers },
        ]);

        const paid = paidOn(NEXT, NEXT, 20_700, NO_LIST);

        await processor.counts({
          ...chargeOf(gift, BACK, 700, 0, 1),
          available_on: secondsOn(LATER),
        });
        await processor.pays(paid, []);
        await releaseAll(db, org);
        expect(stepsIn(await payoutReview(db, org))).toContainEqual([
          paid.id,
          "payout_left",
          "waits",
          "balance_differs",
          paid.amount,
          null,
        ]);
      }));

    it.each([-1, 0, 1])(
      "compares the full time when funds arrive %i second from the automatic debit",
      (seconds) =>
        inTx(db, async () => {
          const books = await afterInstant(db, {
            due: secondsOn(NEXT, seconds),
          });

          const { org, processor } = books;
          await nextGift(db, books);

          const paid = paidOn(
            NEXT,
            NEXT,
            seconds > 0 ? 20_000 : 20_680,
            NO_LIST,
          );

          await processor.pays(paid, []);
          await releaseAll(db, org);
          const balance = await recorded(db, org, paid.id);

          expect(balance).toStrictEqual(
            seconds > 0
              ? { rule: "shared", unavailable: 680 }
              : { rule: "swept", unavailable: undefined },
          );

          if (seconds > 0) {
            await processor.pays(paidOn(LAST, LAST, 680, NO_LIST), []);
            await releaseAll(db, org);
          }

          await clear(db, org);
        }),
    );

    it.each([true, false])(
      "keeps the same rest for two instant payouts (released separately: %s)",
      (separate) =>
        inTx(db, async () => {
          const { org, water, meals, teachers } = await payoutBooks(db);
          const processor = processorFor(db, org);

          const gift = async (
            on: string,
            amount: number,
            fund: string,
            due: string,
          ) => {
            const given = await giftOn(db, org, on, [{ amount, fund }]);
            await processor.counts({
              ...chargeOf(given, on, amount, 0),
              available_on: secondsOn(due),
            });
          };

          const take = async (on: string, amount: number) => {
            const paid = instant(on, amount);
            await processor.counts(
              advance(on, amount, "advance", secondsOn(on), paid),
              advance(on, -amount, "advance_funding", secondsOn(AGAIN), paid),
            );
            await processor.pays(paid, []);

            if (on === LEFT) {
              await linkedChecking(db, org);
            }

            if (separate) {
              await releaseAll(db, org);
            }
          };

          await gift(GIVEN, 10_000, water, AGAIN);
          await take(LEFT, 9000);
          await gift(ARRIVED, 4000, teachers, LATER);
          await take(BACK, 800);
          await gift(BACK, 20_000, meals, BACK);
          const paid = paidOn(NEXT, NEXT, 20_000, NO_LIST);
          await processor.pays(paid, []);

          if (separate) {
            await releaseAll(db, org);
          }

          await processor.pays(paidOn(LAST, LAST, 4200, NO_LIST), []);
          await releaseAll(db, org);
          await clear(db, org);
          await expect(recorded(db, org, paid.id)).resolves.toMatchObject({
            rule: "shared",
            unavailable: 200,
          });
        }),
    );

    it("releases the instant payout and both automatic ones together", () =>
      inTx(db, async () => {
        const books = await afterInstant(db, { release: false });
        const { org, processor } = books;
        await nextGift(db, books);
        await processor.pays(paidOn(NEXT, NEXT, 20_000, NO_LIST), []);
        await processor.pays(paidOn(LAST, LAST, 680, NO_LIST), []);
        await releaseAll(db, org);
        await clear(db, org);

        const { rows } = await db.query(
          `SELECT count(*)::int AS payouts, count(DISTINCT g.release_id)::int AS releases
             FROM private.accounting_release_gifts AS g
             JOIN private.accounting_posting_intents AS i
               ON i.tenant_id=g.tenant_id AND i.id=g.posting_intent_id
            WHERE i.tenant_id=$1 AND i.source_event='payout_left'`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([{ payouts: 3, releases: 1 }]);
      }));

    it("reverses both sides of the advance when the instant payout fails", () =>
      inTx(db, async () => {
        const books = await afterInstant(db);
        const { org, processor, paid } = books;
        await processor.takesBack(paid, ARRIVED);
        await processor.counts(
          advance(ARRIVED, -9000, "advance", secondsOn(ARRIVED), paid),
          advance(ARRIVED, 9000, "advance_funding", secondsOn(AGAIN), paid),
        );
        await nextGift(db, books);
        const automatic = paidOn(NEXT, NEXT, 20_000, NO_LIST);
        await processor.pays(automatic, []);
        await processor.pays(paidOn(LAST, LAST, 9680, NO_LIST), []);
        await releaseAll(db, org);
        await clear(db, org);
        await expect(recorded(db, org, automatic.id)).resolves.toMatchObject({
          rule: "shared",
          unavailable: 9680,
        });
      }));

    it("keeps the rest across a closed month", () =>
      inTx(db, async () => {
        const books = await afterInstant(db, { earlier: true, release: false });
        const { org, processor } = books;
        await bookedMovements(db, org, month(-2));
        await releaseAll(db, org);
        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
        await softClose(db, org, month(-3), month(-2));
        await hardClose(db, org, month(-3), month(-2));
        await nextGift(db, books);
        await processor.pays(paidOn(NEXT, NEXT, 20_000, NO_LIST), []);
        await processor.pays(paidOn(LAST, LAST, 680, NO_LIST), []);
        await releaseAll(db, org);
        await clear(db, org);
      }));

    it("checks the exact number left out after a restore", () =>
      inTx(db, async () => {
        const books = await afterInstant(db);
        const { org, processor } = books;
        await nextGift(db, books);
        const paid = paidOn(NEXT, NEXT, 20_000, NO_LIST);
        await processor.pays(paid, []);
        await releaseAll(db, org);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT private.accounting_payout_balance_holds(i,$3,TRUE) AS exact,
                 private.accounting_payout_balance_holds(jsonb_populate_record(i,
                   jsonb_build_object('intent_content', jsonb_set(i.intent_content::jsonb,
                     '{payout,balance,unavailable}', '679')::text)), $3, TRUE) AS one_cent_off
            FROM private.accounting_posting_intents AS i
           WHERE i.tenant_id=$1 AND i.payout_id=$2 AND i.source_event='payout_left'`,
          [org.tenant, paid.id, paid.amount],
        );

        expect(rows).toStrictEqual([{ exact: true, one_cent_off: false }]);
      }));

    it("refuses to undo year end first", () =>
      inTx(db, async () => {
        await role(db, null);

        const later = filesFrom(
          "20270357366896_al3702_instant_payouts.sql",
        ).slice(1);

        await db.query(undoing(later).map(sqlOf).join("\n"));
        await expect(
          attempt(db, sqlOf(`rollback_${YEAR_END_MIGRATION}`)),
        ).resolves.toMatchObject({ ok: false, code: "2BP01" });
      }));

    it("refuses to discard the rule used by an automatic payout", () =>
      inTx(db, async () => {
        const books = await afterInstant(db);
        const { org, processor } = books;
        await nextGift(db, books);
        await processor.pays(paidOn(NEXT, NEXT, 20_000, NO_LIST), []);
        await releaseAll(db, org);
        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
        await role(db, null);
        await expect(attempt(db, sqlOf(UNDO))).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      }));
  },
);
