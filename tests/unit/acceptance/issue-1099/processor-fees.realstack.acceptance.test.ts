import { randomUUID } from "node:crypto";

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
import { read } from "../issue-1041/accounting-policy-harness";
import {
  callReleases,
  listOf,
  release,
  settle,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import {
  booked,
  dayIn,
  giftOn,
  refundBooks,
  withoutTheRight,
} from "../issue-1091/refunds-harness";
import { fundNamed } from "../issue-1081/payout-story";
import { EITHER } from "../issue-1090/correction-policy-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  hardClose,
  month,
  softClose,
  tenantAdmin,
} from "../issue-3702/accounting-periods-harness";
import { reportsServiceFor } from "../issue-3702/accounting-reports-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import { sqlOf } from "../issue-3702/posted-gifts-harness";
import {
  askCosts,
  balancesOf,
  blocksIn,
  bookedCosts,
  changed,
  chargeOn,
  confirmFeeRule,
  costReview,
  costsIn,
  disputeOn,
  feeBooks,
  feeRule,
  providerFeeOn,
  readAgain,
  readFees,
  releaseCosts,
  releasingCosts,
} from "./fees-harness";

const DAY = dayIn(-1, 10);

const feeFundChanges = filesFrom("20270357367003_al3702_fee_fund.sql");
const beforeFeeFund = undoing(feeFundChanges).map(sqlOf).join("\n");

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1099 in books that Asym keeps: what the payment processor charges is a cost of the organization",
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

    const line = (
      role_: string,
      fund: string,
      cents: number,
      expense = true,
    ) => [
      role_,
      fund,
      cents,
      expense ? "without_donor_restrictions" : "not_applicable",
      expense ? "management" : null,
      expense ? "united_states" : null,
    ];

    it("books the seven costs of the paper figures, each once, in the Fund the rules name", async () => {
      const org = await feeBooks(db);
      await booked(db, org, DAY, [{ amount: 29_500 }]);
      const before = await balancesOf(db, org);

      const charge = chargeOn(DAY, 10_000, 320);
      const dispute = disputeOn(DAY, 2500, 1500, 6);

      const costs = [
        charge,
        chargeOn(DAY, 5000, 175, {}, 1),
        chargeOn(DAY, 2500, 103, {}, 2),
        providerFeeOn(DAY, 200, 3),
        chargeOn(DAY, 4000, 146, {}, 4),
        chargeOn(DAY, 8000, 262, {}, 5),
        dispute,
      ];

      const cents = [320, 175, 103, 200, 146, 262, 1500];

      await readFees(db, org, costs);

      const review = await costReview(db, org);
      expect(review).toMatchObject({
        outcome: "found",
        month_start: month(-1),
        period_start: month(-1),
        period_state: "open",
        blocks: [],
        stopped_by: null,
        next_after: null,
        may_release: true,
        months: [{ month_start: month(-1), state: "open", costs: 7 }],
      });
      expect(costsIn(review)).toStrictEqual(
        costs.map((cost, index) => [
          cost.id,
          "processor_cost",
          "in",
          null,
          cents[index],
          DAY,
        ]),
      );
      expect(
        listOf(review.recorded).map(({ side, role: account, amount }) => [
          side,
          account,
          amount,
        ]),
      ).toStrictEqual([
        ["debit", "dispute_fee", 1500],
        ["debit", "processor_fee", 1206],
        ["credit", "processor_clearing", 2706],
      ]);

      const id = await releaseCosts(db, org);
      const entries = await bookedCosts(db, org);
      expect(entries).toHaveLength(7);
      expect(entries.map(({ date }) => date)).toStrictEqual(
        costs.map(() => DAY),
      );
      expect(
        entries.find(({ component }) => component === charge.id),
      ).toStrictEqual({
        component: charge.id,
        event: "processor_cost",
        date: DAY,
        lines: [
          line("processor_fee", org.fund, 320),
          line("processor_clearing", org.fund, -320, false),
        ],
      });
      expect(
        entries.find(({ component }) => component === dispute.id)?.lines,
      ).toStrictEqual([
        line("dispute_fee", org.fund, 1500),
        line("processor_clearing", org.fund, -1500, false),
      ]);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        ...before,
        dispute_fee: 1500,
        processor_fee: 1206,
        processor_clearing: Number(before.processor_clearing) - 2706,
      });
      expect(costsIn(await costReview(db, org))).toStrictEqual([]);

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
        holds: "costs",
        gift_count: 7,
        amount: 2706,
        mapping_version: null,
        gifts: [],
        refunds: [],
        cost_totals: {
          charged: { costs: 7, amount: 2706 },
          returned: { costs: 0, amount: 0 },
        },
      });
      expect(listOf(readRow(data).costs)[0]).toMatchObject({
        component_id: charge.id,
        event: "processor_cost",
        amount: 320,
        role: "processor_fee",
        date: DAY,
      });
    });

    it("keeps gifts moving when earlier rules named no Fund for costs", async () => {
      await db.query(beforeFeeFund);
      const org = await refundBooks(db);
      await expect(
        confirmFeeRule(db, org, null, { processor_fee_fund: "not_decided" }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await settle(db);
      await db.query(feeFundChanges.map(sqlOf).join("\n"));
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      const review = await costReview(db, org);
      expect(blocksIn(review)).toStrictEqual([["policy", "cost_fund_missing"]]);
      expect(costsIn(review)).toMatchObject([
        [expect.any(String), "processor_cost", "held", null, 320, DAY],
      ]);
      expect(review.review_sha256).toBeNull();
      await booked(db, org, DAY, [{ amount: 10_000 }]);

      const asked = releasingCosts(org, {
        ...review,
        review_sha256: "0".repeat(64),
      });

      await expect(release(db, org, asked)).resolves.toMatchObject({
        error: "22023",
      });
      await expect(
        release(db, org, {
          ...asked,
          p_costs: {
            cost_ids: listOf(review.costs).map(({ cost_id }) =>
              readText(cost_id),
            ),
            treatment: "own_date",
          },
        }),
      ).resolves.toMatchObject({
        outcome: "blocked",
        reason: "cost_fund_missing",
      });
      await expect(read(db, org)).resolves.toMatchObject({
        data: { outcome: "found" },
      });
      await expect(confirmFeeRule(db, org)).resolves.toMatchObject({
        outcome: "applied",
      });
      expect(blocksIn(await costReview(db, org))).toStrictEqual([]);
    });

    it("does not charge the organization under the former per-gift fee choice", async () => {
      await db.query(beforeFeeFund);
      const org = await refundBooks(db);
      await expect(
        confirmFeeRule(db, org, feeRule(org), {
          processor_fee_fund: "fund_of_the_gift",
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      const review = await costReview(db, org);
      expect(blocksIn(review)).toStrictEqual([
        ["policy", "fees_by_gift_not_ready"],
      ]);
      expect(review.review_sha256).toBeNull();
    });

    it("says which answer is missing when the costs belong to activity abroad", async () => {
      const org = await refundBooks(db);
      await confirmFeeRule(
        db,
        org,
        feeRule(org, { activity_region: "europe" }),
        {
          foreign_activity_location: "not_decided",
        },
      );
      await readFees(db, org, [
        chargeOn(DAY, 10_000, 320),
        disputeOn(DAY, 2500, 1500),
      ]);
      expect(blocksIn(await costReview(db, org))).toStrictEqual([
        ["policy_choice", "activity_rule_not_decided"],
      ]);
      await confirmFeeRule(
        db,
        org,
        feeRule(org, { activity_region: "europe" }),
        {
          foreign_activity_location: "where_the_work_was_done",
        },
      );
      expect(blocksIn(await costReview(db, org))).toStrictEqual([]);
    });

    it("uses the former default when the processor fee choice was undecided", async () => {
      await db.query(beforeFeeFund);
      const org = await refundBooks(db);
      await expect(
        confirmFeeRule(db, org, feeRule(org), {
          processor_fee_fund: "not_decided",
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      await releaseCosts(db, org);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        processor_clearing: -320,
        processor_fee: 320,
      });
    });

    it("turns the sides for a fee that the processor gave back", async () => {
      const org = await feeBooks(db);
      const back = providerFeeOn(DAY, -150);
      await readFees(db, org, [chargeOn(DAY, 10_000, 320), back]);
      const review = await costReview(db, org);
      expect(
        costsIn(review).find(([component]) => component === back.id),
      ).toStrictEqual([
        back.id,
        "processor_cost_returned",
        "in",
        null,
        150,
        DAY,
      ]);
      const id = await releaseCosts(db, org);
      expect(
        (await bookedCosts(db, org)).find(
          ({ component }) => component === back.id,
        )?.lines,
      ).toStrictEqual([
        line("processor_fee", org.fund, -150),
        line("processor_clearing", org.fund, 150, false),
      ]);

      const { data } = await callReleases(
        db,
        org.finance,
        "read_accounting_releases",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_before_sequence: null,
        },
      );

      expect(listOf(readRow(data).releases)[0]).toMatchObject({
        id,
        holds: "costs",
        amount: 470,
        cost_totals: {
          charged: { costs: 1, amount: 320 },
          returned: { costs: 1, amount: 150 },
        },
      });
    });

    it("books only the difference when the processor changes a fee, in the Fund that took the first part", async () => {
      const org = await feeBooks(db);
      const first = chargeOn(DAY, 10_000, 320);
      await readFees(db, org, [first]);
      await releaseCosts(db, org);

      const other = await fundNamed(db, org, "Office");
      await confirmFeeRule(db, org, feeRule(org, { fund_id: other }));
      await readAgain(db, org, changed(first, 350));
      expect(costsIn(await costReview(db, org))).toStrictEqual([
        [first.id, "processor_cost", "in", null, 30, DAY],
      ]);
      await releaseCosts(db, org);
      await readAgain(db, org, changed(first, 0));
      expect(costsIn(await costReview(db, org))).toStrictEqual([
        [first.id, "processor_cost_returned", "in", null, 350, DAY],
      ]);
      await releaseCosts(db, org);

      const lines = (await bookedCosts(db, org)).map(({ lines: l }) => l);
      expect(lines).toStrictEqual([
        [
          line("processor_fee", org.fund, 320),
          line("processor_clearing", org.fund, -320, false),
        ],
        [
          line("processor_fee", org.fund, 30),
          line("processor_clearing", org.fund, -30, false),
        ],
        [
          line("processor_fee", org.fund, -350),
          line("processor_clearing", org.fund, 350, false),
        ],
      ]);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        processor_clearing: 0,
        processor_fee: 0,
      });
    });

    it("asks nobody again when the processor's record changes but the fee does not", async () => {
      const org = await feeBooks(db);
      const first = chargeOn(DAY, 10_000, 320);
      await readFees(db, org, [first]);
      await releaseCosts(db, org);
      await readAgain(db, org, {
        ...changed(first, 320),
        available_on: first.available_on + 86_400,
      });
      expect(costsIn(await costReview(db, org))).toStrictEqual([]);
    });

    it("leaves what the opening balances hold alone, and says how many", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [
        chargeOn(dayIn(-4, 20), 10_000, 320),
        chargeOn(dayIn(-3, 1), 5000, 175),
      ]);
      const review = await costReview(db, org);
      expect(review.in_the_opening).toBe(1);
      expect(costsIn(review)).toMatchObject([
        [expect.any(String), "processor_cost", "in", null, 175, dayIn(-3, 1)],
      ]);
    });

    it("books the fee of a bank debit that was on its way when the books opened", async () => {
      const org = await feeBooks(db);
      const began = dayIn(-4, 28);
      const debit = { type: "payment" };

      const failureOf = (tried: ReturnType<typeof chargeOn>, date: string) =>
        chargeOn(date, -tried.amount, 0, {
          type: "payment_failure_refund",
          reporting_category: "charge_failure",
          source_id: tried.source_id,
          payment_intent: tried.payment_intent,
        });

      const { stage: later } = await giftOn(db, org, dayIn(-3, 3));
      const { stage: earlier } = await giftOn(db, org, dayIn(-4, 30));

      const succeeded = chargeOn(
        began,
        10_000,
        80,
        { ...debit, payment_intent: later.pi },
        1,
      );

      const inTime = chargeOn(
        began,
        10_000,
        70,
        { ...debit, payment_intent: earlier.pi },
        2,
      );

      const failed = chargeOn(began, 5000, 40, debit, 3);
      const failedInTime = chargeOn(began, 5000, 30, debit, 4);
      const unknown = chargeOn(began, 5000, 20, debit, 5);
      await readFees(db, org, [
        succeeded,
        inTime,
        failed,
        failureOf(failed, dayIn(-3, 4)),
        failedInTime,
        failureOf(failedInTime, dayIn(-4, 29)),
        unknown,
      ]);

      const review = await costReview(db, org);
      expect(review.in_the_opening).toBe(3);
      expect(costsIn(review)).toStrictEqual([
        [succeeded.id, "processor_cost", "in", null, 80, month(-3)],
        [failed.id, "processor_cost", "in", null, 40, month(-3)],
      ]);
      await releaseCosts(db, org);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        processor_clearing: -120,
        processor_fee: 120,
      });
    });

    it("shows no row for money that costs nothing, and none for a payout", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [
        chargeOn(DAY, 10_000, 0),
        chargeOn(DAY, -5000, 0, {
          type: "payout",
          reporting_category: "payout",
          source_kind: "payout",
          payment_intent: null,
        }),
      ]);
      await expect(costReview(db, org)).resolves.toMatchObject({
        costs: [],
        months: [],
        month_start: null,
        review_sha256: null,
      });
    });

    it("counts no month for a fee of nothing that names a part of nothing", async () => {
      const org = await feeBooks(db);
      const nothing = [{ amount: 0, currency: "usd", type: "stripe_fee" }];
      const free = { fee_parts: nothing };
      const fee = chargeOn(dayIn(-2, 5), 10_000, 320);
      await readFees(db, org, [
        chargeOn(dayIn(-2, 4), 10_000, 0, free),
        fee,
        chargeOn(DAY, 5000, 175),
      ]);
      await expect(costReview(db, org)).resolves.toMatchObject({
        months: [
          { month_start: month(-2), costs: 1 },
          { month_start: month(-1), costs: 1 },
        ],
      });
      await releaseCosts(db, org);
      await readAgain(db, org, { ...changed(fee, 0), ...free });
      const review = await costReview(db, org);
      expect(costsIn(review)).toMatchObject([
        [fee.id, "processor_cost_returned", "in", null, 320, dayIn(-2, 5)],
      ]);
      await releaseCosts(db, org);
      await expect(costReview(db, org)).resolves.toMatchObject({
        month_start: month(-1),
        months: [{ month_start: month(-1), costs: 1 }],
      });
    });

    it("is named among what a report is missing, up to the report's last month", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [
        chargeOn(dayIn(-4, 20), 10_000, 320),
        chargeOn(dayIn(-2, 5), 10_000, 320),
        chargeOn(DAY, 5000, 175),
      ]);

      const missing = async () =>
        await Promise.all(
          [month(-3), month(-2), month(-1)].map(async (lastMonth) => {
            const answer = await reportsServiceFor(
              db,
              org.finance,
            ).getReportGaps({ lastMonth });

            return answer.outcome === "found"
              ? answer.gaps.feesNotReleased
              : answer.outcome;
          }),
        );

      await expect(missing()).resolves.toStrictEqual([0, 1, 2]);
      await releaseCosts(db, org);
      await expect(missing()).resolves.toStrictEqual([0, 0, 1]);
    });

    it("holds back only the cost that Core can't be sure of, with its reason", async () => {
      const org = await feeBooks(db);

      const strange = chargeOn(DAY, 1000, 59, {
        fee_parts: [{ amount: 59, currency: "usd", type: "future" }],
      });

      const unknown = chargeOn(
        DAY,
        1000,
        40,
        { type: "future", reporting_category: "future" },
        1,
      );

      const parts = chargeOn(
        DAY,
        1000,
        59,
        { fee_parts: [{ amount: 58, currency: "usd", type: "stripe_fee" }] },
        2,
      );

      const good = chargeOn(DAY, 10_000, 320, {}, 3);
      await readFees(db, org, [strange, unknown, parts, good]);
      const review = await costReview(db, org);
      expect(costsIn(review)).toStrictEqual([
        [strange.id, null, "waits", "cost_unknown_part", null, null],
        [unknown.id, null, "waits", "cost_unknown_kind", null, null],
        [parts.id, null, "waits", "cost_fee_differs", null, null],
        [good.id, "processor_cost", "in", null, 320, DAY],
      ]);
      await releaseCosts(db, org);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        processor_clearing: -320,
        processor_fee: 320,
      });
    });

    it("counts a cost in another currency apart and never books it", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [
        chargeOn(DAY, 1000, 59, {
          currency: "eur",
          fee_parts: [{ amount: 59, currency: "eur", type: "stripe_fee" }],
        }),
      ]);
      await expect(costReview(db, org)).resolves.toMatchObject({
        costs: [],
        in_other_currency: 1,
        review_sha256: null,
      });
    });

    it("puts the costs of a hard-closed month where the correction rules say", async () => {
      const org = await feeBooks(db);
      const late = dayIn(-2, 10);
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));
      await readFees(db, org, [chargeOn(late, 10_000, 320)]);
      const review = await costReview(db, org);
      expect(review).toMatchObject({
        month_start: month(-2),
        period_start: month(-1),
        decision: {
          state: "ready",
          treatment: "first_open_month",
          first_open_month: month(-1),
        },
      });
      await releaseCosts(db, org);
      await expect(bookedCosts(db, org)).resolves.toMatchObject([
        { date: month(-1) },
      ]);
    });

    it("asks a person where a closed month's costs go when the rules leave a choice, and never takes the answer for another month", async () => {
      const org = await feeBooks(db, EITHER);
      const admin = await tenantAdmin(db, org);
      const first = chargeOn(dayIn(-3, 10), 10_000, 320);
      const second = chargeOn(dayIn(-2, 10), 4000, 146);
      await readFees(db, org, [first, second]);
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));

      const asked = await costReview(db, org, {}, admin);
      expect(asked).toMatchObject({
        month_start: month(-3),
        may_choose: true,
        decision: { state: "choose", reason: "several_ways", treatment: null },
        review_sha256: null,
      });
      expect(costsIn(asked)).toMatchObject([
        [first.id, "processor_cost", "choose", "several_ways", 320, null],
      ]);

      const chosen = {
        p_month_start: month(-3),
        p_treatment: "first_open_month",
      };

      await releaseCosts(db, org, chosen, {}, admin);
      await expect(bookedCosts(db, org)).resolves.toMatchObject([
        { component: first.id, date: month(-1) },
      ]);
      await expect(costReview(db, org, chosen, admin)).resolves.toMatchObject({
        month_start: month(-2),
        decision: { state: "choose", reason: "several_ways", treatment: null },
        review_sha256: null,
      });
    });

    it("lets only a person who may book in a soft-closed month release its costs, each on its own day, and other months go on", async () => {
      const org = await feeBooks(db);
      await softClose(db, org, month(-3), month(-2));
      const admin = await tenantAdmin(db, org);
      await withoutTheRight(
        db,
        "staff_finance",
        "accounting.adjust_closed_periods",
      );
      const early = chargeOn(dayIn(-2, 10), 10_000, 320);
      const later = chargeOn(dayIn(-2, 20), 4000, 146);
      const now = chargeOn(DAY, 5000, 175);
      await readFees(db, org, [early, later, now]);
      const review = await costReview(db, org);
      expect(review).toMatchObject({
        month_start: month(-2),
        decision: { state: "waits", reason: "month_soft_closed" },
        review_sha256: null,
      });
      expect(costsIn(review)).toStrictEqual([
        [early.id, "processor_cost", "waits", "month_soft_closed", 320, null],
        [later.id, "processor_cost", "waits", "month_soft_closed", 146, null],
      ]);
      await releaseCosts(db, org, { p_month_start: month(-1) });
      await expect(bookedCosts(db, org)).resolves.toMatchObject([
        { component: now.id, date: DAY },
      ]);

      await releaseCosts(db, org, {}, {}, admin);
      await expect(bookedCosts(db, org)).resolves.toMatchObject([
        { component: early.id, date: dayIn(-2, 10) },
        { component: later.id, date: dayIn(-2, 20) },
        { component: now.id, date: DAY },
      ]);
    });

    it("needs no correction rules for an open month, and asks for them for a closed one", async () => {
      const org = await feeBooks(db, null);
      await softClose(db, org, month(-3));
      await hardClose(db, org, month(-3));
      await readFees(db, org, [
        chargeOn(dayIn(-3, 10), 10_000, 320),
        chargeOn(DAY, 5000, 175),
      ]);
      await expect(costReview(db, org)).resolves.toMatchObject({
        decision: { state: "waits", reason: "correction_rules_not_confirmed" },
      });
      await releaseCosts(db, org, { p_month_start: month(-1) });
      await expect(bookedCosts(db, org)).resolves.toHaveLength(1);
    });

    it("shows a hundred at a time and goes on after them", async () => {
      const org = await feeBooks(db);

      const costs = Array.from({ length: 103 }, (_, index) =>
        chargeOn(DAY, 1000, 59, {}, index),
      );

      await readFees(db, org, costs);
      const first = await costReview(db, org);
      expect(first).toMatchObject({
        stopped_by: "costs",
        limit: 100,
        months: [{ month_start: month(-1), costs: 103 }],
      });
      expect(costsIn(first)).toHaveLength(100);

      const next = await costReview(db, org, {
        p_month_start: month(-1),
        p_after_cost_id: readText(first.next_after),
      });

      expect(costsIn(next).map(([id]) => id)).toStrictEqual(
        costs.slice(100).map(({ id }) => id),
      );
      await releaseCosts(db, org);
      await releaseCosts(db, org);
      await expect(balancesOf(db, org)).resolves.toStrictEqual({
        processor_clearing: -103 * 59,
        processor_fee: 103 * 59,
      });
    });

    it("gives a repeated request the same answer and refuses a different one under its number", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      const asked = releasingCosts(org, await costReview(db, org));
      const done = await release(db, org, asked);
      await settle(db);
      expect(done).toMatchObject({ outcome: "applied" });
      await expect(release(db, org, asked)).resolves.toMatchObject({
        outcome: "exact_replay",
        release_id: "release_id" in done ? done.release_id : null,
      });
      await expect(
        release(db, org, { ...asked, p_reason: "Another reason." }),
      ).resolves.toMatchObject({ outcome: "semantic_conflict" });
      await expect(
        release(db, org, { ...asked, p_command_id: randomUUID() }),
      ).resolves.toMatchObject({ outcome: "stale" });
      await expect(storedReleases(db, org.tenant)).resolves.toMatchObject({
        releases: 1,
        intents: 1,
        entries: 1,
        audits: 1,
      });
    });

    it("refuses what the reviewer did not see", async () => {
      const org = await feeBooks(db);
      const cost = chargeOn(DAY, 10_000, 320);
      await readFees(db, org, [cost]);
      const asked = releasingCosts(org, await costReview(db, org));
      await readAgain(db, org, changed(cost, 330));
      await expect(release(db, org, asked)).resolves.toMatchObject({
        outcome: "stale",
      });
      await expect(bookedCosts(db, org)).resolves.toStrictEqual([]);
    });

    it("knows nothing of another organization's costs, and needs the right to release", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      const review = await costReview(db, org);
      const stranger = await seedTwoTenants(db);
      const visitor = await staff(db, stranger.A, "finance");
      await expect(askCosts(db, org, {}, visitor)).resolves.toMatchObject({
        error: { code: "42501" },
      });
      await expect(
        release(
          db,
          org,
          releasingCosts(org, review, {
            p_costs: { cost_ids: [randomUUID()], treatment: "own_date" },
          }),
        ),
      ).resolves.toMatchObject({ outcome: "not_found" });
      await expect(
        release(db, org, {
          ...releasingCosts(org, review),
          p_refunds: [{ refund_id: randomUUID() }],
        }),
      ).resolves.toMatchObject({ error: "22023" });
      await withoutTheRight(db, "staff_finance", "accounting.release");
      await expect(costReview(db, org)).resolves.toMatchObject({
        may_release: false,
      });
      await expect(
        release(db, org, releasingCosts(org, review)),
      ).resolves.toMatchObject({ error: "42501" });
    });

    it("refuses a list of costs that isn't one", async () => {
      const org = await feeBooks(db);
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      const review = await costReview(db, org);
      const same = randomUUID();

      for (const list of [
        [],
        "all",
        ["not-an-id"],
        [randomUUID(), 7],
        [same, same.toUpperCase()],
      ]) {
        await expect(
          release(
            db,
            org,
            releasingCosts(org, review, {
              p_costs: { cost_ids: list, treatment: "own_date" },
            }),
          ),
          JSON.stringify(list),
        ).resolves.toMatchObject({ error: "22023" });
      }
    });
  },
);
