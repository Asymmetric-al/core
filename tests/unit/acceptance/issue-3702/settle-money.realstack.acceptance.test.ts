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
import {
  dayIn,
  giftOn,
  refundReview,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { releasedInTheFirstOpenMonth } from "./disputes-at-the-opening-harness";
import {
  AGAIN,
  ARRIVED,
  GIVEN,
  LEFT,
  atTheEndOf,
  disputeMoved,
  linkedChecking,
  paidOn,
  payoutBooks,
  payoutReview,
  releaseAll,
  standing,
  waitsIn,
} from "./payouts-harness";
import {
  ENDED,
  aboveTheGift,
  asCost,
  asOwed,
  bookedAsCost,
  confirming,
  costAccount,
  excessOf,
  linesOfRelease,
  moneyOf,
  onlyMoney,
  previewedMoney,
  refusalsOf,
  settledIn,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
} from "./settle-money-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const RETURNED = dayIn(-1, 27);

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: money at the processor that no gift explains",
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

    it("books what a lost dispute took above its gift as a cost of the Fund that finance chose", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;
      const { processor, listed } = await aboveTheGift(db, books);

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", -4000, null],
      ]);

      const release = await bookedAsCost(db, org, operating);

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: ARRIVED,
          lines: [
            ["expense", "R1a fund", 4000],
            ["processor_clearing", "R1a fund", -4000],
          ],
        },
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const paid = paidOn(AGAIN, AGAIN, 26_000);
      await processor.pays(paid, listed);
      await linkedChecking(db, org);
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
      await releaseAll(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      await expect(standing(db, org, "bank")).resolves.toStrictEqual({
        "Clean water": 30_000,
        "R1a fund": -4000,
      });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books it as an amount owed to the organization, once, and takes that back", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;
      await aboveTheGift(db, books);
      const money = await onlyMoney(db, org);
      const { id: owed } = await accountFor(db, org, "other_asset");
      const asked = asOwed(money, owed, operating);
      const release = await settledMoney(db, org, asked);

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: ARRIVED,
          lines: [
            ["other_asset", "R1a fund", 4000],
            ["processor_clearing", "R1a fund", -4000],
          ],
        },
      ]);
      await expect(previewedMoney(db, org, asked)).resolves.toStrictEqual({
        outcome: "stale",
      });
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const back = await settledMoney(db, org, takingMoneyBack(money));

      await expect(linesOfRelease(db, back)).resolves.toStrictEqual([
        {
          on: ARRIVED,
          lines: [
            ["processor_clearing", "R1a fund", 4000],
            ["other_asset", "R1a fund", -4000],
          ],
        },
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", -4000, null],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
      await expect(
        previewedMoney(db, org, takingMoneyBack(money)),
      ).resolves.toStrictEqual({ outcome: "stale" });

      await bookedAsCost(db, org, operating);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      expect(
        (await settledIn(db, org)).map(({ event, amount, state }) => [
          event,
          amount,
          state,
        ]),
      ).toStrictEqual([
        ["money_settled", -4000, "stands"],
        ["money_taken_back", 4000, "answers"],
        ["money_settled", -4000, "taken_back"],
      ]);
    });

    async function givenAndRefunded(cents: number) {
      const { org, water } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      await refunded(db, org, gift, cents, LEFT);
      await released(db, org, {}, month(-1));
      await releaseRefunds(db, org);

      return { org, gift };
    }

    it("asks about a loss above its gift that the provider never told as an open dispute", async () => {
      const { org, gift } = await givenAndRefunded(4000);

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
      });

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", -4000, null],
      ]);
    });

    it("shows an open dispute of a gift that was refunded before, although the books hold nothing of it", async () => {
      const { org, gift } = await givenAndRefunded(10_000);

      await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 10_000,
        on: ARRIVED,
      });

      await expect(moneyOf(db, org)).resolves.toMatchObject({
        decide: { count: 0 },
        open: {
          count: 1,
          rows: [{ opened_on: ARRIVED, above_the_gift: 10_000, funds: [] }],
        },
      });
    });

    it("shows what an open dispute took above its gift, offers nothing yet, and forgets it when the dispute is won", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating } = books;

      const { gift, dispute, processor, listed } = await aboveTheGift(
        db,
        books,
        "needs_response",
      );

      await expect(moneyOf(db, org)).resolves.toMatchObject({
        outcome: "found",
        can_settle: true,
        decide: { count: 0, amount: 0, rows: [] },
        open: {
          count: 1,
          rows: [
            {
              opened_on: ARRIVED,
              above_the_gift: 4000,
              funds: [{ fund_id: water, amount: 6000 }],
            },
          ],
        },
      });
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            asCost(
              await excessOf(db, dispute, 1),
              await costAccount(db, org),
              operating,
            ),
          ),
        ),
      ).toStrictEqual(["dispute_still_open"]);

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });

      const back = disputeMoved(gift, dispute, ENDED, 10_000, { back: true });
      await processor.counts(back);
      await releaseAll(db, org);

      await expect(moneyOf(db, org)).resolves.toMatchObject({
        decide: { count: 0, rows: [] },
        open: { count: 0, rows: [] },
        settled: { count: 0, rows: [] },
      });
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      await processor.pays(paidOn(ENDED, ENDED, 36_000), [...listed, back]);
      await linkedChecking(db, org);
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
      await releaseAll(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("reverses what somebody settled with the step that gives the money back", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;
      const { gift, dispute, processor } = await aboveTheGift(db, books);
      const settled = await onlyMoney(db, org);
      await bookedAsCost(db, org, operating);

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: RETURNED,
        id: dispute,
      });
      await processor.counts(
        disputeMoved(gift, dispute, RETURNED, 10_000, { back: true }),
      );

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            confirming(await excessOf(db, dispute, 3)),
          ),
        ),
      ).toStrictEqual(["comes_with_the_step"]);

      const { refunds } = await refundReview(db, org);
      expect(listOf(refunds)).toMatchObject([
        {
          event: "dispute_won_after_loss",
          state: "in",
          dispute: {
            above_the_gift: 4000,
            comes_back: {
              money_id: await excessOf(db, dispute, 3),
              amount: 4000,
            },
          },
        },
      ]);

      await releaseRefunds(db, org);
      expect(
        (await settledIn(db, org)).map(
          ({ event, amount, state, entry_date }) => [
            event,
            amount,
            state,
            entry_date,
          ],
        ),
      ).toStrictEqual([
        ["money_returned", 4000, "returned", RETURNED],
        ["money_settled", -4000, "came_back", ARRIVED],
      ]);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "Clean water": 36_000 });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      expect(
        refusalsOf(await previewedMoney(db, org, takingMoneyBack(settled))),
      ).toStrictEqual(["money_came_back"]);
    });

    it("gives it back in the month of the step when its own month is closed for good", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;
      const { gift, dispute } = await aboveTheGift(db, books);
      await bookedAsCost(db, org, operating);
      const months = [month(-3), month(-2), month(-1)];
      await softClose(db, org, ...months);
      await hardClose(db, org, ...months);

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: RETURNED,
        id: dispute,
      });
      await releasedInTheFirstOpenMonth(db, org);

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      expect(
        (await settledIn(db, org)).map(({ event, entry_date }) => [
          event,
          entry_date,
        ]),
      ).toStrictEqual([
        ["money_returned", month(0)],
        ["money_settled", ARRIVED],
      ]);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });
  },
);
