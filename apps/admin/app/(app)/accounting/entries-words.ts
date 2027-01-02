import {
  ENTRY_CENTS_LIMIT,
  ENTRY_REFERENCE_LIMIT,
  ENTRY_REFUSED,
  balanceIsReconciled,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  ActivityLocation,
  Correction,
  DonorRestriction,
  EntryKind,
  EntryOrigin,
  EntryPreview,
  FoundRefusal,
  ListedEntry,
  ShownLine,
} from "@asym/api/admin/accounting/entries-answer";
import type {
  ActivityRegion,
  ExpenseFunction,
} from "@asym/api/admin/accounting/expense-answers";

import { centsOf, inDollars } from "./amounts";

export const KIND_WORDS: Record<ListedEntry["entryKind"], string> = {
  ordinary: "Ordinary",
  adjusting: "Adjusting",
  reconciling: "Reconciling",
  release: "Release",
};

export const KIND_OPTIONS: readonly { value: EntryKind; title: string }[] = [
  { value: "ordinary", title: "An ordinary entry" },
  {
    value: "adjusting",
    title: "An adjusting entry, to put a month right before it’s reported",
  },
  {
    value: "reconciling",
    title: "A reconciling entry, for something you found on a statement",
  },
];

export const ORIGIN_OPTIONS: readonly { value: EntryOrigin; label: string }[] =
  [
    { value: "by_hand", label: "Made by hand" },
    {
      value: "source_fact",
      label: "From gifts, refunds, disputes, fees and payouts",
    },
    { value: "opening", label: "Opening balances" },
    { value: "restriction_release", label: "Releases from restriction" },
    { value: "fund_transfer", label: "Moves between funds" },
  ];

export const SOURCE_WORDS: Record<
  NonNullable<ListedEntry["source"]>["event"],
  string
> = {
  gift_posted: "gift",
  refund: "refund",
  refund_returned: "failed refund",
  dispute_opened: "new dispute",
  dispute_won: "won dispute",
  dispute_called_off: "called-off dispute",
  dispute_lost: "lost dispute",
  dispute_lost_more: "later part of a lost dispute",
  dispute_won_after_loss: "won-back dispute",
  processor_cost: "fee of the payment processor",
  processor_cost_returned: "fee the payment processor gave back",
  payout_left: "payout that left your payment processor",
  payout_arrived: "payout that arrived at your bank",
  payout_returned: "payout that came back",
  payout_taken_back: "payout step, taken back",
  money_settled: "decision about money at your payment processor",
  money_taken_back:
    "decision about money at your payment processor, taken back",
  money_returned: "decision about money that moved back",
};

export const CORRECTION_WORDS: Record<Correction, string> = {
  reversal: "Reversal",
  adjustment: "Correction",
};

export const RESTRICTION_WORDS: Record<DonorRestriction, string | null> = {
  with_donor_restrictions: "With donor restrictions",
  without_donor_restrictions: "Without donor restrictions",
  not_applicable: null,
};

export const PURPOSE_WORDS: Record<
  ExpenseFunction,
  { title: string; question: string }
> = {
  program: {
    title: "Program",
    question: "Program: the ministry work itself",
  },
  management: {
    title: "Management",
    question: "Management: running the organization",
  },
  fundraising: {
    title: "Fundraising",
    question: "Fundraising: asking for support",
  },
  shared_cost_pool: {
    title: "Shared cost to divide",
    question: "Shared cost: serves several of these, to divide later",
  },
};

export const PURPOSE_HELP =
  "Divide a shared cost between the other three with another entry in the same month.";

export const REGION_WORDS: Record<
  ActivityRegion,
  { title: string; note?: string }
> = {
  united_states: {
    title: "United States",
    note: "the 50 states, D.C., Puerto Rico, the U.S. Virgin Islands, Guam, American Samoa and the Northern Mariana Islands",
  },
  antarctica: { title: "Antarctica" },
  central_america_and_the_caribbean: {
    title: "Central America and the Caribbean",
  },
  east_asia_and_the_pacific: { title: "East Asia and the Pacific" },
  europe: { title: "Europe", note: "with Iceland and Greenland" },
  middle_east_and_north_africa: { title: "Middle East and North Africa" },
  north_america: { title: "North America", note: "Canada and Mexico" },
  russia_and_neighboring_states: { title: "Russia and neighboring states" },
  south_america: { title: "South America" },
  south_asia: { title: "South Asia" },
  sub_saharan_africa: { title: "Sub-Saharan Africa" },
};

