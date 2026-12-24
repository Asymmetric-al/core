import { PERIOD_REFUSED } from "@asym/api/admin/accounting/periods-answer";
import type {
  AccountingPeriods,
  Period,
  PeriodChange,
  PeriodState,
} from "@asym/api/admin/accounting/periods-answer";

export const STATE_WORDS: Record<
  PeriodState,
  { title: string; variant: "outline" | "secondary" | "default" }
> = {
  open: { title: "Open", variant: "outline" },
  soft_closed: { title: "Soft closed", variant: "secondary" },
  hard_closed: { title: "Hard closed", variant: "default" },
};

export function changeWords({ fromState, toState }: PeriodChange) {
  if (toState === "open") {
    return "Reopened";
  }

  if (toState === "hard_closed") {
    return "Hard closed";
  }

  if (fromState === "hard_closed") {
    return "Reopened to soft closed";
  }

  return fromState === "soft_closed" ? "Soft closed again" : "Soft closed";
}

export type Step = "close" | "close_again" | "reopen";

export const STEP_WORDS: Record<Step, string> = {
  close: "Soft close",
  close_again: "Soft close again",
  reopen: "Reopen",
};

export function nextStep({ state, softCloseRefusal }: Period): Step | null {
  if (softCloseRefusal === null) {
    return state === "open" ? "close" : "close_again";
  }

  return state === "open" ? null : "reopen";
}

export function waitWords({ state, softCloseRefusal, outOfDate }: Period) {
  if (softCloseRefusal === "period_not_over") {
    return "This month isn’t over yet.";
  }

  if (outOfDate && softCloseRefusal === "period_is_soft_closed") {
    return "It was hard closed before, so it needs a new hard close. That isn’t available yet.";
  }

  const waits =
    softCloseRefusal !== null &&
    (state === "open" ||
      (outOfDate && softCloseRefusal !== "period_is_hard_closed"));

  return waits ? PERIOD_REFUSED[softCloseRefusal] : null;
}

export function fiscalYears({ periods, today }: AccountingPeriods) {
  const starts: string[] = [];

  for (const { fiscalYearStart } of periods) {
    if (!starts.includes(fiscalYearStart)) {
      starts.unshift(fiscalYearStart);
    }
  }

  const years = starts.map((start) => ({
    start,
    periods: periods.filter(({ fiscalYearStart }) => fiscalYearStart === start),
  }));

  return {
    current: years[0] ?? null,
    earlier: years.slice(1),
    needsWork: years
      .slice(1)
      .some((year) =>
        year.periods.some(
          ({ state, outOfDate, periodEnd }) =>
            outOfDate || (state === "open" && periodEnd < today),
        ),
      ),
  };
}
