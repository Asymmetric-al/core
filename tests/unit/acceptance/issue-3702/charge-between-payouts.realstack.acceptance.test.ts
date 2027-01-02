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

import { trialBalance } from "../../../../packages/api/src/admin/accounting/reports-figures";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { dayIn, giftOn, noonOf } from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  hardClose,
  month,
  periodAt,
  softClose,
} from "./accounting-periods-harness";
import { reportOf } from "./accounting-reports-harness";
import { closedForGood, fillSlots, recordsOf } from "./hard-close-harness";
import { givingKit, rowsIn } from "./openings-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  AGAIN,
  BACK,
  atTheEndOf,
  chargeOf,
  failureOfTry,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  waitsIn,
} from "./payouts-harness";
import {
  UNLISTED,
  notPosted,
  nowPosted,
  settledAs,
} from "./payouts-undone-harness";
import { leftUnexplained } from "./processor-money-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";
import {
  GIVEN,
  OUT,
  bothMonths,
  takenOutAgain,
} from "./settle-money-brought-back-harness";
import {
  confirming,
  decidedBy,
  goingTo,
  onlyMoney,
  previewedMoney,
  refusalsOf,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
} from "./settle-money-harness";

describe.skipIf(!ADMIN_URL && !IN_MIGRATE_JOB)(
  "A failed first try between payouts without lists",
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

    async function failedTry(way = "original") {
      const later = way === "later";
      const original = way === "original" || later;
      const { org, water, meals } = await payoutBooks(db);
      const provider = processorFor(db, org);

      const late =
        way === "split gift"
          ? {
              stage: await givingKit(db).given(org, noonOf(GIVEN), [
                { amount: 2400, fund: meals },
                { amount: 1200, fund: water },
              ]),
            }
          : await notPosted(db, org, meals, 3600, GIVEN);

      const base = original ? 5000 : 500;
      const fund = original ? water : meals;

      const other = await giftOn(db, org, GIVEN, [{ amount: base, fund }]);

      const next = await giftOn(db, org, BACK, [{ amount: 1000, fund }]);
      const first = chargeOf(late, GIVEN, 3600, 0, 1);
      await provider.counts(chargeOf(other, GIVEN, base, 0), first);
      await provider.pays(
        paidOn(OUT, OUT, original ? 8600 : 3600, UNLISTED),
        [],
      );
      await linkedChecking(db, org);
      const failed = failureOfTry(first, later ? dayIn(-2, 24) : BACK);
      const retry = chargeOf(late, later ? dayIn(-1, 5) : BACK, 3600, 0, 7);
      const small = chargeOf(next, BACK, 1000, 0);
      await provider.counts(failed, ...(later ? [] : [retry, small]));

      const [asked] = await decidedBy(db, org);
      const { id } = await accountFor(db, org, "other_income");

      const book = (to: string | null) =>
        goingTo(readText(asked?.money_id), "other_income", id, to);

      const missingFund =
        way === "no Fund"
          ? refusalsOf(await previewedMoney(db, org, book(null)))
          : [];

      await settledMoney(db, org, book(way === "wrong" ? water : meals));
      await releaseAll(db, org);

      if (later) {
        await provider.counts(retry, small);
      }

      const gift = await nowPosted(db, org, late);
      await releaseAll(db, org);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -3600, null],
      ]);

      const trial = async () => {
        const { debitCents, creditCents } = trialBalance(
          await reportOf(db, org),
        );

        expect(debitCents).toBeGreaterThan(0);
        expect(debitCents).toBe(creditCents);
      };

      const charge = takingMoneyBack(readText(asked?.money_id));

      return {
        org,
        gift,
        missingFund,
        provider,
        water,
        trial,
        charge,
        first,
        failed,
        retry,
        small,
      };
    }

    async function lastPayout({
      org,
      provider,
      water,
    }: Awaited<ReturnType<typeof failedTry>>) {
      const last = paidOn(AGAIN, AGAIN, 1000, UNLISTED);
      await provider.pays(last, []);
      await releaseAll(db, org);

      if (waitsIn(await payoutReview(db, org)).length > 0) {
        await settledAs(db, org, last.id, { [water]: 1000 });
        await releaseAll(db, org);
      }

      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([]);
    }

    it.each(["before", "after"])(
      "clears both months when Finance takes the failed charge back %s the last payout",
      async (when) => {
        const books = await failedTry();
        const { org, trial } = books;
        await trial();
        await expect(bothMonths(db, org)).resolves.toStrictEqual([
          "clear",
          "open",
        ]);

        if (when === "after") {
          await lastPayout(books);
        }

        await takenOutAgain(db, org, [3600], "stands");

        if (when === "before") {
          await lastPayout(books);
        }

        await trial();
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 6000, "School meals": 3600 },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(bothMonths(db, org)).resolves.toStrictEqual([
          "clear",
          "clear",
        ]);
      },
      60_000,
    );

    it.each([-2, -1])(
      "keeps the books through month %i unchanged when Finance takes back the failure",
      async (end) => {
        const books = await failedTry();
        const { org, charge } = books;
        await settledMoney(db, org, confirming(await onlyMoney(db, org)));
        await releaseAll(db, org);
        await lastPayout(books);
        expect(refusalsOf(await previewedMoney(db, org, charge))).toStrictEqual(
          ["money_came_back"],
        );
        const months = [month(-3), month(-2)];

        if (end === -1) {
          months.push(month(-1));
        }

        await softClose(db, org, ...months);
        await hardClose(db, org, ...months);

        const snapshot = async () => [
          await periodAt(db, org, month(end)),
          trialBalance(await reportOf(db, org, { lastMonth: month(end) })),
        ];

        const closed = await snapshot();
        await takenOutAgain(db, org, [-3600], "returned");
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([
          ["movement", -3600, null],
        ]);
        await expect(snapshot()).resolves.toStrictEqual(closed);
        await takenOutAgain(db, org, [3600], "stands");
        await expect(snapshot()).resolves.toStrictEqual(closed);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      },
      60_000,
    );

    it("holds the failure on the list of a payout Finance has yet to confirm", async () => {
      const { org, provider, failed, retry, small } = await failedTry();
      await takenOutAgain(db, org, [3600], "stands");
      await provider.pays(paidOn(AGAIN, AGAIN, 1000), [failed, retry, small]);
      expect(waitsIn(await payoutReview(db, org))).not.toStrictEqual([]);
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "open",
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    }, 60_000);

    it("refuses a take-back from other books and keeps a different charge of the same amount open", async () => {
      const books = await failedTry();
      const { org, provider, first, charge } = books;
      const other = await payoutBooks(db);
      const entity = await addEntity(db, org.tenant);
      await expect(
        previewedMoney(db, other.org, charge),
      ).resolves.toStrictEqual({ outcome: "not_found" });
      await expect(
        previewedMoney(db, { ...org, entity }, charge),
      ).resolves.toStrictEqual({ outcome: "not_found" });
      await takenOutAgain(db, org, [3600], "stands");
      await lastPayout(books);
      await provider.counts({
        ...first,
        id: "txn_other",
        source_id: "ch_other",
        payment_intent: "pi_other",
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", 3600, null],
      ]);
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "open",
        "open",
      ]);
    }, 60_000);

    async function takenBack(way: string) {
      const books = await failedTry(way);
      await takenOutAgain(db, books.org, [3600], "stands");

      return books;
    }

    async function firstFailure({
      org,
      failed,
    }: Awaited<ReturnType<typeof takenBack>>) {
      const end = await atTheEndOf(db, org);
      expect(end.state).toBe("open");

      return rowsIn(end.items).find((item) => item.id === failed.id);
    }

    it("names the failure when the payout took 31.61 from the wrong Fund", async () => {
      const books = await takenBack("wrong");
      await expect(money(db, books.org)).resolves.toStrictEqual([
        { "Clean water": -3161, "School meals": 4661 },
        {},
        { "Clean water": 3161, "School meals": 439 },
      ]);
      await expect(firstFailure(books)).resolves.toMatchObject({
        state: "payment_failed",
        amount: -3600,
      });
    }, 60_000);

    it("requires a Fund before Finance can book the charge", async () => {
      const { missingFund, org } = await takenBack("no Fund");
      expect(missingFund).toStrictEqual(["fund_needed"]);
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "clear",
      ]);
    }, 60_000);

    it("keeps the failure when only half of the charge was in the gift's Fund", async () => {
      const books = await takenBack("split charge");
      const { org, water } = books;
      await behindTheGuards(
        db,
        ["private.accounting_entry_lines"],
        `
          WITH changed AS (
            UPDATE private.accounting_entry_lines AS l
               SET debit_amount = l.debit_amount / 2, credit_amount = l.credit_amount / 2
              FROM private.accounting_entries AS e
              JOIN private.accounting_posting_intents AS i
                ON i.tenant_id=e.tenant_id AND i.id=e.posting_intent_id
             WHERE l.tenant_id=$1 AND e.tenant_id=l.tenant_id AND e.id=l.entry_id
               AND i.source_event IN ('money_settled','money_taken_back')
            RETURNING l.*
          )
          INSERT INTO private.accounting_entry_lines
          SELECT (jsonb_populate_record(NULL::private.accounting_entry_lines, to_jsonb(l)|| jsonb_build_object('fund_id',$2::uuid,'ordinal',l.ordinal+2))).*
            FROM changed AS l`,
        [org.tenant, water],
      );
      await expect(firstFailure(books)).resolves.toMatchObject({
        state: "payment_failed",
        amount: -3600,
      });
    }, 60_000);

    it("keeps the failure when only 24.00 of the gift was in the charge's Fund", async () => {
      const books = await takenBack("split gift");
      await expect(firstFailure(books)).resolves.toMatchObject({
        state: "payment_failed",
        amount: -3600,
      });
    }, 60_000);

    it("checks a gift moved to another Fund after the take-back", async () => {
      const books = await takenBack("moved");
      const { org, water, gift } = books;
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "clear",
      ]);
      const giving = givingKit(db);
      await giving.directCorrections(org.admin);
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET public_visibility='listed' WHERE id=$1",
        [water],
      );

      const [line] = await giving.rows(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1",
        [gift],
      );

      await giving.correct(org.admin, gift, "fund_correction", {
        fundId: water,
        lineId: readText(readRow(line).id),
      });
      await expect(firstFailure(books)).resolves.toMatchObject({
        state: "payment_failed",
        amount: -3600,
      });
    }, 60_000);

    it("names the first failure even when the posted retry also fails", async () => {
      const books = await takenBack("failed retry");
      await books.provider.counts(failureOfTry(books.retry, AGAIN));
      await expect(firstFailure(books)).resolves.toMatchObject({
        state: "payment_failed",
        amount: -3600,
      });
    }, 60_000);

    it("clears a failure before a later month's retry and preserves the signed close if the retry fails", async () => {
      const { org, provider, retry } = await takenBack("later");
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "clear",
      ]);
      await fillSlots(db, ["close_payouts"]);
      await closedForGood(db, org, month(-3), month(-2));
      const signed = await recordsOf(db, org);
      expect(signed).toHaveLength(2);
      await provider.counts(failureOfTry(retry, AGAIN));
      await expect(recordsOf(db, org)).resolves.toStrictEqual(signed);
      await expect(periodAt(db, org, month(-2))).resolves.toMatchObject({
        state: "hard_closed",
      });
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
    }, 60_000);
  },
);