export const PLACE_HELP: Record<ActivityLocation, string> = {
  where_the_work_was_done:
    "Your organization counts the place where the work was done.",
  where_the_money_was_sent:
    "Your organization counts the place where the money was sent.",
  not_decided:
    "Your organization hasn’t decided whether to count where the work was done or where the money was sent. Choose United States only if both the work and the money were there. Anything else has to wait until it decides.",
};

export const expenseWords = ({
  expenseFunction,
  activityRegion,
}: Pick<ShownLine, "expenseFunction" | "activityRegion">) =>
  [
    expenseFunction && PURPOSE_WORDS[expenseFunction].title,
    activityRegion && REGION_WORDS[activityRegion].title,
  ]
    .filter(Boolean)
    .join(" · ");

export const CHANGE_NOTHING =
  "Once posted, an entry never changes. You correct it with another entry.";

export const ENTRY_STEPS = {
  checked: "Check this entry",
  notChecked: "The entry wasn’t checked",
  post: "Post entry",
};

export const ENTRY_TITLES = {
  refused: "The entry wasn’t posted",
  lost: "The entry isn’t confirmed",
  saved: "The entry was posted",
};

export const PRIVACY_NOTE =
  "Don’t write the names of workers, or anything about their care or safety.";

export const GIFTS_NOTE =
  "Never enter a gift here. Gifts are recorded in Contributions. Gifts in kind and gifts from another system have forms of their own under Entries.";

export interface DraftLine {
  key: string;
  accountId: string;
  fundId: string;
  donorRestriction: string;
  restrictionKey: string;
  onlyTakesOut: boolean;
  expenseFunction: string;
  activityRegion: string;
  debit: string;
  credit: string;
}

export const emptyLine = (
  given: Partial<
    Pick<
      DraftLine,
      | "accountId"
      | "fundId"
      | "expenseFunction"
      | "activityRegion"
      | "debit"
      | "credit"
    >
  > = {},
): DraftLine => ({
  key: crypto.randomUUID(),
  accountId: "",
  fundId: "",
  donorRestriction: "",
  restrictionKey: "",
  onlyTakesOut: false,
  expenseFunction: "",
  activityRegion: "",
  debit: "",
  credit: "",
  ...given,
});

export function amountsOf({ debit, credit }: DraftLine) {
  const [given, other] = debit.trim() ? [debit, credit] : [credit, debit];
  const cents = other.trim() ? null : centsOf(given);

  if (cents === null || cents === 0 || cents > ENTRY_CENTS_LIMIT) {
    return null;
  }

  return debit.trim()
    ? { debitCents: cents, creditCents: null }
    : { debitCents: null, creditCents: cents };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function dayProblem(day: string, today: string) {
  if (!DAY.test(day)) {
    return "Enter the date of the entry.";
  }

  return day > today ? ENTRY_REFUSED.date_in_future : undefined;
}

export const oneLine = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

export const referenceProblem = (reference: string) =>
  (oneLine(reference).match(/./gsu) ?? []).length > ENTRY_REFERENCE_LIMIT
    ? ENTRY_REFUSED.reference_too_long
    : undefined;

export const takesNoRestrictedMoney = (fundName: string) =>
  `${fundName} holds what donors pay in fees, so it takes no restricted money.`;

export const saidOf = (
  {
    reason,
    amountCents,
    reconciled,
  }: Pick<FoundRefusal, "reason" | "amountCents" | "reconciled">,
  said: string = ENTRY_REFUSED[reason],
) => {
  if (reconciled !== null) {
    return balanceIsReconciled(reconciled);
  }

  return amountCents === null
    ? said
    : `${said} At most ${inDollars(amountCents)} can be used.`;
};

export function refusalWords(
  refusal: FoundRefusal,
  { funds }: Pick<EntryPreview, "funds">,
) {
  const { reason, line, fundId, imported, match } = refusal;

  if (reason === "entry_replaced") {
    const description = {
      payment: "A related payment is in the books.",
      reference: "An entry with the same reference is in the books.",
      amounts: ENTRY_REFUSED[reason],
    }[match ?? "amounts"];

    const action = imported
      ? "import this run again and choose “This is a separate event”."
      : "enter it again as a new entry.";

    return `${description} Correct anything left of this entry to zero. If both are right, then ${action}`;
  }

  const fund = funds.find((one) => one.fundId === fundId)?.fundName;
  const saysTheFund = reason === "fund_takes_no_restricted_money";

  const words = saidOf(
    refusal,
    saysTheFund && fund ? takesNoRestrictedMoney(fund) : undefined,
  );

  if (line !== null) {
    return `Line ${line}: ${words}`;
  }

  return fund && !saysTheFund ? `${fund}: ${words}` : words;
}
