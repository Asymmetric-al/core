import { expect, it } from "vitest";

import {
  accountId,
  answerOf,
  component,
  DAY,
  listed,
  nextOf,
  nowSeconds,
  payout,
  record,
  start,
} from "../issue-1080/settlement-kit";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { payoutReturn } from "./payout-return-fixtures";
import type { PayoutReturnFixtures } from "./payout-return-fixtures";
import { debitOf, givingFor, ownFee } from "./payout-story";

function failedPayout(returnId: string, created: number) {
  const failed = payout({
    amount: 941,
    status: "failed",
    created,
    failure_balance_transaction: returnId,
  });

  return { failed, original: component({ amount: 941, fee: 0 }) };
}

export function registerReturnClaimTests({
  chargedReturn,
  db,
  detail,
  expectHeld,
  expectReleased,
  keep,
  readCosts,
  tenants,
}: PayoutReturnFixtures) {
  it.each(["failed", "paid"])(
    "keeps the net but attributes no gift or cost for a named payout return when the %s list comes first",
    async (first) => {
      const movement = await chargedReturn();
      const paid = payout({ amount: 941 });

      const { failed, original } = failedPayout(
        movement.id,
        paid.created + (first === "failed" ? 60 : -60),
      );

      const lists = await keep({
        components: [debitOf(failed), debitOf(paid), original, movement],
        payouts: [failed, paid],
        members: { [failed.id]: [original], [paid.id]: [movement] },
      });

      expect(lists).toStrictEqual(
        first === "failed" ? [failed.id, paid.id] : [paid.id, failed.id],
      );
      await expectHeld(paid.id, movement.id);
    },
  );

  it.each(["replaced", "cleared"])(
    "restores the gift and its cost after a late return claim is %s",
    async (correction) => {
      const { A } = tenants();
      const movement = await chargedReturn();
      const paid = payout({ amount: 941, created: nowSeconds() - 60 * DAY });

      const { failed, original } = failedPayout(
        movement.id,
        nowSeconds() - DAY,
      );

      await keep({
        components: [debitOf(paid), movement],
        payouts: [paid],
        members: { [paid.id]: [movement] },
      });

      const before = await detail(paid.id);
      await role(db, null);

      const gift = await db.query<{ id: string }>(
        `SELECT id FROM public.donations
           WHERE tenant_id = $1 AND stripe_payment_intent_id = $2`,
        [A.tenant, movement.payment_intent],
      );

      expect(gift.rows).toHaveLength(1);
      expect(before).toMatchObject({
        composition: {
          funds: [{ name: "Relief", gifts_minor: 1000 }],
          transaction_fees_minor: 59,
          transactions: [{ contribution_id: gift.rows[0]?.id }],
        },
        cost_evidence: { total_minor: 59 },
      });

      const later = {
        components: [debitOf(failed), original],
        payouts: [failed],
        members: { [failed.id]: [original], [paid.id]: [movement] },
      };

      await expect(keep(later)).resolves.toContain(paid.id);
      await expectHeld(paid.id, movement.id);
      await expect(keep(later)).resolves.not.toContain(paid.id);

      const returned = payoutReturn(failed.id);
      const replacement = correction === "cleared" ? null : returned.id;

      const corrected = {
        ...later,
        components: replacement === null ? [] : [returned],
        payouts: [{ ...failed, failure_balance_transaction: replacement }],
      };

      await expect(keep(corrected)).resolves.toContain(paid.id);
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: before.composition,
        cost_evidence: { total_minor: 59, unclassified: 0 },
      });
      await expect(readCosts([movement.id])).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
      ]);
      await expect(keep(corrected)).resolves.not.toContain(paid.id);
      await expect(keep(later)).resolves.toContain(paid.id);
      await expectHeld(paid.id, movement.id);

      const snapshots = await db.query(
        `SELECT s.revision, s.net::int AS net, m.declared_return AS held
             FROM private.settlement_snapshots AS s
             JOIN private.settlement_snapshot_members AS m
               ON (m.tenant_id, m.settlement_account_id, m.payout_id, m.snapshot_revision)
                = (s.tenant_id, s.settlement_account_id, s.payout_id, s.revision)
             JOIN private.settlement_components AS c
               ON (c.tenant_id, c.settlement_account_id, c.component_id, c.revision)
                = (m.tenant_id, m.settlement_account_id, m.component_id, m.component_revision)
            WHERE s.tenant_id = $1 AND s.payout_id = $2 AND c.component_id = $3
            ORDER BY s.revision`,
        [A.tenant, paid.id, movement.id],
      );

      expect(snapshots.rows).toStrictEqual([
        { revision: 1, net: 941, held: false },
        { revision: 2, net: 941, held: true },
        { revision: 3, net: 941, held: false },
        { revision: 4, net: 941, held: true },
      ]);

      const revisions = await db.query(
        `SELECT failure_balance_transaction_id AS claim
             FROM private.processor_payouts
            WHERE tenant_id = $1 AND payout_id = $2 ORDER BY revision`,
        [A.tenant, failed.id],
      );

      expect(revisions.rows).toStrictEqual([
        { claim: movement.id },
        { claim: replacement },
        { claim: movement.id },
      ]);
    },
  );

  it("recognizes a failed payment again when the payout corrects its return ID", async () => {
    const { A } = tenants();
    const giving = await givingFor(db, A);
    const pi = await giving.cardGift([{ amount: 3000 }]);

    const payment = component({
      payment_intent: pi,
      type: "payment",
      amount: 3000,
      fee: 0,
    });

    const reversal = component({
      amount: -3000,
      fee: 0,
      type: "payment_failure_refund",
      reporting_category: "charge_failure",
      source_id: payment.source_id,
      payment_intent: pi,
    });

    const paid = payout({ amount: 3000 });

    const { failed, original } = failedPayout(reversal.id, nowSeconds() - DAY);

    const members = { [failed.id]: [original], [paid.id]: [payment] };

    await keep({
      components: [debitOf(failed), debitOf(paid), original, payment, reversal],
      payouts: [failed, paid],
      members,
    });
    await expect(readCosts([reversal.id])).resolves.toMatchObject([
      { state: "transfer_conflict" },
    ]);

    const returned = payoutReturn(failed.id);

    await keep({
      components: [returned],
      payouts: [{ ...failed, failure_balance_transaction: returned.id }],
      members,
    });
    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: { state: "exact", difference_minor: 0 },
      composition: {
        funds: [],
        unattributed: [
          { reason: "payment_failed", amount_minor: 3000, count: 1 },
        ],
        transactions: [
          { transaction_id: payment.id, reason: "payment_failed", parts: [] },
        ],
      },
    });
    await expect(readCosts([reversal.id])).resolves.toMatchObject([
      { state: "no_cost" },
    ]);
  });

  it("keeps every current claim across payouts until the last one is withdrawn", async () => {
    const movement = await chargedReturn();
    const paid = payout({ amount: 941 });
    const one = failedPayout(movement.id, nowSeconds() - DAY);
    const two = failedPayout(movement.id, nowSeconds() - DAY - 60);

    const members = {
      [one.failed.id]: [one.original],
      [two.failed.id]: [two.original],
      [paid.id]: [movement],
    };

    await keep({
      components: [
        debitOf(paid),
        movement,
        debitOf(one.failed),
        one.original,
        debitOf(two.failed),
        two.original,
      ],
      payouts: [one.failed, two.failed, paid],
      members,
    });
    await expectHeld(paid.id, movement.id);

    const clearSecond = { ...two.failed, failure_balance_transaction: null };

    await keep({
      components: [],
      payouts: [{ ...one.failed, failure_balance_transaction: null }],
      members,
    });
    await expectHeld(paid.id, movement.id);
    await keep({
      components: [],
      payouts: [clearSecond],
      unread: [two.failed.id],
      members,
    });
    await expectHeld(paid.id, movement.id);
    await keep({ components: [], payouts: [clearSecond], members });
    await expect(detail(paid.id)).resolves.toMatchObject({
      composition: {
        funds: [{ gifts_minor: 1000 }],
        transaction_fees_minor: 59,
      },
      cost_evidence: { total_minor: 59 },
    });
  });

  it("keeps the current debit ahead of a return and restores its cost only after both change", async () => {
    const { A } = tenants();
    const movement = await chargedReturn();
    const paid = payout({ amount: 941 });

    const { failed, original } = failedPayout(movement.id, nowSeconds() - DAY);

    const debited = payout({ amount: 941, balance_transaction: movement.id });

    const members = {
      [paid.id]: [movement],
      [failed.id]: [original],
      [debited.id]: [],
    };

    await keep({
      components: [debitOf(paid), movement, debitOf(failed), original],
      payouts: [failed, debited, paid],
      members,
    });
    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: {
        state: "differs",
        transaction_count: 0,
        difference_minor: 941,
      },
      composition: { funds: [], transactions: [] },
    });

    await db.query(
      `UPDATE private.settlement_member_lists
            SET ask_after = ask_after - interval '1 hour'
          WHERE tenant_id = $1 AND payout_id = $2`,
      [A.tenant, paid.id],
    );

    const corrected = { ...debited, balance_transaction: "txn_real_debit" };

    await keep({
      components: [debitOf(corrected)],
      payouts: [corrected],
      members,
    });
    await expectHeld(paid.id, movement.id);

    await keep({
      components: [],
      payouts: [{ ...failed, failure_balance_transaction: null }],
      members,
    });
    await expect(
      readCosts([movement.id, corrected.balance_transaction]),
    ).resolves.toMatchObject([
      { state: "cost", cost_minor: 59 },
      { state: "transfer", cost_minor: null },
    ]);
    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        funds: [{ gifts_minor: 1000 }],
        transaction_fees_minor: 59,
      },
      cost_evidence: { total_minor: 59 },
    });
  });

  it("keeps a pinned payout return out of fees after a payout stops naming it", async () => {
    const paid = payout({ amount: 941 });

    const { failed, original } = failedPayout("txn_return", paid.created - DAY);

    const movement = { ...payoutReturn(failed.id), id: "txn_return" };
    const fee = { ...ownFee(-941, movement.created), id: movement.id };
    const components = [debitOf(failed), debitOf(paid), original, movement];
    const members = { [failed.id]: [original], [paid.id]: [fee] };
    await keep({ components, payouts: [failed, paid], members });
    await keep({
      components,
      payouts: [{ ...failed, failure_balance_transaction: null }, paid],
      members,
    });
    await expect(readCosts([movement.id])).resolves.toMatchObject([
      { state: "transfer", cost_minor: null },
    ]);
    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        funds: [],
        own_fees_minor: 0,
        transaction_fees_minor: 0,
        other: [{ class: null, count: 1, amount_minor: 941 }],
        transactions: [{ class: null, reason: "identity_differs" }],
      },
    });
  });

  async function withdrawnReturn() {
    const charge = await chargedReturn();
    const paid = payout({ amount: 941, created: charge.created });
    const { failed, original } = failedPayout(charge.id, paid.created - DAY);

    const movement = {
      ...payoutReturn(failed.id, 59),
      id: charge.id,
      created: charge.created,
    };

    const components = [debitOf(failed), debitOf(paid), original, movement];
    const members = { [failed.id]: [original], [paid.id]: [movement] };

    await keep({ components, payouts: [failed, paid], members });
    await expectHeld(paid.id, movement.id, "payout_failure");

    const cleared = { ...failed, failure_balance_transaction: null };

    await expect(
      keep({ components, payouts: [cleared, paid], members }),
    ).resolves.toContain(paid.id);
    await expectHeld(paid.id, movement.id, "payout_failure");

    const corrected = {
      components: [charge],
      payouts: [cleared, paid],
      members: { ...members, [paid.id]: [charge] },
    };

    return { charge, corrected, movement, paid };
  }

  it("holds a fee-bearing return after claim withdrawal until both reads identify a charge", async () => {
    const { charge, corrected, paid } = await withdrawnReturn();

    await expect(keep(corrected)).resolves.toContain(paid.id);
    await expectReleased(paid.id, charge.id);
  });

  it.each(["charge", "return"])(
    "does not release a gift or its fee when conflicting balance pages end with the %s",
    async (last) => {
      const { A } = tenants();
      const { charge, corrected, movement, paid } = await withdrawnReturn();
      const id = await accountId(db, A.account);
      const initial = await start(db, id);

      const pages =
        last === "charge"
          ? [movement, debitOf(paid), charge]
          : [charge, debitOf(paid), movement];

      let answer = initial;

      for (const [index, item] of pages.entries()) {
        answer = await record(
          db,
          id,
          initial.ticket,
          listed(A.account, nextOf(answer), [item], index < pages.length - 1),
        );
      }

      while (answer.next !== null) {
        expect(answer.outcome).toBe("kept");
        expect(nextOf(answer).stage).not.toBe("balance");
        answer = await record(
          db,
          id,
          initial.ticket,
          answerOf(A.account, nextOf(answer), corrected),
        );
      }

      expect(answer.outcome).toBe("kept");
      await expectHeld(paid.id, charge.id);
      await keep({ ...corrected, components: [] });
      await expectHeld(paid.id, charge.id);

      await keep({
        ...corrected,
        components: [charge, debitOf(paid)],
        pageSize: 1,
      });
      await expectReleased(paid.id, charge.id);
    },
  );
}

