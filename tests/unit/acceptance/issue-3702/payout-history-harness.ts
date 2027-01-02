import type { Client } from "pg";
import { expect } from "vitest";

import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { PayoutBooks } from "./payouts-harness";

type Amounts = Map<string, number>;

function add(amounts: Amounts, fund: string, cents: number) {
  const total = (amounts.get(fund) ?? 0) + cents;

  if (total === 0) {
    amounts.delete(fund);
  } else {
    amounts.set(fund, total);
  }
}

function totalOf(amounts: Amounts) {
  return [...amounts.values()].reduce((sum, amount) => sum + amount, 0);
}

function proportional(held: Amounts, amount: number) {
  const weights = [...held].filter(([, cents]) => cents > 0);
  const total = totalOf(new Map(weights));

  const quota = weights.map(([fund, weight]) => {
    const numerator = weight * amount;

    return {
      fund,
      weight,
      cents: Math.floor(numerator / total),
      rest: numerator % total,
    };
  });

  const left = amount - quota.reduce((sum, part) => sum + part.cents, 0);

  quota.sort(
    (a, b) =>
      b.rest - a.rest || b.weight - a.weight || a.fund.localeCompare(b.fund),
  );

  return new Map(
    quota.map(({ fund, cents }, index) => [fund, cents + Number(index < left)]),
  );
}

export function processorModel({ operating }: PayoutBooks) {
  const funds: Amounts = new Map();
  const pending: Amounts = new Map();
  const byDay = new Map<string, Amounts>();
  const sent = new Map<string, Amounts>();
  let cash = 0;

  function move(on: string, fund: string, cents: number, fee = 0) {
    add(funds, fund, cents);
    add(funds, operating, -fee);
    add(pending, on, cents - fee);
    const day = byDay.get(on) ?? new Map<string, number>();
    add(day, fund, cents);
    add(day, operating, -fee);
    byDay.set(on, day);
  }

  function available(on: string) {
    for (const [date, cents] of pending) {
      if (date <= on) {
        cash += cents;
        pending.delete(date);
        byDay.delete(date);
      }
    }

    return cash;
  }

  function borrow(on: string, due: string, cents: number) {
    add(pending, on, cents);
    add(pending, due, -cents);
    const day = byDay.get(due);

    if (!day) {
      throw new Error("No payments on that funding day");
    }

    for (const [fund, part] of proportional(day, cents)) {
      add(day, fund, -part);
    }
  }

  function pay(id: string, on: string, requested?: number) {
    const amount = requested ?? available(on);

    const shares =
      requested !== undefined && amount !== totalOf(funds)
        ? proportional(funds, amount)
        : new Map(funds);

    if (requested === undefined && amount !== totalOf(funds)) {
      for (const day of byDay.values()) {
        for (const [fund, cents] of day) {
          add(shares, fund, -cents);
        }
      }
    }

    expect(totalOf(shares)).toBe(amount);

    sent.set(id, shares);
    cash = available(on) - amount;

    for (const [fund, part] of shares) {
      add(funds, fund, -part);
    }

    return shares;
  }

  function returned(shares: Amounts) {
    for (const [fund, part] of shares) {
      add(funds, fund, part);
    }

    cash += totalOf(shares);
  }

  return {
    available,
    borrow,
    funds,
    move,
    pay,
    returned,
    sent,
    held: () => cash + totalOf(pending),
  };
}

export async function checkHistory(
  db: Client,
  books: PayoutBooks,
  model: ReturnType<typeof processorModel>,
  complete = false,
) {
  await role(db, null);

  const { rows } = await db.query<{ fund: string; amount: number }>(
    `SELECT fund_id AS fund, sum(COALESCE(debit_amount,-credit_amount))::int AS amount
       FROM private.accounting_entry_lines
      WHERE tenant_id=$1 AND account_role='processor_clearing'
      GROUP BY fund_id HAVING sum(COALESCE(debit_amount,-credit_amount))<>0`,
    [books.org.tenant],
  );

  const actual = new Map(rows.map(({ fund, amount }) => [fund, amount]));
  expect(totalOf(actual)).toBe(model.held());
  expect(actual).toStrictEqual(model.funds);

  const payouts = await db.query<{ id: string; fund: string; part: number }>(
    `SELECT i.payout_id AS id,l.fund_id AS fund,sum(COALESCE(l.credit_amount,-l.debit_amount))::int AS part
       FROM private.accounting_posting_intents AS i
       JOIN private.accounting_effect_lines AS l ON l.tenant_id=i.tenant_id AND l.posting_intent_id=i.id
      WHERE i.tenant_id=$1 AND i.source_event='payout_left' AND l.account_role='processor_clearing'
      GROUP BY i.payout_id,l.fund_id`,
    [books.org.tenant],
  );

  const sent = new Map<string, Amounts>();

  for (const { id, fund, part } of payouts.rows) {
    const shares = sent.get(id) ?? new Map<string, number>();
    add(shares, fund, part);
    sent.set(id, shares);
  }

  expect(sent).toStrictEqual(model.sent);

  const use = await db.query(
    `WITH used AS (
       SELECT posting_intent_id FROM private.accounting_payout_sources WHERE tenant_id=$1
       UNION ALL
       SELECT posting_intent_id FROM private.accounting_payout_counted WHERE tenant_id=$1
     )
     SELECT i.source_event, i.id, count(u.posting_intent_id) AS uses
       FROM private.accounting_posting_intents AS i
       LEFT JOIN used AS u ON u.posting_intent_id=i.id
      WHERE i.tenant_id=$1 AND i.source_event NOT IN ('payout_left','payout_arrived','payout_returned')
        AND EXISTS (SELECT 1 FROM private.accounting_effect_lines AS l
                     WHERE l.tenant_id=i.tenant_id AND l.posting_intent_id=i.id AND l.account_role='processor_clearing')
      GROUP BY i.id,i.source_event
     HAVING count(u.posting_intent_id)>1 OR ($2 AND count(u.posting_intent_id)=0)`,
    [books.org.tenant, complete],
  );

  expect(use.rows).toStrictEqual([]);
}
