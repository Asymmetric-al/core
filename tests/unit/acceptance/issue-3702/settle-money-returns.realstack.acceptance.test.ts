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
  bookedFor,
  dayIn,
  giftOn,
  refunded,
  refundFailed,
  noonOf,
  releaseRefunds,
  stateOf,
} from "../issue-1091/refunds-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { act, hardClose, month, softClose } from "./accounting-periods-harness";
import {
  accountFor,
  accountsOf,
  adding,
  change,
} from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  LATER,
  booksOpenedWith as openDisputed,
  disputeId,
  heardOf,
  holding,
} from "./disputes-at-the-opening-harness";
import { findingOf } from "./hard-close-harness";
import { givingKit } from "./openings-harness";
import {
  ARRIVED,
  GIVEN,
  LEFT,
  chargeOf,
  releaseAll,
  atTheEndOf,
  disputeMoved,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  retired,
  standing,
  waitsIn,
} from "./payouts-harness";
import {
  asCost,
  bookedAsCost,
  confirming,
  decidedBy,
  excessOf,
  goingTo,
  linesOfRelease,
  moneyOf,
  onlyMoney,
  passedOn,
  previewedMoney,
  refundTold,
  refusalsOf,
  settledIn,
  sendMoney,
  settlingMoney,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
  wentBack,
  withoutAGift,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const REVISED = "d".repeat(64);

const REVISED_AGAIN = "e".repeat(64);

const OPENED_WITH = 2;

const outside = (
  type: string,
  source: string,
  date: string,
  cents: number,
  over: Partial<ComponentFacts> = {},
) =>
  withoutAGift(date, cents, {
    type,
    reporting_category: type,
    source_kind: source,
    source_id: `outside_${source}`,
    ...over,
  });

const statesNow = async (db: Client, org: Books) =>
  (await settledIn(db, org)).map(({ event, amount, state }) => [
    event,
    amount,
    state,
  ]);

const entryNow = async (db: Client, org: Books) => {
  const [row] = await settledIn(db, org);

  return {
    entry_id: readText(row?.entry_id),
    entry_date: readText(row?.entry_date),
  };
};

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: money that comes back after a person booked it",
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

    const refundThatFailed = async () => {
      const books = await wentBack(db, { water: 5000 }, { water: 5000 });
      const { org, payment, id, cents, reader } = books;
      await bookedAsCost(db, org, null);
      const cost = await entryNow(db, org);

      const failed = await refundTold(db, org, payment, cents, {
        on: LATER,
        status: "failed",
        id,
      });

      const back = refundOf(payment, failed, LATER, cents, true);
      await reader.counts(back);

      return { ...books, back, cost };
    };

    it("asks a person when the provider says that another amount came back, and names the entry", async () => {
      const { org, water, reader, back, cost } = await refundThatFailed();
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          amount: 5000,
          confirm: true,
          belongs_to: { ...cost, amount: -5000 },
        },
      ]);

      const stale = await previewedMoney(
        db,
        org,
        confirming(await onlyMoney(db, org)),
      );

      expect(refusalsOf(stale)).toStrictEqual([]);
      await reader.counts({
        ...back,
        amount: 4900,
        net: 4900,
        sha256: REVISED,
      });
      const money = await onlyMoney(db, org);
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "movement",
          amount: 4900,
          confirm: false,
          roles: ["other_income", "other_liability"],
          belongs_to: { ...cost, amount: -5000 },
        },
      ]);
      expect(
        refusalsOf(await previewedMoney(db, org, confirming(money))),
      ).toStrictEqual(["choice_needed"]);
      const { id } = await accountFor(db, org, "other_income");
      await settledMoney(db, org, goingTo(money, "other_income", id, water));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "Clean water": 5000,
      });
      await expect(standing(db, org, "other_income")).resolves.toStrictEqual({
        "Clean water": -4900,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(statesNow(db, org)).resolves.toStrictEqual([
        ["money_settled", 4900, "stands"],
        ["money_settled", -5000, "stands"],
      ]);
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it("reverses the entry once the newest amount is the booked one again", async () => {
      const { org, reader, back } = await refundThatFailed();
      await reader.counts({
        ...back,
        amount: 4900,
        net: 4900,
        sha256: REVISED,
      });
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { amount: 4900, confirm: false },
      ]);
      await reader.counts({ ...back, sha256: REVISED_AGAIN });
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { amount: 5000, confirm: true },
      ]);
      await settledMoney(db, org, confirming(await onlyMoney(db, org)));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it("shows a return once when the provider calls it something else, and books it once", async () => {
      const { org, water, reader, back, cost } = await refundThatFailed();
      await reader.counts({
        ...withoutAGift(LATER, 5000),
        id: back.id,
        sha256: REVISED,
      });
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "movement",
          class: null,
          amount: 5000,
          confirm: false,
          belongs_to: { ...cost, amount: -5000 },
        },
      ]);
      const money = await onlyMoney(db, org);
      const { id } = await accountFor(db, org, "other_income");
      await settledMoney(db, org, goingTo(money, "other_income", id, water));
      await expect(
        previewedMoney(db, org, confirming(money)),
      ).resolves.toStrictEqual({ outcome: "stale" });
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "Clean water": 5000,
      });
      await expect(standing(db, org, "other_income")).resolves.toStrictEqual({
        "Clean water": -5000,
      });
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it("says it when a booked return changes afterwards, and lets a person start over", async () => {
      const { org, reader, back } = await refundThatFailed();
      const money = await onlyMoney(db, org);
      await settledMoney(db, org, confirming(money));
      await reader.counts({
        ...back,
        amount: 4900,
        net: 4900,
        sha256: REVISED,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(statesNow(db, org)).resolves.toStrictEqual([
        ["money_returned", 5000, "changed"],
        ["money_settled", -5000, "came_back"],
      ]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toMatchObject({
        state: "open",
        found: 1,
        items: [
          { kind: "entry", what: "money_returned", state: "amount_differs" },
        ],
      });
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { amount: 4900, confirm: false },
      ]);
    });

    it("takes a return back before the entry that it answers", async () => {
      const { org } = await refundThatFailed();
      const [settled] = await settledIn(db, org);
      const went = readText(settled?.money_id);
      const came = await onlyMoney(db, org);
      await settledMoney(db, org, confirming(came));
      expect(
        refusalsOf(await previewedMoney(db, org, takingMoneyBack(went))),
      ).toStrictEqual(["money_came_back"]);
      await settledMoney(db, org, takingMoneyBack(came));
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { money_id: came, amount: 5000, confirm: true },
      ]);
      await settledMoney(db, org, takingMoneyBack(went));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
    });

    it.each([
      [
        "refund",
        outside("refund", "refund", GIVEN, -5000),
        outside("refund_failure", "refund", LEFT, 5000),
      ],
      [
        "dispute",
        outside("adjustment", "dispute", GIVEN, -5000, {
          reporting_category: "dispute",
        }),
        outside("adjustment", "dispute", LEFT, 5000, {
          reporting_category: "dispute_reversal",
        }),
      ],
    ])(
      "reverses an outside %s exactly, and offers nothing else",
      async (_, gone, back) => {
        const { org, water, operating } = await payoutBooks(db);
        const processor = processorFor(db, org);
        await processor.counts(gone);
        const went = await onlyMoney(db, org);
        await bookedAsCost(db, org, water);
        await processor.counts(back);
        const money = await onlyMoney(db, org);
        await expect(decidedBy(db, org)).resolves.toMatchObject([
          { amount: 5000, confirm: true, roles: [] },
        ]);
        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
          found: 1,
        });
        const { id } = await accountFor(db, org, "other_income");
        expect(
          refusalsOf(
            await previewedMoney(
              db,
              org,
              goingTo(money, "other_income", id, operating),
            ),
          ),
        ).toStrictEqual(["account_not_allowed"]);
        const release = await settledMoney(db, org, confirming(money));
        await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
          {
            on: LEFT,
            lines: [
              ["processor_clearing", "Clean water", 5000],
              ["expense", "Clean water", -5000],
            ],
          },
        ]);
        await expect(
          standing(db, org, "processor_clearing"),
        ).resolves.toStrictEqual({});
        expect(
          refusalsOf(await previewedMoney(db, org, takingMoneyBack(went))),
        ).toStrictEqual(["money_came_back"]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it.each([
      [
        "payment",
        "other_income",
        outside("payment", "charge", GIVEN, 5000, {
          reporting_category: "charge",
        }),
        outside("payment_failure_refund", "charge", LEFT, -5000, {
          reporting_category: "charge_failure",
        }),
      ],
      [
        "top-up",
        "other_liability",
        outside("topup", "topup", GIVEN, 5000),
        outside("topup_reversal", "topup", LEFT, -5000),
      ],
    ])(
      "reverses an outside %s that failed after a person booked it",
      async (_, accountRole, came, gone) => {
        const { org, water } = await payoutBooks(db);
        const processor = processorFor(db, org);
        await processor.counts(came);
        const { id } = await accountFor(db, org, accountRole);
        await settledMoney(
          db,
          org,
          goingTo(await onlyMoney(db, org), accountRole, id, water),
        );
        await processor.counts(gone);
        await expect(decidedBy(db, org)).resolves.toMatchObject([
          { amount: -5000, confirm: true, roles: [] },
        ]);
        await settledMoney(db, org, confirming(await onlyMoney(db, org)));

        for (const role of [accountRole, "processor_clearing"]) {
          await expect(standing(db, org, role)).resolves.toStrictEqual({});
        }

        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it("is never dated before the entry that it answers, when its month opens again", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const months = [month(-3), month(-2), month(-1)];
      await softClose(db, org, ...months);
      await hardClose(db, org, ...months);
      await processor.counts(outside("refund", "refund", GIVEN, -5000));
      await bookedAsCost(db, org, water);
      await expect(
        act(db, org, "reopen_to_soft_closed", month(-1)),
      ).resolves.toMatchObject({ outcome: "applied" });
      await processor.counts(outside("refund_failure", "refund", LEFT, 5000));
      const money = await onlyMoney(db, org);
      const release = await settledMoney(db, org, confirming(money));
      await expect(linesOfRelease(db, release)).resolves.toMatchObject([
        { on: month(0) },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("asks about what went first when both halves are news", async () => {
      const { org, operating } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const other = withoutAGift(GIVEN, 9000);
      const gone = outside("refund", "refund", GIVEN, -5000);
      const { id } = await accountFor(db, org, "other_income");
      await processor.counts(other);
      await settledMoney(
        db,
        org,
        goingTo(await onlyMoney(db, org), "other_income", id, operating),
      );
      await processor.counts(
        gone,
        outside("refund_failure", "refund", ARRIVED, 5000),
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await processor.pays(paidOn(LEFT, LEFT, 4000), [other, gone]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -5000, null],
        ["movement", 5000, "decide_the_other_first"],
      ]);
      const [went, came] = await decidedBy(db, org);
      const money = readText(came?.money_id);
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            goingTo(money, "other_income", id, operating),
          ),
        ),
      ).toStrictEqual(["decide_the_other_first"]);
      await bookedAsCost(db, org, operating, readText(went?.money_id));
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { money_id: money, confirm: true, reason: null },
      ]);
      await settledMoney(db, org, confirming(money));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      expect(waitsIn(await payoutReview(db, org))).toStrictEqual([[], []]);
    });

    const bothBooked = async () => {
      const { org, gift, planted } = await passedOn(db, 20_000);

      const id = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 24_000,
        on: dayIn(-2, 20),
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 24_000,
        on: dayIn(-2, 24),
        id,
      });
      await releaseRefunds(db, org);

      for (const row of await decidedBy(db, org)) {
        await bookedAsCost(db, org, org.fund, readText(row.money_id));
      }

      await expect(standing(db, org, "expense")).resolves.toStrictEqual({
        "R1a fund": 24_000,
      });

      return { org, gift, planted, id };
    };

    it("asks a person when a dispute that they booked comes back with another amount, and names the entry", async () => {
      const { org, gift, id } = await bothBooked();
      const processor = processorFor(db, org);
      await disputeTold(db, org, gift, {
        status: "won",
        cents: 24_000,
        on: GIVEN,
        id,
      });
      await processor.counts(
        disputeMoved(gift, id, dayIn(-2, 20), 24_000),
        disputeMoved(gift, id, GIVEN, 23_000, { back: true }),
      );

      const loss = (await settledIn(db, org)).find(
        ({ kind }) => kind === "loss",
      );

      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "movement",
          amount: 23_000,
          confirm: false,
          reason: null,
          belongs_to: { entry_id: loss?.entry_id, amount: -20_000 },
        },
      ]);
      const money = await onlyMoney(db, org);
      expect(
        refusalsOf(await previewedMoney(db, org, confirming(money))),
      ).toStrictEqual(["choice_needed"]);
      const { id: income } = await accountFor(db, org, "other_income");
      await settledMoney(
        db,
        org,
        goingTo(money, "other_income", income, org.fund),
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(standing(db, org, "other_income")).resolves.toStrictEqual({
        "R1a fund": -23_000,
      });
    });

    it("reverses the loss and what was above the gift in one confirmation when a person booked both", async () => {
      const { org, gift, planted, id } = await bothBooked();
      await disputeTold(db, org, gift, {
        status: "won",
        cents: 24_000,
        on: GIVEN,
        id,
      });
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { kind: "loss", amount: 24_000, confirm: true, reason: null },
      ]);
      const loss = await onlyMoney(db, org);
      const rest = await excessOf(db, id, 3);
      const release = await settledMoney(db, org, confirming(loss));
      await expect(linesOfRelease(db, release)).resolves.toStrictEqual(
        [20_000, 4000].map((cents) => ({
          on: GIVEN,
          lines: [
            ["processor_clearing", "R1a fund", cents],
            ["expense", "R1a fund", -cents],
          ],
        })),
      );
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(statesNow(db, org)).resolves.toMatchObject([
        ["money_returned", expect.any(Number), "returned"],
        ["money_returned", expect.any(Number), "returned"],
        ["money_settled", expect.any(Number), "came_back"],
        ["money_settled", expect.any(Number), "came_back"],
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
      await settledMoney(db, org, takingMoneyBack(rest));
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { money_id: rest, kind: "excess", amount: 4000, confirm: true },
      ]);
      await settledMoney(db, org, confirming(rest));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
    });

    async function lostAfterRefunds(opened: boolean, third = false) {
      const { org, water, operating } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const gift = await giftOn(db, org, dayIn(-1, 3), [
        { amount: 10_000, fund: water },
      ]);

      await processor.counts(chargeOf(gift, dayIn(-1, 3), 10_000, 0));

      for (const [id, cents] of [
        ["re_a", 1000],
        ["re_b", 2000],
        ...(third ? [["re_c", 500] as const] : []),
      ] as const) {
        await refunded(db, org, gift, cents, dayIn(-1, 5), id);
        await processor.counts(refundOf(gift, id, dayIn(-1, 5), cents));
      }

      await releaseAll(db, org);

      const dispute = await disputeTold(db, org, gift, {
        status: opened ? "needs_response" : "lost",
        cents: 10_000,
        on: dayIn(-1, 7),
      });

      await processor.counts(disputeMoved(gift, dispute, dayIn(-1, 7), 10_000));
      await releaseAll(db, org);

      if (opened) {
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: dayIn(-1, 8),
          id: dispute,
        });
        await releaseAll(db, org);
      }

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["excess", third ? -3500 : -3000, null],
      ]);

      const fail = async (cents: 500 | 1000 | 2000 = 1000, day = 12) => {
        const id = { 500: "re_c", 1000: "re_a", 2000: "re_b" }[cents];
        const on = dayIn(-1, day);

        await refundFailed(db, org, gift, cents, on, id);
        await processor.counts(refundOf(gift, id, on, cents, true));
      };

      const win = async () => {
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 10_000,
          on: dayIn(-1, 16),
          id: dispute,
        });
        await processor.counts(
          disputeMoved(gift, dispute, dayIn(-1, 16), 10_000, { back: true }),
        );
        await releaseAll(db, org);
      };

      return { org, operating, fail, win, processor, water };
    }

    it.each([
      [false, false],
      [true, false],
      [true, true],
    ])(
      "counts later takes together without holding another refund (larger first %s, third %s)",
      async (large, third) => {
        const { org, operating, fail, processor, water } =
          await lostAfterRefunds(false, third);

        const other = await giftOn(db, org, dayIn(-1, 4), [
          { amount: 5000, fund: water },
        ]);

        await processor.counts(chargeOf(other, dayIn(-1, 4), 5000, 0));
        await releaseAll(db, org);
        await fail(large ? 2000 : 1000, 11);
        const id = await onlyMoney(db, org);
        await bookedAsCost(db, org, operating);
        await fail(large ? 1000 : 2000, 12);

        if (third) {
          await fail(500, 13);
        }

        await refunded(db, org, other, 700, dayIn(-1, 14), "re_other");
        await processor.counts(refundOf(other, "re_other", dayIn(-1, 14), 700));

        const takes = (await stateOf(db, org)).filter(
          ([event]) => event === "dispute_lost_more",
        );

        expect(takes.slice(0, 2).map((row) => row.slice(1, 3))).toStrictEqual([
          ["in", null],
          ["waits", "booked_by_hand"],
        ]);
        expect(takes).toHaveLength(third ? 3 : 2);
        await releaseRefunds(db, org);
        const entries = await bookedFor(db, other.gift);
        expect(entries.map(({ event }) => event)).toStrictEqual(["refund"]);
        expect(
          entries[0]?.lines.map((line) => line.slice(0, 3)),
        ).toContainEqual(["processor_clearing", water, 700]);
        await settledMoney(db, org, takingMoneyBack(id));
        await releaseAll(db, org);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it.each([true, false])(
      "leaves no decision after a win (both refunds failed %s)",
      async (both) => {
        const { org, operating, fail, win } = await lostAfterRefunds(true);
        const id = await onlyMoney(db, org);
        await bookedAsCost(db, org, operating);
        await fail();

        await (both
          ? fail(2000, 14)
          : settledMoney(db, org, takingMoneyBack(id)));

        await win();
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);

        if (both) {
          await settledMoney(db, org, takingMoneyBack(id));
          await releaseAll(db, org);
        }

        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it.each([true, false])(
      "holds the return until the changed loss goes (opened %s)",
      async (opened) => {
        const { org, operating, fail, win } = await lostAfterRefunds(opened);
        const id = await onlyMoney(db, org);
        await bookedAsCost(db, org, operating);
        const entry = await entryNow(db, org);
        await fail();
        await releaseAll(db, org);
        await win();
        const money = await onlyMoney(db, org);
        const income = await accountFor(db, org, "other_income");
        const choice = goingTo(money, "other_income", income.id, operating);
        await expect(decidedBy(db, org)).resolves.toMatchObject([
          {
            amount: 2000,
            reason: "decide_the_other_first",
            belongs_to: { ...entry, amount: -3000 },
          },
        ]);
        const preview = await previewedMoney(db, org, choice);
        expect(refusalsOf(preview)).toContain("decide_the_other_first");
        const command = settlingMoney(org, choice, preview);
        await expect(sendMoney(db, org, command)).resolves.toMatchObject({
          outcome: "refused",
          reason: "decide_the_other_first",
        });
        await settledMoney(db, org, takingMoneyBack(id));
        await releaseAll(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      },
    );

    it.each([
      [true, true],
      [false, true],
      [true, false],
      [false, false],
    ])(
      "books only the excess after a later take (opened %s, released %s)",
      async (opened, released) => {
        const { org, operating, fail, win } = await lostAfterRefunds(opened);
        await fail();

        if (released) {
          await releaseAll(db, org);
        }

        await expect(waitingMoney(db, org)).resolves.toStrictEqual([
          ["excess", -2000, null],
        ]);
        await bookedAsCost(db, org, operating);
        await releaseAll(db, org);
        await expect(
          standing(db, org, "processor_clearing"),
        ).resolves.toStrictEqual({ "R1a fund": -2000 });
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await win();
        await expect(statesNow(db, org)).resolves.toContainEqual([
          "money_returned",
          2000,
          "returned",
        ]);
        await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      },
    );

    it("keeps each earlier excess valid through later takes and their take-backs", async () => {
      const { org, operating, fail, win } = await lostAfterRefunds(true);
      const id = await onlyMoney(db, org);
      await bookedAsCost(db, org, operating);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);

      for (const second of [false, true]) {
        await fail(second ? 2000 : 1000, second ? 14 : 12);
        await expect(statesNow(db, org)).resolves.toContainEqual([
          "money_settled",
          second ? -2000 : -3000,
          "changed",
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await settledMoney(db, org, takingMoneyBack(id));
        await releaseAll(db, org);

        if (!second) {
          await bookedAsCost(db, org, operating);
        }
      }

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await win();
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("clears the receivable of the opening when a loss was won back before anyone booked it", async () => {
      const id = disputeId();

      const { org, stage } = await openDisputed(db, async (books) => {
        const paid = await givingKit(db).given(books, noonOf(GIVEN_ON));
        await heardOf(db, books, paid.pi, id, [
          ["needs_response", 10_000, BEFORE],
        ]);

        return {
          stage: paid,
          lines: holding(
            books.fund,
            { gift_reference: `Payment ${paid.donation}` },
            { owed: 10_000 },
          ),
        };
      });

      const told = async (status: DisputeStatus, on: string) =>
        await disputeTold(
          db,
          org,
          { stage },
          { status, cents: 10_000, on, id },
        );

      await told("lost", AFTER);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["unposted", -10_000, null],
      ]);
      await db.query("SAVEPOINT before_loss");
      await bookedAsCost(db, org, null);
      await told("won", LATER);
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { kind: "unposted", confirm: true, belongs_to: { amount: -10_000 } },
      ]);
      await db.query("ROLLBACK TO before_loss");
      await told("won", LATER);
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "unposted",
          amount: 10_000,
          confirm: true,
          belongs_to: null,
          roles: [],
        },
      ]);
      await expect(
        findingOf(db, org, month(-2), "ended_disputes"),
      ).resolves.toMatchObject({ state: "open" });

      const release = await settledMoney(
        db,
        org,
        confirming(await onlyMoney(db, org)),
      );

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: LATER,
          lines: [
            ["processor_clearing", "R1a fund", 10_000],
            ["processor_dispute_receivable", "R1a fund", -10_000],
          ],
        },
      ]);
      await expect(
        standing(db, org, "processor_dispute_receivable"),
      ).resolves.toStrictEqual({});
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(
        findingOf(db, org, month(-2), "ended_disputes"),
      ).resolves.toMatchObject({ state: "clear" });
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
    });

    it("reverses an entry on an account that is retired since", async () => {
      const { org, payment, id, cents, reader } = await wentBack(
        db,
        { water: 5000 },
        { water: 5000 },
      );

      await expect(
        change(
          db,
          org,
          adding(org, {
            p_chart_role: "expense",
            p_number: "5190",
            p_name: "Provider charges",
          }),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });

      const account = (await accountsOf(db, org)).find(
        ({ number }) => number === "5190",
      );

      const cost = readText(account?.account_id);
      const went = await onlyMoney(db, org);
      await settledMoney(db, org, asCost(went, cost, null));
      await retired(db, org, cost);
      await refundTold(db, org, payment, cents, {
        on: LATER,
        status: "failed",
        id,
      });
      await reader.counts(refundOf(payment, id, LATER, cents, true));
      expect(
        refusalsOf(await previewedMoney(db, org, takingMoneyBack(went))),
      ).toStrictEqual([]);
      await settledMoney(db, org, confirming(await onlyMoney(db, org)));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );
      await expect(moneyOf(db, org)).resolves.toMatchObject({
        decide: { count: 0 },
        settled: { count: 2, to_take_back: 0 },
      });
    });
  },
);
