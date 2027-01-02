import type {
  LateMonth,
  MonthDecision,
  MonthTreatment,
} from "@asym/api/admin/accounting/evidence-review-answer";

import { HELD } from "./release-words";

import type { LeftOutWords } from "./release-words";

export interface EvidenceNames {
  one: string;
  many: string;
}

export const READS_AGAIN =
  "Asym reads it again by itself. Contact support if this doesn’t change.";

export const NEEDS_SUPPORT =
  "Your team can’t settle this. Contact support so Asym can add it.";

export const NOT_RECORDED_YET =
  "Asym can’t record these yet. Nothing for your team to do.";

export const lateMonthWords = ({
  one,
  many,
}: EvidenceNames): Record<LateMonth, LeftOutWords> => ({
  restore_check_due: HELD,
  restore_check_failed: HELD,
  choice_needs_permission: {
    title: `You can’t choose where these ${many} go`,
    who: "Someone who may post to closed months can.",
  },
  correction_rules_not_confirmed: {
    title: "This month is closed, and you have no rules for later changes yet",
    who: "Your team confirms them under “When something changes later”.",
  },
  month_soft_closed: {
    title: "This month is soft closed",
    who: `Someone who may post to closed months can release its ${many}, or reopen the month under “Periods”.`,
  },
  month_must_be_reopened: {
    title: "This month is hard closed",
    who: `Reopen the month under “Periods”. Then each ${one} goes in on its own day.`,
  },
  policy_names_no_treatment: {
    title: "This month is closed, and your accountant decides",
    who: "Ask your accountant. Then reopen the month under “Periods”, or confirm other rules under “When something changes later”.",
  },
  no_open_month: {
    title: "No month is open",
    who: "Ask your accountant. Then reopen a month under “Periods”.",
  },
  later_fiscal_year: {
    title:
      "This month is hard closed, and the first open month is in a later fiscal year",
    who: `Choose where its ${many} go.`,
  },
  several_ways: {
    title: "This month is hard closed",
    who: `Choose where its ${many} go.`,
  },
});

export const DATE_TO_COME: LeftOutWords = {
  title: "One of their dates is still to come",
  who: "They come in once that day is here.",
};

export function decisionInWords<Reason extends string>(
  { state, reason }: Pick<MonthDecision<Reason>, "state" | "reason">,
  mayChoose: boolean,
  words: Record<Reason, LeftOutWords>,
  { many }: EvidenceNames,
): LeftOutWords | null {
  if (reason === null) {
    return null;
  }

  return state === "choose" && !mayChoose
    ? {
        ...words[reason],
        who: `Someone who may post to closed months chooses where its ${many} go.`,
      }
    : words[reason];
}

export const TREATMENT_WORDS = {
  first_open_month: (month: string | null) =>
    month === null
      ? "The first open month"
      : `The first day of the first open month, ${month}`,
  reopen_own_month: () => "Their own month, once a person reopens it",
  own_date: () => "Their own days",
} satisfies Record<MonthTreatment, (month: string | null) => string>;

export const ONE_TREATMENT_WORDS: typeof TREATMENT_WORDS = {
  first_open_month: TREATMENT_WORDS.first_open_month,
  reopen_own_month: () => "Its own month, once a person reopens it",
  own_date: () => "Its own day",
};
