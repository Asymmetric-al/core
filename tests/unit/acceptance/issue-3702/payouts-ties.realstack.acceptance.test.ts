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
  noonOf,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { chargeOn, providerFeeOn } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { LINES as ENTRY_LINES } from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { givingKit } from "./openings-harness";
import {
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheBank,
  atTheEndOf,
  bookedMovements,
  booksOpenedWith,
  chargeOf,
  linkedChecking,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  releaseAll,
  standing,
  waitsIn,
} from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const BEFORE_THE_BOOKS = dayIn(-4, 28);

const AT_THE_EDGE = dayIn(-2, 28);

const NEXT_DAY = dayIn(-1, 1);

const EARLIER = month(-2);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a month is clear only when the books and the processor agree on the money",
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

    const failureOfCharge = (
      charge: ReturnType<typeof chargeOf>,
      date: string,
      payment = charge.payment_intent,
    ) =>
      chargeOn(date, -charge.amount, 0, {
        type: "payment_failure_refund",
        reporting_category: "charge_failure",
        source_id: charge.source_id,
        payment_intent: payment,
      });

    const unposted = async (org: Books, day: string, amount = 5000) => ({
      stage: await givingKit(db).given(org, noonOf(day), [
        { amount, fund: org.fund },
      ]),
    });

    const standsAt = async (
      { stage }: Pick<Gift, "stage">,
      status: string,
      date: string | null,
    ) =>
      await behindTheGuards(
        db,
        ["public.donations", "public.staged_gifts"],
        `WITH d AS (
           UPDATE public.donations SET status = $2
            WHERE stripe_payment_intent_id = $1 RETURNING id
         )
         UPDATE public.staged_gifts AS s SET gift_date = $3 FROM d WHERE s.donation_id = d.id`,
        [stage.pi, status, date],
      );

    it("names money that was at the processor when the books opened with nothing", async () => {
      const { org } = await payoutBooks(db);
      await processorFor(db, org).counts(
        chargeOn(BEFORE_THE_BOOKS, 10_000, 700),
      );

      for (const start of [month(-3), EARLIER, month(-1)]) {
        await expect(atTheEndOf(db, org, start)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 9300,
          items: [
            {
              kind: "opening",
              id: org.entity,
              what: "processor_clearing",
              amount: 0,
              difference: -9300,
              state: "opening_differs",
            },
          ],
        });
      }
    });

    it("names a failed payment also when its failure doesn't say which payment it was", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const charge = chargeOf(gift, GIVEN, 5000, 0);
      const failure = failureOfCharge(charge, LEFT, null);
      await processorFor(db, org).counts(charge, failure);
      await released(db, org, {}, month(-1));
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
    });

    it("names a posted gift once when every try of its payment failed, and books no payout that holds them", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const first = chargeOf(gift, GIVEN, 5000, 0);
      const second = chargeOf(gift, LEFT, 5000, 0);
      const last = failureOfCharge(second, ARRIVED);
      const tries = [first, failureOfCharge(first, LEFT), second, last];
      const processor = processorFor(db, org);
      await processor.counts(...tries);
      await released(db, org, {}, month(-1));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          { kind: "provider_movement", id: last.id, state: "payment_failed" },
        ],
      });

      const other = await giftOn(db, org, GIVEN, [{ amount: 2000 }]);
      await processor.pays(paidOn(BACK, BACK, 2000), [
        ...tries,
        chargeOf(other, GIVEN, 2000, 0),
      ]);
      await released(db, org, {}, month(-1));
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["payment_failed", 4, 0],
      ]);
    });

    it("names a failure only from the month in which no try of its payment stands any more", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, dayIn(-2, 12), [{ amount: 5000 }]);
      const first = chargeOf(gift, dayIn(-2, 8), 5000, 0);
      const second = chargeOf(gift, dayIn(-2, 12), 5000, 0);
      const last = failureOfCharge(second, GIVEN);
      await processorFor(db, org).counts(
        first,
        failureOfCharge(first, dayIn(-2, 10)),
        second,
        last,
      );
      await released(db, org, {}, EARLIER);
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [{ id: last.id, state: "payment_failed" }],
      });
    });

    it("doesn't doubt a gift whose first try failed and left while the good one is still at the processor", async () => {
      const { org } = await payoutBooks(db);
      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const other = await giftOn(db, org, GIVEN, [{ amount: 2000 }]);
      const first = chargeOf(gift, GIVEN, 5000, 0);
      const good = chargeOf(gift, ARRIVED, 5000, 0);
      const processor = processorFor(db, org);
      await processor.counts(good);
      await processor.pays(paidOn(ARRIVED, ARRIVED, 2000), [
        first,
        failureOfCharge(first, LEFT),
        chargeOf(other, GIVEN, 2000, 0),
      ]);
      await releaseAll(db, org);
      const answer = await atTheEndOf(db, org);
      expect(answer).toMatchObject({
        found: 1,
        items: [{ kind: "payout", what: "payout_arrived" }],
      });
    });

    it("names a payment whose gift is still in intake, and lets go one that is still on its way", async () => {
      const { org } = await payoutBooks(db);
      const gift = await unposted(org, GIVEN);
      const charge = chargeOf(gift, GIVEN, 5000, 0);
      await processorFor(db, org).counts(charge);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          {
            kind: "provider_movement",
            id: charge.id,
            amount: 5000,
            state: "gift_not_posted",
          },
        ],
      });
      await standsAt(gift, "processing", null);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names what is left of a payment in intake at the try that went well, until all of it was given back", async () => {
      const { org } = await payoutBooks(db);
      const gift = await unposted(org, GIVEN);
      const first = chargeOf(gift, GIVEN, 5000, 0);
      const good = chargeOf(gift, LEFT, 5000, 0);
      const processor = processorFor(db, org);
      const tries = [first, failureOfCharge(first, GIVEN, null), good];

      const givesBack = async (cents: number) => {
        const { id } = await givingKit(db).refund(org, gift.stage, {
          status: "succeeded",
          cents,
          at: noonOf(ARRIVED),
          created: noonOf(ARRIVED),
        });

        tries.push(refundOf(gift, id, ARRIVED, cents));
        await processor.counts(...tries);
      };

      await givesBack(2000);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 3000,
        items: [{ id: good.id, amount: 5000, state: "gift_not_posted" }],
      });
      await givesBack(3000);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("names a refund of money that the opening holds and that never became a gift", async () => {
      const { org } = await booksOpenedWith(db, {
        processor: { operating: 5000 },
      });

      const gift = await unposted(org, BEFORE_THE_BOOKS);

      const { id } = await givingKit(db).refund(org, gift.stage, {
        status: "succeeded",
        cents: 5000,
        at: noonOf(GIVEN),
        created: noonOf(GIVEN),
      });

      const back = refundOf(gift, id, GIVEN, 5000);
      await processorFor(db, org).counts(
        chargeOf(gift, BEFORE_THE_BOOKS, 5000, 0),
        back,
      );
      await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 5000,
        items: [
          {
            kind: "provider_movement",
            id: back.id,
            state: "before_the_opening",
          },
        ],
      });
    });

    it("keeps the month open for an account that took a payment after it was last read", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await role(db, null);
      await db.query(
        "UPDATE public.payment_account_bindings SET created_at = $2 WHERE tenant_id = $1",
        [org.tenant, noonOf(dayIn(-3, 1))],
      );
      await atTheBank(db, books);
      await db.query(
        `UPDATE private.settlement_accounts
            SET complete_until = $2, payouts_complete_until = $2
          WHERE tenant_id = $1`,
        [org.tenant, noonOf(dayIn(-1, 17))],
      );
      await db.query(
        `UPDATE public.payment_account_bindings
            SET status = 'disconnected', disconnected_at = clock_timestamp()
          WHERE tenant_id = $1`,
        [org.tenant],
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await giftOn(db, org, BACK, [{ amount: 5000 }]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "provider_account", state: "disconnected" }],
      });
    });

    it("goes by the balance of the processor when a later record of a movement says something else", async () => {
      const { org } = await booksOpenedWith(db, {
        processor: { operating: 2700 },
      });

      const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
      const charge = chargeOf(gift, GIVEN, 5000, 0);
      const before = chargeOn(BEFORE_THE_BOOKS, 2700, 0);
      await processorFor(db, org).counts(charge, before);
      await released(db, org, {}, month(-1));
      await behindTheGuards(
        db,
        ["private.settlement_components"],
        `INSERT INTO private.settlement_components
         SELECT x.* FROM private.settlement_components AS c
          CROSS JOIN LATERAL jsonb_populate_record(c, jsonb_build_object(
            'revision', c.revision + 1, 'payment_intent_id', NULL, 'from_balance', false,
            'amount', c.amount + 100, 'net', c.net + 100)) AS x
          WHERE c.component_id = ANY ($1)`,
        [[charge.id, before.id]],
      );
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    describe("the two totals", () => {
      it("finds a difference that no single entry or movement shows", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await atTheBank(db, books);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await behindTheGuards(
          db,
          [ENTRY_LINES],
          `UPDATE ${ENTRY_LINES} AS l SET debit_amount = l.debit_amount + 25
             FROM private.accounting_entries AS e
             JOIN private.accounting_posting_intents AS i ON i.id = e.posting_intent_id
            WHERE e.tenant_id = $1 AND l.entry_id = e.id AND i.source_event = 'gift_posted'
              AND l.account_role = 'processor_clearing' AND l.debit_amount = 6000`,
          [org.tenant],
        );
        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 25,
          items: [
            {
              kind: "balance",
              id: org.entity,
              what: "processor_clearing",
              amount: 25,
              currency: "usd",
              difference: 25,
              state: "balance_differs",
            },
          ],
        });
      });

      it("allows for a bank debit that the processor counts in one month and Giving in the next", async () => {
        const { org } = await payoutBooks(db);
        const gift = await giftOn(db, org, dayIn(-1, 3), [{ amount: 5000 }]);
        await processorFor(db, org).counts(
          chargeOf(gift, AT_THE_EDGE, 5000, 80),
        );
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
          CLEAR,
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("allows for a gift of the last day that the processor counts on the next", async () => {
        const { org } = await payoutBooks(db);
        const gift = await giftOn(db, org, AT_THE_EDGE, [{ amount: 5000 }]);
        await processorFor(db, org).counts(chargeOf(gift, NEXT_DAY, 5000, 80));
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
          CLEAR,
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("allows for a refund and costs that are booked after their month has closed", async () => {
        const { org } = await payoutBooks(db);
        const day = dayIn(-2, 10);
        const gift = await giftOn(db, org, day, [{ amount: 5000 }]);
        const refund = await refunded(db, org, gift, 1500, dayIn(-2, 12));
        await processorFor(db, org).counts(
          chargeOf(gift, day, 5000, 80),
          refundOf(gift, refund, dayIn(-2, 12), 1500),
          providerFeeOn(day, 40),
        );
        await released(db, org, {}, EARLIER);
        await softClose(db, org, month(-3), EARLIER);
        await hardClose(db, org, month(-3), EARLIER);
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toMatchObject({
          found: 2,
          items: [{ kind: "processor_cost" }, { kind: "processor_cost" }],
        });
        await releaseAll(db, org);
        expect(
          Object.values(await standing(db, org, "processor_clearing")),
        ).toStrictEqual([3380]);
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
          CLEAR,
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("allows for a debit that was counted in one month and failed in the next", async () => {
        const { org } = await payoutBooks(db);
        const tried = chargeOn(AT_THE_EDGE, 5000, 0);
        await processorFor(db, org).counts(
          tried,
          failureOfCharge(tried, NEXT_DAY),
        );
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
          CLEAR,
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("answers the same for a month whose money a later payout has taken", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await onePayout(db, books, {}, [AT_THE_EDGE, NEXT_DAY, dayIn(-1, 3)]);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(
          CLEAR,
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("counts a bank debit from before the opening, and its fee, only once it is decided", async () => {
        const { org } = await booksOpenedWith(db, {
          processor: { operating: 2700 },
        });

        const gift = await unposted(org, dayIn(-3, 3));
        await standsAt(gift, "processing", null);
        await processorFor(db, org).counts(
          chargeOn(BEFORE_THE_BOOKS, 2700, 0),
          chargeOf(gift, BEFORE_THE_BOOKS, 5000, 80),
        );

        const monthsAreClear = async () => {
          for (const start of [month(-3), EARLIER, month(-1)]) {
            await expect(atTheEndOf(db, org, start)).resolves.toStrictEqual(
              CLEAR,
            );
          }
        };

        await monthsAreClear();
        await standsAt(gift, "completed", dayIn(-3, 3));
        await givingKit(db).approve(gift.stage);
        await releaseAll(db, org);
        await monthsAreClear();
        expect(
          Object.values(await standing(db, org, "processor_clearing")),
        ).toStrictEqual([7620]);
      });

      it("leaves what only waits for its release to the reasons that name it", async () => {
        const { org } = await payoutBooks(db);
        const gift = await giftOn(db, org, GIVEN, [{ amount: 5000 }]);
        const refund = await refunded(db, org, gift, 1500, LEFT);
        const processor = processorFor(db, org);
        await processor.counts(
          chargeOf(gift, GIVEN, 5000, 0),
          refundOf(gift, refund, LEFT, 1500),
        );
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await released(db, org, {}, month(-1));
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
        await releaseRefunds(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });

      it("counts the opening, costs, and money of before that went out with a payout", async () => {
        const books = await booksOpenedWith(db, {
          processor: { water: 6000, meals: 3700 },
        });

        const { org, water } = books;

        const gift = await giftOn(db, org, dayIn(-3, 2), [
          { amount: 5000, fund: water },
        ]);

        const processor = processorFor(db, org);
        await processor.counts(chargeOn(BEFORE_THE_BOOKS, 2700, 0));
        await processor.pays(paidOn(dayIn(-3, 5), dayIn(-3, 7), 11_720), [
          chargeOn(BEFORE_THE_BOOKS, 7000, 0),
          chargeOf(gift, dayIn(-3, 2), 5000, 180),
          providerFeeOn(dayIn(-3, 3), 100),
        ]);
        await linkedChecking(db, org);
        await releaseAll(db, org);

        for (const start of [month(-3), EARLIER, month(-1)]) {
          await expect(atTheEndOf(db, org, start)).resolves.toStrictEqual(
            CLEAR,
          );
        }
      });

      it("adds up a month with every kind of movement", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await atTheBank(db, books);
        const gift = await giftOn(db, org, BACK, [{ amount: 5000 }]);
        const refund = await refunded(db, org, gift, 1500, BACK);
        await processorFor(db, org).counts(
          chargeOf(gift, BACK, 5000, 175),
          refundOf(gift, refund, BACK, 1500),
          providerFeeOn(BACK, 40),
        );
        await bookedMovements(db, org);
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      });
    });
  },
);
