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

export type Step = "close" | "close_again" | "close_for_good" | "reopen";

export const STEP_WORDS: Record<Step, string> = {
  close: "Soft close",
  close_again: "Soft close again",
  close_for_good: "Close for good",
  reopen: "Reopen",
};

const cameFromHardClose = ({ state, changes }: Period) =>
  state === "soft_closed" && changes[0]?.fromState === "hard_closed";

export function nextSteps(period: Period, mayOpenFully: boolean): Step[] {
  const { state, softCloseRefusal, outOfDate } = period;
  const steps: Step[] = [];

  if (softCloseRefusal === null) {
    steps.push(state === "open" ? "close" : "close_again");
  }

  if (state === "soft_closed" || (state === "hard_closed" && outOfDate)) {
    steps.push("close_for_good");
  }

  if (state !== "open" && (mayOpenFully || !cameFromHardClose(period))) {
    steps.push("reopen");
  }

  return steps;
}

export function waitWords(period: Period, mayOpenFully: boolean) {
  const { state, softCloseRefusal, outOfDate } = period;

  if (softCloseRefusal === "period_not_over") {
    return "This month isn’t over yet.";
  }

  if (cameFromHardClose(period)) {
    return mayOpenFully
      ? "It was hard closed before. Close it for good again when you’re done."
      : "It was hard closed before, so only an administrator of this organization can open it fully.";
  }

  const waits =
    softCloseRefusal !== null &&
    (state === "open" ||
      (outOfDate && softCloseRefusal !== "period_is_hard_closed"));

  return waits ? PERIOD_REFUSED[softCloseRefusal] : null;
}

export function lastCloseOf(periods: readonly Period[]) {
  const complete =
    periods.some(({ numberInYear }) => numberInYear === 12) &&
    periods.every(
      ({ state, outOfDate }) => state === "hard_closed" && !outOfDate,
    );

  return complete
    ? (periods
        .flatMap(({ changes }) => changes.slice(0, 1))
        .sort((one, other) => other.sequence - one.sequence)[0] ?? null)
    : null;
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
          ({ state, outOfDate, periodEnd, sharedCosts }) =>
            outOfDate ||
            sharedCosts.length > 0 ||
            (state === "open" && periodEnd < today),
        ),
      ),
  };
}
