import type { Client } from "pg";
import { expect } from "vitest";

import { component } from "../issue-1080/settlement-kit";
import type { Provider } from "../issue-1080/settlement-kit";
import type { readRows } from "../issue-2681/postgres-result";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { fundNamed, givingFor } from "./payout-story";
import type { askPayout } from "./payout-story";

type CostFixtures = {
  db: Client;
  tenants: () => { A: Side; B: Side };
  detail: (payoutId: string, side?: Side) => ReturnType<typeof askPayout>;
  keep: (provider: Provider, side?: Side) => Promise<string[]>;
  readCosts: (ids: string[]) => Promise<ReturnType<typeof readRows>>;
};

export const payoutReturn = (payoutId: string, fee = 0) =>
  component({
    amount: 941 + fee,
    fee,
    type: "payout_failure",
    reporting_category: "payout_reversal",
    source_kind: "payout",
    source_id: payoutId,
    payment_intent: null,
  });

export function payoutReturnFixtures(costs: CostFixtures) {
  const { db, detail, readCosts, tenants } = costs;

  async function chargedReturn(side: Side = tenants().A) {
    const giving = await givingFor(db, side);
    const relief = await fundNamed(db, side, "Relief");
    const pi = await giving.cardGift([{ amount: 1000, fund: relief }]);

    return component({ payment_intent: pi });
  }

  async function expectHeld(
    payoutId: string,
    transactionId: string,
    type: "charge" | "payout_failure" = "charge",
  ) {
    const confirmedReturn = type === "payout_failure";

    await expect(readCosts([transactionId])).resolves.toMatchObject([
      confirmedReturn
        ? { state: "cost", cost_role: "processor_fee", cost_minor: 59 }
        : { state: "transfer_conflict", cost_minor: null },
    ]);
    await expect(detail(payoutId)).resolves.toMatchObject({
      payout: {
        state: "exact",
        transaction_count: 1,
        amount_minor: 941,
        difference_minor: 0,
      },
      cost_evidence: confirmedReturn
        ? { cost_count: 1, total_minor: 59, unclassified: 0 }
        : { total_minor: null, unclassified: 1 },
      composition: {
        funds: [],
        unattributed: [],
        own_fees_minor: 0,
        transaction_fees_minor: 0,
        other: [{ class: null, count: 1, amount_minor: 941 }],
        transactions: [
          {
            transaction_id: transactionId,
            class: null,
            reason: "identity_differs",
            contribution_id: null,
            parts: [],
            type,
            amount_minor: 1000,
            fee_minor: 59,
            net_minor: 941,
          },
        ],
      },
    });
  }

  async function expectReleased(payoutId: string, transactionId: string) {
    await expect(readCosts([transactionId])).resolves.toMatchObject([
      { state: "cost", cost_minor: 59 },
    ]);
    await expect(detail(payoutId)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        funds: [{ name: "Relief", gifts_minor: 1000 }],
        other: [],
        own_fees_minor: 0,
        transaction_fees_minor: 59,
        transactions: [{ transaction_id: transactionId, class: "charge" }],
      },
      cost_evidence: { cost_count: 1, total_minor: 59, unclassified: 0 },
    });
  }

  return { ...costs, chargedReturn, expectHeld, expectReleased };
}

export type PayoutReturnFixtures = ReturnType<typeof payoutReturnFixtures>;
