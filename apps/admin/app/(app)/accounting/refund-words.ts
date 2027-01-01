import type { RefundEvent } from "@asym/api/admin/accounting/corrections-answer";
import type {
  RefundReason,
  RefundReview,
  RefundState,
  RefundTreatment,
  ReviewedRefund,
} from "@asym/api/admin/accounting/refund-releases-answer";
import type {
  RefundTotals,
  ReleaseRole,
} from "@asym/api/admin/accounting/releases-answer";

import { HELD, LEFT_OUT, inMoney } from "./release-words";

import type { ListedGift } from "./release-lines";
import type { LeftOutWords } from "./release-words";

export const REFUND_NAMES: Record<RefundEvent, string> = {
  refund: "Refund",
  refund_returned: "Failed refund",
};

const counted = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${many}`;

export const refundsCounted = (count: number) =>
  counted(count, "refund or failed refund", "refunds or failed refunds");

export function refundTotalsInWords(
  { refunded, returned }: RefundTotals,
  currency: string,
) {
  const out = `${counted(refunded.refunds, "refund", "refunds")}, ${inMoney(refunded.amount, currency)}`;
  const back = `${counted(returned.refunds, "failed refund", "failed refunds")}, ${inMoney(returned.amount, currency)}`;

  if (returned.refunds === 0) {
    return out;
  }

  return refunded.refunds === 0 ? back : `${out} out; ${back} back`;
}

type Moved = Pick<ReviewedRefund, "event" | "amount" | "currency">;

export function refundsInWords(refunds: readonly Moved[]) {
  const tallyOf = (asked: RefundEvent) => {
    const some = refunds.filter(({ event }) => event === asked);

    return {
      refunds: some.length,
      amount: some.reduce((sum, { amount }) => sum + amount, 0),
    };
  };

  return refundTotalsInWords(
    { refunded: tallyOf("refund"), returned: tallyOf("refund_returned") },
    refunds[0]?.currency ?? "usd",
  );
}

const NOT_YET = "This refund waits for a decision. Asym can’t book it yet.";

const NEVER_GUESSES =
  "Asym never guesses one, so this waits. Nothing for your team to do.";

const REFUND_LEFT_OUT: Record<
  Exclude<RefundReason, keyof typeof LEFT_OUT>,
  LeftOutWords
> = {
  restore_check_due: HELD,
  restore_check_failed: HELD,
  gift_not_released: {
    title: "Its gift isn’t released yet",
    who: "Release the gift first, under “Releases”. Then its refund comes in here.",
  },
  gift_not_in_the_books: {
    title: "This gift reached Asym after your books opened",
    who: "Its refund waits until the gift itself is in your books.",
  },
  refund_not_released: {
    title: "The refund that failed isn’t released yet",
    who: "Release that refund first. Then this comes in here.",
  },
  refund_not_in_the_books: {
    title:
      "The refund it returns isn’t in your books, so there is nothing to put back",
    who: "Nothing for your team to do.",
  },
  refund_day_not_known: {
    title: "No record of the day the money moved",
    who: NEVER_GUESSES,
  },
  refund_lines_not_known: {
    title: "No record of which part of the gift went back",
    who: NEVER_GUESSES,
  },
  refund_in_the_opening: {
    title: "Counted in your opening balances",
    who: "Nothing to settle: your books already hold it.",
  },
  opening_restriction_unknown: {
    title: "Its gift is in your opening balances, under a donor restriction",
    who: "Asym doesn’t know which one, and never guesses. So this refund waits for a decision.",
  },
  returned_after_the_opening: {
    title: "The refund that failed is in your opening balances",
    who: "This failed refund waits for a decision. Asym can’t book it yet.",
  },
  nothing_left: {
    title: "Your books hold too little of this gift",
    who: NOT_YET,
  },
  another_refund_first: {
    title: "Another change to this gift comes first",
    who: "The other refund or failed refund of this gift goes in first. While that one waits, this one waits with it.",
  },
  refund_in_another_month: {
    title: "Goes into another month",
    who: "Choose that month above to release it.",
  },
  refund_date_not_usable: {
    title: "One of its dates is still to come",
    who: "It comes in once that day is here.",
  },
  choice_needs_permission: {
    title: "You can’t choose its month",
    who: "Someone who may post to closed months can.",
  },
  correction_rules_not_confirmed: {
    title: "No rules yet for later changes",
    who: "Your team confirms them under “When something changes later”.",
  },
  month_soft_closed: {
    title: "Its month is soft closed",
    who: "Someone who may post to closed months can release it, or reopen the month under “Periods”.",
  },
  month_must_be_reopened: {
    title: "Its month is hard closed",
    who: "Reopen the month under “Periods”. Then it goes in on its own date.",
  },
  policy_names_no_treatment: {
    title: "Your accountant decides",
    who: "Ask your accountant. Then reopen its month under “Periods”, or confirm other rules under “When something changes later”.",
  },
  no_open_month: {
    title: "No month is open",
    who: "Ask your accountant. Then reopen a month under “Periods”.",
  },
  later_fiscal_year: {
    title: "The first open month is in a later fiscal year",
    who: "Choose where it goes.",
  },
  several_ways: {
    title: "Its month is hard closed",
    who: "Choose where it goes.",
  },
};

const BEFORE_THE_BOOKS: LeftOutWords = {
  title: "Your accountant decides",
  who: "The money moved before your books opened. Ask your accountant, then confirm other rules under “When something changes later”.",
};

const NEVER_IN = new Map<RefundReason, string>([
  ["test_payment", "It is a test payment, so there is nothing to settle."],
  [
    "gift_recorded_outside_asym",
    "It was recorded outside Asym first, so there is nothing to settle.",
  ],
]);

const isGiftReason = (reason: RefundReason): reason is keyof typeof LEFT_OUT =>
  reason in LEFT_OUT;

export function whyLeftOut(
  { reason, happenedOn }: Pick<ReviewedRefund, "reason" | "happenedOn">,
  openingDate: string,
): LeftOutWords {
  if (reason === null) {
    return HELD;
  }

  const never = NEVER_IN.get(reason);

  if (never !== undefined) {
    return { title: "Its gift never goes into these books", who: never };
  }

  if (isGiftReason(reason)) {
    return {
      title: `Its gift can’t go into your books yet: ${LEFT_OUT[reason].title.toLowerCase()}`,
      who: LEFT_OUT[reason].who,
    };
  }

  return reason === "policy_names_no_treatment" &&
    happenedOn !== null &&
    happenedOn < openingDate
    ? BEFORE_THE_BOOKS
    : REFUND_LEFT_OUT[reason];
}

export const STATE_WORDS: Record<RefundState, string> = {
  in: "In this release",
  choose: "Choose first",
  waits: "Waits",
  held: "Waits",
  excluded: "Never released",
  released: "Released",
};

const LOWERED: Record<ReleaseRole, string> = {
  processor_clearing: "money on its way from the payment processor",
  contribution_income: "contribution income",
  refund: "contribution income, on the line for refunds",
  conditional_gift_liability: "what you owe on gifts with a condition",
  agent_gift_liability: "what you hold for someone else",
  promise_receivable: "a promise it had paid",
};

export function effectInWords({ event, currency, recorded }: ReviewedRefund) {
  const sums = new Map<ReleaseRole, number>();

  for (const { accountRole, amount } of recorded) {
    sums.set(accountRole, (sums.get(accountRole) ?? 0) + amount);
  }

  const parts = [...sums]
    .map(([role, amount]) => `${LOWERED[role]} by ${inMoney(amount, currency)}`)
    .join(", then ");

  return event === "refund"
    ? `It lowers ${parts}.`
    : `It raises again ${parts}.`;
}

export const TREATMENT_WORDS = {
  first_open_month: (month: string | null) =>
    month === null ? "The first open month" : `The first open month, ${month}`,
  reopen_own_month: () => "Its own month, once a person reopens it",
  own_date: () => "Its own date",
} satisfies Record<RefundTreatment, (month: string | null) => string>;

export const refundsIn = ({ refunds }: Pick<RefundReview, "refunds">) =>
  refunds.filter(({ state }) => state === "in");

export const listedRefund = ({
  refundId,
  contributionId,
  happenedOn,
  amount,
  currency,
}: Pick<
  ReviewedRefund,
  "refundId" | "contributionId" | "happenedOn" | "amount" | "currency"
>): ListedGift => ({
  postedGiftId: refundId,
  contributionId,
  date: happenedOn,
  amount,
  currency,
  returned: 0,
});

const PART_WORDS: Record<
  NonNullable<RefundReview["stoppedBy"]>,
  (limit: number) => string
> = {
  refunds: (limit) =>
    `One release takes up to ${limit} refunds, so this part stops there.`,
  lines: () =>
    "The next refund has more lines than fit in this release, so this part stops before it.",
};

export const refundPartWords = ({
  stoppedBy,
  limit,
  periodStart,
}: Pick<RefundReview, "stoppedBy" | "limit" | "periodStart">) =>
  [
    stoppedBy === null
      ? "These are the last refunds."
      : PART_WORDS[stoppedBy](limit),
    periodStart === null
      ? "None of these goes into a month yet. Other parts can hold some that do."
      : "A month counts only the refunds of this part. Other parts can hold more for the same month.",
  ].join(" ");

const figuresOf = ({
  amount,
  accountingDate,
  treatment,
  recorded,
}: ReviewedRefund) =>
  JSON.stringify([amount, accountingDate, treatment, recorded]);

const monthOf = ({ accountingDate }: Pick<ReviewedRefund, "accountingDate">) =>
  accountingDate?.slice(0, 7);

export function refundChanges(seen: RefundReview, now: RefundReview) {
  const before = new Map(refundsIn(seen).map((one) => [one.refundId, one]));
  const after = new Map(now.refunds.map((one) => [one.refundId, one]));
  const had = [...before.values()];

  const dropped = had.filter((one) => after.get(one.refundId)?.state !== "in");

  const moved = dropped.filter((one) => {
    const then = after.get(one.refundId);

    return (
      then?.reason === "refund_in_another_month" &&
      monthOf(then) !== monthOf(one)
    );
  });

  const kept = refundsIn(now).filter(({ refundId }) => before.has(refundId));

  return [
    {
      label: "No longer in this release",
      refunds: dropped.filter((one) => !moved.includes(one)),
    },
    { label: "Now goes into another month", refunds: moved },
    {
      label: "New in this release",
      refunds: refundsIn(now).filter(({ refundId }) => !before.has(refundId)),
    },
    {
      label: "Now with other figures or another date",
      refunds: kept.filter((one) => {
        const was = before.get(one.refundId);

        return was !== undefined && figuresOf(was) !== figuresOf(one);
      }),
    },
  ].map(({ label, refunds }) => ({
    label,
    sums: refundsInWords(refunds),
    gifts: refunds.map(listedRefund),
  }));
}

export const openingInWords = (count: number) =>
  count === 1
    ? "1 refund from before your books opened is already in your opening balances, so it isn’t released here."
    : `${count.toLocaleString("en-US")} refunds from before your books opened are already in your opening balances, so they aren’t released here.`;
