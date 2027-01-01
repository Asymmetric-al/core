import { netOf } from "./journal-shares";

import type { INSIDE_STRIPE_BALANCE, JournalEffect } from "./journal-input";

export interface StripeBalance {
  readonly atStripe: number;
  readonly onItsWay: number;
  readonly inDisputes: number;
  readonly total: number;
}

export const stripeBalanceOn = (
  effects: readonly JournalEffect[],
  lastDay: string,
): StripeBalance => {
  const lines = effects
    .filter(({ accountingDate }) => accountingDate <= lastDay)
    .flatMap((effect) => effect.lines);

  const heldIn = (role: (typeof INSIDE_STRIPE_BALANCE)[number]) =>
    netOf(lines.filter(({ accountRole }) => accountRole === role));

  const atStripe = heldIn("processor_clearing");
  const onItsWay = heldIn("payout_in_transit");
  const inDisputes = heldIn("processor_dispute_receivable");

  return {
    atStripe,
    onItsWay,
    inDisputes,
    total: atStripe + onItsWay + inDisputes,
  };
};
