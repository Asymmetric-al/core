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
import { giftOn } from "../issue-1091/refunds-harness";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import {
  hardClose,
  month,
  periodAt,
  softClose,
} from "./accounting-periods-harness";
import { reportOf } from "./accounting-reports-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  AGAIN,
  BACK,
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
import { faultsIn } from "./restore-check-harness";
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

    async function failedTry() {
      const { org, water, meals } = await payoutBooks(db);
      const provider = processorFor(db, org);
      const late = await notPosted(db, org, meals, 3600, GIVEN);

      const other = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const next = await giftOn(db, org, BACK, [{ amount: 1000, fund: water }]);
      const first = chargeOf(late, GIVEN, 3600, 0, 1);
      await provider.counts(chargeOf(other, GIVEN, 5000, 0), first);
      await provider.pays(paidOn(OUT, OUT, 8600, UNLISTED), []);
      await linkedChecking(db, org);
      const failed = failureOfTry(first, BACK);
      const retry = chargeOf(late, BACK, 3600, 0, 7);
      const small = chargeOf(next, BACK, 1000, 0);
      await provider.counts(failed, retry, small);

      const [asked] = await decidedBy(db, org);
      const { id } = await accountFor(db, org, "other_income");
      await settledMoney(
        db,
        org,
        goingTo(readText(asked?.money_id), "other_income", id, meals),
      );
      await releaseAll(db, org);
      await nowPosted(db, org, late);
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
  },
);
