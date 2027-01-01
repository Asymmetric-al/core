import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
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
import { listOf } from "../issue-1041/accounting-release-harness";
import {
  dayIn,
  giftOn,
  noonOf,
  refundFailed,
  refunded,
} from "../issue-1091/refunds-harness";
import {
  chargeOn,
  disputeOn,
  providerFeeOn,
  readAgain,
  changed,
  releaseCosts,
} from "../issue-1099/fees-harness";
import { enterAs } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  askMonthEnd,
  atTheBank,
  atTheEndOf,
  bookedMovements,
  booksOpenedWith,
  chargeOf,
  givenBack,
  linkedChecking,
  money,
  onItsWay,
  onePayout,
  paidOn,
  payoutBooks,
  processorFor,
  refundOf,
  releaseAll,
  releasePayouts,
} from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";

const LAST = month(-1);

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const EARLIER = month(-2);

const THEN = dayIn(-2, 10);

const NEXT_DAY = dayIn(-1, 1);

const item = (one: JsonObject): JsonObject => ({
  date: null,
  amount: null,
  currency: null,
  what: null,
  state: null,
  difference: null,
  ...one,
});

const lastDayOf = (start: string) => {
  const next = new Date(`${start}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1, 0);

  return next.toISOString().slice(0, 10);
};

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what of the payment processor keeps a month from closing for good",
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

    const knownUntil = async (
      org: Books,
      balance: string | null,
      payouts: string | null = balance,
    ) => {
      await role(db, null);
      await db.query(
        `UPDATE private.settlement_accounts
            SET complete_until = $2, payouts_complete_until = $3
          WHERE tenant_id = $1 AND provider_account_id = $4`,
        [org.tenant, balance, payouts, org.account],
      );
    };

    const disconnected = async (org: Books) => {
      await role(db, null);
      await db.query(
        `UPDATE public.payment_account_bindings
            SET status = 'disconnected', disconnected_at = clock_timestamp()
          WHERE tenant_id = $1 AND provider_account_ref = $2`,
        [org.tenant, org.account],
      );
    };

    const connectedOn = async (org: Books, at: string) => {
      await role(db, null);
      await db.query(
        "UPDATE public.payment_account_bindings SET created_at = $2 WHERE tenant_id = $1",
        [org.tenant, at],
      );
    };

    const account = (org: Books, state: string, date: string | null) => ({
      state: "open",
      found: 1,
      amount: null,
      items: [item({ kind: "provider_account", id: org.account, state, date })],
    });

    it("finds nothing when every movement is booked and the money is at the bank", async () => {
      const books = await payoutBooks(db);
      await atTheBank(db, books);
      await expect(atTheEndOf(db, books.org)).resolves.toStrictEqual(CLEAR);
    });

    it("finds nothing for an entity that never took payments", async () => {
      const { org } = await payoutBooks(db);
      await expect(
        atTheEndOf(db, org, LAST, randomUUID()),
      ).resolves.toStrictEqual(CLEAR);
    });

    it("answers only in the organization that was entered", async () => {
      const { org } = await payoutBooks(db);
      await enterAs(db, "tenant_guard", randomUUID());
      await expect(askMonthEnd(db, org, LAST)).resolves.toMatchObject({
        ok: false,
        code: "42501",
        message: "accounting_tenant_not_entered",
      });
    });

    it("names an account nobody has read, and one that is read only until a day of the month", async () => {
      const { org } = await payoutBooks(db);
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(
        account(org, "not_read", null),
      );

      await processorFor(db, org).counts();
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const behind = noonOf(dayIn(-1, 20));
      await knownUntil(org, behind);
      const waiting = account(org, "not_read", dayIn(-1, 20));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(waiting);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );

      const after = noonOf(month(0));
      await knownUntil(org, after, behind);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(waiting);
      await knownUntil(org, behind, after);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(waiting);
      await knownUntil(org, after);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("asks for the last second of the month in the time zone of the entity", async () => {
      const { org } = await payoutBooks(db);
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      await processorFor(db, org).counts();
      await db.query(
        "UPDATE public.legal_entities SET tax_time_zone = 'America/Phoenix' WHERE id = $1",
        [org.entity],
      );
      await knownUntil(org, `${NEXT_DAY}T06:59:59Z`);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
        account(org, "not_read", lastDayOf(EARLIER)),
      );
      await knownUntil(org, `${NEXT_DAY}T07:00:00Z`);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
    });

    it("doesn't ask for an account that was connected after the month", async () => {
      const { org } = await payoutBooks(db);
      await connectedOn(org, noonOf(NEXT_DAY));
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(
        account(org, "not_read", null),
      );
    });

    it("lets a disconnected account go that never took a payment", async () => {
      const { org } = await payoutBooks(db);
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      await disconnected(org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      const { stage } = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(
        account(org, "disconnected", null),
      );
      await behindTheGuards(
        db,
        ["public.donations"],
        `UPDATE public.donations SET status = 'failed'
          WHERE stripe_payment_intent_id = '${stage.pi}'`,
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("lets a disconnected account go once it was empty", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      await atTheBank(db, books);
      await knownUntil(org, noonOf(dayIn(-1, 20)));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(
        account(org, "not_read", dayIn(-1, 20)),
      );
      await disconnected(org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it.each([
      ["money stayed there", { status: "paid" }, 1],
      ["a payout is still on its way", { status: "in_transit" }, 0],
    ])(
      "keeps the month open for a disconnected account when %s",
      async (_case, over, extra) => {
        const { org } = await payoutBooks(db);
        await connectedOn(org, noonOf(dayIn(-3, 1)));
        const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
        await processorFor(db, org).pays(
          paidOn(LEFT, ARRIVED, 5000 - extra, over),
          [chargeOf(gift, GIVEN, 5000, 0)],
        );
        await knownUntil(org, noonOf(dayIn(-1, 20)));
        await disconnected(org);
        const { items } = await atTheEndOf(db, org);
        expect(listOf(items)).toContainEqual(
          item({
            kind: "provider_account",
            id: org.account,
            state: "disconnected",
            date: dayIn(-1, 20),
          }),
        );
      },
    );

    it("names a cost of the month until it is booked, and none of the next month", async () => {
      const { org } = await payoutBooks(db);
      const fee = providerFeeOn(THEN, 200);
      await processorFor(db, org).counts(fee, providerFeeOn(NEXT_DAY, 300));
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: null,
        items: [
          item({
            kind: "processor_cost",
            id: fee.id,
            date: THEN,
            amount: 200,
            currency: "usd",
            state: "cost",
          }),
        ],
      });
      await releaseCosts(db, org, { p_month_start: EARLIER });
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "processor_cost", date: NEXT_DAY }],
      });
    });

    it("says how much of a cost is new, and which cost Asym can't judge", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const charge = chargeOf(gift, GIVEN, 5000, 180);
      await processorFor(db, org).counts(charge);
      await bookedMovements(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const euros = providerFeeOn(LEFT, 100);

      const unknown = chargeOn(ARRIVED, -50, 0, {
        type: "climate_order_purchase",
        reporting_category: "climate_order_purchase",
      });

      await readAgain(
        db,
        org,

        changed(charge, 200),
        { ...euros, currency: "eur" },
        unknown,
      );
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 3,
        amount: null,
        items: [
          { id: charge.id, date: GIVEN, amount: 20, state: "cost" },
          {
            id: euros.id,
            amount: 100,
            currency: "eur",
            state: "cost_in_other_currency",
          },
          { id: unknown.id, amount: null, state: "unknown_kind" },
        ],
      });
    });

    it("follows a payout from the processor to the bank, one item for each payout", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid } = await onePayout(db, books);
      await bookedMovements(db, org);

      const payout = {
        kind: "payout",
        id: paid.id,
        amount: 9700,
        currency: "usd",
      };

      await expect(atTheEndOf(db, org)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: null,
        items: [
          item({ ...payout, date: LEFT, what: "payout_left", state: "exact" }),
        ],
      });
      await releasePayouts(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: null,
        items: [item({ ...payout, date: ARRIVED, what: "payout_arrived" })],
      });
      await linkedChecking(db, org);
      await releasePayouts(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names a payout that came back until the return is booked", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, processor } = await atTheBank(db, books);
      await processor.takesBack(paid, BACK);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ id: paid.id, date: BACK, what: "payout_returned" }],
      });
      await releasePayouts(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("stays open for one cent between a payout and its list", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, processor } = await onePayout(db, books, { amount: 9701 });
      await bookedMovements(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: 1,
        items: [
          item({
            kind: "payout",
            id: paid.id,
            date: LEFT,
            amount: 9701,
            currency: "usd",
            what: "payout_left",
            state: "differs",
            difference: 1,
          }),
        ],
      });

      const other = await giftOn(db, org, GIVEN, [{ amount: 2000 }]);
      const short = paidOn(LEFT, ARRIVED, 1998);
      await processor.pays(short, [chargeOf(other, GIVEN, 2000, 0)]);
      const { found, amount, items } = await atTheEndOf(db, org);
      expect([found, amount]).toStrictEqual([2, 3]);
      expect(
        listOf(items).map(({ id, difference }) => [id, difference]),
      ).toStrictEqual(
        expect.arrayContaining([
          [paid.id, 1],
          [short.id, -2],
        ]),
      );
    });

    it("leaves money alone that is still at the processor when the month ends, and its later payout", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      const gift = await giftOn(db, org, THEN, [{ amount: 5000, fund: water }]);
      const charge = chargeOf(gift, THEN, 5000, 180);
      const processor = processorFor(db, org);
      await processor.counts(charge);
      await bookedMovements(db, org, EARLIER);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await processor.pays(paidOn(NEXT_DAY, NEXT_DAY, 4820), [charge]);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        items: [{ kind: "payout", date: NEXT_DAY, state: "exact" }],
      });
    });

    it("lets a month go in which a fee changed after its payout was booked, once the change is booked", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { charge } = await atTheBank(db, books);
      await readAgain(db, org, changed(charge, 320));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "processor_cost", id: charge.id, amount: 20 }],
      });
      await releaseCosts(db, org);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(money(db, org)).resolves.toMatchObject([
        { [own]: -20 },
        {},
        {},
      ]);
    });

    it("finds a booked gift that the processor never counted, or counted with another amount", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const processor = processorFor(db, org);
      await processor.counts();
      await released(db, org, {}, LAST);
      const { items, ...rest } = await atTheEndOf(db, org);
      expect(rest).toStrictEqual({ state: "open", found: 1, amount: 5000 });
      expect(items).toMatchObject([
        {
          kind: "entry",
          date: GIVEN,
          amount: 5000,
          what: "gift_posted",
          state: "not_at_the_processor",
        },
      ]);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await processor.counts(chargeOf(gift, GIVEN, 5001, 0));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 1,
        items: [{ kind: "entry", state: "amount_differs", difference: -1 }],
      });
    });

    it("doesn't doubt a booked gift while its account isn't read to the end of the month", async () => {
      const { org } = await payoutBooks(db);
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      await released(db, org, {}, LAST);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "provider_account" }],
      });
    });

    it("knows a refund and a returned refund at the processor", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const processor = processorFor(db, org);
      await processor.counts(chargeOf(gift, GIVEN, 5000, 0));
      const back = await givenBack(db, org, gift, 1500, LEFT);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 1500,
        items: [
          { what: "refund", amount: -1500, state: "not_at_the_processor" },
        ],
      });
      await processor.counts(back);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);

      const refund = String(back.source_id);
      await refundFailed(db, org, gift, 1500, ARRIVED, refund);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ what: "refund_returned", amount: 1500 }],
      });
      await processor.counts(refundOf(gift, refund, ARRIVED, 1500, true));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it.each([
      {
        name: "a payment that Giving doesn't know",
        moved: chargeOn(GIVEN, 4000, 0),
        state: "not_in_giving",
      },
      {
        name: "a dispute that Giving doesn't know",
        moved: disputeOn(GIVEN, 4000, 0),
        state: "not_in_giving",
      },
      {
        name: "money that was added by hand",
        moved: chargeOn(GIVEN, 4000, 0, {
          type: "topup",
          reporting_category: "topup",
          source_kind: "topup",
          payment_intent: null,
        }),
        state: "movement_not_ready",
      },
    ])("names $name before any payout holds it", async ({ moved, state }) => {
      const { org } = await payoutBooks(db);
      const processor = processorFor(db, org);
      await processor.counts(moved);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: 4000,
        items: [
          item({
            kind: "provider_movement",
            id: moved.id,
            date: GIVEN,
            amount: moved.amount,
            currency: "usd",
            what: moved.reporting_category,
            state,
          }),
        ],
      });
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
      await processor.pays(paidOn(LEFT, ARRIVED, moved.amount), [moved]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "payout", what: "payout_left" }],
      });
    });

    it("doesn't name a payment that failed after the processor had counted it", async () => {
      const { org } = await payoutBooks(db);
      const charge = chargeOn(GIVEN, 4000, 0);
      await processorFor(db, org).counts(
        charge,
        chargeOn(LEFT, -4000, 0, {
          type: "payment_failure_refund",
          reporting_category: "charge_failure",
          source_id: charge.source_id,
          payment_intent: charge.payment_intent,
        }),
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("doesn't take one refund of a gift for another", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const other = refundOf(gift, `re_${"1".repeat(20)}`, LEFT, 1500);
      await processorFor(db, org).counts(chargeOf(gift, GIVEN, 5000, 0), other);
      await givenBack(db, org, gift, 1500, LEFT);
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 2,
        items: [
          { kind: "provider_movement", id: other.id, state: "not_in_giving" },
          { kind: "entry", what: "refund", state: "not_at_the_processor" },
        ],
      });
    });

    it("names a refund at the processor that Giving never heard of", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const refund = refundOf(gift, `re_${"1".repeat(20)}`, LEFT, 1500);
      await processorFor(db, org).counts(
        chargeOf(gift, GIVEN, 5000, 0),
        refund,
      );
      await released(db, org, {}, LAST);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 1500,
        items: [
          { kind: "provider_movement", id: refund.id, state: "not_in_giving" },
        ],
      });
    });

    it("leaves a gift and a refund to their own checks when Giving knows them", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const id = await refunded(db, org, gift, 1500, LEFT);
      await processorFor(db, org).counts(
        chargeOf(gift, GIVEN, 5000, 0),
        refundOf(gift, id, LEFT, 1500),
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("compares the opening balances with what the processor held", async () => {
      const { org } = await booksOpenedWith(db, {
        processor: { water: 4000 },
        transit: { meals: 700 },
      });

      const processor = processorFor(db, org);
      const early = dayIn(-4, 20);
      await processor.counts(chargeOn(early, 3500, 0));

      const difference = {
        kind: "opening",
        id: expect.any(String) as unknown,

        date: dayIn(-3, 1),
        currency: "usd",
        state: "opening_differs",
      };

      await expect(atTheEndOf(db, org, month(-3))).resolves.toStrictEqual({
        state: "open",

        found: 2,

        amount: 1200,
        items: [
          {
            ...difference,
            what: "payout_in_transit",
            amount: 700,
            difference: 700,
          },
          {
            ...difference,
            what: "processor_clearing",
            amount: 4000,
            difference: 500,
          },
        ],
      });

      await processor.counts(chargeOn(early, 500, 0));
      await processor.pays(
        paidOn(dayIn(-4, 27), dayIn(-3, 2), 700, { status: "in_transit" }),
        [chargeOn(early, 700, 0)],
      );
      await expect(atTheEndOf(db, org, month(-3))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it("finds money of the opening at a processor that nobody has connected", async () => {
      const { org } = await booksOpenedWith(db, { processor: { water: 4000 } });
      await connectedOn(org, noonOf(NEXT_DAY));
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toMatchObject({
        found: 1,
        amount: 4000,
        items: [
          {
            kind: "opening",
            what: "processor_clearing",
            difference: 4000,
            state: "opening_differs",
          },
        ],
      });
    });

    it("says that nobody can compare the opening when its account was gone before", async () => {
      const { org } = await booksOpenedWith(db, { processor: { water: 4000 } });
      await connectedOn(org, noonOf(dayIn(-6, 1)));
      const early = dayIn(-5, 10);
      await processorFor(db, org).pays(paidOn(early, dayIn(-5, 12), 900), [
        chargeOn(early, 900, 0),
      ]);
      await knownUntil(org, noonOf(dayIn(-5, 20)));
      await disconnected(org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: null,
        items: [
          {
            kind: "opening",
            what: "processor_clearing",
            amount: 4000,
            difference: null,
            state: "opening_not_read",
          },
        ],
      });
    });

    it("D-18 cancels the later failure with the payment when the opening held none of it", async () => {
      const { org } = await booksOpenedWith(db, { processor: { water: 900 } });
      const early = dayIn(-4, 20);
      const undecided = chargeOn(early, 600, 0);
      await processorFor(db, org).counts(
        chargeOn(early, 950, 50),
        undecided,
        chargeOn(dayIn(-3, 4), -600, 0, {
          type: "payment_failure_refund",
          reporting_category: "charge_failure",
          source_id: undecided.source_id,
          payment_intent: undecided.payment_intent,
        }),
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names a payment that failed after its gift was posted", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const charge = chargeOf(gift, GIVEN, 5000, 0);

      const failure = chargeOn(LEFT, -5000, 0, {
        type: "payment_failure_refund",

        reporting_category: "charge_failure",

        source_id: charge.source_id,
        payment_intent: charge.payment_intent,
      });

      const processor = processorFor(db, org);

      await processor.counts(charge, failure);
      await released(db, org, {}, LAST);

      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          {
            kind: "provider_movement",
            id: failure.id,
            state: "payment_failed",
          },
        ],
      });
      await processor.counts(chargeOf(gift, LEFT, 5000, 0));
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names a transfer to the bank that the list of payouts doesn't have", async () => {
      const { org } = await payoutBooks(db);

      const sent = chargeOn(LEFT, -900, 0, {
        type: "payout",

        reporting_category: "payout",

        source_id: `po_${"1".repeat(20)}`,

        source_kind: "payout",
        payment_intent: null,
      });

      await processorFor(db, org).counts(chargeOn(GIVEN, 0, 0), sent);

      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,

        items: [
          { kind: "provider_movement", id: sent.id, state: "payout_not_read" },
        ],
      });
    });

    it("adds up nothing when a difference is in another currency", async () => {
      const { org } = await payoutBooks(db);
      await processorFor(db, org).counts(
        chargeOn(GIVEN, 4000, 0),
        chargeOn(GIVEN, 3000, 0, { currency: "eur" }),
      );
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 2,
        amount: null,
      });
    });

    it("leaves test payments out where only real ones count", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await connectedOn(org, noonOf(dayIn(-3, 1)));
      const { processor } = await onePayout(db, books);
      await processor.counts(
        providerFeeOn(GIVEN, 200),
        chargeOn(GIVEN, 4000, 0),
      );
      await knownUntil(org, noonOf(dayIn(-1, 20)));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({ found: 5 });
      await db.query("UPDATE platform.environment SET kind = 'production'");
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("counts everything and names twenty", async () => {
      const { org } = await payoutBooks(db);
      await processorFor(db, org).counts(
        ...Array.from({ length: 25 }, (_, index) =>
          providerFeeOn(GIVEN, 100 + index, index),
        ),
      );
      const { found, items } = await atTheEndOf(db, org);
      expect(found).toBe(25);
      expect(listOf(items).map(({ amount }) => amount)).toStrictEqual(
        Array.from({ length: 20 }, (_, index) => 100 + index),
      );
    });

    it("says that a payout is on its way only when the processor doesn't say it arrived", async () => {
      const books = await payoutBooks(db);
      const { paid, processor } = await onItsWay(db, books);
      await processor.says(paid, { status: "in_transit" });
      await expect(atTheEndOf(db, books.org)).resolves.toStrictEqual(CLEAR);
    });
  },
);
