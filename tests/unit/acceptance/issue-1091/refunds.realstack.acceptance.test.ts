import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { SEPARATE } from "../issue-1041/accounting-policy-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { addFund } from "../issue-3702/chart-of-accounts-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { changeOfGift } from "../issue-3702/openings-harness";
import { AGENT, CONDITIONAL, given } from "../issue-3702/posted-gifts-harness";
import {
  booked,
  bookedFor,
  dayIn,
  giftOn,
  plantLaterEntry,
  plantLaterEntryOfUse,
  recordedAt,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
  statesIn,
  waitsFor,
} from "./refunds-harness";

const PLAIN = "without_donor_restrictions";

const NOT_APPLICABLE = "not_applicable";

const GIVEN = dayIn(-2, 10);

const REFUNDED = dayIn(-1, 20);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: where the amount of a refund goes in books in Asym",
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

    const revenue = (fund: string, cents: number) => [
      "contribution_income",
      fund,
      cents,
      PLAIN,
    ];

    const clearing = (fund: string, cents: number) => [
      "processor_clearing",
      fund,
      cents,
      NOT_APPLICABLE,
    ];

    const conditional = (fund: string, cents: number) => [
      "conditional_gift_liability",
      fund,
      cents,
      NOT_APPLICABLE,
    ];

    it.each([10_000, 3000])(
      "books a refund of %i cents as less income on the day of the refund (rows 1 and 2)",
      (cents) =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await refunded(db, org, gift, cents, REFUNDED);
          await releaseRefunds(db, org);
          await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([
            {
              event: "refund",
              date: REFUNDED,
              lines: [revenue(org.fund, -cents), clearing(org.fund, cents)],
            },
          ]);
        }),
    );

    it("books two refunds of one gift as two facts (row 3)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await refunded(db, org, gift, 2000, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([
          {
            event: "refund",
            date: dayIn(-1, 12),
            lines: [revenue(org.fund, -3000), clearing(org.fund, 3000)],
          },
          {
            event: "refund",
            date: REFUNDED,
            lines: [revenue(org.fund, -2000), clearing(org.fund, 2000)],
          },
        ]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 5000],
        ]);
      }));

    it("books two refunds of one gift in one release", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 6000, dayIn(-1, 12));
        await refunded(db, org, gift, 4000, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toHaveLength(2);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("puts back what a failed refund took, and nothing of a refund after it (rows 4 and 5)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const first = await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await refunded(db, org, gift, 5000, dayIn(-1, 15));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 3000, REFUNDED, first);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { event: "refund" },
          { event: "refund" },
          {
            event: "refund_returned",
            date: REFUNDED,
            lines: [revenue(org.fund, 3000), clearing(org.fund, -3000)],
          },
        ]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 5000],
        ]);
      }));

    it("takes a return only after its refund", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await refundFailed(db, org, gift, 3000, REFUNDED, refund);
        const states = await stateOf(db, org);
        expect(states).toHaveLength(2);
        expect(states).toContainEqual([
          "refund_returned",
          "waits",
          "refund_not_released",
          null,
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, REFUNDED],
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 10_000],
        ]);
      }));

    async function conditionalGift(met: number) {
      const org = await refundBooks(db);
      await given(db, { 1: CONDITIONAL });
      const gift = await booked(db, org, GIVEN);

      if (met > 0) {
        await plantLaterEntry(db, gift.gift, [
          {
            accountRole: "conditional_gift_liability",
            side: "debit",
            cents: met,
          },
          { accountRole: "contribution_income", side: "credit", cents: met },
        ]);
      }

      return { org, gift };
    }

    it.each([
      ["before", 0, 6000, 0],
      ["halfway through", 5000, 5000, 1000],
      ["after", 10_000, 0, 6000],
    ])(
      "takes 60.00 of a conditional gift %s its condition from the liability first (rows 6 to 8)",
      (_, met, liability, income) =>
        inTx(db, async () => {
          const { org, gift } = await conditionalGift(met);
          await refunded(db, org, gift, 6000, REFUNDED);
          await releaseRefunds(db, org);
          const [refund] = await bookedFor(db, gift.gift);
          expect(refund?.lines).toStrictEqual([
            ...(liability ? [conditional(org.fund, -liability)] : []),
            ...(income ? [revenue(org.fund, -income)] : []),
            clearing(org.fund, 6000),
          ]);
        }),
    );

    it("puts back 50.00 to the liability and 10.00 to income, although the condition is met by now (row 13)", () =>
      inTx(db, async () => {
        const { org, gift } = await conditionalGift(5000);
        const refund = await refunded(db, org, gift, 6000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 6000, REFUNDED, refund);
        await releaseRefunds(db, org);
        const [, returned] = await bookedFor(db, gift.gift);
        expect(returned?.lines).toStrictEqual([
          conditional(org.fund, 5000),
          revenue(org.fund, 1000),
          clearing(org.fund, -6000),
        ]);
      }));

    async function agentGift() {
      const org = await refundBooks(db);
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });
      await given(db, { 1: AGENT });
      const gift = await booked(db, org, GIVEN, [{ amount: 20_000 }]);

      return { org, gift };
    }

    it("takes money held for others from what is owed (row 9)", () =>
      inTx(db, async () => {
        const { org, gift } = await agentGift();
        await refunded(db, org, gift, 20_000, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["agent_gift_liability", org.fund, -20_000, NOT_APPLICABLE],
              clearing(org.fund, 20_000),
            ],
          },
        ]);
      }));

    it.each([20_000, 5000])(
      "charges no Fund when money of a refund of 200.00 was passed on, %i cents of it (row 10)",
      (cents) =>
        inTx(db, async () => {
          const { org, gift } = await agentGift();
          await plantLaterEntry(db, gift.gift, [
            {
              accountRole: "agent_gift_liability",
              side: "debit",
              cents,
            },
            {
              accountRole: "processor_clearing",
              side: "credit",
              cents,
            },
          ]);
          await refunded(db, org, gift, 20_000, REFUNDED);
          const review = await refundReview(db, org);
          expect(review).toMatchObject({
            review_sha256: null,
            recorded: [],
            months: [],
            period_start: null,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("nothing_left"),
          );
        }),
    );

    async function passedOn(cents: number) {
      const { org, gift } = await agentGift();
      await plantLaterEntry(db, gift.gift, [
        { accountRole: "agent_gift_liability", side: "debit", cents },
        { accountRole: "processor_clearing", side: "credit", cents },
      ]);

      return { org, gift };
    }

    it("never lets a refund that fits no month choose the month or count in it, and says so under every month", () =>
      inTx(db, async () => {
        const { org, gift } = await passedOn(20_000);
        await refunded(db, org, gift, 20_000, dayIn(-2, 20));
        await given(db, {});
        const one = await booked(db, org, GIVEN);
        const other = await booked(db, org, GIVEN);
        await refunded(db, org, one, 1000, dayIn(-1, 12));
        await refunded(db, org, other, 2000, dayIn(0, 1));
        const review = await refundReview(db, org);
        expect(review).toMatchObject({
          months: [
            { period_start: month(-1), refunds: 1 },
            { period_start: month(0), refunds: 1 },
          ],
          period_start: month(-1),
        });

        for (const asked of [month(-2), month(-1), month(0)]) {
          const states = await stateOf(db, org, { p_period_start: asked });
          expect(states).toHaveLength(3);
          expect(states).toStrictEqual(
            expect.arrayContaining(waitsFor("nothing_left")),
          );
        }
      }));

    it("counts only what goes in when two refunds want what is left of one gift", () =>
      inTx(db, async () => {
        const { org, gift } = await passedOn(16_000);
        await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await refunded(db, org, gift, 3000, REFUNDED);
        const review = await refundReview(db, org);
        expect(review).toMatchObject({
          months: [{ period_start: month(-1), refunds: 1 }],
        });
        expect(statesIn(review)).toStrictEqual([
          ["refund", "in", null, dayIn(-1, 12)],
          ...waitsFor("nothing_left"),
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    it("takes a refund together with the failed refund that makes room for it, or waits for that one", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const first = await refunded(db, org, gift, 10_000, dayIn(-2, 12));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 10_000, dayIn(-2, 20), first);
        await recordedAt(
          db,
          gift.gift,
          "refund_reinstatement",
          "now() - interval '1 second'",
        );
        await db.query("SAVEPOINT failed");
        await refunded(db, org, gift, 10_000, dayIn(-2, 22));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, dayIn(-2, 20)],
          ["refund", "in", null, dayIn(-2, 22)],
        ]);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT failed");
        await refunded(db, org, gift, 10_000, dayIn(-1, 12));
        const review = await refundReview(db, org);
        expect(review).toMatchObject({
          months: [{ period_start: month(-2), refunds: 1 }],
        });
        expect(statesIn(review)).toStrictEqual([
          ["refund_returned", "in", null, dayIn(-2, 20)],
          ...waitsFor("another_refund_first"),
        ]);
        await releaseRefunds(db, org);
        await releaseRefunds(db, org);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("takes the whole of a gift that was corrected upward since, and never more than its entry holds", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await changeOfGift(
          db,
          gift.gift,
          "correction_delta",
          2000,
          `${dayIn(-1, 5)}T12:00:00Z`,
        );
        await refunded(db, org, gift, 10_000, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { lines: [revenue(org.fund, -10_000), clearing(org.fund, 10_000)] },
        ]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("waits when a corrected gift splits its refund so that one line gives more than its entry holds", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);

        const gift = await booked(db, org, GIVEN, [
          { amount: 6000 },
          { amount: 4000 },
        ]);

        await changeOfGift(
          db,
          gift.gift,
          "correction_delta",
          2000,
          `${dayIn(-1, 5)}T12:00:00Z`,
        );
        await refunded(db, org, gift, 9500, REFUNDED);
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left"),
        );
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 10_000],
        ]);
      }));

    it("opens the promise again that the gift paid (row 11)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await plantLaterEntry(db, gift.gift, [
          { accountRole: "contribution_income", side: "debit", cents: 10_000 },
          { accountRole: "promise_receivable", side: "credit", cents: 10_000 },
        ]);
        await refunded(db, org, gift, 4000, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["promise_receivable", org.fund, -4000, NOT_APPLICABLE],
              clearing(org.fund, 4000),
            ],
          },
        ]);
      }));

    it("takes the fee cover from its own Fund and line (row 12)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const fees = await feeFund(db, org);
        const other = await addFund(db, org);

        const gift = await booked(db, org, GIVEN, [
          { amount: 6000 },
          { amount: 4000, fund: other },
          { amount: 300, fund: fees, fee: true },
        ]);

        await refunded(db, org, gift, 10_300, REFUNDED);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              revenue(org.fund, -6000),
              revenue(other, -4000),
              revenue(fees, -300),
              clearing(org.fund, 6000),
              clearing(other, 4000),
              clearing(fees, 300),
            ],
          },
        ]);
      }));

    it("uses the line for refunds when the gift rules name one, and puts it back there", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await confirmNativePolicy(db, org, {}, { refunds: SEPARATE });
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, 3000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 3000, REFUNDED, refund);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["refund", org.fund, -3000, PLAIN],
              clearing(org.fund, 3000),
            ],
          },
          {
            lines: [
              ["refund", org.fund, 3000, PLAIN],
              clearing(org.fund, -3000),
            ],
          },
        ]);
      }));

    it("shows how much a Fund lacks when its restricted money was used already (row 15)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await given(db, { 1: { restriction: "with_donor_restrictions" } });
        const gift = await booked(db, org, GIVEN);
        await plantLaterEntryOfUse(db, org, gift.gift);
        await refunded(db, org, gift, 10_000, REFUNDED);
        const review = await refundReview(db, org);
        expect(listOf(review.shortfalls)).toMatchObject([
          { fund_id: org.fund, amount: 8000 },
        ]);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              [
                "contribution_income",
                org.fund,
                -10_000,
                "with_donor_restrictions",
              ],
              clearing(org.fund, 10_000),
            ],
          },
        ]);
      }));

    it("names the Fund that falls short, unless it serves one worker by now", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await given(db, { 1: { restriction: "with_donor_restrictions" } });
        const gift = await booked(db, org, GIVEN);
        await plantLaterEntryOfUse(db, org, gift.gift);
        await refunded(db, org, gift, 10_000, REFUNDED);

        const { rows } = await db.query(
          "SELECT name FROM public.funds WHERE id = $1",
          [org.fund],
        );

        const name = readText(readRow(rows[0]).name);
        await expect(refundReview(db, org)).resolves.toMatchObject({
          shortfalls: [{ fund_id: org.fund, fund_name: name }],
        });
        const worker = await addMissionary(db, org, "Ada Field");
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.funds SET missionary_id = $2, fund_kind = 'missionary' WHERE id = $1",
          [org.fund, worker],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        const review = await refundReview(db, org);
        expect(review).toMatchObject({
          shortfalls: [{ fund_id: org.fund, amount: 8000, fund_name: null }],
        });
        expect(JSON.stringify(review)).not.toContain(name);
        expect(JSON.stringify(review)).not.toContain(worker);
      }));

    it("waits until the gift is released", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const other = await giftOn(db, org, GIVEN);
        await refunded(db, org, other, 1000, REFUNDED);
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("gift_not_released"),
        );
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
      }));
  },
);
