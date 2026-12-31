import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import {
  EITHER,
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  hardClose,
  month,
  softClose,
  tenantAdmin,
} from "../issue-3702/accounting-periods-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { changeOfGift } from "../issue-3702/openings-harness";
import { AGENT, given } from "../issue-3702/posted-gifts-harness";
import { EARLY, datesOfOn } from "./refund-dates-harness";
import {
  approvedAt,
  booked,
  bookedFor,
  booksWithAnOpening,
  dayIn,
  plantLaterEntry,
  postedAfterTheApproval,
  recordedAt,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  releasingRefunds,
  stateOf,
  statesIn,
  todayOf,
  waitsFor,
  withoutTheRight,
} from "./refunds-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1091: the accounting date of a refund, and what the opening holds",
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

    const datesOf = async (gift: string) => await datesOfOn(db, gift);

    it("books a refund on its own day while that month is open, and keeps all its dates (row 22)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, EARLY);
        await refunded(db, org, gift, 3000, dayIn(-1, 20));
        await releaseRefunds(db, org);
        const { dates, rules } = await datesOf(gift.gift);
        expect(dates).toMatchObject({
          source_effective_date: dayIn(-1, 20),
          discovery_date: await todayOf(db, org),
          accounting_date: dayIn(-1, 20),
          provider_posting_date: null,
          month_state: "open",
        });
        expect(rules).toMatchObject({ version: 1 });
      }));

    it("lets only a person who may book in a soft-closed month release its refund (row 23)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, EARLY);
        await refunded(db, org, gift, 3000, dayIn(-2, 20));
        await softClose(db, org, month(-3), month(-2));
        const admin = await tenantAdmin(db, org);
        await withoutTheRight(
          db,
          "staff_finance",
          "accounting.adjust_closed_periods",
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "waits", "month_soft_closed", null],
        ]);
        await expect(stateOf(db, org, {}, admin)).resolves.toStrictEqual([
          ["refund", "in", null, dayIn(-2, 20)],
        ]);
        const seen = await refundReview(db, org, {}, admin);
        await expect(
          release(db, org, releasingRefunds(org, seen)),
        ).resolves.not.toMatchObject({ outcome: "applied" });
        await releaseRefunds(db, org, {}, {}, admin);
        expect((await datesOf(gift.gift)).dates).toMatchObject({
          month_state: "soft_closed",
        });
      }));

    async function closedAfterRefund(
      corrections: Parameters<typeof refundBooks>[1],
    ) {
      const org = await refundBooks(db, corrections);
      const gift = await booked(db, org, EARLY);
      await refunded(db, org, gift, 3000, dayIn(-3, 20));
      await softClose(db, org, month(-3));
      await hardClose(db, org, month(-3));

      return { org, gift };
    }

    it("books a refund of a hard-closed month on the first day of the first open one (row 24)", () =>
      inTx(db, async () => {
        const { org, gift } = await closedAfterRefund(FIRST_OPEN);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: month(-2) },
        ]);
        expect((await datesOf(gift.gift)).dates).toMatchObject({
          source_effective_date: dayIn(-3, 20),
          accounting_date: month(-2),
        });
      }));

    it("refuses a release when the first open month has moved since the review", () =>
      inTx(db, async () => {
        const { org, gift } = await closedAfterRefund(FIRST_OPEN);
        const review = await refundReview(db, org);
        await softClose(db, org, month(-2));
        await hardClose(db, org, month(-2));
        await expect(
          release(db, org, releasingRefunds(org, review)),
        ).resolves.toMatchObject({ outcome: "stale" });
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: month(-1) },
        ]);
      }));

    it("asks a person where the rules leave a choice, and books what they chose (row 25)", () =>
      inTx(db, async () => {
        const { org, gift } = await closedAfterRefund(EITHER);
        const first = await refundReview(db, org);
        const [asked] = listOf(first.refunds);
        expect(asked).toMatchObject({
          state: "choose",
          reason: "several_ways",
        });
        expect(first.review_sha256).toBeNull();

        const chosen = {
          p_refunds: [
            {
              refund_id: readText(asked?.refund_id),
              treatment: "first_open_month",
            },
          ],
        };

        const admin = await tenantAdmin(db, org);
        await expect(stateOf(db, org, chosen, admin)).resolves.toStrictEqual([
          ["refund", "in", null, month(-2)],
        ]);
        await releaseRefunds(
          db,
          org,
          chosen,
          { p_reason: "Our accountant chose the first open month." },
          admin,
        );
        await role(db, null);

        const { rows } = await db.query(
          `SELECT intent_content::jsonb #>> '{dates,treatment}' AS treatment
             FROM ${INTENTS} WHERE posted_gift_id = $1 AND source_event = 'refund'`,
          [gift.gift],
        );

        expect(rows).toStrictEqual([{ treatment: "first_open_month" }]);
      }));

    it("waits while the accountant has to decide (row 26), and while no rules are confirmed", () =>
      inTx(db, async () => {
        const { org } = await closedAfterRefund({
          hard_closed_month: "accountant_decides",
          before_opening: "first_open_month",
        });

        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "waits", "policy_names_no_treatment", null],
        ]);
      }));

    it("waits while no correction rules are confirmed", () =>
      inTx(db, async () => {
        const org = await refundBooks(db, null);
        const gift = await booked(db, org, EARLY);
        await refunded(db, org, gift, 3000, dayIn(-1, 20));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "waits", "correction_rules_not_confirmed", null],
        ]);
        await confirmCorrections(db, org, FIRST_OPEN);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, dayIn(-1, 20)],
        ]);
      }));

    it("never dates a refund before the entry of its gift (row 27)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, dayIn(-1, 10));
        await refunded(db, org, gift, 3000, dayIn(-1, 5));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: dayIn(-1, 10) },
        ]);
        expect((await datesOf(gift.gift)).dates).toMatchObject({
          source_effective_date: dayIn(-1, 5),
        });
      }));

    it("waits for the day when the provider's record holds none, never today (row 28)", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, EARLY);
        await changeOfGift(
          db,
          gift.gift,
          "refund_reversal",
          -3000,
          `${dayIn(-1, 20)}T12:00:00Z`,
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "waits", "refund_day_not_known", null],
        ]);
      }));

    it("releases one month at a time, the earliest first", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, EARLY);
        const other = await booked(db, org, EARLY);
        await refunded(db, org, gift, 3000, dayIn(-2, 20));
        await refunded(db, org, other, 2000, dayIn(-1, 20));
        const first = await refundReview(db, org);
        expect(first).toMatchObject({
          period_start: month(-2),
          months: [
            { period_start: month(-2), refunds: 1, state: "open" },
            { period_start: month(-1), refunds: 1, state: "open" },
          ],
        });
        await expect(
          stateOf(db, org, { p_period_start: month(-1) }),
        ).resolves.toStrictEqual(
          expect.arrayContaining([
            ["refund", "waits", "refund_in_another_month", dayIn(-2, 20)],
            ["refund", "in", null, dayIn(-1, 20)],
          ]),
        );
        await releaseRefunds(db, org);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: dayIn(-2, 20) },
        ]);
        await expect(bookedFor(db, other.gift)).resolves.toMatchObject([
          { date: dayIn(-1, 20) },
        ]);
      }));

    const openedWithoutTheGift = async () => await booksWithAnOpening(db);

    it.each([
      ["after the approval", undefined],
      ["at the very moment of it", ""],
    ])(
      "waits with a refund of a gift from before the opening that Giving posted %s, and with its return",
      (_, later) =>
        inTx(db, async () => {
          const { org, gift } = await openedWithoutTheGift();
          await postedAfterTheApproval(db, org, gift.gift, later);
          const refund = await refunded(db, org, gift, 5000, dayIn(-1, 12));
          await refundFailed(db, org, gift, 5000, dayIn(-1, 20), refund);
          const review = await refundReview(db, org);
          expect(review).toMatchObject({
            in_the_opening: 0,
            months: [],
            period_start: null,
            review_sha256: null,
          });
          expect(
            statesIn(review).toSorted((one, other) =>
              readText(one[0]).localeCompare(readText(other[0])),
            ),
          ).toStrictEqual([
            ...waitsFor("gift_not_in_the_books"),
            ...waitsFor("gift_not_in_the_books", "refund_returned"),
          ]);
        }),
    );

    it("starts with a month that has a refund to release, not with the one of a gift the books never held", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await postedAfterTheApproval(db, org, gift.gift);
        await refunded(db, org, gift, 5000, dayIn(-2, 12));
        const other = await booked(db, org, dayIn(-2, 10));
        await refunded(db, org, other, 1000, dayIn(-1, 12));
        await expect(refundReview(db, org)).resolves.toMatchObject({
          months: [{ period_start: month(-1), refunds: 1 }],
          period_start: month(-1),
        });
      }));

    async function heldForOthersBefore() {
      await given(db, { 1: AGENT });
      const books = await openedWithoutTheGift();
      await confirmNativePolicy(db, books.org, {
        gifts_held_as_agent: "accepted_terms_decide",
        opening_restriction_evidence: "accountant_schedule",
      });

      return books;
    }

    it("waits with money held for others that the opening doesn't name (row 18)", () =>
      inTx(db, async () => {
        const { org, gift } = await heldForOthersBefore();
        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await expect(refundReview(db, org)).resolves.toMatchObject({
          months: [],
          recorded: [],
          review_sha256: null,
        });
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    async function passedOnAlready(
      corrections: Parameters<typeof refundBooks>[1],
      day: string,
    ) {
      const org = await refundBooks(db, corrections);
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });
      await given(db, { 1: AGENT });
      const gift = await booked(db, org, EARLY);
      await plantLaterEntry(db, gift.gift, [
        { accountRole: "agent_gift_liability", side: "debit", cents: 10_000 },
        { accountRole: "processor_clearing", side: "credit", cents: 10_000 },
      ]);
      await refunded(db, org, gift, 5000, day);

      return org;
    }

    const ACCOUNTANT = {
      hard_closed_month: "accountant_decides",
      before_opening: "accountant_decides",
    };

    it.each([
      ["the first open month", FIRST_OPEN],
      [
        "a reopened month",
        { ...FIRST_OPEN, hard_closed_month: "reopen_own_month" },
      ],
      ["a choice", EITHER],
      ["the accountant", ACCOUNTANT],
    ])(
      "says that nothing is left before it sends anyone to a hard-closed month, when the rules name %s",
      (_, rules) =>
        inTx(db, async () => {
          const org = await passedOnAlready(rules, dayIn(-3, 20));
          await softClose(db, org, month(-3));
          await hardClose(db, org, month(-3));
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("nothing_left"),
          );
        }),
    );

    it("says that nothing is left before it asks for the right to a soft-closed month", () =>
      inTx(db, async () => {
        const org = await passedOnAlready(FIRST_OPEN, dayIn(-3, 20));
        await softClose(db, org, month(-3));
        await withoutTheRight(
          db,
          "staff_finance",
          "accounting.adjust_closed_periods",
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    it("says that nothing is left before it asks for correction rules", () =>
      inTx(db, async () => {
        const org = await passedOnAlready(null, dayIn(-1, 20));
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    it.each([
      ["the first open month", FIRST_OPEN],
      ["the accountant", ACCOUNTANT],
    ])(
      "says that nothing is left of a refund from before the opening that Giving heard of afterwards, when the rules name %s",
      (_, rules) =>
        inTx(db, async () => {
          const { org, gift } = await heldForOthersBefore();
          await confirmCorrections(db, org, rules);
          await refunded(db, org, gift, 5000, dayIn(-4, 20));
          const at = await approvedAt(db, org.tenant);
          await recordedAt(
            db,
            gift.gift,
            "refund_reversal",
            `'${at}'::timestamptz + interval '1 millisecond'`,
          );
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("nothing_left"),
          );
        }),
    );
  },
);
