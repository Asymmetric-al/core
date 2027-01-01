import type {
  CorrectionChoices,
  CorrectionExample,
  CorrectionOutcome,
} from "@asym/api/admin/accounting/corrections-answer";

type HardClosed = CorrectionChoices["hardClosedMonth"];

type BeforeOpening = CorrectionChoices["beforeOpening"];

export const SECTION_TITLE = "When something changes later";

const HARD_CLOSED_WORDS: Record<HardClosed, string> = {
  first_open_month: "Book it in the first open month",
  reopen_own_month: "Wait until a person reopens the month",
  either_first_open_month_suggested:
    "Let a person choose between the two, with the first open month suggested",
  accountant_decides: "Leave it to our accountant each time",
};

const BEFORE_OPENING_WORDS: Record<BeforeOpening, string> = {
  first_open_month: "Book it in the first open month",
  accountant_decides: "Leave it to our accountant each time",
};

const optionsOf = <Answer extends string>(words: Record<Answer, string>) =>
  Object.entries<string>(words).map(([value, title]) => ({ value, title }));

export const QUESTIONS = {
  hardClosedMonth: {
    title: "The month is hard closed",
    question: "What should happen when the month it belongs to is hard closed?",
    options: optionsOf(HARD_CLOSED_WORDS),
  },
  beforeOpening: {
    title: "It’s from before your books began",
    question:
      "What should happen when it’s from before your books began in Asym?",
    options: optionsOf(BEFORE_OPENING_WORDS),
  },
} as const;

export const FIXED_RULES = [
  {
    title: "The month is open",
    description: "It goes into your books on its own date.",
  },
  {
    title: "The month is soft closed",
    description:
      "It waits until finance staff or an administrator lets it into the month. A correction of your own rules or accounts needs a reason too.",
  },
  {
    title: "The first open month is in a later fiscal year",
    description:
      "Nothing crosses into a later fiscal year by itself. A person decides each time and says why.",
  },
  {
    title: "It may be an error in an earlier period",
    description:
      "Your accountant always decides. Asym never judges whether an error matters.",
  },
  {
    title: "Its dates",
    description:
      "The first open month is the first one after your last closed month, and what goes there is dated its first day. Asym also keeps the day it happened and the day you found out. Books kept in Asym have no date from an outside accounting system.",
  },
  {
    title: "What’s already released",
    description:
      "It stays as it is. New rules count from the moment you confirm them.",
  },
];

export const answersInWords = ({
  hardClosedMonth,
  beforeOpening,
}: CorrectionChoices) => [
  {
    title: QUESTIONS.hardClosedMonth.title,
    description: `${HARD_CLOSED_WORDS[hardClosedMonth]}.`,
  },
  {
    title: QUESTIONS.beforeOpening.title,
    description: `${BEFORE_OPENING_WORDS[beforeOpening]}.`,
  },
];

export const changesInWords = (
  from: CorrectionChoices,
  to: CorrectionChoices,
) =>
  [
    {
      title: QUESTIONS.hardClosedMonth.title,
      before: HARD_CLOSED_WORDS[from.hardClosedMonth],
      after: HARD_CLOSED_WORDS[to.hardClosedMonth],
    },
    {
      title: QUESTIONS.beforeOpening.title,
      before: BEFORE_OPENING_WORDS[from.beforeOpening],
      after: BEFORE_OPENING_WORDS[to.beforeOpening],
    },
  ].flatMap(({ title, before, after }) =>
    before === after ? [] : [`${title}: from “${before}” to “${after}”.`],
  );

export const EXAMPLE_WORDS: Record<CorrectionExample["example"], string> = {
  refund_now: "A refund made today",
  refund_soft_closed: "A refund in a soft closed month",
  refund_hard_closed: "A refund in a hard closed month",
  refund_before_opening:
    "A refund from before your books began that Asym learned of afterwards",
  late_gift: "A gift that reaches Asym late",
  possible_error_last_year: "A possible error from a year ago",
};

export function outcomeInWords(
  {
    because,
    treatments,
    recommended,
    firstOpenMonth,
    accountingEffectiveDate,
  }: CorrectionOutcome,
  names: { day: (on: string) => string; month: (start: string) => string },
) {
  const day = accountingEffectiveDate ? names.day(accountingEffectiveDate) : "";
  const month = firstOpenMonth ? names.month(firstOpenMonth) : "";

  const suggested =
    recommended === "first_open_month" ? " Booking it there is suggested." : "";

  const orReopen = treatments.includes("reopen_own_month")
    ? " Reopening its own month is possible too."
    : "";

  const words: Record<CorrectionOutcome["because"], string> = {
    own_month_takes_it: `Goes into your books on ${day}, its own date.`,
    own_month_takes_nothing: `Goes into your books on ${day}, the first day of the first open month.`,
    month_soft_closed:
      "Waits until finance staff or an administrator lets it into the month.",
    month_must_be_reopened: "Waits until a person reopens the month.",
    several_ways: `A person chooses: ${month}, which is suggested, or reopening its own month with a reason.`,
    later_fiscal_year: `A person decides and says why, because ${month}, the first open month, is in a later fiscal year.${suggested}${orReopen}`,
    no_open_month: "Your accountant decides, because no month is open.",
    policy_names_no_treatment: "Your accountant decides.",
    potential_prior_period_error:
      "Your accountant decides, whatever you answer here.",
    restore_check_due: "Waits until these books are checked.",
    restore_check_failed:
      "Waits, because the last check of these books found something wrong.",
  };

  return words[because];
}
