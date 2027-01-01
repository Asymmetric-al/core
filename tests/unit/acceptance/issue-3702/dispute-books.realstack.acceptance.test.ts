import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { SEPARATE } from "../issue-1041/accounting-policy-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  booked,
  dayIn,
  giftOn,
  noonOf,
  plantLaterEntry,
  refundBooks,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import type { Gift, Line } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import {
  RECEIVABLE,
  balancesOf,
  disputeTold,
  disputesIn,
  owedByTheProvider,
  stepsBooked,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  entryLinesOf,
  missionBooks,
} from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { givingKit } from "./openings-harness";
import { AGENT, CONDITIONAL, given, released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const PLAIN = "without_donor_restrictions";

const NOT_APPLICABLE = "not_applicable";

const GIVEN = dayIn(-3, 10);

const OPENED = dayIn(-2, 12);

const ENDED = dayIn(-2, 20);

const LATER = dayIn(-1, 5);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: where a disputed gift stands in books in Asym",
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

    const income = (fund: string, cents: number) => [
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

    const owed = (fund: string, cents: number) => [
      RECEIVABLE,
      fund,
      cents,
      NOT_APPLICABLE,
    ];

    async function told(
      org: Books,
      gift: Gift,
      steps: [status: DisputeStatus, on: string][],
      cents = 10_000,
    ) {
      let id: string | undefined;

      for (const [status, on] of steps) {
        id = await disputeTold(db, org, gift, { status, cents, on, id });
      }

      return id ?? "";
    }

    async function twoFunds(cents = 10_000) {
      const org = await refundBooks(db);
      const second = await addFund(db, org);

      const gift = await booked(db, org, GIVEN, [
        { amount: 6000 },
        { amount: 4000, fund: second },
      ]);

      const before = await balancesOf(db, org);
      const id = await told(org, gift, [["needs_response", OPENED]], cents);
      await releaseRefunds(db, org);

      return { org, second, gift, before, id };
    }

    it("shows a disputed gift as owed by the provider, Fund by Fund, and no longer as cash", () =>
      inTx(db, async () => {
        const { org, second, gift } = await twoFunds();
        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
          {
            event: "dispute_opened",
            date: OPENED,
            lines: [
              owed(org.fund, -6000),
              owed(second, -4000),
              clearing(org.fund, 6000),
              clearing(second, 4000),
            ],
          },
        ]);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([
          income(second, 4000),
          income(org.fund, 6000),
          owed(org.fund, -6000),
          owed(second, -4000),
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it.each<[string, DisputeStatus, string]>([
      ["won", "won", "dispute_won"],
      ["prevented by the provider", "prevented", "dispute_called_off"],
    ])(
      "leaves the books as they were after a dispute that was %s",
      (_, status, event) =>
        inTx(db, async () => {
          const { org, second, gift, before, id } = await twoFunds();
          await disputeTold(db, org, gift, {
            status,
            cents: 10_000,
            on: ENDED,
            id,
          });
          await releaseRefunds(db, org);
          const [, end] = await stepsBooked(db, gift.gift);
          expect(end).toStrictEqual({
            event,
            date: ENDED,
            lines: [
              owed(org.fund, 6000),
              owed(second, 4000),
              clearing(org.fund, -6000),
              clearing(second, -4000),
            ],
          });
          await expect(balancesOf(db, org)).resolves.toStrictEqual(before);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
    );

    it("takes a lost gift from the income of its Funds and clears what the provider owes", () =>
      inTx(db, async () => {
        const { org, second, gift, id } = await twoFunds();
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id,
        });
        await releaseRefunds(db, org);
        const [, loss] = await stepsBooked(db, gift.gift);
        expect(loss).toStrictEqual({
          event: "dispute_lost",
          date: ENDED,
          lines: [
            income(org.fund, -6000),
            income(second, -4000),
            owed(org.fund, 6000),
            owed(second, 4000),
          ],
        });
        await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    async function refundOfOneLine(
      org: Books,
      { gift, stage }: Gift,
      cents: number,
    ) {
      const kit = givingKit(db);
      const at = noonOf(dayIn(-3, 20));

      const { id } = await kit.refund(org, stage, {
        status: "pending",
        cents,
        at,
        created: at,
      });

      await role(db, null);
      await db.query(
        `UPDATE private.gift_refunds SET named_lines = (
           SELECT jsonb_build_object(l.id, $2::bigint) FROM public.posted_gift_lines AS l
            WHERE l.posted_gift_id = $3 AND l.line_number = 1)
          WHERE refund_id = $1`,
        [id, cents, gift],
      );
      await kit.refund(org, stage, {
        status: "succeeded",
        cents,
        at,
        created: at,
        id,
      });
      await releaseRefunds(db, org);
    }

    it.each([
      ["103.00, of which 40.00 is above the gift", 10_300, 6000, 300, 4000],
      ["21.00", 2100, 2000, 100, 0],
    ])(
      "books a dispute of %s after 40.00 of the designated line was refunded",
      (_, cents, designated, cover, above) =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const fees = await feeFund(db, org);

          const gift = await booked(db, org, GIVEN, [
            { amount: 10_000 },
            { amount: 300, fund: fees, fee: true },
          ]);

          await refundOfOneLine(org, gift, 4000);
          const id = await told(org, gift, [["needs_response", OPENED]], cents);
          await expect(disputesIn(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "in", null, designated + cover, cents, above],
          ]);
          await releaseRefunds(db, org);
          await disputeTold(db, org, gift, {
            status: "lost",
            cents,
            on: ENDED,
            id,
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
            {
              lines: [
                owed(org.fund, -designated),
                owed(fees, -cover),
                clearing(org.fund, designated),
                clearing(fees, cover),
              ],
            },
            {
              lines: [
                income(org.fund, -designated),
                income(fees, -cover),
                owed(org.fund, designated),
                owed(fees, cover),
              ],
            },
          ]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        }),
    );

    it("ends a gift of 100.00 and 1.00 for the fees, lost and then won, with the books as they began", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const fees = await feeFund(db, org);

        const gift = await booked(db, org, GIVEN, [
          { amount: 10_000 },
          { amount: 100, fund: fees, fee: true },
        ]);

        const before = await balancesOf(db, org);
        const standing = await standingOf(db, org, gift.gift);
        expect(before).toStrictEqual([
          income(fees, 100),
          income(org.fund, 10_000),
          clearing(org.fund, -10_000),
          clearing(fees, -100),
        ]);

        const id = await told(
          org,
          gift,
          [
            ["needs_response", OPENED],
            ["lost", ENDED],
          ],
          10_100,
        );

        await releaseRefunds(db, org);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 10_100,
          on: LATER,
          id,
        });
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { event: "dispute_opened", date: OPENED },
          { event: "dispute_lost", date: ENDED },
          {
            event: "dispute_won_after_loss",
            date: LATER,
            lines: [
              income(org.fund, 10_000),
              income(fees, 100),
              clearing(org.fund, -10_000),
              clearing(fees, -100),
            ],
          },
        ]);
        await expect(balancesOf(db, org)).resolves.toStrictEqual(before);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual(
          standing,
        );
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("books nothing of a dispute that is wholly above its gift, and says so", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 10_000, dayIn(-3, 20));
        await releaseRefunds(db, org);
        const id = await told(org, gift, [["needs_response", OPENED]]);
        const above = "dispute_above_the_gift";
        await expect(disputesIn(db, org)).resolves.toStrictEqual([
          ["dispute_opened", "excluded", above, 0, 10_000, 10_000],
        ]);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id,
        });
        await expect(disputesIn(db, org)).resolves.toStrictEqual([
          ["dispute_lost", "excluded", above, 0, 10_000, 10_000],
        ]);
        await expect(refundReview(db, org)).resolves.toMatchObject({
          review_sha256: null,
        });
        await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
      }));

    it("takes the rest from the money at the provider when more was lost than was held back", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, 4000, dayIn(-3, 20));
        await releaseRefunds(db, org);
        const id = await told(org, gift, [["needs_response", OPENED]]);
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 4000, dayIn(-2, 15), refund);
        await releaseRefunds(db, org);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id,
        });
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { lines: [owed(org.fund, -6000), clearing(org.fund, 6000)] },
          {
            lines: [
              income(org.fund, -10_000),
              owed(org.fund, 6000),
              clearing(org.fund, 4000),
            ],
          },
        ]);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("takes a conditional gift from its liability first, and puts back what the loss took", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await given(db, { 1: CONDITIONAL });
        const gift = await booked(db, org, GIVEN);
        await plantLaterEntry(db, gift.gift, [
          {
            accountRole: "conditional_gift_liability",
            side: "debit",
            cents: 5000,
          },
          { accountRole: "contribution_income", side: "credit", cents: 5000 },
        ]);
        const before = await balancesOf(db, org);

        const id = await told(org, gift, [
          ["needs_response", OPENED],
          ["lost", ENDED],
        ]);

        await releaseRefunds(db, org);
        const [, loss] = await stepsBooked(db, gift.gift);
        const liability = "conditional_gift_liability";
        expect(loss?.lines).toStrictEqual([
          [liability, org.fund, -5000, NOT_APPLICABLE],
          income(org.fund, -5000),
          owed(org.fund, 10_000),
        ]);
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 10_000,
          on: LATER,
          id,
        });
        await releaseRefunds(db, org);
        const won = (await stepsBooked(db, gift.gift)).at(-1);
        expect(won).toStrictEqual({
          event: "dispute_won_after_loss",
          date: LATER,
          lines: [
            [liability, org.fund, 5000, NOT_APPLICABLE],
            income(org.fund, 5000),
            clearing(org.fund, -10_000),
          ],
        });
        await expect(balancesOf(db, org)).resolves.toStrictEqual(before);
      }));

    it("holds a loss of money that was already passed on, as it holds a refund", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
        });
        await given(db, { 1: AGENT });
        const gift = await booked(db, org, GIVEN);
        await plantLaterEntry(db, gift.gift, [
          { accountRole: "agent_gift_liability", side: "debit", cents: 10_000 },
          { accountRole: "processor_clearing", side: "credit", cents: 10_000 },
        ]);
        await told(org, gift, [
          ["needs_response", OPENED],
          ["lost", ENDED],
        ]);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_opened", "in", null, OPENED],
          ...waitsFor("nothing_left", "dispute_lost"),
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual(
          waitsFor("nothing_left", "dispute_lost"),
        );
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([
          owed(org.fund, -10_000),
        ]);
      }));

    it("credits the money at the provider alone when the gift was posted after its dispute was lost", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const kit = givingKit(db);
        const stage = await kit.given(org, noonOf(GIVEN));

        await disputeTold(
          db,
          org,
          { stage },
          {
            status: "needs_response",
            cents: 4000,
            on: OPENED,
            id: "dp_early",
          },
        );
        await disputeTold(
          db,
          org,
          { stage },
          { status: "lost", cents: 4000, on: ENDED, id: "dp_early" },
        );
        await role(db, null);
        await db.query(
          "UPDATE public.mission_control_tasks SET status = 'completed' WHERE tenant_id = $1",
          [org.tenant],
        );
        await kit.clearHolds(org.admin, stage.stageId);
        const gift = (await kit.approve(stage)).posted_gift_id;
        await released(db, org, {}, month(-3));
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_opened", "excluded", "dispute_before_the_gift", null],
          ["dispute_lost", "in", null, ENDED],
        ]);
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift)).resolves.toStrictEqual([
          {
            event: "dispute_lost",
            date: ENDED,
            lines: [income(org.fund, -4000), clearing(org.fund, 4000)],
          },
        ]);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([
          income(org.fund, 6000),
          clearing(org.fund, -6000),
        ]);
      }));

    it("books no opening whose split between the lines is not known, and its loss by the lines it took", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 4000,
          on: OPENED,
        });

        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query(
          "ALTER TABLE private.gift_dispute_steps DISABLE TRIGGER gift_dispute_steps_no_mutate",
        );
        await db.query(
          "UPDATE private.gift_dispute_steps SET shares_unknown = true, line_shares = NULL WHERE tenant_id = $1",
          [org.tenant],
        );
        await db.query(
          "ALTER TABLE private.gift_dispute_steps ENABLE ALWAYS TRIGGER gift_dispute_steps_no_mutate",
        );
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_opened", "excluded", "dispute_before_the_gift", null],
        ]);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 4000,
          on: ENDED,
          id,
        });
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_opened", "excluded", "dispute_before_the_gift", null],
          ["dispute_lost", "in", null, ENDED],
        ]);
        await releaseRefunds(db, org);

        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
          {
            event: "dispute_lost",
            date: ENDED,
            lines: [income(org.fund, -4000), clearing(org.fund, 4000)],
          },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("uses the line for lost disputes when the gift rules name one", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await confirmNativePolicy(db, org, {}, { lost_disputes: SEPARATE });
        const gift = await booked(db, org, GIVEN);

        const id = await told(org, gift, [
          ["needs_response", OPENED],
          ["lost", ENDED],
        ]);

        await releaseRefunds(db, org);
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 10_000,
          on: LATER,
          id,
        });
        await releaseRefunds(db, org);
        const [, loss, won] = await stepsBooked(db, gift.gift);
        expect([loss?.lines, won?.lines]).toStrictEqual([
          [["dispute", org.fund, -10_000, PLAIN], owed(org.fund, 10_000)],
          [["dispute", org.fund, 10_000, PLAIN], clearing(org.fund, -10_000)],
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("takes a lost gift from the Fund and the missionary of its own entry, although they have moved", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        await confirmCorrections(db, org, FIRST_OPEN);
        const lines: Line[] = [{ amount: 10_000, missionary: ada }];
        const gift = await giftOn(db, org, GIVEN, lines);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
        await released(db, org, {}, month(-3));
        await assigned(db, org, { [ada]: await addFund(db, org) });
        await told(org, gift, [
          ["needs_response", OPENED],
          ["lost", ENDED],
        ]);
        const review = await refundReview(db, org);
        expect(JSON.stringify(review)).not.toContain(ada);
        await releaseRefunds(db, org);
        const all = await entryLinesOf(db, gift.gift);
        expect(all).toHaveLength(6);
        expect(all).toStrictEqual(
          expect.arrayContaining([
            [RECEIVABLE, program, "debit", 10_000, NOT_APPLICABLE, null],
            [RECEIVABLE, program, "credit", 10_000, NOT_APPLICABLE, null],
            ["contribution_income", program, "debit", 10_000, PLAIN, ada],
          ]),
        );
      }));

    describe("the days", () => {
      it("books a loss in its own month after the month of the opening step was soft closed", () =>
        inTx(db, async () => {
          const { org, gift, id } = await twoFunds();
          await softClose(db, org, month(-3), month(-2));
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: LATER,
            id,
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
            { event: "dispute_opened", date: OPENED },
            { event: "dispute_lost", date: LATER },
          ]);
        }));

      it("never books a loss before the step that opened it, when a closed month moved that one", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await told(org, gift, [
            ["needs_response", OPENED],
            ["lost", ENDED],
          ]);
          await softClose(db, org, month(-3), month(-2));
          await hardClose(db, org, month(-3), month(-2));
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "in", null, month(-1)],
            ["dispute_lost", "in", null, month(-1)],
          ]);
          await releaseRefunds(db, org);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT i.intent_content::jsonb #>> '{dates,source_effective_date}' AS day,
                    i.intent_content::jsonb #>> '{dates,not_before_date}' AS not_before,
                    i.intent_content::jsonb #>> '{dates,treatment}' AS treatment
               FROM private.accounting_posting_intents AS i
              WHERE i.posted_gift_id = $1 AND i.gift_dispute_id IS NOT NULL
              ORDER BY i.source_revision`,
            [gift.gift],
          );

          expect(rows).toStrictEqual([
            {
              day: OPENED,
              not_before: OPENED,
              treatment: "first_open_month",
            },
            { day: ENDED, not_before: month(-1), treatment: "own_date" },
          ]);
        }));

      it("books a win that follows a loss in the month of the win", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await told(org, gift, [
            ["needs_response", OPENED],
            ["lost", ENDED],
            ["won", LATER],
          ]);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "in", null, OPENED],
            ["dispute_lost", "in", null, ENDED],
            ...waitsFor("dispute_step_first", "dispute_won_after_loss"),
          ]);
          await releaseRefunds(db, org);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_won_after_loss", "in", null, LATER],
          ]);
          await releaseRefunds(db, org);
          await expect(balancesOf(db, org)).resolves.toStrictEqual([
            income(org.fund, 10_000),
            clearing(org.fund, -10_000),
          ]);
        }));
    });
  },
);
