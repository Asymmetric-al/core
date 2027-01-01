import { isPayout } from "./journal-input";

import type { JournalProvider } from "./journal-entry";
import type {
  JournalEffect,
  PayoutEffect,
  ReleasedEffects,
} from "./journal-input";
import type { ReportWait } from "./journal-waits";

const ORDER = ["payout_left", "payout_arrived", "payout_returned"] as const;

const touchesBank = ({ lines }: JournalEffect) =>
  lines.some(({ accountRole }) => accountRole === "bank");

const reasonFor = <Problem extends string>(
  { payoutAmount }: PayoutEffect,
  problem: Problem,
) =>
  `${payoutAmount < 0 ? ("withdrawal" as const) : ("payout" as const)}_${problem}` as const;

const stepsIn = (effects: readonly JournalEffect[]) => {
  const steps = effects.filter((effect) => isPayout(effect));

  const stepAt = (event: PayoutEffect["event"]) =>
    steps.find((step) => step.event === event);

  const arrival = stepAt("payout_arrived");
  const comeBack = stepAt("payout_returned");

  return {
    steps,
    arrival,
    comeBack,
    arrivedAtBank:
      arrival !== undefined && touchesBank(arrival) ? arrival : undefined,
    returnedFromBank:
      comeBack !== undefined && touchesBank(comeBack) ? comeBack : undefined,
  };
};

const payoutsIn = (steps: readonly PayoutEffect[]) =>
  new Set(steps.map(({ payoutId }) => payoutId)).size;

export const checkSteps = (
  steps: readonly PayoutEffect[],
  report: ReportWait,
) => {
  if (payoutsIn(steps) > 1) {
    return;
  }

  const inTurn = ORDER.flatMap((event) =>
    steps.filter((step) => step.event === event),
  );

  for (const [index, step] of inTurn.entries()) {
    const before = inTurn[index - 1];
    const { factId } = step;

    if (before?.event === step.event) {
      report("several_payouts");
    }

    if (before !== undefined && before.payoutAmount !== step.payoutAmount) {
      report("payout_amount_differs", { factId });
    }

    if (before !== undefined && before.accountingDate > step.accountingDate) {
      report("payout_days_out_of_order", { factId });
    }
  }
};

export const checkPayout = (
  { arrivalEntry, effects, onBankStatement }: ReleasedEffects,
  stepsOfPayout: readonly PayoutEffect[],
  report: ReportWait,
) => {
  const here = stepsIn(effects);
  const all = stepsIn(stepsOfPayout);
  const last = all.comeBack ?? all.arrival ?? all.steps[0];

  if (last === undefined || payoutsIn(here.steps) > 1) {
    return;
  }

  const subject = { factId: last.factId };
  const isAtBank = all.arrivedAtBank !== undefined;
  const isFromBank = all.returnedFromBank !== undefined;
  const arrivesHere = here.arrivedAtBank !== undefined;

  const isSaidAtBank = onBankStatement === "yes" || arrivalEntry !== undefined;

  if (
    (isAtBank && all.comeBack !== undefined && !isFromBank) ||
    (isSaidAtBank && !isAtBank && !isFromBank)
  ) {
    report(reasonFor(last, "arrival_missing"), subject);
  }

  if (
    here.returnedFromBank !== undefined &&
    here.arrival === undefined &&
    arrivalEntry === undefined
  ) {
    report(reasonFor(last, "arrival_entry_missing"), subject);
  }

  if (arrivesHere && arrivalEntry !== undefined) {
    report(reasonFor(last, "arrival_entry_repeated"), subject);
  }

  if (arrivesHere && all.comeBack === undefined && onBankStatement === "no") {
    report(reasonFor(last, "return_missing"), subject);
  }
};

interface NotAnswered {
  readonly standing: "not_answered";
  readonly question: "payout_answer_missing" | "withdrawal_answer_missing";
  readonly factId: string;
  readonly isContradicted: boolean;
}

export type PayoutReading =
  | { readonly standing: "as_booked" | "never_on_statement" }
  | NotAnswered;

export const readPayout = (
  provider: JournalProvider,
  releases: readonly ReleasedEffects[],
): PayoutReading => {
  const { arrivedAtBank, returnedFromBank, steps } = stepsIn(
    releases.flatMap(({ effects }) => effects),
  );

  if (
    payoutsIn(steps) > 1 ||
    returnedFromBank === undefined ||
    (provider === "quickbooks" && arrivedAtBank === undefined)
  ) {
    return { standing: "as_booked" };
  }

  const answers = new Set(
    releases.flatMap(({ onBankStatement }) => onBankStatement ?? []),
  );

  const [answer] = answers;

  if (answer === undefined || answers.size > 1) {
    return {
      standing: "not_answered",
      question: reasonFor(returnedFromBank, "answer_missing"),
      factId: (arrivedAtBank ?? returnedFromBank).factId,
      isContradicted: answers.size > 1,
    };
  }

  return { standing: answer === "no" ? "never_on_statement" : "as_booked" };
};
