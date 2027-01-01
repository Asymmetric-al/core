import type { Client } from "pg";

import type { PayoutFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { chargeOn, secondsOn } from "../issue-1099/fees-harness";
import {
  AGAIN,
  BACK,
  GIVEN,
  LEFT,
  chargeOf,
  linkedChecking,
  paidOn,
  payoutBooks,
  processorFor,
  releaseAll,
} from "./payouts-harness";

export const NO_LIST = { reconciliation_status: "not_applicable" } as const;

export const NEXT = dayIn(-1, 20);

export const instant = (date: string, amount: number) =>
  paidOn(date, date, amount, {
    ...NO_LIST,
    automatic: false,
    method: "instant",
  });

export function advance(
  date: string,
  amount: number,
  type: "advance" | "advance_funding",
  available: number,
  payout?: PayoutFacts,
) {
  return chargeOn(
    date,
    amount,
    0,
    {
      type,
      reporting_category: type,
      source_id: payout?.id ?? null,
      source_kind: payout ? "payout" : null,
      payment_intent: null,
      available_on: available,
    },
    0,
  );
}

export async function afterInstant(
  db: Client,
  {
    available = 0,
    take = 9000,
    named = true,
    release = true,
    due = secondsOn(AGAIN),
    earlier = false,
  } = {},
) {
  const books = await payoutBooks(db);
  const { org, water, meals } = books;
  const processor = processorFor(db, org);
  const given = earlier ? dayIn(-2, 10) : GIVEN;
  const left = earlier ? dayIn(-2, 14) : LEFT;
  const gift = await giftOn(db, org, given, [{ amount: 10_000, fund: water }]);
  const pending = { ...chargeOf(gift, given, 10_000, 320), available_on: due };
  const before = [];

  if (available > 0) {
    const ready = await giftOn(db, org, given, [
      { amount: available, fund: meals },
    ]);

    before.push(chargeOf(ready, given, available, 0, 1));
  }

  await processor.counts(pending, ...before);

  const paid = instant(left, take);
  const borrowed = Math.max(0, take - available);
  const source = named ? paid : undefined;
  const funding = [];

  if (borrowed > 0) {
    const loan = advance(left, borrowed, "advance", secondsOn(left), source);
    before.push(loan);
    funding.push(advance(left, -borrowed, "advance_funding", due, source));
    await processor.counts(loan, ...funding);
  }

  const debit = await processor.pays(paid, []);
  await linkedChecking(db, org);

  if (release) {
    await releaseAll(db, org);
  }

  return {
    ...books,
    processor,
    pending,
    paid,
    borrowed,
    extras: [...before, debit],
    funding,
  };
}

export async function nextGift(
  db: Client,
  { org, meals, processor }: Awaited<ReturnType<typeof afterInstant>>,
) {
  const gift = await giftOn(db, org, BACK, [{ amount: 20_000, fund: meals }]);
  const charge = chargeOf(gift, BACK, 20_000, 0);
  await processor.counts(charge);

  return charge;
}

export const loanOrders = ["LFD", "FLD", "LDF", "FDL", "DLF", "DFL"] as const;

export function sameSecond(
  day: string,
  amount: number,
  borrowed: number,
  due: number,
  order: (typeof loanOrders)[number],
  later = 0,
) {
  const base = instant(day, amount);
  const now = secondsOn(day, later);

  const at = (part: string, id: string) =>
    id.replace("txn_", `txn_${order.indexOf(part)}`);

  const paid = {
    ...base,
    created: now,
    balance_transaction: at("D", base.balance_transaction ?? ""),
  };

  const loan = advance(day, borrowed, "advance", now, paid);
  const funding = advance(day, -borrowed, "advance_funding", due, paid);

  return {
    paid,
    loan: { ...loan, created: now, id: at("L", loan.id) },
    funding: { ...funding, created: now, id: at("F", funding.id) },
  };
}
