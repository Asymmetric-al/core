import { createInterface } from "node:readline";

import type { Client } from "pg";

import { effectsKit } from "../../unit/acceptance/issue-1041/accounting-effects-harness";
import type { Books } from "../../unit/acceptance/issue-1041/accounting-effects-harness";
import { addFund } from "../../unit/acceptance/issue-1055/fund-mapping-harness";
import {
  brought,
  capture,
  change,
  countChange,
  cycleOrg,
  flush,
  link,
  seamsOf,
  settleAgain,
  startEntities,
  supportAccount,
} from "../../unit/acceptance/issue-1148/support-cycle-harness";
import {
  claimantFor,
  committed,
} from "../../unit/acceptance/issue-1184/expense-claim-harness";
import {
  dayIn as todayIn,
  reviewerFor,
  save,
  turningOn,
} from "../../unit/acceptance/issue-1184/expense-program-harness";
import {
  approvedExpense,
  handedOver,
  paying,
  recorded,
} from "../../unit/acceptance/issue-1212/claim-payment-harness";
import { removeTenantsAndLogins } from "../../unit/acceptance/issue-2681/money-proofs-lane-harness";
import { seeded } from "../../unit/acceptance/issue-2681/wp8a-p2r1a-harness";
import { role } from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import { givingKit } from "../../unit/acceptance/issue-3702/openings-harness";
import { readAuthMailEnv } from "./auth-mail";
import {
  chargeOf,
  correctedAt,
  dayIn,
  giftOn,
  movedTo,
  noonOf,
  processorFor,
  refundOf,
  refunded,
} from "../../unit/acceptance/issue-1148/support-cycle-gifts";
import { withOwner } from "./request-scope-reads";

const FROM = dayIn(-2, 1);

const PERIOD = { from: FROM, zone: "UTC" } as const;

async function startsBelowZero(db: Client) {
  const org = await cycleOrg(db);
  const before = dayIn(-3, 1);
  const ana = await supportAccount(db, org, "Ana and Bo", { openedOn: before });
  const given = await brought(db, org, ana, 1000, dayIn(-3, 10));
  await change(db, org, given, -1500, dayIn(-3, 20));
  await flush(db);
  await countChange(db, org, ana, given, -1500, dayIn(-3, 20));

  const opening = {
    ...PERIOD,
    basis: "reconciled_position",
    cursor: await capture(db, org),
    positions: { [ana.account]: -500 },
  };

  return { org, opening };
}

async function reimbursed(db: Client, books: Books, assignment: string) {
  const org = {
    ...books,
    x: assignment,
    today: await todayIn(db, "America/New_York"),
    reviewer: await reviewerFor(db, books),
  };

  await save(db, org.finance, turningOn(org, org.today));
  const payable = { ...org, claimant: await claimantFor(db, org) };

  const owed = async (amountMinor: number) =>
    (await approvedExpense(db, payable, { amountMinor })).amountId;

  await owed(1000);
  const overpaid = await owed(500);
  const settled = await owed(700);
  await handedOver(db, payable, [overpaid, settled]);

  for (const payment of [
    paying(payable, { [overpaid]: 1500 }, { overpaidMinor: 1000 }),
    paying(payable, { [settled]: 700 }),
  ]) {
    await recorded(db, org.finance, payment);
  }

  await role(db, null);
  await flush(db);
  await db.query(
    "ALTER TABLE private.reimbursement_obligations DISABLE TRIGGER reimbursement_obligations_no_mutate",
  );
  await db.query(
    "UPDATE private.reimbursement_obligations SET recorded_at = $2 WHERE tenant_id = $1",
    [org.tenant, noonOf(dayIn(-2, 12))],
  );
  await db.query(
    "ALTER TABLE private.reimbursement_obligations ENABLE ALWAYS TRIGGER reimbursement_obligations_no_mutate",
  );
}

async function givenInParts(db: Client, org: Books, wells: string) {
  const giving = givingKit(db);

  const shared = await giftOn(db, org, dayIn(-2, 5), [
    { amount: 6000, fund: org.fund },
    { amount: 4000, fund: wells },
  ]);

  const refund = {
    status: "succeeded",
    cents: 5000,
    created: `${dayIn(-2, 20)}T23:45:00Z`,
    at: `${dayIn(-2, 21)}T00:10:00Z`,
  };

  const { id } = await giving.refund(org, shared.stage, refund);

  const moved = await giftOn(db, org, dayIn(-2, 6), [
    { amount: 5500, fund: wells },
  ]);

  await correctedAt(
    db,
    await movedTo(db, org, moved.gift, org.fund),
    noonOf(dayIn(-2, 7)),
  );

  const back = await giftOn(db, org, dayIn(-2, 8), [
    { amount: 4000, fund: wells },
  ]);

  const whole = await refunded(db, org, back, 4000, dayIn(-2, 9));

  return {
    gifts: [shared.gift, moved.gift, back.gift],
    tellAgain: () =>
      giving.refund(org, shared.stage, {
        ...refund,
        id,
        status: "pending",
        at: refund.created,
      }),
    records: [
      chargeOf(shared, dayIn(-2, 5), 10_000, 320),
      refundOf(shared, id, dayIn(-2, 20), 5000),
      chargeOf(moved, dayIn(-2, 6), 5500, 190),
      chargeOf(back, dayIn(-2, 8), 4000, 146),
      refundOf(back, whole, dayIn(-2, 9), 4000),
    ],
  };
}

const settle = async (db: Client, org: Books, gifts: readonly string[]) => {
  for (const gift of gifts) {
    await settleAgain(db, org.tenant, gift);
  }
};

async function organizations(db: Client) {
  const below = await startsBelowZero(db);
  const org = await effectsKit(db).books({ ready: false, confirmed: false });
  const wells = await addFund(db, org, "Wells");
  const opened = { openedOn: FROM };
  const ana = await supportAccount(db, org, "Ana and Bo", opened);

  const water = await supportAccount(db, org, "Clean water", {
    ...opened,
    first: false,
  });

  await link(db, org, ana.assignment, "fund", org.fund);
  await reimbursed(db, org, ana.assignment);
  const { gifts, records, tellAgain } = await givenInParts(db, org, wells);

  await startEntities(db, [
    [below.org, below.opening],
    [org, PERIOD],
  ]);
  await settle(db, org, gifts);
  await tellAgain();
  await processorFor(db, org).counts(...records);
  await flush(db);

  return { org, gifts, wells, water, below: below.org.tenant };
}

const env = readAuthMailEnv();

if (!env) {
  throw new Error("The support cycles need the local stack");
}

const answer = (told: Readonly<Record<string, string>>) =>
  process.stdout.write(`${JSON.stringify(told)}\n`);

await withOwner(env, async (db) => {
  const seams = await seamsOf(db);

  const { org, gifts, wells, water, below } = await committed(db, () =>
    organizations(db),
  );

  try {
    answer({ tenant: org.tenant, belowZero: below });

    for await (const fund of createInterface({ input: process.stdin })) {
      await committed(db, async () => {
        await link(db, org, water.assignment, "fund", wells);
        await settle(db, org, gifts);
      });
      answer({ counted: fund });
    }
  } finally {
    await removeTenantsAndLogins(db, {
      tenants: [...seeded.tenants, below],
      users: seeded.users,
    });

    for (const body of seams) {
      await db.query(body);
    }
  }
});
