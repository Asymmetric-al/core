import { z } from "zod";

import { checkMoney, neverReachedBank } from "./journal-checks";
import { releasedEffectsSchema } from "./journal-input";
import { netOf } from "./journal-shares";
import { collectWaits } from "./journal-waits";

import type {
  INSIDE_STRIPE_BALANCE,
  JournalEffect,
  ReleasedEffects,
} from "./journal-input";
import type { JournalWait } from "./journal-waits";

export type StripeBalance =
  | {
      readonly outcome: "counted";
      readonly atStripe: number;
      readonly onItsWay: number;
      readonly inDisputes: number;
      readonly total: number;
    }
  | { readonly outcome: "waits"; readonly waits: readonly JournalWait[] };

const isCounted = (
  { accountingDate, event }: JournalEffect,
  { effects }: ReleasedEffects,
  lastDay: string,
) =>
  event === "payout_left"
    ? accountingDate <= lastDay
    : effects.every(
        (other) =>
          other.event === "payout_left" || other.accountingDate <= lastDay,
      );

export const stripeBalanceOn = (
  releases: readonly ReleasedEffects[],
  asked: { readonly currency: string; readonly lastDay: string },
): StripeBalance => {
  const lastDay = z.iso.date().parse(asked.lastDay);
  const known = z.array(releasedEffectsSchema).parse(releases);
  const { list, report } = collectWaits();

  checkMoney(
    known.flatMap(({ effects }) => effects),
    asked.currency,
    report,
  );

  const lines = known.flatMap((release) => {
    const cameBack = neverReachedBank(release, report);

    return release.effects.flatMap((effect) =>
      (
        cameBack
          ? isCounted(effect, release, lastDay)
          : effect.accountingDate <= lastDay
      )
        ? effect.lines
        : [],
    );
  });

  const waits = list();

  if (waits.length > 0) {
    return { outcome: "waits", waits };
  }

  const heldIn = (role: (typeof INSIDE_STRIPE_BALANCE)[number]) =>
    netOf(lines.filter(({ accountRole }) => accountRole === role));

  const atStripe = heldIn("processor_clearing");
  const onItsWay = heldIn("payout_in_transit");
  const inDisputes = heldIn("processor_dispute_receivable");

  return {
    outcome: "counted",
    atStripe,
    onItsWay,
    inDisputes,
    total: atStripe + onItsWay + inDisputes,
  };
};
