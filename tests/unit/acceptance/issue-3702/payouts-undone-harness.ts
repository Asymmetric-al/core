import { expect } from "vitest";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { noonOf } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { givingKit } from "./openings-harness";
import { settledPayout, sharing, stepOf } from "./payouts-by-hand-harness";
import type { Shares } from "./payouts-by-hand-harness";
import { GIVEN, atTheEndOf } from "./payouts-harness";
import { leftUnexplained } from "./processor-money-harness";

export const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

export const UNLISTED = {
  automatic: false,
  reconciliation_status: "not_applicable",
} as const;

export type Staged = Pick<Gift, "stage">;

export const notPosted = async (
  db: Client,
  org: Books,
  fund: string,
  amount: number,
  date = GIVEN,
): Promise<Staged> => ({
  stage: await givingKit(db).given(org, noonOf(date), [{ amount, fund }]),
});

export async function nowPosted(db: Client, org: Books, { stage }: Staged) {
  const giving = givingKit(db);
  await role(db, null);
  await db.query(
    `UPDATE public.mission_control_tasks
        SET status = 'completed', completed_at = now()
      WHERE tenant_id = $1 AND issue_type = 'payment_event_deferred'`,
    [org.tenant],
  );
  await giving.clearHolds(org.admin, stage.stageId);
  const { posted_gift_id } = await giving.approve(stage);

  return readText(posted_gift_id);
}

export const refundTold = async (
  db: Client,
  org: Books,
  { stage }: Staged,
  cents: number,
  status: "succeeded" | "pending" | "failed",
  on: { created: string; at?: string; id?: string },
) =>
  (
    await givingKit(db).refund(org, stage, {
      status,
      cents,
      id: on.id,
      at: noonOf(on.at ?? on.created),
      created: noonOf(on.created),
    })
  ).id;

export async function settledAs(
  db: Client,
  org: Books,
  payout: string,
  shares: Shares,
) {
  const { fact, by_hand } = await stepOf(db, org, payout);
  expect(by_hand).toMatchObject({ because: "movements_waiting" });
  await settledPayout(db, org, sharing(fact, shares));
}

export async function explained(db: Client, org: Books) {
  await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
  await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
}
