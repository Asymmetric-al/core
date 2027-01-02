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
import {
  dayIn,
  giftOn,
  plantLaterEntry,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  bookedCosts,
  chargeOn,
  releaseCosts,
} from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { findingOf } from "./hard-close-harness";
import { confirmNativePolicy } from "./native-books-harness";
import {
  settledPayout,
  sharing,
  stepOf,
  takingBack,
} from "./payouts-by-hand-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  chargeOf,
  disputeMoved,
  failureOfTry,
  linkedChecking,
  money as standingMoney,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  releaseAll,
  waitsIn,
} from "./payouts-harness";
import { AGENT, given, released } from "./posted-gifts-harness";
import { moneyOf } from "./processor-money-harness";
import {
  ENDED,
  aboveTheGift,
  bookedAsCost,
  goingTo,
  linesOfRelease,
  moneyOf as settlementOf,
  onlyMoney,
  previewedMoney,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
  withoutAGift,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const UNLISTED = { reconciliation_status: "not_applicable" };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: settled money in payouts and at the end of a month",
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

    async function notReleased({ tenant, entity }: Books) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        tenant,
      ]);

      const { rows } = await db.query(
        "SELECT private.accounting_gifts_not_released($1, $2, $3, $4)::int AS gifts",
        [tenant, entity, month(-1), month(0)],
      );

      return readRow(rows[0]).gifts;
    }

    it.each(["with a list", "without a list"])(
      "excludes a fee already booked from a waiting gift %s",
      async (how) => {
        const { org, water, own } = await payoutBooks(db);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 10_000, fund: water },
        ]);

        await processorFor(db, org).pays(
          paidOn(
            LEFT,
            ARRIVED,
            9700,
            how === "with a list" ? {} : { automatic: false, ...UNLISTED },
          ),
          [chargeOf(gift, GIVEN, 10_000, 300)],
        );
        await linkedChecking(db, org);
        const before = waitsIn(await payoutReview(db, org))[0];
        await releaseCosts(db, org);
        await expect(bookedCosts(db, org)).resolves.toHaveLength(1);
        await expect(standingMoney(db, org)).resolves.toStrictEqual([
          { [own]: -300 },
          {},
          {},
        ]);
        expect(before).toStrictEqual([["gift_not_released", 1, 9700]]);
        expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
          ["gift_not_released", 1, 10_000],
        ]);
      },
    );

    it.each([
      ["refund", true],
      ["refund", false],
      ["dispute", true],
      ["dispute", false],
    ] as const)(
      "excludes a fee already booked from a waiting %s (listed %s)",
      async (kind, listed) => {
        const { org, water } = await payoutBooks(db);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 20_000, fund: water },
        ]);

        const charge = chargeOf(gift, GIVEN, 20_000, 0);
        const processor = processorFor(db, org);
        await processor.counts(charge);
        await releaseAll(db, org);

        const movement =
          kind === "refund"
            ? {
                ...refundOf(
                  gift,
                  await refunded(db, org, gift, 10_000, LEFT),
                  LEFT,
                  10_000,
                ),
                fee: 300,
                net: -10_300,
                fee_parts: [
                  { amount: 300, currency: "usd", type: "stripe_fee" },
                ],
              }
            : disputeMoved(
                gift,
                await disputeTold(db, org, gift, {
                  status: "needs_response",
                  on: LEFT,
                  cents: 10_000,
                }),
                LEFT,
                10_000,
                { fee: 300 },
              );

        await processor.pays(
          paidOn(
            ARRIVED,
            BACK,
            9700,
            listed ? {} : { automatic: false, ...UNLISTED },
          ),
          [charge, movement],
        );
        await linkedChecking(db, org);
        const before = waitsIn(await payoutReview(db, org))[0];
        await releaseCosts(db, org);
        await expect(bookedCosts(db, org)).resolves.toHaveLength(1);
        expect(before).toStrictEqual([[`${kind}_not_released`, 1, -10_300]]);
        expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
          [`${kind}_not_released`, 1, -10_000],
        ]);
      },
    );

    it("ends a payout without a list that is 40.00 short, once the loss above the gift is settled", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;

      const { gift, dispute, processor } = await aboveTheGift(
        db,
        books,
        "needs_response",
      );

      await processor.pays(paidOn(AGAIN, AGAIN, 26_000, UNLISTED), []);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["dispute_above_gift", 1, -10_000],
      ]);

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      await releaseRefunds(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["dispute_above_gift", 1, -10_000],
      ]);

      await bookedAsCost(db, org, operating);
      await linkedChecking(db, org);
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
      await releaseAll(db, org);
      await expect(standingMoney(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 30_000, "R1a fund": -4000 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names the later failure in its own month when the charge went in a payout", async () => {
      const { org } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const outside = chargeOn(dayIn(-2, 10), 5000, 0, {
        payment_intent: "pi_outside",
      });

      const failure = failureOfTry(outside, BACK);
      await processor.pays(paidOn(dayIn(-2, 14), dayIn(-2, 16), 5000), [
        outside,
      ]);
      await processor.counts(failure);
      await releaseAll(db, org);
      const earlier = await atTheEndOf(db, org, month(-2));
      expect(earlier.items).not.toContainEqual(
        expect.objectContaining({ id: failure.id }),
      );
      const later = await atTheEndOf(db, org);
      expect(later.items).toContainEqual(
        expect.objectContaining({
          id: failure.id,
          what: "charge_failure",
          state: "not_in_giving",
        }),
      );
    });

    it("ends a payout whose list has a charge from outside Core, and asks again when the provider changes its amount", async () => {
      const { org, water } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const processor = processorFor(db, org);
      const outside = chargeOn(LEFT, 5000, 0, { payment_intent: "pi_outside" });
      const listed = [chargeOf(gift, GIVEN, 10_000, 0), outside];
      await processor.pays(paidOn(ARRIVED, ARRIVED, 15_000), listed);
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["not_in_giving", 1, 5000],
      ]);
      const settled = await onlyMoney(db, org);
      const { id: owed } = await accountFor(db, org, "other_liability");
      const asked = goingTo(settled, "other_liability", owed, water);
      await settledMoney(db, org, asked);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([]);

      await db.query("SAVEPOINT changed");
      await processor.counts({
        ...outside,
        amount: 5100,
        net: 5100,
        sha256: "c".repeat(64),
      });
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
        items: [
          { kind: "payout", what: "payout_left" },
          {
            what: "money_settled",
            amount: 5000,
            difference: -100,
            state: "amount_differs",
          },
        ],
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await settledMoney(db, org, takingMoneyBack(settled));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", 5100, null],
      ]);
      await settledMoney(db, org, asked);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        items: [{ kind: "payout", what: "payout_left" }],
      });
      await db.query("ROLLBACK TO SAVEPOINT changed");

      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(standingMoney(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 15_000 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("ends a payout without a list among whose movements was an adjustment", async () => {
      const { org, water, operating } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const processor = processorFor(db, org);
      await processor.counts(
        chargeOf(gift, GIVEN, 10_000, 0),
        withoutAGift(LEFT, -2500),
      );
      await processor.pays(paidOn(ARRIVED, ARRIVED, 7500, UNLISTED), []);
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["movement_not_ready", 1, -2500],
      ]);
      await bookedAsCost(db, org, operating);
      await linkedChecking(db, org);
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
      await releaseAll(db, org);
      await expect(standingMoney(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, "R1a fund": -2500 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("lets a payout wait whose list has another amount than the one that was settled", async () => {
      const { org, water } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const processor = processorFor(db, org);
      const outside = chargeOn(LEFT, 5000, 0, { payment_intent: "pi_outside" });
      await processor.counts(outside);
      const { id: owed } = await accountFor(db, org, "other_liability");
      await settledMoney(
        db,
        org,
        goingTo(await onlyMoney(db, org), "other_liability", owed, water),
      );
      await processor.pays(paidOn(ARRIVED, ARRIVED, 15_100), [
        chargeOf(gift, GIVEN, 10_000, 0),
        { ...outside, amount: 5100, net: 5100, sha256: "c".repeat(64) },
      ]);
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["amount_differs", 1, 5100],
      ]);
    });

    it("gives the next payout without a list what a person settled after the one before had counted it", async () => {
      const { org, operating } = await payoutBooks(db);
      const processor = processorFor(db, org);
      await processor.counts(withoutAGift(GIVEN, -2500));

      const first = await processor.pays(
        paidOn(LEFT, LEFT, 1000, UNLISTED),
        [],
      );

      const second = await processor.pays(
        paidOn(ARRIVED, ARRIVED, 1000, UNLISTED),
        [],
      );

      await bookedAsCost(db, org, operating);
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        org.tenant,
      ]);

      const { rows } = await db.query(
        `SELECT w.held, jsonb_array_length(w.counted) AS counted
           FROM private.settlement_components AS b, private.settlement_components AS a
          CROSS JOIN LATERAL private.accounting_payout_window(
            $1, $2, $3, a, TRUE, b, TRUE, '{}', '{}', '{}', '[]') AS w
          WHERE b.tenant_id = $1 AND b.component_id = $4
            AND a.tenant_id = $1 AND a.component_id = $5`,
        [org.tenant, org.entity, month(-3), first.id, second.id],
      );

      expect(rows).toStrictEqual([
        { held: [{ fund_id: operating, amount: -2500 }], counted: 1 },
      ]);
    });

    it("still counts a gift as not released when only the loss above it was settled", async () => {
      const { org, water, operating } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      await refunded(db, org, gift, 4000, LEFT);

      const dispute = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 10_000,
        on: ARRIVED,
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      await bookedAsCost(db, org, operating);
      await expect(
        findingOf(db, org, month(-1), "gifts"),
      ).resolves.toMatchObject({ state: "open", items: [{ id: gift.gift }] });
      await expect(notReleased(org)).resolves.toBe(1);
      await released(db, org, {}, month(-1));
      await expect(notReleased(org)).resolves.toBe(0);
    });

    it("ends a payout whose list has a refund that a person settled", async () => {
      const { org, water } = await payoutBooks(db);
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });
      await given(db, { 1: AGENT });

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const other = await giftOn(db, org, GIVEN, [
        { amount: 30_000, fund: water },
      ]);

      await released(db, org, {}, month(-1));
      await plantLaterEntry(db, gift.gift, [
        { accountRole: "agent_gift_liability", side: "debit", cents: 10_000 },
        { accountRole: "processor_clearing", side: "credit", cents: 10_000 },
      ]);
      const refund = await refunded(db, org, gift, 10_000, LEFT);
      await processorFor(db, org).pays(paidOn(ARRIVED, ARRIVED, 30_000), [
        chargeOf(gift, GIVEN, 10_000, 0),
        chargeOf(other, GIVEN, 30_000, 0, 1),
        refundOf(gift, refund, LEFT, 10_000),
      ]);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["refund_not_released", 1, -10_000],
      ]);
      await bookedAsCost(db, org, water);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([]);
    });

    it("keeps the payout and shows the 40 dollars still between the Funds after a new allocation", async () => {
      const books = await payoutBooks(db);
      const { org, operating, water } = books;
      const { processor, listed } = await aboveTheGift(db, books);
      const settled = await onlyMoney(db, org);
      await bookedAsCost(db, org, operating);
      await processor.pays(paidOn(AGAIN, AGAIN, 26_000), listed);
      await linkedChecking(db, org);
      await releaseAll(db, org);

      const paid = await standingMoney(db, org);
      await expect(
        previewedMoney(db, org, takingMoneyBack(settled)),
      ).resolves.toMatchObject({
        refusals: [],
        money: { payout_counted: true },
      });
      await settledMoney(db, org, takingMoneyBack(settled));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", -4000, null],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
      const again = await bookedAsCost(db, org, water);

      await expect(linesOfRelease(db, again)).resolves.toMatchObject([
        { lines: [["expense", "Clean water", 4000], expect.anything()] },
      ]);
      const [clearing, transit, bank] = await standingMoney(db, org);
      expect(clearing).toStrictEqual({
        "Clean water": -4000,
        "R1a fund": 4000,
      });
      expect([transit, bank]).toStrictEqual(paid.slice(1));
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
        found: 1,
        amount: 4000,
        items: [
          {
            kind: "balance",
            what: "processor_clearing",
            state: "balance_differs",
            amount: 0,
            difference: 4000,
          },
        ],
      });
    });

    it.each([
      { told: "nothing new since", amounts: [] },
      {
        told: "another amount and then the first again",
        amounts: [5001, 5000],
      },
    ])(
      "counts a payout once when a person took back whose money it was, and the processor told $told",
      async ({ amounts }) => {
        const { org, water, meals } = await payoutBooks(db);
        const processor = processorFor(db, org);
        const charge = chargeOn(GIVEN, 5000, 0, { payment_intent: null });
        const paid = paidOn(LEFT, ARRIVED, 5000);
        const debit = await processor.pays(paid, [charge]);
        await linkedChecking(db, org);
        const left = await stepOf(db, org, paid.id);
        await settledPayout(db, org, sharing(left.fact, { [meals]: 5000 }));
        const arrived = await stepOf(db, org, paid.id, "payout_arrived");
        await releaseAll(db, org);
        const income = await accountFor(db, org, "other_income");
        await settledMoney(
          db,
          org,
          goingTo(await onlyMoney(db, org), "other_income", income.id, water),
        );
        await settledPayout(db, org, takingBack(arrived.fact));
        await settledPayout(db, org, takingBack(left.fact));
        await releaseAll(db, org);

        for (const [index, cents] of amounts.entries()) {
          await processor.counts({
            ...debit,
            amount: -cents,
            net: -cents,
            sha256: `${index}`.padStart(64, "0"),
          });
        }

        await expect(standingMoney(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 5000 },
        ]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      },
    );

    it("settles a loss of a gift that nothing was left of", async () => {
      const { org, water, operating } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const refund = await refunded(db, org, gift, 5000, LEFT);
      await released(db, org, {}, month(-1));
      await releaseRefunds(db, org);

      const dispute = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 5000,
        on: ARRIVED,
      });

      await processorFor(db, org).counts(
        chargeOf(gift, GIVEN, 5000, 0),
        refundOf(gift, refund, LEFT, 5000),
        disputeMoved(gift, dispute, ARRIVED, 5000),
      );
      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 5000,
        on: ENDED,
        id: dispute,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", -5000, null],
      ]);
      await bookedAsCost(db, org, operating);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it.each(["with a list", "without a list"])(
      "clears just the excess returned before a dispute is lost, %s",
      async (list) => {
        const books = await payoutBooks(db);
        const { org } = books;

        const { gift, dispute, processor, listed } = await aboveTheGift(
          db,
          books,
          "needs_response",
        );

        const back = disputeMoved(gift, dispute, AGAIN, 4000, { back: true });
        await processor.counts(back);

        const held = {
          books: 30_000,
          processor: 30_000,
          explained: {},
          unexplained: 0,
        };

        await expect(settlementOf(db, org)).resolves.toMatchObject({
          decide: { count: 0 },
          open: {
            count: 1,
            rows: [
              {
                above_the_gift: 0,
                funds: [{ fund_id: books.water, amount: 6000 }],
              },
            ],
          },
        });
        expect((await moneyOf(db, org)).there).toStrictEqual(held);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id: dispute,
        });
        await releaseAll(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        expect((await moneyOf(db, org)).there).toStrictEqual(held);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

        const itemized = list === "with a list";

        await processor.pays(
          paidOn(ENDED, ENDED, 30_000, itemized ? {} : UNLISTED),
          itemized ? [...listed, back] : [],
        );

        await linkedChecking(db, org);
        expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
        await releaseAll(db, org);
        await expect(standingMoney(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 30_000 },
        ]);
        expect((await moneyOf(db, org)).there).toStrictEqual({
          books: 0,
          processor: 0,
          explained: {},
          unexplained: 0,
        });
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it.each(["wrong payment", "one cent short", "two returns"])(
      "leaves the excess and a separate credit for Finance when they cannot be paired: %s",
      async (why) => {
        const books = await payoutBooks(db);
        const { org } = books;

        const { gift, other, dispute, processor } = await aboveTheGift(
          db,
          books,
          "needs_response",
        );

        const credit = why === "one cent short" ? 3999 : 4000;

        const back = disputeMoved(gift, dispute, AGAIN, 4000, { back: true });
        await processor.counts(back);

        if (why === "two returns") {
          await processor.counts(
            disputeMoved(gift, dispute, ENDED, 4000, { back: true }),
          );
        }

        if (why === "wrong payment" || why === "one cent short") {
          await processor.counts({
            ...back,
            payment_intent:
              why === "wrong payment" ? other.stage.pi : gift.stage.pi,
            amount: credit,
            net: credit,
            sha256: "c".repeat(64),
          });
        }

        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id: dispute,
        });
        await releaseAll(db, org);
        const waiting = await waitingMoney(db, org);
        expect(waiting).toContainEqual(["excess", -4000, null]);
        expect(waiting).toContainEqual(["movement", credit, null]);
        expect(waiting).toHaveLength(why === "two returns" ? 3 : 2);

        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
        });
      },
    );

    it("shows both sides if a payout took the excess before it came back", async () => {
      const books = await payoutBooks(db);
      const { org } = books;

      const { gift, dispute, processor, listed } = await aboveTheGift(
        db,
        books,
        "needs_response",
      );

      await processor.pays(paidOn(BACK, BACK, 26_000), listed);
      await processor.counts(
        disputeMoved(gift, dispute, AGAIN, 4000, { back: true }),
      );
      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });
      await releaseAll(db, org);
      const waiting = await waitingMoney(db, org);
      expect(waiting).toHaveLength(2);
      expect(waiting).toContainEqual(["excess", -4000, null]);
      expect(waiting).toContainEqual(["movement", 4000, null]);
      expect((await moneyOf(db, org)).there.explained).toStrictEqual({
        dispute_above_gift: [1, -4000],
        not_in_giving: [1, 4000],
        payout_not_released: [1, -26_000],
      });
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
    });

    it("keeps the excess when the credit is in another currency", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { gift, dispute, processor } = await aboveTheGift(db, books);

      await processor.counts({
        ...disputeMoved(gift, dispute, AGAIN, 4000, { back: true }),
        currency: "eur",
      });
      await expect(waitingMoney(db, org)).resolves.toContainEqual([
        "excess",
        -4000,
        null,
      ]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
    });

    it("keeps a return for Finance when a person booked the excess first", async () => {
      const books = await payoutBooks(db);
      const { org, operating } = books;
      const { gift, dispute, processor } = await aboveTheGift(db, books);

      await bookedAsCost(db, org, operating);
      await processor.counts(
        disputeMoved(gift, dispute, dayIn(-1, 26), 4000, { back: true }),
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", 4000, null],
      ]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "open",
      });
    });

    it("clears the month in which a dispute took too much, once it was won in a later one", async () => {
      const { org, water } = await payoutBooks(db);
      const early = dayIn(-2, 10);

      const gift = await giftOn(db, org, early, [
        { amount: 10_000, fund: water },
      ]);

      const refund = await refunded(db, org, gift, 4000, dayIn(-2, 14));

      const dispute = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 10_000,
        on: dayIn(-2, 16),
      });

      const processor = processorFor(db, org);
      await processor.counts(
        chargeOf(gift, early, 10_000, 0),
        refundOf(gift, refund, dayIn(-2, 14), 4000),
        disputeMoved(gift, dispute, dayIn(-2, 16), 10_000),
      );
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toMatchObject({
        found: 1,
        items: [{ what: "dispute_opened", difference: 4000 }],
      });
      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: BACK,
        id: dispute,
      });
      await processor.counts(
        disputeMoved(gift, dispute, BACK, 10_000, { back: true }),
      );
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
      await expect(atTheEndOf(db, org, month(-1))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it("holds what a person booked, took back and booked again for one movement, also when two payouts counted it", async () => {
      const { org, water, meals, teachers } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const paid = async (fund: string, cents: number, date: string) => {
        const gift = await giftOn(db, org, date, [{ amount: cents, fund }]);
        await processor.counts(chargeOf(gift, date, cents, 0));
      };

      await paid(water, 5000, GIVEN);
      await processor.counts(withoutAGift(GIVEN, -1000));
      const money_id = await onlyMoney(db, org);
      await bookedAsCost(db, org, meals, money_id);
      await processor.pays(paidOn(LEFT, LEFT, 4000, UNLISTED), []);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await settledMoney(db, org, takingMoneyBack(money_id));
      await bookedAsCost(db, org, water, money_id);
      await paid(teachers, 2000, BACK);
      await processor.pays(paidOn(AGAIN, AGAIN, 2000, UNLISTED), []);
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const nothing = {
        books: 0,
        processor: 0,
        explained: {},
        unexplained: 0,
      };

      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: nothing,
        onItsWay: nothing,
      });
      await expect(standingMoney(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 4000, "Teacher training": 2000 },
      ]);
    });
  },
);
