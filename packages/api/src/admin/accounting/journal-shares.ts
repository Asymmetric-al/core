import { INSIDE_STRIPE_BALANCE } from "./journal-input";

import type {
  ActivityEffect,
  BoundRole,
  JournalRole,
  JournalSourceLine,
} from "./journal-input";
import type { ReportWait } from "./journal-waits";

export const STRIPE_BALANCE = "processor_clearing";

export interface FundLine {
  readonly side: "debit" | "credit";
  readonly accountRole: BoundRole;
  readonly fundId: string;
  readonly donorRestriction: JournalSourceLine["donorRestriction"];
  readonly amount: number;
}

type Signed = Pick<JournalSourceLine, "side" | "amount">;

const INSIDE: ReadonlySet<JournalRole> = new Set(INSIDE_STRIPE_BALANCE);

export const isInsideStripeBalance = ({ accountRole }: JournalSourceLine) =>
  INSIDE.has(accountRole);

const signed = ({ side, amount }: Signed) =>
  side === "debit" ? amount : -amount;

export const netOf = (lines: readonly Signed[]): number =>
  lines.reduce((sum, line) => sum + signed(line), 0);

const hasFund = (
  line: JournalSourceLine,
): line is JournalSourceLine & { fundId: string } => line.fundId !== null;

const isFundLine = (line: JournalSourceLine): line is FundLine =>
  hasFund(line) && !isInsideStripeBalance(line) && line.accountRole !== "bank";

const openByFund = (
  lines: readonly (Signed & { readonly fundId: string })[],
) => {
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

  const inside = lines.filter((line) => isInsideStripeBalance(line));
  const others = lines.filter((line) => isFundLine(line));

  if (inside.length === lines.length) {
    return [];
  }

  const insideWithFund = inside.filter((line) => hasFund(line));

  if (
    inside.length + others.length < lines.length ||
    (insideWithFund.length > 0 && insideWithFund.length < inside.length)
  ) {
    report("effect_without_fund", { factId });

    return [];
  }

  if (insideWithFund.length === inside.length) {
    for (const [fundId] of openByFund([...others, ...insideWithFund])) {
      report("tracking_on_one_side", { factId, fundId });
    }
  }

  return [
    ...others,
    ...openByFund(others).map(([fundId, cents]): FundLine => ({
      side: cents > 0 ? "credit" : "debit",
      accountRole: STRIPE_BALANCE,
      fundId,
      donorRestriction: null,
      amount: Math.abs(cents),
    })),
  ];
};
