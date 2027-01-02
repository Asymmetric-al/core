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
import { listOf, reviewOf } from "../issue-1041/accounting-release-harness";
import {
  giftOn,
  refundReview,
  refunded,
  statesIn,
} from "../issue-1091/refunds-harness";
import {
  chargeOn,
  costReview,
  costsIn,
  providerFeeOn,
} from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { closedForGood } from "./hard-close-harness";
import {
  ARRIVED,
  GIVEN,
  LEFT,
  atTheEndOf,
  chargeOf,
  disputeMoved,
  linkedChecking,
  paidOn,
  payoutBooks,
  processorFor,
  releaseAll,
  standing,
} from "./payouts-harness";
import {
  ENDED,
  bookedAsCost,
  decidedBy,
  excessOf,
  goingTo,
  moneyOf,
  onlyMoney,
  previewedMoney,
  refusalsOf,
  settledIn,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
  withOtherCode,
  withoutAGift,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const REVISED = "e".repeat(64);

const REVISED_AGAIN = "f".repeat(64);

const outsideRefund = (date: string, cents: number) =>
  withoutAGift(date, cents, {
    type: cents < 0 ? "refund" : "refund_failure",
    reporting_category: cents < 0 ? "refund" : "refund_failure",
    source_kind: "refund",
    source_id: "re_outside",
  });

const giftsWaiting = async (db: Client, org: Books) =>
  listOf((await reviewOf(db, org)).gifts).map(
    ({ state, reason, by_hand: entry = null }) => [state, reason, entry],
  );

const refundsWaiting = async (db: Client, org: Books) =>
  listOf((await refundReview(db, org)).refunds).map(
    ({ event, state, reason, by_hand: entry = null }) => [
      event,
      state,
      reason,
      entry,
    ],
  );

const entryOf = async (db: Client, org: Books, money: string) => {
  const row = (await settledIn(db, org)).find(
    ({ money_id: id }) => id === money,
  );

  return {
    entry_id: readText(row?.entry_id),
    entry_date: readText(row?.entry_date),
  };
};

const adding = (shares: Record<string, number>) =>
  Object.values(shares).reduce((sum, cents) => sum + cents, 0);

const neverInTheWay = async (db: Client) => {
  await withOtherCode(
    db,
    "private.accounting_movement_in_the_way",
    "WHERE CASE WHEN p_of_the_cost",
    "WHERE FALSE AND CASE WHEN p_of_the_cost",
  );
};

const nothingExceeds = async (db: Client) => {
  await withOtherCode(
    db,
    "private.accounting_release_exceeds",
    "  SELECT EXISTS (",
    "  SELECT FALSE AND EXISTS (",
  );
};

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a movement at the processor stands in the books once",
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

    const lateGift = async (fee = 0) => {
      const books = await payoutBooks(db);
      const { org, water, operating } = books;
      const processor = processorFor(db, org);
      const charge = chargeOn(GIVEN, 5000, fee, { payment_intent: null });
      await processor.counts(charge);
      const money = await onlyMoney(db, org);
      const { id } = await accountFor(db, org, "other_income");
      await settledMoney(
        db,
        org,
        goingTo(money, "other_income", id, operating),
      );

      const heard = async () => {
        const gift = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        await processor.counts({
          ...charge,
          payment_intent: gift.stage.pi,
          sha256: REVISED,
        });

        return gift;
      };

      return { ...books, processor, charge, money, income: id, heard };
    };

    it("lets a cost wait when a person booked the movement while it was an adjustment", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const fee = providerFeeOn(GIVEN, 2500);
      await processor.counts({ ...withoutAGift(GIVEN, -2500), id: fee.id });
      const money = await onlyMoney(db, org);
      await bookedAsCost(db, org, water);
      await processor.counts({ ...fee, sha256: REVISED });

      await expect(moneyOf(db, org)).resolves.toMatchObject({
        decide: { count: 0 },
        settled: {
          count: 1,
          to_take_back: 1,
          rows: [{ money_id: money, state: "cost_found" }],
        },
      });
      const review = await costReview(db, org);
      expect(costsIn(review)).toMatchObject([
        [fee.id, "processor_cost", "waits", "booked_by_hand", 2500, null],
      ]);
      expect(listOf(review.costs)).toMatchObject([
        { by_hand: await entryOf(db, org, money) },
      ]);
      await releaseAll(db, org);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "Clean water": 2500,
      });
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await releaseAll(db, org);
      expect(adding(await standing(db, org, "processor_clearing"))).toBe(-2500);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("asks nobody about a cost that Core booked before the provider called it an adjustment", async () => {
      const { org } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const fee = providerFeeOn(GIVEN, 2500);
      await processor.counts(fee);
      await releaseAll(db, org);
      await processor.counts({
        ...withoutAGift(GIVEN, -2500),
        id: fee.id,
        sha256: REVISED,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      expect(costsIn(await costReview(db, org))).toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await processor.counts({
        ...withoutAGift(GIVEN, -3000),
        id: fee.id,
        sha256: REVISED_AGAIN,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -500, null],
      ]);
      await bookedAsCost(db, org, org.fund);
      expect(adding(await standing(db, org, "processor_clearing"))).toBe(-3000);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("counts the entry of such a cost once in the month before it, when that month was closed first", async () => {
      const { org } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const fee = providerFeeOn(GIVEN, 2500);
      const months = [month(-3), month(-2), month(-1)];
      await softClose(db, org, ...months);
      await hardClose(db, org, ...months);
      await processor.counts(fee);
      await releaseAll(db, org);

      const { rows } = await db.query(
        "SELECT entry_date::TEXT FROM private.accounting_entries WHERE tenant_id = $1 AND origin <> 'opening'",
        [org.tenant],
      );

      expect(rows).toStrictEqual([{ entry_date: month(0) }]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await processor.counts({
        ...withoutAGift(GIVEN, -2500),
        id: fee.id,
        sha256: REVISED,
      });
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("counts a fee and the tax on it as one amount, and finds no difference in the entry by hand", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const parts = { amount: -2500, fee: 450, net: -2950 };
      const fee = { ...providerFeeOn(GIVEN, 2500), ...parts };
      await processor.counts({
        ...withoutAGift(GIVEN, -2500),
        ...parts,
        id: fee.id,
      });
      await bookedAsCost(db, org, water);
      expect(adding(await standing(db, org, "processor_clearing"))).toBe(-2950);
      await processor.counts({ ...fee, sha256: REVISED });
      const ending = await atTheEndOf(db, org);
      expect(ending.items).toMatchObject([
        { kind: "processor_cost", id: fee.id, state: "two_costs" },
      ]);
      expect(ending.items).toHaveLength(1);
    });

    it("lets a late gift and its refund wait until both entries by hand are gone, and then closes the months", async () => {
      const { org, water, operating } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const charge = chargeOn(GIVEN, 5000, 0, { payment_intent: null });
      const refund = outsideRefund(LEFT, -5000);
      await processor.counts(charge, refund);
      const [came, went] = await decidedBy(db, org);
      const { id } = await accountFor(db, org, "other_income");
      const income = readText(came?.money_id);
      const cost = readText(went?.money_id);
      await settledMoney(
        db,
        org,
        goingTo(income, "other_income", id, operating),
      );
      await bookedAsCost(db, org, operating, cost);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const reference = await refunded(db, org, gift, 5000, LEFT, "re_outside");

      await processor.counts(
        { ...charge, payment_intent: gift.stage.pi, sha256: REVISED },
        {
          ...refund,
          payment_intent: gift.stage.pi,
          source_id: reference,
          sha256: REVISED_AGAIN,
        },
      );
      await releaseAll(db, org);
      await expect(giftsWaiting(db, org)).resolves.toStrictEqual([
        ["waits", "booked_by_hand", await entryOf(db, org, income)],
      ]);
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        settled: {
          to_take_back: 2,
          rows: [{ state: "gift_found" }, { state: "gift_found" }],
        },
      });
      await settledMoney(db, org, takingMoneyBack(income));
      await releaseAll(db, org);
      await expect(refundsWaiting(db, org)).resolves.toStrictEqual([
        ["refund", "waits", "booked_by_hand", await entryOf(db, org, cost)],
      ]);
      await settledMoney(db, org, takingMoneyBack(cost));
      await releaseAll(db, org);
      await expect(giftsWaiting(db, org)).resolves.toStrictEqual([]);
      expect(statesIn(await refundReview(db, org))).toStrictEqual([]);

      for (const accountRole of [
        "other_income",
        "expense",
        "contribution_income",
        "processor_clearing",
      ]) {
        await expect(standing(db, org, accountRole)).resolves.toStrictEqual({});
      }

      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await closedForGood(db, org, month(-3), month(-2), month(-1));
    });

    it("names the entry by hand that stands, and neither the fee that Core booked nor what was taken back", async () => {
      const { org, water, money, income, heard } = await lateGift(150);
      await releaseAll(db, org);
      expect(adding(await standing(db, org, "processor_fee"))).toBe(150);
      await settledMoney(db, org, takingMoneyBack(money));
      await settledMoney(
        db,
        org,
        goingTo(money, "other_income", income, water),
      );
      await heard();
      const rows = await settledIn(db, org);
      const found = rows.find(({ state }) => state === "gift_found");
      expect(rows).toHaveLength(3);
      await expect(giftsWaiting(db, org)).resolves.toStrictEqual([
        [
          "waits",
          "booked_by_hand",
          { entry_id: found?.entry_id, entry_date: found?.entry_date },
        ],
      ]);
    });

    it("keeps the month open until the payout and the late gift agree by Fund", async () => {
      const { org, processor, charge, money, heard } = await lateGift();
      await processor.pays(paidOn(ARRIVED, ARRIVED, 5000), [charge]);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await heard();
      const preview = await previewedMoney(db, org, takingMoneyBack(money));
      expect(preview).toMatchObject({
        refusals: [],
        money: { payout_counted: true },
      });
      await settledMoney(db, org, takingMoneyBack(money));
      await releaseAll(db, org);
      await expect(standing(db, org, "other_income")).resolves.toStrictEqual(
        {},
      );
      await expect(
        standing(db, org, "contribution_income"),
      ).resolves.toStrictEqual({ "Clean water": -5000 });
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "Clean water": 5000, "R1a fund": -5000 });
      await expect(standing(db, org, "bank")).resolves.toStrictEqual({
        "R1a fund": 5000,
      });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
        found: 1,
        amount: 5000,
        items: [
          {
            kind: "balance",
            what: "processor_clearing",
            state: "balance_differs",
            amount: 0,
            difference: 5000,
          },
        ],
      });
    });

    it("lets the next payout without a list even out what such an entry left crossed", async () => {
      const { org, processor, charge, money, heard } = await lateGift();
      await processor.pays(paidOn(ARRIVED, ARRIVED, 5000), [charge]);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await heard();
      await settledMoney(db, org, takingMoneyBack(money));
      await releaseAll(db, org);

      const next = await giftOn(db, org, LEFT, [{ amount: 2000 }]);
      await processor.counts(chargeOf(next, LEFT, 2000, 0, 5));
      await releaseAll(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "Clean water": 5000, "R1a fund": -3000 });
      await processor.pays(
        paidOn(ENDED, ENDED, 2000, {
          reconciliation_status: "not_applicable",
        }),
        [],
      );
      await releaseAll(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      await expect(standing(db, org, "bank")).resolves.toStrictEqual({
        "Clean water": 5000,
        "R1a fund": 2000,
      });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("lets a dispute wait that a person booked as an outside one, and splits it after that", async () => {
      const { org, water, operating } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 20_000, fund: water },
      ]);

      const processor = processorFor(db, org);

      const withdrawal = withoutAGift(ARRIVED, -24_000, {
        reporting_category: "dispute",
        source_kind: "dispute",
        source_id: "dp_outside",
      });

      await processor.counts(chargeOf(gift, GIVEN, 20_000, 0), withdrawal);
      const money = await onlyMoney(db, org);
      await bookedAsCost(db, org, operating);
      await releaseAll(db, org);

      const dispute = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 24_000,
        on: ARRIVED,
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 24_000,
        on: ENDED,
        id: dispute,
      });
      await processor.counts({
        ...disputeMoved(gift, dispute, ARRIVED, 24_000),
        id: withdrawal.id,
        sha256: REVISED,
      });
      const entry = await entryOf(db, org, money);

      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          money_id: await excessOf(db, dispute, 2),
          amount: -4000,
          reason: "booked_by_hand",
          by_hand: entry,
        },
      ]);
      await releaseAll(db, org);
      await expect(refundsWaiting(db, org)).resolves.toMatchObject([
        ["dispute_opened", "waits", "booked_by_hand", entry],
        ["dispute_lost", "waits", "booked_by_hand", entry],
      ]);
      const excess = await onlyMoney(db, org);
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            goingTo(excess, "expense", org.fund, operating),
          ),
        )[0],
      ).toBe("booked_by_hand");
      await settledMoney(db, org, takingMoneyBack(money));
      await releaseAll(db, org);
      await bookedAsCost(db, org, operating, excess);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "R1a fund": 4000,
      });
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({ "R1a fund": -4000 });
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it.each([
      ["more", -3000, -500],
      ["less", -2000, 500],
      ["the other way", 2500, 5000],
    ])(
      "asks again when the provider says %s than what was booked",
      async (_, cents, difference) => {
        const { org, operating } = await payoutBooks(db);
        const processor = processorFor(db, org);
        const movement = withoutAGift(GIVEN, -2500);
        await processor.counts(movement);
        const money = await onlyMoney(db, org);
        await bookedAsCost(db, org, operating);
        const { entry_id: entry } = await entryOf(db, org, money);
        await processor.counts({
          ...movement,
          amount: cents,
          net: cents,
          sha256: REVISED,
        });
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(settledIn(db, org)).resolves.toMatchObject([
          { money_id: money, state: "changed" },
        ]);
        const ending = await atTheEndOf(db, org);
        expect(ending.state).toBe("open");
        expect(ending.items).toContainEqual(
          expect.objectContaining({
            kind: "entry",
            id: entry,
            what: "money_settled",
            state: "amount_differs",
            amount: -2500,
            difference: -difference + 0,
          }),
        );
        await settledMoney(db, org, takingMoneyBack(money));
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([
          ["movement", cents, null],
        ]);
      },
    );

    describe("for rows written around the commands", () => {
      it("refuses a gift for a payment that a person booked", async () => {
        const { org, heard } = await lateGift();
        await heard();
        await neverInTheWay(db);
        await expect(releaseAll(db, org)).rejects.toThrow(
          "accounting_movement_booked_twice",
        );
      });

      it("refuses a cost for a movement that a person booked", async () => {
        const { org, water } = await payoutBooks(db);
        const processor = processorFor(db, org);
        const fee = providerFeeOn(GIVEN, 2500);
        await processor.counts({ ...withoutAGift(GIVEN, -2500), id: fee.id });
        await bookedAsCost(db, org, water);
        await processor.counts({ ...fee, sha256: REVISED });
        await neverInTheWay(db);
        await expect(releaseAll(db, org)).rejects.toThrow(
          "accounting_movement_booked_twice",
        );
      });

      it("refuses a refund for a movement that a person booked", async () => {
        const { org, water, operating } = await payoutBooks(db);
        const processor = processorFor(db, org);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        const refund = outsideRefund(LEFT, -5000);
        await processor.counts(chargeOf(gift, GIVEN, 5000, 0), refund);
        await releaseAll(db, org);
        await bookedAsCost(db, org, operating);
        await refunded(db, org, gift, 5000, LEFT, "re_outside");
        await processor.counts({
          ...refund,
          payment_intent: gift.stage.pi,
          sha256: REVISED,
        });
        await neverInTheWay(db);
        await expect(releaseAll(db, org)).rejects.toThrow(
          "accounting_movement_booked_twice",
        );
      });

      it("refuses a loss for a movement that a person booked", async () => {
        const { org, water, operating } = await payoutBooks(db);
        const processor = processorFor(db, org);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        const taken = withoutAGift(LEFT, -5000, {
          reporting_category: "dispute",
          source_kind: "dispute",
          source_id: "dp_outside",
        });

        await processor.counts(chargeOf(gift, GIVEN, 5000, 0), taken);
        await releaseAll(db, org);
        await bookedAsCost(db, org, operating);

        for (const [status, on] of [
          ["needs_response", LEFT],
          ["lost", ENDED],
        ] as const) {
          await disputeTold(db, org, gift, {
            status,
            cents: 5000,
            on,
            id: "dp_outside",
          });
        }

        await processor.counts({
          ...taken,
          payment_intent: gift.stage.pi,
          sha256: REVISED,
        });
        await neverInTheWay(db);
        await expect(releaseAll(db, org)).rejects.toThrow(
          "accounting_movement_booked_twice",
        );
      });

      it("keeps the month open for each movement by itself, though all of them add up to nothing", async () => {
        const { org, water, operating } = await payoutBooks(db);
        const processor = processorFor(db, org);
        const charge = chargeOn(GIVEN, 5000, 0, { payment_intent: null });
        const refund = outsideRefund(LEFT, -5000);
        await processor.counts(charge, refund);
        const [came, went] = await decidedBy(db, org);
        const { id } = await accountFor(db, org, "other_income");
        const income = readText(came?.money_id);
        const cost = readText(went?.money_id);
        await settledMoney(
          db,
          org,
          goingTo(income, "other_income", id, operating),
        );
        await bookedAsCost(db, org, operating, cost);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        await refunded(db, org, gift, 5000, LEFT, "re_outside");
        await processor.counts(
          { ...charge, payment_intent: gift.stage.pi, sha256: REVISED },
          { ...refund, payment_intent: gift.stage.pi, sha256: REVISED_AGAIN },
        );
        await neverInTheWay(db);
        await nothingExceeds(db);
        await releaseAll(db, org);
        await expect(
          standing(db, org, "processor_clearing"),
        ).resolves.toStrictEqual({});
        const answer = readRow(await atTheEndOf(db, org));
        expect(answer).toMatchObject({ state: "open", found: 2 });
        expect(listOf(answer.items)).toMatchObject([
          {
            kind: "entry",
            id: (await entryOf(db, org, income)).entry_id,
            state: "booked_twice",
            amount: 10_000,
            difference: 5000,
          },
          {
            kind: "entry",
            id: (await entryOf(db, org, cost)).entry_id,
            state: "booked_twice",
            amount: -10_000,
            difference: -5000,
          },
        ]);
      });
    });
  },
);