export function registerReturnClassificationTests({
  chargedReturn,
  detail,
  keep,
  readCosts,
  tenants,
}: PayoutReturnFixtures) {
  it("counts a fee-free return once as a transfer before and after claim withdrawal", async () => {
    const paid = payout({ amount: 941 });

    const { failed, original } = failedPayout("txn_return", paid.created - DAY);

    const movement = { ...payoutReturn(failed.id), id: "txn_return" };
    const components = [debitOf(failed), debitOf(paid), original, movement];
    const members = { [failed.id]: [original], [paid.id]: [movement] };
    const cleared = { ...failed, failure_balance_transaction: null };

    for (const earlier of [failed, cleared]) {
      await expect(
        keep({ components, payouts: [earlier, paid], members }),
      ).resolves.toContain(paid.id);
      await expect(readCosts([movement.id])).resolves.toMatchObject([
        { state: "transfer", cost_minor: null },
      ]);
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: {
          funds: [],
          transaction_fees_minor: 0,
          own_fees_minor: 0,
          other: [{ class: "payout_reversal", count: 1, amount_minor: 941 }],
        },
        cost_evidence: { cost_count: 0, total_minor: 0, unclassified: 0 },
      });
    }
  });

  it("keeps a gift and its cost when only another account names the return", async () => {
    const { B } = tenants();
    const movement = await chargedReturn(B);
    const paid = payout({ amount: 941 });

    const { failed, original } = failedPayout(movement.id, paid.created - DAY);

    await keep({
      components: [debitOf(failed), original],
      payouts: [failed],
      members: { [failed.id]: [original] },
    });
    await keep(
      {
        components: [debitOf(paid), movement],
        payouts: [paid],
        members: { [paid.id]: [movement] },
      },
      B,
    );

    await expect(detail(paid.id, B)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        funds: [{ gifts_minor: 1000 }],
        transaction_fees_minor: 59,
      },
      cost_evidence: { total_minor: 59, unclassified: 0 },
    });
  });
}
