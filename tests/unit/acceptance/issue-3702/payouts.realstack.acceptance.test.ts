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
import { callReleases, listOf } from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { balancesOf, chargeOn, releaseCosts } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { lastDay } from "./bank-reconciliation-harness";
import {
  bookedMovements,
  GIVEN,
  LEFT,
  ARRIVED,
  BACK,
  AGAIN,
  onePayout,
  onItsWay,
  atTheBank,
  money,
  bookedSteps,
  chargeOf,
  firstPayout,
  linkedChecking,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  standing,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import { assigned, settleTerms } from "./missionary-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import { released } from "./posted-gifts-harness";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a payout moves each Fund's money from the processor to the bank",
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

    it("books the first payout of the paper figures by Fund, when it left and when it arrived", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid } = await firstPayout(db, books);

      const early = await payoutReview(db, org);
      expect(stepsIn(early)).toStrictEqual([
        [paid.id, "payout_left", "waits", "movements_waiting", 16_702, null],
        [paid.id, "payout_arrived", "waits", "payout_not_left", 16_702, null],
      ]);
      expect(waitsIn(early)).toStrictEqual([
        [
          ["cost_not_released", 1, -200],
          ["gift_not_released", 3, 16_902],
        ],
        [],
      ]);
      expect(early.review_sha256).toBeNull();

      await released(db, org, {}, month(-1));
      await releaseCosts(db, org);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toMatchObject({
        "Clean water": 8500,
        "School meals": 4000,
        "Teacher training": 5000,
      });

      await linkedChecking(db, org);
      const review = await payoutReview(db, org);
      expect(review).toMatchObject({
        outcome: "found",
        month_start: month(-1),
        period_start: month(-1),
        period_state: "open",
        blocks: [],
        stopped_by: null,
        next_after: null,
        may_release: true,
        months: [{ month_start: month(-1), state: "open", payouts: 2 }],
      });
      expect(stepsIn(review)).toStrictEqual([
        [paid.id, "payout_left", "in", null, 16_702, LEFT],
        [paid.id, "payout_arrived", "in", null, 16_702, ARRIVED],
      ]);

      const income = (await balancesOf(db, org)).contribution_income;
      await releasePayouts(db, org);

      const names = await standing(db, org, "bank");
      expect(names).toMatchObject({
        "Clean water": 8500,
        "School meals": 4000,
        "Teacher training": 5000,
      });
      expect(Object.values(names).toSorted((a, b) => a - b)).toStrictEqual([
        -798, 4000, 5000, 8500,
      ]);
      await expect(
        standing(db, org, "processor_clearing"),
      ).resolves.toStrictEqual({});
      await expect(
        standing(db, org, "payout_in_transit"),
      ).resolves.toStrictEqual({});
      expect((await balancesOf(db, org)).contribution_income).toBe(income);
      expect(
        (await bookedSteps(db, org)).map(({ event, date }) => [event, date]),
      ).toStrictEqual([
        ["payout_left", LEFT],
        ["payout_arrived", ARRIVED],
      ]);
      expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
    });

    it("takes the provider's fee from the Fund that bore it", async () => {
      const books = await payoutBooks(db);
      const { own } = books;
      await atTheBank(db, books);

      await expect(bookedSteps(db, books.org)).resolves.toMatchObject([
        {
          event: "payout_left",
          date: LEFT,
          lines: [
            ["payout_in_transit", "Clean water", 6000],
            ["payout_in_transit", own, 3700],
            ["processor_clearing", "Clean water", -6000],
            ["processor_clearing", own, -3700],
          ],
        },
        {
          event: "payout_arrived",
          date: ARRIVED,
          lines: [
            ["bank", "Clean water", 6000],
            ["bank", own, 3700],
            ["payout_in_transit", "Clean water", -6000],
            ["payout_in_transit", own, -3700],
          ],
        },
      ]);
    });

    it("needs no entry for a payment that failed after the provider had counted it", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating, own } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 6000, fund: water },
        { amount: 4000, fund: operating },
      ]);

      const tried = chargeOn(GIVEN, 5000, 40);

      const failed = chargeOn(GIVEN, -5000, 0, {
        type: "payment_failure_refund",
        reporting_category: "charge_failure",
        source_id: tried.source_id,
        payment_intent: tried.payment_intent,
      });

      const paid = paidOn(LEFT, ARRIVED, 9660);
      await processorFor(db, org).pays(paid, [
        chargeOf(gift, GIVEN, 10_000, 300),
        tried,
        failed,
      ]);

      await released(db, org, {}, month(-1));
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["cost_not_released", 2, 14_660],
      ]);
      await releaseCosts(db, org);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 6000, [own]: 3660 },
        {},
      ]);
    });

    it("waits for one gift that nobody has released, and says so", async () => {
      const books = await payoutBooks(db);
      const { org, water, own } = books;
      const { gift, processor } = await onePayout(db, books);
      await bookedMovements(db, org);

      const late = await giftOn(db, org, GIVEN, [
        { amount: 2000, fund: water },
      ]);

      const second = paidOn(AGAIN, AGAIN, 1900);
      await processor.pays(second, [chargeOf(late, GIVEN, 2000, 100)]);
      await releaseCosts(db, org);

      const review = await payoutReview(db, org);
      expect(waitsIn(review)).toContainEqual([["gift_not_released", 1, 1900]]);
      expect(JSON.stringify(review)).not.toContain(gift.gift);
      await released(db, org, {}, month(-1));
      await releasePayouts(db, org);
      await expect(
        standing(db, org, "payout_in_transit"),
      ).resolves.toStrictEqual({
        "Clean water": 8000,
        [own]: 3600,
      });
    });

    it("never takes a movement that another payout took, whether its list says so or not", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { charge, processor } = await onItsWay(db, books);
      const later = paidOn(AGAIN, AGAIN, 9700);
      await processor.pays(later, [charge]);

      const leaves = (reason: string) => [
        later.id,
        "payout_left",
        "waits",
        reason,
        9700,
        null,
      ];

      expect(stepsIn(await payoutReview(db, org))[1]).toStrictEqual(
        leaves("payout_differs"),
      );
      await behindTheGuards(
        db,
        ["private.settlement_snapshots"],
        "UPDATE private.settlement_snapshots SET problems = '{}' WHERE payout_id = $1",
        [later.id],
      );
      const review = await payoutReview(db, org);
      expect(stepsIn(review)[1]).toStrictEqual(leaves("movements_waiting"));
      expect(waitsIn(review)[1]).toStrictEqual([["already_taken", 1, 9700]]);
    });

    it("asks nobody to release the cost of a movement in another currency", async () => {
      const { org, water } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 10_000, fund: water },
      ]);

      const euros = {
        currency: "eur",
        fee_parts: [{ amount: 50, currency: "eur", type: "stripe_fee" }],
      };

      const paid = paidOn(LEFT, ARRIVED, 9700);
      await processorFor(db, org).pays(paid, [
        chargeOf(gift, GIVEN, 10_000, 300),
        chargeOn(GIVEN, 1000, 50, euros, 1),
      ]);
      await behindTheGuards(
        db,
        ["private.settlement_snapshots"],
        "UPDATE private.settlement_snapshots SET problems = '{}' WHERE payout_id = $1",
        [paid.id],
      );
      await releaseAll(db, org);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["other_currency", 1, 950],
      ]);
    });

    it("divides a payout with a missionary's gift by the Fund the gift is booked in, and tells of no worker", async () => {
      const books = await payoutBooks(db);
      const { org, water, own } = books;
      const program = await addFund(db, org, "Field work in Asia");
      const ada = await addMissionary(db, org, "Ada Field");
      const ben = await addMissionary(db, org, "Ben Field");
      await assigned(db, org, { [ada]: program, [ben]: program });

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 7000, missionary: ada },
        { amount: 1000 },
        { amount: 2000, fund: water },
      ]);

      await settleTerms(db, { org, program, ada, ben });

      const paid = paidOn(LEFT, ARRIVED, 9700);
      await processorFor(db, org).pays(paid, [
        chargeOf(gift, GIVEN, 10_000, 300),
      ]);
      await linkedChecking(db, org);
      await bookedMovements(db, org);

      const review = await payoutReview(db, org);
      expect(
        listOf(review.payouts).map(({ shares }) =>
          Object.fromEntries(
            listOf(shares).map(({ fund_name, amount }): [string, unknown] => [
              readText(fund_name),
              amount,
            ]),
          ),
        ),
      ).toStrictEqual(
        [LEFT, ARRIVED].map(() => ({
          "Field work in Asia": 7000,
          "Clean water": 2000,
          [own]: 700,
        })),
      );

      const { data } = await callReleases(
        db,
        org.finance,
        "read_accounting_release",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_release_id: await releasePayouts(db, org),
        },
      );

      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Field work in Asia": 7000, "Clean water": 2000, [own]: 700 },
      ]);

      for (const answer of [review, readRow(data)]) {
        const text = JSON.stringify(answer);
        expect(text).toContain("Field work in Asia");
        expect(text).not.toContain(ada);
        expect(text).not.toContain("Ada Field");
      }
    });

    it("never names a Fund that serves one worker by now", async () => {
      const books = await payoutBooks(db);
      const { org, water, own } = books;
      await onePayout(db, books);
      await bookedMovements(db, org);
      const worker = await addMissionary(db, org, "Ada Field");
      await behindTheGuards(
        db,
        ["public.funds"],
        "UPDATE public.funds SET missionary_id = $2, fund_kind = 'missionary' WHERE id = $1",
        [water, worker],
      );
      const review = await payoutReview(db, org);
      expect(
        Object.fromEntries(
          listOf(listOf(review.payouts)[0]?.shares).map(
            ({ fund_name, amount }) => [amount, fund_name],
          ),
        ),
      ).toStrictEqual({ 6000: null, 3700: own });
      expect(JSON.stringify(review)).not.toContain("Clean water");
      expect(JSON.stringify(review)).not.toContain(worker);
    });

    it("keeps its hands off a payout whose list doesn't add up, and off one by hand after it", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { gift, processor } = await onePayout(db, books);
      const short = paidOn(BACK, AGAIN, 8000);
      await processor.pays(short, [chargeOf(gift, BACK, 9000, 0)]);
      const byHand = paidOn(BACK, AGAIN, 700, { automatic: false });
      await processor.pays(byHand, []);

      const reasons = Object.fromEntries(
        stepsIn(await payoutReview(db, org))
          .filter(([, event]) => event === "payout_left")
          .map((step): [string, unknown] => [readText(step[0]), step[3]]),
      );

      expect(reasons).toMatchObject({
        [short.id]: "payout_differs",
        [byHand.id]: "movements_waiting",
      });
    });

    it("counts what left before the opening, and waits for what the opening doesn't hold", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const processor = processorFor(db, org);
      const before = paidOn(dayIn(-4, 5), dayIn(-4, 7), 4000);
      const across = paidOn(lastDay(-4), dayIn(-3, 2), 5000);
      const after = paidOn(dayIn(-3, 5), dayIn(-3, 7), 1000);
      await processor.pays(before, [chargeOn(dayIn(-4, 2), 4000, 0)]);
      await processor.pays(across, [chargeOn(dayIn(-4, 20), 5000, 0)]);
      await processor.pays(after, [chargeOn(dayIn(-4, 28), 1000, 0)]);
      await linkedChecking(db, org);

      const review = await payoutReview(db, org);
      expect(review.in_the_opening).toBe(1);
      expect(stepsIn(review)).toStrictEqual([
        [
          across.id,
          "payout_arrived",
          "waits",
          "opening_holds_less",
          5000,
          null,
        ],
        [after.id, "payout_left", "waits", "opening_holds_less", 1000, null],
        [after.id, "payout_arrived", "waits", "payout_not_left", 1000, null],
      ]);
    });
  },
);
