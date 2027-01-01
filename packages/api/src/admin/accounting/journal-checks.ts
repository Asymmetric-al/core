import { activityKindOf } from "./journal-activity";
import { monthOf } from "./journal-draft";
import { isPayout } from "./journal-input";
import { LARGEST_TOTAL } from "./journal-limits";
import { referenceFits } from "./journal-reference";

import type { JournalKind } from "./journal-entry";
import type {
  JournalEffect,
  JournalRelease,
  ReleasedEffects,
} from "./journal-input";
import type { ReportWait } from "./journal-waits";

const kindOf = (effect: JournalEffect): JournalKind =>
  isPayout(effect) ? "payouts" : activityKindOf(effect);

export const checkMoney = (
  effects: readonly JournalEffect[],
  currency: string,
  report: ReportWait,
) => {
  const seen = new Set<string>();
  let total = 0n;

  for (const effect of effects) {
    const { factId } = effect;

    if (seen.has(factId)) {
      report("effect_repeated", { factId });
    }

    seen.add(factId);

    if (effect.currency.toUpperCase() !== currency.toUpperCase()) {
      report("foreign_currency", { factId });
    }

    if (effect.amountScale !== 2) {
      report("amount_scale_not_supported", { factId });
    }

    for (const { side, amount } of effect.lines) {
      total += side === "debit" ? BigInt(amount) : 0n;
    }
  }

  if (total > BigInt(LARGEST_TOTAL)) {
    report("amount_too_large");
  }
};

const touchesBank = ({ lines }: JournalEffect) =>
  lines.some(({ accountRole }) => accountRole === "bank");

export const neverReachedBank = (
  { effects, reachedBank }: ReleasedEffects,
  report: ReportWait,
): boolean => {
  const atBank = effects.filter((one) => touchesBank(one));
  const arrivals = atBank.filter(({ event }) => event === "payout_arrived");
  const returns = atBank.filter(({ event }) => event === "payout_returned");
  const [arrival] = arrivals;

  if (arrivals.length > 1 || returns.length > 1) {
    report("several_payouts");
  }

  if (arrival === undefined) {
    return false;
  }

  if (returns.length > 0 && reachedBank === undefined) {
    report("payout_answer_missing", { factId: arrival.factId });
  }

  if (returns.length === 0 && reachedBank === "no") {
    report("payout_return_missing", { factId: arrival.factId });
  }

  return returns.length > 0 && reachedBank === "no";
};

export const checkRelease = (
  { effects, legalEntityId, sequence }: JournalRelease,
  report: ReportWait,
) => {
  const payouts = effects.filter((one) => isPayout(one));

  if (new Set(effects.map((one) => kindOf(one))).size > 1) {
    report("several_kinds");
  } else if (new Set(payouts.map(({ payoutId }) => payoutId)).size > 1) {
    report("several_payouts");
  } else if (
    payouts.length === 0 &&
    new Set(effects.map((one) => monthOf(one.accountingDate))).size > 1
  ) {
    report("several_months");
  }

  if (!referenceFits(legalEntityId, sequence)) {
    report("release_number_too_long");
  }
};
