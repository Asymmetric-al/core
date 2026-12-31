import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import {
  addFund,
  addMissionary,
  mappingOf,
} from "../issue-1055/fund-mapping-harness";
import {
  EITHER,
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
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
import {
  BANK,
  carried,
  changeOfGift,
  givingKit,
  packageAt,
} from "../issue-3702/openings-harness";
import {
  confirmNativePolicy,
  setTaxTimeZone,
} from "../issue-3702/native-books-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
} from "../issue-3702/missionary-gifts-harness";
import { AGENT, CONDITIONAL, given } from "../issue-3702/posted-gifts-harness";
import {
  REFUNDS_MIGRATION,
  UNNAMED,
  approvedAt,
  booked,
  bookedFor,
  booksWithAnOpening,
  dayIn,
  factOfTheRefund,
  pageOf,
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
import { filesFrom, undoing } from "../issue-3702/books-files";

const EARLY = dayIn(-3, 10);

const PLAIN = "without_donor_restrictions";

const sqlOf = (file: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${file}`, import.meta.url),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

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

    const datesOf = async (gift: string) => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT intent_content::jsonb -> 'dates' AS dates,
                intent_content::jsonb -> 'correction_rules' AS rules
           FROM ${INTENTS} WHERE posted_gift_id = $1 AND source_event = 'refund'`,
        [gift],
      );

      return readRow(rows[0]);
    };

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

    it("takes a refund of a gift from before the opening from income (row 16)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["processor_clearing", org.fund, 5000, "not_applicable"],
            ],
          },
        ]);
      }));

    it.each([
      ["its own number", async (gift: string) => gift],
      ["the page of the gift", async (gift: string) => await pageOf(db, gift)],
    ])(
      "takes it first from what the opening holds for the gift, named by %s (row 17), and gives it back there",
      (_, named) =>
        inTx(db, async () => {
          await given(db, { 1: CONDITIONAL });

          const { org, gift } = await booksWithAnOpening(
            db,
            async (books, id) => [
              carried(BANK, books.fund, 3000),
              carried("2300", books.fund, -3000, { gift_id: await named(id) }),
            ],
          );

          const refund = await refunded(db, org, gift, 5000, dayIn(-1, 12));
          await releaseRefunds(db, org);
          await refundFailed(db, org, gift, 5000, dayIn(-1, 20), refund);
          await releaseRefunds(db, org);
          await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
            {
              lines: [
                [
                  "conditional_gift_liability",
                  org.fund,
                  -3000,
                  "not_applicable",
                ],
                ["contribution_income", org.fund, -2000, PLAIN],
                ["processor_clearing", org.fund, 5000, "not_applicable"],
              ],
            },
            {
              lines: [
                [
                  "conditional_gift_liability",
                  org.fund,
                  3000,
                  "not_applicable",
                ],
                ["contribution_income", org.fund, 2000, PLAIN],
                ["processor_clearing", org.fund, -5000, "not_applicable"],
              ],
            },
          ]);
        }),
    );

    it("leaves what the opening holds for one line to that line (row 42)", () =>
      inTx(db, async () => {
        await given(db, { 2: AGENT });

        const { org, gift } = await booksWithAnOpening(
          db,
          (books, id) => [
            carried(BANK, books.fund, 3000),
            carried("2400", books.fund, -3000, { gift_id: id }),
          ],
          () => [{ amount: 5000 }, { amount: 3000 }],
        );

        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
          opening_restriction_evidence: "accountant_schedule",
        });
        await refunded(db, org, gift, 8000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["agent_gift_liability", org.fund, -3000, "not_applicable"],
              ["processor_clearing", org.fund, 8000, "not_applicable"],
            ],
          },
        ]);
      }));

    it("takes nothing for a missionary's line from the Fund of another line (row 43)", () =>
      inTx(db, async () => {
        await given(db, { 2: CONDITIONAL });

        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 3000),
          carried("2300", books.fund, -3000, { gift_id: id }),
        ]);

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const program = randomUUID();
        const first = randomUUID();
        const second = randomUUID();

        const line = (id: string, extra: JsonObject) => ({
          posted_gift_line_id: id,
          is_fee_cover: false,
          donor_restriction: PLAIN,
          held_as: "own",
          missionary_id: null,
          ...extra,
        });

        const { rows } = await db.query(
          "SELECT private.accounting_refund_parts($1, $2, $3, 'refund', $4, '[]') AS parts",
          [
            org.tenant,
            gift.gift,
            JSON.stringify([
              { posted_gift_line_id: first, is_fee_cover: false, amount: 2000 },
              {
                posted_gift_line_id: second,
                is_fee_cover: false,
                amount: 1000,
              },
            ]),
            JSON.stringify([
              line(first, {
                fund_id: program,
                missionary_id: randomUUID(),
                support_condition: "unconditional",
              }),
              line(second, {
                fund_id: org.fund,
                support_condition: "conditional",
              }),
            ]),
          ],
        );

        expect(readRow(rows[0]).parts).toMatchObject([
          {
            posted_gift_line_id: first,
            account_role: "refund",
            fund_id: program,
            amount: 2000,
          },
          {
            posted_gift_line_id: second,
            account_role: "conditional_gift_liability",
            fund_id: org.fund,
            amount: 1000,
          },
        ]);
      }));

    it("still takes a missionary's line from another program Fund that no line names", () =>
      inTx(db, async () => {
        await given(db, { 1: CONDITIONAL });

        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 3000),
          carried("2300", books.fund, -3000, { gift_id: id }),
        ]);

        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        const first = randomUUID();

        const { rows } = await db.query(
          "SELECT private.accounting_refund_parts($1, $2, $3, 'refund', $4, '[]') AS parts",
          [
            org.tenant,
            gift.gift,
            JSON.stringify([
              { posted_gift_line_id: first, is_fee_cover: false, amount: 2000 },
            ]),
            JSON.stringify([
              {
                posted_gift_line_id: first,
                is_fee_cover: false,
                donor_restriction: PLAIN,
                held_as: "own",
                support_condition: "unconditional",
                fund_id: randomUUID(),
                missionary_id: randomUUID(),
              },
            ]),
          ],
        );

        expect(readRow(rows[0]).parts).toMatchObject([
          {
            account_role: "conditional_gift_liability",
            fund_id: org.fund,
            amount: 2000,
          },
        ]);
      }));

    it("asks a report's reader about no refund of a test payment", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-1, 20));

        const changed = async () => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const { rows } = await db.query(
            `SELECT private.accounting_posted_gifts_changed($1, $2, p.preparation, $3)::int AS n
               FROM private.accounting_native_preparations AS p
              WHERE p.tenant_id = $1 AND p.legal_entity_id = $2
              ORDER BY p.preparation DESC LIMIT 1`,
            [org.tenant, org.entity, month(1)],
          );

          return readRow(rows[0]).n;
        };

        await expect(changed()).resolves.toBe(1);
        await db.query("UPDATE platform.environment SET kind = 'production'");
        await expect(changed()).resolves.toBe(0);
      }));

    const recordedBeforeApproval = async (
      org: { tenant: string },
      gift: string,
    ) => {
      const at = await approvedAt(db, org.tenant);
      await recordedAt(
        db,
        gift,
        "refund_reversal",
        `'${at}'::timestamptz - interval '1 millisecond'`,
      );
    };

    it("gives no release to a refund the opening holds, and says how many there are (row 19)", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        await refunded(db, org, gift, 5000, dayIn(-4, 20));
        await recordedBeforeApproval(org, gift.gift);
        await expect(refundReview(db, org)).resolves.toMatchObject({
          refunds: [],
          in_the_opening: 1,
          opening_date: month(-3),
        });
      }));

    it.each([
      ["afterwards", "+ interval '1 millisecond'"],
      ["at that very moment", ""],
    ])(
      "books a refund from before the opening that Giving heard of %s (rows 20 and 21)",
      (_, later) =>
        inTx(db, async () => {
          const { org, gift } = await openedWithoutTheGift();
          await refunded(db, org, gift, 5000, dayIn(-4, 20));
          const at = await approvedAt(db, org.tenant);
          await recordedAt(
            db,
            gift.gift,
            "refund_reversal",
            `'${at}'::timestamptz ${later}`,
          );
          await expect(refundReview(db, org)).resolves.toMatchObject({
            in_the_opening: 0,
          });
          const [asked] = listOf((await refundReview(db, org)).refunds);
          expect(asked).toMatchObject({
            state: "choose",
            reason: "later_fiscal_year",
          });
          await releaseRefunds(db, org, {
            p_refunds: [
              {
                refund_id: readText(asked?.refund_id),
                treatment: "first_open_month",
              },
            ],
          });
          await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
            { date: month(-3) },
          ]);
        }),
    );

    const NEW_YORK = "America/New_York";

    const LOS_ANGELES = "America/Los_Angeles";

    const EDGE = `${month(-3)}T05:30:00Z`;

    async function refundAtTheEdge(zone: string) {
      const { org, gift } = await booksWithAnOpening(db, async (books) => {
        await setTaxTimeZone(db, books.entity, zone);

        return UNNAMED(books);
      });

      const refund = await givingKit(db).refund(org, gift.stage, {
        status: "succeeded",
        cents: 5000,
        at: EDGE,
        created: EDGE,
      });

      await recordedBeforeApproval(org, gift.gift);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT preparation::int AS number, tax_time_zone AS zone
           FROM private.accounting_native_decisions
          WHERE tenant_id = $1 AND outcome = 'approved'`,
        [org.tenant],
      );

      const approved = readRow(rows[0]);
      expect(approved.zone).toBe(zone);

      const seen = async () => {
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const gaps = await db.query(
          "SELECT private.accounting_posted_gifts_changed($1, $2, $3, $4)::int AS n",
          [org.tenant, org.entity, approved.number, month(1)],
        );

        const { gifts_before } = await packageAt(
          db,
          org,
          readInteger(approved.number),
        );

        return {
          states: await stateOf(db, org),
          held: (await refundReview(db, org)).in_the_opening,
          waiting: readRow(gaps.rows[0]).n,
          before: listOf(gifts_before).map(({ amount }) => amount),
        };
      };

      return { org, gift, refund, seen };
    }

    it("still books a refund of the opening day, once, when a later time zone puts it on the day before (row 44)", () =>
      inTx(db, async () => {
        const { org, gift, seen } = await refundAtTheEdge(NEW_YORK);
        const atFirst = await seen();
        expect(atFirst).toMatchObject({
          states: [["refund", "in", null, month(-3)]],
          held: 0,
          waiting: 1,
          before: [10_000],
        });

        await setTaxTimeZone(db, org.entity, LOS_ANGELES);
        await expect(seen()).resolves.toStrictEqual(atFirst);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { date: month(-3), event: "refund" },
        ]);
        await expect(seen()).resolves.toMatchObject({
          states: [],
          held: 0,
          waiting: 0,
        });
      }));

    it("never books a refund that the opening holds when a later time zone puts it on the opening day (row 45)", () =>
      inTx(db, async () => {
        const { org, seen } = await refundAtTheEdge(LOS_ANGELES);
        const atFirst = await seen();
        expect(atFirst).toMatchObject({
          states: [],
          held: 1,
          waiting: 0,
          before: [5000],
        });
        await setTaxTimeZone(db, org.entity, NEW_YORK);
        await expect(seen()).resolves.toStrictEqual(atFirst);
      }));

    it("gives an opening from before the time zone was kept the zone of that moment", () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const b5 = filesFrom(REFUNDS_MIGRATION);
        await db.query(undoing(b5).map(sqlOf).join("\n"));
        const org = await refundBooks(db);
        await setTaxTimeZone(db, org.entity, LOS_ANGELES);
        await role(db, null);
        await db.query(b5.map(sqlOf).join("\n"));
        await setTaxTimeZone(db, org.entity, NEW_YORK);

        const { rows } = await db.query(
          `SELECT DISTINCT outcome, tax_time_zone AS zone
             FROM private.accounting_native_decisions
            WHERE tenant_id = $1 ORDER BY outcome`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([
          { outcome: "approved", zone: LOS_ANGELES },
        ]);
      }));

    it("lists a removed missionary while a refund of a gift from before the opening waits for their Fund", () =>
      inTx(db, async () => {
        const people: string[] = [];

        const { org, gift } = await booksWithAnOpening(
          db,
          UNNAMED,
          async (books) => {
            const missionary = await addMissionary(db, books, "Ada Field");
            people.push(missionary);

            return [{ amount: 10_000, missionary }];
          },
        );

        const [ada = ""] = people;
        await role(db, null);
        await db.query(
          `UPDATE public.parties AS p SET import_archived_at = now()
             FROM public.missionaries AS m
            WHERE m.party_id = p.id AND m.id = $1`,
          [ada],
        );

        const listed = async () =>
          listOf((await mappingOf(db, org)).missionaries).map(
            ({ id, waiting }) => [id, waiting],
          );

        await expect(listed()).resolves.toStrictEqual([]);
        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("fund_not_settled"),
        );
        await expect(listed()).resolves.toStrictEqual([
          [ada, [{ currency: "usd", gifts: 1, amount: 10_000 }]],
        ]);

        const program = await addFund(db, org, "Field work in Asia");
        await assigned(db, org, { [ada]: program });
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", program, -5000, PLAIN],
              ["processor_clearing", program, 5000, "not_applicable"],
            ],
          },
        ]);
      }));

    it("holds the return of a refund that the opening holds", () =>
      inTx(db, async () => {
        const { org, gift } = await openedWithoutTheGift();
        const refund = await refunded(db, org, gift, 5000, dayIn(-4, 20));
        await recordedBeforeApproval(org, gift.gift);
        await refundFailed(db, org, gift, 5000, dayIn(-1, 20), refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "waits", "returned_after_the_opening", null],
        ]);
      }));

    it("gives no release to a refund of a gift recorded outside Asym", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const { id } = await givingKit(db).importedGift(org, [5000]);
        await changeOfGift(
          db,
          id,
          "refund_reversal",
          -5000,
          `${dayIn(-1, 20)}T12:00:00Z`,
        );
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        const fact = await factOfTheRefund(db, id);
        const other = await booked(db, org, dayIn(-2, 10));
        await refunded(db, org, other, 1000, dayIn(-1, 20));
        const review = await refundReview(db, org);
        const args = releasingRefunds(org, review);
        await expect(
          release(db, org, {
            ...args,
            p_refunds: [
              ...(Array.isArray(args.p_refunds) ? args.p_refunds : []),
              { refund_id: fact, treatment: null },
            ],
          }),
        ).resolves.toMatchObject({ outcome: "stale" });
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(bookedFor(db, id)).resolves.toStrictEqual([]);
      }));

    it("doesn't count a refund from before the opening of a gift recorded outside Asym", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const { id } = await givingKit(db).importedGift(org, [5000]);
        await changeOfGift(
          db,
          id,
          "refund_reversal",
          -5000,
          `${dayIn(-14, 20)}T12:00:00Z`,
        );
        await expect(refundReview(db, org)).resolves.toMatchObject({
          in_the_opening: 0,
          refunds: [],
        });
      }));

    it("keeps the opening's net assets out of it", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);

        await refunded(db, org, gift, 5000, dayIn(-1, 20));
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          {
            lines: [
              ["contribution_income", org.fund, -5000, PLAIN],
              ["processor_clearing", org.fund, 5000, "not_applicable"],
            ],
          },
        ]);
      }));
  },
);
