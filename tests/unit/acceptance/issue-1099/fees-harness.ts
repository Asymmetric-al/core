import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  accountId,
  component,
  readAll,
  sha,
} from "../issue-1080/settlement-kit";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { noonOf } from "../issue-1091/refunds-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const secondsOn = (date: string, later = 0) =>
  Date.parse(noonOf(date)) / 1000 + later;

export const chargeOn = (
  date: string,
  amount: number,
  fee: number,
  over: Partial<ComponentFacts> = {},
  later = 0,
) =>
  component({
    amount,
    fee,
    created: secondsOn(date, later),
    available_on: secondsOn(date, later),
    status: "available",
    ...over,
  });

export const changed = (
  before: ComponentFacts,
  fee: number,
): ComponentFacts => ({
  ...before,
  fee,
  net: before.amount - fee,
  fee_parts:
    fee === 0 ? [] : [{ amount: fee, currency: "usd", type: "stripe_fee" }],
  sha256: sha(randomUUID()),
});

export async function readFees(
  db: Client,
  org: Books,
  components: ComponentFacts[],
) {
  const { answer } = await readAll(
    db,
    await accountId(db, org.account),
    org.account,
    { components, payouts: [] },
  );

  if (answer.outcome !== "kept") {
    throw new Error(`Expected the pass to be kept: ${JSON.stringify(answer)}`);
  }

  await role(db, null);
}

export async function readAgain(
  db: Client,
  org: Books,
  ...components: ComponentFacts[]
) {
  await role(db, null);
  await db.query(
    `SELECT private.keep_settlement_observations(a.tenant_id, a.id, $2::jsonb, 'req_again', true)
       FROM private.settlement_accounts AS a WHERE a.tenant_id = $1`,
    [org.tenant, JSON.stringify(components)],
  );
}
