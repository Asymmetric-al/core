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

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  copyWithTermsOwner,
  effectsKit,
  TERMS_OWNER,
} from "../issue-1041/accounting-effects-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  dayIn,
  giftOn,
  refundBooks,
  withoutTheRight,
} from "../issue-1091/refunds-harness";
import {
  chargeOn,
  confirmFeeRule,
  feeRule,
  providerFeeOn,
  releaseCosts,
} from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
} from "../issue-2681/wp8a-rest2a-harness";
import { LINES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import { ledgerDefinitions } from "./ledger-definitions";
import {
  settledPayout,
  sharing,
  stepOf,
  takingBack,
  withUnknownMoney,
} from "./payouts-by-hand-harness";
import {
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheBank,
  bookedMovements,
  booksOpenedWith,
  chargeOf,
  fundsOf,
  linkedChecking,
  onItsWay,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  secondAccount,
  waitsIn,
} from "./payouts-harness";
import { released, sqlOf } from "./posted-gifts-harness";
import {
  PROCESSOR_MONEY_MIGRATION,
  askMoney,
  inBooks,
  leftUnexplained,
  moneyByFund,
  moneyOf,
} from "./processor-money-harness";
import { behindTheGuards } from "./restore-check-harness";

const BEFORE = dayIn(-4, 28);

const EARLY = dayIn(-3, 5);

const EARLY_THERE = dayIn(-3, 7);

const same = (amount: number) => ({
  books: amount,
  processor: amount,
  explained: {},
  unexplained: 0,
});

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what stands at the payment processor",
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

    it("keeps the charge outside Giving separate from its fee before and after booking it", async () => {
      const { org, water, operating } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 7407, fund: water },
        { amount: 4938, fund: operating },
      ]);

      await processorFor(db, org).pays(
        paidOn(LEFT, ARRIVED, 13_868, {
          automatic: false,
          reconciliation_status: "not_applicable",
        }),
        [chargeOf(gift, GIVEN, 12_345, 388), chargeOn(GIVEN, 1999, 88, {}, 1)],
      );

      const checkCharge = async () => {
        expect(waitsIn(await payoutReview(db, org))[0]).toContainEqual([
          "not_in_giving",
          1,
          1999,
        ]);
        await expect(moneyOf(db, org)).resolves.toMatchObject({
          there: { explained: { not_in_giving: [1, 1999] }, unexplained: 0 },
        });
      };

      await checkCharge();
      await bookedMovements(db, org);
      await checkCharge();
    });

    it("names what makes the difference at each step from a gift to the bank", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid } = await onePayout(db, books);

      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: {
          books: 0,
          processor: 0,
          explained: {
            gift_not_released: [1, 9700],
            payout_not_released: [1, -9700],
          },
          unexplained: 0,
        },
        onItsWay: same(0),
      });

      await released(db, org, {}, month(-1));
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 10_000,
          explained: {
            cost_not_released: [1, -300],
            payout_not_released: [1, -9700],
          },
        },
      });
      await expect(moneyByFund(db, org)).resolves.toStrictEqual({
        "Clean water": [6000, 0],
        [own]: [4000, 0],
      });

      await releaseCosts(db, org, { p_month_start: month(-1) });
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 9700,
          explained: { payout_not_released: [1, -9700] },
        },
      });

      await releasePayouts(db, org);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(0),
        onItsWay: {
          books: 9700,
          processor: 0,
          explained: { arrival_not_released: [1, -9700] },
          unexplained: 0,
        },
      });
      await expect(moneyByFund(db, org)).resolves.toStrictEqual({
        "Clean water": [0, 6000],
        [own]: [0, 3700],
      });
      await expect(inBooks(db, org, paid.id)).resolves.toStrictEqual({
        opening: null,
        steps: [["payout_left", LEFT, false]],
      });

      await linkedChecking(db, org);
      await releasePayouts(db, org);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(0),
        onItsWay: same(0),
      });
      await expect(moneyByFund(db, org)).resolves.toStrictEqual({});
      await expect(inBooks(db, org, paid.id)).resolves.toStrictEqual({
        opening: null,
        steps: [
          ["payout_left", LEFT, false],
          ["payout_arrived", ARRIVED, false],
        ],
      });
    });

    it.each([
      ["arrived", dayIn(-4, 7), "bank"],
      ["was to arrive after they opened", dayIn(-3, 2), "payout_in_transit"],
    ])(
      "shows a payout that left, %s and came back before the books opened as money at the processor",
      async (_, arrives, opening) => {
        const { org } = await booksOpenedWith(db, {
          processor: { water: 3000 },
        });

        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-4, 5), arrives, 3000);
        await processor.pays(paid, [chargeOn(dayIn(-4, 2), 3000, 0)]);
        await expect(inBooks(db, org, paid.id)).resolves.toMatchObject({
          opening,
        });
        await processor.takesBack(paid, dayIn(-4, 10));
        await expect(moneyOf(db, org)).resolves.toStrictEqual({
          there: same(3000),
          onItsWay: same(0),
        });
        await expect(inBooks(db, org, paid.id)).resolves.toStrictEqual({
          opening: "processor_clearing",
          steps: [],
        });
      },
    );

    it("shows a payout that is on its way, and one that came back", async () => {
      const books = await payoutBooks(db);
      const { org, water, own } = books;

      const { paid, processor } = await onePayout(db, books, {
        status: "in_transit",
      });

      const next = await giftOn(db, org, BACK, [{ amount: 2500, fund: water }]);
      await processor.counts(chargeOf(next, BACK, 2500, 100, 1));
      await releaseAll(db, org);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(2400),
        onItsWay: same(9700),
      });
      await expect(moneyByFund(db, org)).resolves.toStrictEqual({
        "Clean water": [2500, 6000],
        [own]: [-100, 3700],
      });

      await processor.takesBack(paid, BACK);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: {
          books: 2400,
          processor: 12_100,
          explained: { payout_not_released: [1, 9700] },
          unexplained: 0,
        },
        onItsWay: {
          books: 9700,
          processor: 0,
          explained: { return_not_released: [1, -9700] },
          unexplained: 0,
        },
      });

      await releaseAll(db, org);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(12_100),
        onItsWay: same(0),
      });
    });

    it("adds two accounts at the processor together", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await onItsWay(db, books);
      const there = processorFor(db, await secondAccount(db, org));
      await there.counts(providerFeeOn(GIVEN, 300));
      await expect(askMoney(db, org)).resolves.toMatchObject({ accounts: 2 });
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 0,
          processor: -300,
          explained: { cost_not_released: [1, -300] },
          unexplained: 0,
        },
      });
    });

    it("says nothing for the processor while its records don't reach the opening", async () => {
      const books = await booksOpenedWith(db, { processor: { water: 4000 } });
      const unread = { processor: null, explained: {}, unexplained: null };
      await expect(askMoney(db, books.org)).resolves.toMatchObject({
        known_until: null,
      });
      await expect(moneyOf(db, books.org)).resolves.toStrictEqual({
        there: { ...unread, books: 4000 },
        onItsWay: { ...unread, books: 0 },
      });
      await expect(moneyByFund(db, books.org)).resolves.toStrictEqual({
        "Clean water": [4000, 0],
      });
    });

    it("names opening balances that differ from the processor's records", async () => {
      const books = await booksOpenedWith(db, {
        processor: { water: 9000 },
        transit: { meals: 500 },
      });

      const { org } = books;
      await processorFor(db, org).counts(chargeOn(BEFORE, 10_000, 300));

      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: {
          books: 9000,
          processor: 9700,
          explained: { opening_differs: [1, 700] },
          unexplained: 0,
        },
        onItsWay: {
          books: 500,
          processor: 0,
          explained: { opening_differs: [1, -500] },
          unexplained: 0,
        },
      });
    });

    it("counts a bank debit that began before the opening and succeeded after it", async () => {
      const books = await booksOpenedWith(db, { processor: { meals: 700 } });
      const { org, water } = books;

      const gift = await giftOn(db, org, dayIn(-3, 3), [
        { amount: 10_000, fund: water },
      ]);

      await processorFor(db, org).counts(chargeOn(BEFORE, 700, 0), {
        ...chargeOf(gift, BEFORE, 10_000, 80),
        type: "payment",
      });
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 700,
          processor: 10_620,
          explained: { gift_not_released: [1, 9920] },
          unexplained: 0,
        },
      });
      await releaseAll(db, org);
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: same(10_620),
      });
    });

    it("counts no movement and no payout in another currency", async () => {
      const books = await payoutBooks(db);
      const { org } = books;

      const { processor } = await onePayout(db, books, {
        status: "in_transit",
      });

      await releaseAll(db, org);
      const euros = { currency: "eur" };

      const debit = await processor.pays(
        paidOn(LEFT, ARRIVED, 700, { ...euros, status: "in_transit" }),
        [chargeOn(GIVEN, 800, 0, euros, 1)],
      );

      await processor.counts({ ...debit, ...euros });
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(0),
        onItsWay: same(9700),
      });
    });

    it("names an entry whose money the processor never counted", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      await onItsWay(db, books);
      await giftOn(db, org, BACK, [{ amount: 1500, fund: water }]);
      await released(db, org, {}, month(-1));
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 1500,
          processor: 0,
          explained: { not_at_the_processor: [1, -1500] },
          unexplained: 0,
        },
      });
    });

    it("tells which account of the opening balances holds a payout", async () => {
      const books = await booksOpenedWith(db, {
        processor: { water: 1000 },
        transit: { water: 4000 },
      });

      const { org } = books;
      const processor = processorFor(db, org);
      const arrived = paidOn(dayIn(-4, 5), dayIn(-4, 7), 3000);
      const across = paidOn(BEFORE, EARLY_THERE, 4000);
      const after = paidOn(EARLY, EARLY_THERE, 1000);
      await processor.pays(arrived, [chargeOn(dayIn(-4, 2), 3000, 0)]);
      await processor.pays(across, [chargeOn(dayIn(-4, 20), 4000, 0, {}, 1)]);
      await processor.pays(after, [chargeOn(dayIn(-4, 21), 1000, 0, {}, 2)]);

      const told = async () => [
        await inBooks(db, org, arrived.id),
        await inBooks(db, org, across.id),
        await inBooks(db, org, after.id),
      ];

      await expect(told()).resolves.toStrictEqual([
        { opening: "bank", steps: [] },
        { opening: "payout_in_transit", steps: [] },
        { opening: null, steps: [] },
      ]);
      await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);

      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(told()).resolves.toMatchObject([
        { steps: [] },
        { steps: [["payout_arrived", EARLY_THERE, false]] },
        {
          steps: [
            ["payout_left", EARLY, false],
            ["payout_arrived", EARLY_THERE, false],
          ],
        },
      ]);
      await expect(moneyOf(db, org)).resolves.toStrictEqual({
        there: same(0),
        onItsWay: same(0),
      });
    });

    it("keeps a payout that the opening balances can't hold out of them", async () => {
      const books = await booksOpenedWith(db, { transit: { water: 4000 } });
      const { org } = books;
      const processor = processorFor(db, org);
      const across = paidOn(BEFORE, EARLY_THERE, 4000);
      const euros = paidOn(BEFORE, EARLY_THERE, 700, { currency: "eur" });
      const nothing = paidOn(BEFORE, EARLY_THERE, 0);
      await processor.pays(across, [chargeOn(dayIn(-4, 20), 4000, 0)]);
      await processor.pays(euros, [
        chargeOn(dayIn(-4, 20), 700, 0, { currency: "eur" }, 1),
      ]);
      await processor.pays(nothing, []);

      const told = async () => [
        await inBooks(db, org, across.id),
        await inBooks(db, org, euros.id),
        await inBooks(db, org, nothing.id),
      ];

      const outside = { opening: null, steps: [] };
      await expect(told()).resolves.toStrictEqual([
        { opening: "payout_in_transit", steps: [] },
        outside,
        outside,
      ]);

      await db.query("UPDATE platform.environment SET kind = 'production'");
      await expect(inBooks(db, org, across.id)).resolves.toStrictEqual(outside);
    });

    it("keeps money that Giving doesn't know in view, also after a person said whose it is", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, fact, shares } = await withUnknownMoney(db, books);

      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: 9700,
          processor: 0,
          explained: {
            not_in_giving: [1, 2000],
            payout_not_released: [1, -11_700],
          },
          unexplained: 0,
        },
      });

      await settledPayout(db, org, sharing(fact, shares));
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: {
          books: -2000,
          processor: 0,
          explained: { not_in_giving: [1, 2000] },
          unexplained: 0,
        },
      });
      await expect(inBooks(db, org, paid.id)).resolves.toStrictEqual({
        opening: null,
        steps: [["payout_left", LEFT, true]],
      });

      await settledPayout(db, org, takingBack(fact));
      await expect(inBooks(db, org, paid.id)).resolves.toStrictEqual({
        opening: null,
        steps: [],
      });
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        there: { books: 9700, unexplained: 0 },
      });
      const again = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(again.fact, shares));
      await expect(inBooks(db, org, paid.id)).resolves.toMatchObject({
        steps: [["payout_left", LEFT, true]],
      });
    });

    it.each([
      ["cent too many", "debit_amount + 1", 9701, -1],
      ["Fund's share missing", "debit_amount - 5999", 3701, 5999],
    ])(
      "says that it can't explain a %s in a gift's entry",
      async (_name, amount, held, unexplained) => {
        const books = await payoutBooks(db);
        const { org } = books;
        await onePayout(db, books);
        await bookedMovements(db, org);
        await behindTheGuards(
          db,
          [LINES],
          `UPDATE ${LINES} SET debit_amount = ${amount}
          WHERE tenant_id = $1 AND account_role = 'processor_clearing' AND debit_amount = 6000`,
          [org.tenant],
        );
        await expect(moneyOf(db, org)).resolves.toMatchObject({
          there: {
            books: held,
            processor: 0,
            explained: { payout_not_released: [1, -9700] },
            unexplained,
          },
        });
      },
    );

    it("never names a Fund that serves one worker by now", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      await onItsWay(db, books);
      const worker = await addMissionary(db, org, "Ada Field");
      await behindTheGuards(
        db,
        ["public.funds"],
        "UPDATE public.funds SET missionary_id = $2, fund_kind = 'missionary' WHERE id = $1",
        [water, worker],
      );
      const told = await askMoney(db, org);
      expect(JSON.stringify(told)).not.toContain("Clean water");
      expect(JSON.stringify(told)).not.toContain(worker);
      await expect(moneyByFund(db, org)).resolves.toMatchObject({
        null: [0, 6000],
      });
    });

    it("answers who may see the books, for their own organization, once the books are kept in Asym", async () => {
      const ours = await payoutBooks(db);
      const theirs = await payoutBooks(db);
      const { paid } = await atTheBank(db, ours);

      await expect(
        askMoney(db, ours.org, theirs.org.finance),
      ).resolves.toStrictEqual({ error: "42501" });
      await expect(
        askMoney(db, theirs.org, theirs.org.finance, ours.org.entity),
      ).resolves.toMatchObject({ outcome: "not_found" });

      const waiting = await effectsKit(db).books({
        confirmed: false,
        ready: true,
      });

      await grantAllEntities(db, waiting.admin);
      await expect(askMoney(db, waiting)).resolves.not.toHaveProperty("there");
      const elsewhere = paidOn(LEFT, ARRIVED, 5000);
      await processorFor(db, waiting).pays(elsewhere, [
        chargeOn(GIVEN, 5000, 0),
      ]);
      await expect(inBooks(db, waiting, elsewhere.id)).resolves.toBeNull();

      await withoutTheRight(db, "staff_finance", "accounting.view");
      await expect(askMoney(db, ours.org)).resolves.toStrictEqual({
        error: "42501",
      });
      expect(paid.amount).toBe(9700);
    });

    it("keeps the settlement evidence when books already hold a gift", async () => {
      const books = await payoutBooks(db);
      await onePayout(db, books);
      await bookedMovements(db, books.org);
      const before = await moneyOf(db, books.org);

      const settlement = filesFrom(
        "20270357367008_al3702_settle_processor_money.sql",
      );

      await expect(
        attempt(db, undoing(settlement).map(sqlOf).join("\n")),
      ).resolves.toMatchObject({
        ok: false,
        code: "23514",
        message: "the books hold gifts or entries; repair forward instead",
      });
      await expect(moneyOf(db, books.org)).resolves.toStrictEqual(before);
    });

    it("goes back and forward while the books are kept", async () => {
      const later = filesFrom(PROCESSOR_MONEY_MIGRATION).slice(1);
      await db.query([...undoing(later).map(sqlOf), TERMS_OWNER].join("\n"));
      const org = await refundBooks(db);
      await expect(
        confirmFeeRule(db, org, feeRule(org), {
          processor_fee_fund: "general_fund",
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await onePayout(db, await fundsOf(db, org));
      await bookedMovements(db, org);
      const now = await ledgerDefinitions(db);
      const before = await moneyOf(db, org);
      await db.query(sqlOf(`rollback_${PROCESSOR_MONEY_MIGRATION}`));
      expect(JSON.stringify(await ledgerDefinitions(db))).not.toMatch(
        /processor_money|payout_in_books/u,
      );
      await db.query(sqlOf(PROCESSOR_MONEY_MIGRATION));
      await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
      await expect(moneyOf(db, org)).resolves.toStrictEqual(before);
    });
  },
);
