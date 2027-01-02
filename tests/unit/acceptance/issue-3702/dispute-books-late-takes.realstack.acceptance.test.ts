import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { callReleases, listOf } from "../issue-1041/accounting-release-harness";
import {
  UNNAMED,
  booked,
  booksWithAnOpening,
  dayIn,
  noonOf,
  refundBooks,
  refundFailed,
  refundGraph,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
  waitsFor,
  withItsDigests,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import {
  balancesOf,
  disputeTold,
  disputesIn,
  paymentOf,
  stepsBooked,
} from "./dispute-books-harness";
import { commitOf, graphFrom } from "./missionary-gifts-harness";
import { givingKit } from "./openings-harness";
import { faultsIn } from "./restore-check-harness";
import { reference } from "./settle-message-harness";
import { waitingMoney } from "./settle-money-harness";

const GIVEN = dayIn(-3, 10);

const REFUNDED = dayIn(-2, 5);

const LOST = dayIn(-2, 12);

const FAILED = dayIn(-2, 20);

const WON = dayIn(-1, 5);

const CENTS = 10_000;

const REFUND = 3000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what a lost dispute takes later, when a refund of its gift fails",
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

    const line = (account: string, fund: string, cents: number) => [
      account,
      fund,
      cents,
      account === "contribution_income"
        ? "without_donor_restrictions"
        : "not_applicable",
    ];

    const taken = (fund: string, cents: number) => [
      line("contribution_income", fund, -cents),
      line("processor_clearing", fund, cents),
    ];

    async function lostAfterARefund(cents = REFUND) {
      const org = await refundBooks(db);
      const gift = await booked(db, org, GIVEN);
      const refund = await refunded(db, org, gift, cents, REFUNDED);

      const dispute = await disputeTold(db, org, gift, {
        status: "lost",
        cents: CENTS,
        on: LOST,
      });

      return { org, gift, refund, dispute };
    }

    const win = (org: Books, gift: Gift, id: string) =>
      disputeTold(db, org, gift, { status: "won", cents: CENTS, on: WON, id });

    const nothingLeft = async (org: Books, gift: Gift) => {
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    };

    it("clears the excess once when more of the same loss falls on the gift and the donor wins later", () =>
      inTx(db, async () => {
        const { org, gift, refund, dispute } = await lostAfterARefund();
        await releaseRefunds(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([
          ["excess", -REFUND, null],
        ]);
        await refundFailed(db, org, gift, REFUND, FAILED, refund);
        await releaseRefunds(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await nothingLeft(org, gift);
        await win(org, gift, dispute);
        await releaseRefunds(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("books the failed refund and then the later part, in one release", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await lostAfterARefund();
        await refundFailed(db, org, gift, REFUND, FAILED, refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, REFUNDED],
          ["dispute_lost", "in", null, LOST],
          ...waitsFor("refund_not_released", "refund_returned"),
          ...waitsFor("another_refund_first", "dispute_lost_more"),
        ]);
        await releaseRefunds(db, org);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, FAILED],
          ["dispute_lost_more", "in", null, FAILED],
        ]);

        const review = await refundReview(db, org);

        expect(
          listOf(review.refunds).map(({ amount, dispute }) => [
            amount,
            dispute ?? null,
          ]),
        ).toMatchObject([
          [REFUND, null],
          [
            REFUND,
            { step: 2, disputed: CENTS, above_the_gift: 0, taken_before: 7000 },
          ],
        ]);

        const id = await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
          { event: "dispute_lost", date: LOST, lines: taken(org.fund, 7000) },
          {
            event: "dispute_lost_more",
            date: FAILED,
            lines: taken(org.fund, REFUND),
          },
        ]);
        await nothingLeft(org, gift);

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: id,
          },
        );

        expect(data).toMatchObject({
          refund_totals: {
            disputes: [
              { event: "dispute_lost_more", steps: 1, amount: REFUND },
            ],
          },
        });
      }));

    it("puts it in the first open month when its own is closed, after the failed refund", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await lostAfterARefund();
        await releaseRefunds(db, org);
        await softClose(db, org, month(-3), month(-2));
        await hardClose(db, org, month(-3), month(-2));
        await refundFailed(db, org, gift, REFUND, FAILED, refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund_returned", "in", null, month(-1)],
          ["dispute_lost_more", "in", null, month(-1)],
        ]);
        await releaseRefunds(db, org);
        await nothingLeft(org, gift);
      }));

    it("waits with its loss while the loss waits for the refund before it", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, REFUND, REFUNDED);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: CENTS,
          on: dayIn(-1, 3),
        });
        await refundFailed(db, org, gift, REFUND, dayIn(-1, 4), refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, REFUNDED],
          ...waitsFor("another_refund_first", "dispute_lost"),
          ...waitsFor("refund_not_released", "refund_returned"),
          ...waitsFor("dispute_step_first", "dispute_lost_more"),
        ]);
      }));

    it.each([
      ["as few releases as it can", false],
      ["a release for each message", true],
    ])("gives all of it back after a win, Fund by Fund, in %s", (_, each) =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const second = await addFund(db, org);

        const gift = await booked(db, org, GIVEN, [
          { amount: 6000 },
          { amount: 4000, fund: second },
        ]);

        const before = await balancesOf(db, org);
        const standing = await standingOf(db, org, gift.gift);

        const takeTurn = async () =>
          each ? await releaseRefunds(db, org) : null;

        const first = await refunded(db, org, gift, REFUND, REFUNDED);
        const other = await refunded(db, org, gift, 1000, dayIn(-2, 6));
        await takeTurn();

        const id = await disputeTold(db, org, gift, {
          status: "lost",
          cents: CENTS,
          on: LOST,
        });

        await takeTurn();
        await refundFailed(db, org, gift, REFUND, FAILED, first);
        await takeTurn();
        await refundFailed(db, org, gift, 1000, dayIn(-2, 22), other);
        await releaseRefunds(db, org);

        if (!each) {
          await releaseRefunds(db, org);
        }

        await expect(balancesOf(db, org)).resolves.toStrictEqual([]);
        await win(org, gift, id);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_won_after_loss", "in", null, WON],
        ]);
        await expect(disputesIn(db, org)).resolves.toMatchObject([
          ["dispute_won_after_loss", "in", null, CENTS, CENTS, 0],
        ]);
        await releaseRefunds(db, org);
        await expect(
          stepsBooked(db, gift.gift).then((steps) =>
            steps.map(({ event }) => event),
          ),
        ).resolves.toStrictEqual([
          "dispute_lost",
          "dispute_lost_more",
          "dispute_lost_more",
          "dispute_won_after_loss",
        ]);
        await expect(balancesOf(db, org)).resolves.toStrictEqual(before);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual(
          standing,
        );
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }),
    );

    it("takes what came back when the loss itself found nothing on the gift, and returns only that", () =>
      inTx(db, async () => {
        const { org, gift, refund, dispute } = await lostAfterARefund(CENTS);
        await refundFailed(db, org, gift, CENTS, FAILED, refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["refund", "in", null, REFUNDED],
          ...waitsFor("refund_not_released", "refund_returned"),
          ...waitsFor("another_refund_first", "dispute_lost_more"),
        ]);
        await releaseRefunds(db, org);
        await releaseRefunds(db, org);
        await nothingLeft(org, gift);
        await win(org, gift, dispute);
        await releaseRefunds(db, org);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([
          line("contribution_income", org.fund, CENTS),
          line("processor_clearing", org.fund, -CENTS),
        ]);
      }));

    it("holds back the later part, and a win, when the opening holds the refund and the loss", () =>
      inTx(db, async () => {
        const id = reference("dp");
        const refund = reference("re");

        const { org, gift } = await booksWithAnOpening(
          db,
          async (owner, key) => {
            const stage = { pi: await paymentOf(db, key) };
            const at = noonOf(dayIn(-4, 15));
            await givingKit(db).refund(owner, stage, {
              id: refund,
              status: "succeeded",
              cents: REFUND,
              at,
              created: at,
            });
            await disputeTold(
              db,
              owner,
              { stage },
              { id, status: "lost", cents: CENTS, on: dayIn(-4, 20) },
            );

            return UNNAMED(owner);
          },
        );

        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await refundFailed(db, org, gift, REFUND, FAILED, refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("returned_after_the_opening", "refund_returned"),
          ...waitsFor("another_refund_first", "dispute_lost_more"),
        ]);
        await win(org, gift, id);
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ...waitsFor("returned_after_the_opening", "refund_returned"),
          ...waitsFor("another_refund_first", "dispute_lost_more"),
          ...waitsFor("dispute_step_first", "dispute_won_after_loss"),
        ]);
      }));

    it("refuses an entry that says it took another amount before", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await lostAfterARefund();
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, REFUND, FAILED, refund);

        const text = JSON.stringify(await refundGraph(db, org));
        const said = String.raw`\"taken_before\": 7000`;
        expect(text).toContain(said);
        await expect(
          commitOf(
            db,
            withItsDigests(
              graphFrom(
                text.replaceAll(said, String.raw`\"taken_before\": 6000`),
              ),
            ),
          ),
        ).resolves.toBe("accounting_effect_incomplete");
      }));
  },
);
