import type { ActivityEffect, JournalSourceLine } from "./journal-input";
import type { ReportWait } from "./journal-waits";

export const CLEARING = "processor_clearing";

export interface FundLine extends JournalSourceLine {
  readonly fundId: string;
}

const signed = ({ side, amount }: Pick<JournalSourceLine, "side" | "amount">) =>
  side === "debit" ? amount : -amount;

export const netOf = (
  lines: readonly Pick<JournalSourceLine, "side" | "amount">[],
): number => lines.reduce((sum, line) => sum + signed(line), 0);

const hasFund = (line: JournalSourceLine): line is FundLine =>
  line.fundId !== null;

const openByFund = (lines: readonly FundLine[]) => {
  const open = new Map<string, number>();

  for (const line of lines) {
    open.set(line.fundId, (open.get(line.fundId) ?? 0) + signed(line));
  }

  return [...open].filter(([, cents]) => cents !== 0);
};

export const linesByFund = (
  { factId, lines }: ActivityEffect,
  report: ReportWait,
): readonly FundLine[] => {
  if (netOf(lines) !== 0) {
    report("effect_unbalanced", { factId });

    return [];
  }

  const withFund = lines.filter((line) => hasFund(line));
  const whole = lines.filter((line) => !hasFund(line));
  const open = openByFund(withFund);

  if (whole.length === 0) {
    for (const [fundId] of open) {
      report("tracking_on_one_side", { factId, fundId });
    }

    return withFund;
  }

  const side = whole[0]?.side ?? "debit";

  const canBeShared =
    whole.every(
      (line) => line.accountRole === CLEARING && line.side === side,
    ) &&
    withFund.every(({ accountRole }) => accountRole !== CLEARING) &&
    open.every(([, cents]) => cents < 0 === (side === "debit"));

  if (!canBeShared) {
    report("effect_without_fund", { factId });

    return [];
  }

  return [
    ...withFund,
    ...open.map(([fundId, cents]): FundLine => ({
      side,
      accountRole: CLEARING,
      fundId,
      donorRestriction: null,
      amount: Math.abs(cents),
    })),
  ];
};
