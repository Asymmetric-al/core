import { DISPUTE_EVENTS } from "@asym/api/admin/accounting/corrections-answer";
import type {
  DisputeEvent,
  RefundEvent,
} from "@asym/api/admin/accounting/corrections-answer";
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

import { bookedAlready, isBookedAlready } from "./booked-words";
import { HELD, LEFT_OUT, NEWER_RULES, inMoney } from "./release-words";

import type { ListedGift } from "./release-lines";
import { DECIDED_TITLE, WAITING_TITLE } from "./settle-money-words";

import type { LeftOutWords } from "./release-words";

export const REFUND_NAMES: Record<RefundEvent, string> = {
  refund: "Refund",
  refund_returned: "Failed refund",
  dispute_opened: "New dispute",
  dispute_won: "Won dispute",
  dispute_called_off: "Called-off dispute",
  dispute_lost: "Lost dispute",
  dispute_lost_more: "Later part of a lost dispute",
  dispute_won_after_loss: "Won-back dispute",
};

export const HAPPENED: Record<RefundEvent, string> = {
  refund: "The money went back",
  refund_returned: "The money came back",
  dispute_opened: "The dispute opened",
  dispute_won: "You won it",
  dispute_called_off: "It was called off",
  dispute_lost: "You lost it",
  dispute_lost_more: "It took money that came back",
  dispute_won_after_loss: "You won it back",
};

export const HAPPENED_BRIEFLY: Record<RefundEvent, string> = {
  refund: "went back",
  refund_returned: "came back",
  dispute_opened: "opened",
  dispute_won: "won",
  dispute_called_off: "called off",
  dispute_lost: "lost",
  dispute_lost_more: "took more",
  dispute_won_after_loss: "won back",
};

const counted = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${many}`;

export const refundsCounted = (count: number) =>
  counted(count, "refund or dispute", "refunds or disputes");

const DISPUTES_COUNTED: Record<DisputeEvent, (count: number) => string> = {
  dispute_opened: (count) => counted(count, "new dispute", "new disputes"),
  dispute_won: (count) => counted(count, "won dispute", "won disputes"),
  dispute_called_off: (count) =>
    counted(count, "called-off dispute", "called-off disputes"),
  dispute_lost: (count) => counted(count, "lost dispute", "lost disputes"),
  dispute_lost_more: (count) =>
    counted(
      count,
      "later part of a lost dispute",
      "later parts of lost disputes",
    ),
  dispute_won_after_loss: (count) =>
    counted(count, "won-back dispute", "won-back disputes"),
};

function refundsAlone(
  { refunded, returned }: Pick<RefundTotals, "refunded" | "returned">,
  currency: string,
) {
  const out = `${counted(refunded.refunds, "refund", "refunds")}, ${inMoney(refunded.amount, currency)}`;
  const back = `${counted(returned.refunds, "failed refund", "failed refunds")}, ${inMoney(returned.amount, currency)}`;

  if (returned.refunds === 0) {
    return out;
  }

  return refunded.refunds === 0 ? back : `${out} out; ${back} back`;
}

export function refundTotalsInWords(totals: RefundTotals, currency: string) {
  const { refunded, returned, disputes } = totals;

  const ofDisputes = disputes.map(
    ({ event, steps, amount }) =>
      `${DISPUTES_COUNTED[event](steps)}, ${inMoney(amount, currency)}`,
  );

  const anyRefund = refunded.refunds + returned.refunds > 0;

  return [
    ...(anyRefund || ofDisputes.length === 0
      ? [refundsAlone(totals, currency)]
      : []),
    ...ofDisputes,
  ].join("; ");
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

  const disputes = DISPUTE_EVENTS.flatMap((event) => {
    const { refunds: steps, amount } = tallyOf(event);

    return steps === 0 ? [] : [{ event, steps, amount }];
  });

  return refundTotalsInWords(
    {
      refunded: tallyOf("refund"),
      returned: tallyOf("refund_returned"),
      disputes,
    },
    refunds[0]?.currency ?? "usd",
  );
}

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
    who: "Release the gift first, under “Releases”. Then this comes in here.",
  },
  gift_not_in_the_books: {
    title: "This gift reached Asym after your books opened",
    who: "This waits until the gift itself is in your books.",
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
    who: "Asym doesn’t know which one, and never guesses. So this waits for a decision.",
  },
  returned_after_the_opening: {
    title: "The refund that failed is in your opening balances",
    who: "This failed refund waits for a decision. Asym can’t book it yet.",
  },
  nothing_left: {
    title: "Your books hold too little of this gift",
    who: `Finance staff say what it was, below under “${WAITING_TITLE}”.`,
  },
  settled_by_hand: {
    title: "Your team decided what this was",
    who: `Nothing to release: its entry is in your books, below under “${DECIDED_TITLE}”.`,
  },
  another_refund_first: {
    title: "Another change to this gift comes first",
    who: "The other refund or dispute of this gift goes in first. While that one waits, this one waits with it.",
  },
  dispute_rules_not_confirmed: {
    title: "Your rules don’t cover disputes yet",
    who: NEWER_RULES,
  },
  dispute_step_first: {
    title: "What happened before in this dispute comes first",
    who: "While that waits, this one waits with it.",
  },
  dispute_in_the_opening: {
    title: "Counted in your opening balances",
    who: "Nothing to settle: your books already hold it.",
  },
  dispute_above_the_gift: {
    title: "None of it falls on what was left of this gift",
    who: "So it changes nothing in this gift. Nothing for your team to do.",
  },
  dispute_before_the_gift: {
    title: "No record of which part of the gift was held back",
    who: "Asym never guesses it. If you lose the dispute, the loss comes in here.",
  },
  dispute_loss_not_recorded: {
    title: "Asym has no record that you lost this dispute first",
    who: "So there is nothing to put back. Nothing for your team to do.",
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

const NEVER_IN = new Map<RefundReason, LeftOutWords>([
  [
    "test_payment",
    {
      title: "Its gift never goes into these books",
      who: "It is a test payment, so there is nothing to settle.",
    },
  ],
  [
    "gift_recorded_outside_asym",
    {
      title: "Its gift was recorded outside Asym first",
      who: "No release takes it. If you recorded the gift under “Entries”, reverse that entry, then record what is left of the gift.",
    },
  ],
]);

const isGiftReason = (reason: RefundReason): reason is keyof typeof LEFT_OUT =>
  reason in LEFT_OUT;

export function whyLeftOut(
  {
    reason,
    happenedOn,
    inTheWay,
  }: Pick<ReviewedRefund, "reason" | "happenedOn" | "inTheWay">,
  openingDate: string,
  dayName: (day: string) => string,
): LeftOutWords {
  if (reason === null) {
    return HELD;
  }

  if (isBookedAlready(reason)) {
    return bookedAlready(reason, inTheWay, {
      dayName,
      takeBack: `Take that entry back below, under “${DECIDED_TITLE}”. Then Asym books this.`,
    });
  }

  const never = NEVER_IN.get(reason);

  if (never !== undefined) {
    return never;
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
  dispute: "contribution income, on the line for lost disputes",
  processor_dispute_receivable: "what the payment processor owes you",
  conditional_gift_liability: "what you owe on gifts with a condition",
  agent_gift_liability: "what you hold for someone else",
  promise_receivable: "a promise it had paid",
  processor_fee: "fees of the payment processor",
  dispute_fee: "fees for disputes",
  payout_in_transit: "payouts on their way to your bank",
  bank: "your bank account",
  expense: "costs",
  other_asset: "what others owe you",
  other_income: "other income",
  other_liability: "what you owe others",
};

const HOLDS: Partial<Record<RefundEvent, (sum: string) => string>> = {
  dispute_opened: (sum) =>
    `Until the dispute is decided, your books show ${sum} as owed by the payment processor. Income stays as it was.`,
  dispute_won: (sum) =>
    `The payment processor gives ${sum} back, so your books no longer show it as owed. Income stays as it was.`,
  dispute_called_off: (sum) =>
    `The payment processor gives ${sum} back, so your books no longer show it as owed. Income stays as it was.`,
};

export function effectInWords({
  event,
  amount: whole,
  currency,
  recorded,
}: ReviewedRefund) {
  const held = HOLDS[event];

  if (held) {
    return held(inMoney(whole, currency));
  }

  if (recorded.length === 0) {
    return "Refunds already took what was left of this gift, so it lowers nothing.";
  }

  const sums = new Map<ReleaseRole, number>();

  for (const { accountRole, amount } of recorded) {
    sums.set(accountRole, (sums.get(accountRole) ?? 0) + amount);
  }

  const parts = [...sums]
    .map(([role, amount]) => `${LOWERED[role]} by ${inMoney(amount, currency)}`)
    .join(", then ");

  return event === "refund" ||
    event === "dispute_lost" ||
    event === "dispute_lost_more"
    ? `It lowers ${parts}.`
    : `It raises again ${parts}.`;
}

const ABOVE: Partial<Record<RefundEvent, string>> = {
  dispute_opened: `If you lose it, finance staff say what that part was, under “${WAITING_TITLE}”.`,
  dispute_lost: `Finance staff say what that part was, under “${WAITING_TITLE}”.`,
};

export function aboveInWords({
  event,
  dispute,
  currency,
}: Pick<ReviewedRefund, "event" | "dispute" | "currency">) {
  if (!dispute || dispute.aboveTheGift === 0) {
    return null;
  }

  const { aboveTheGift, comesBack } = dispute;

  const then = comesBack
    ? `Your team had decided what that part was. This release undoes that entry of ${inMoney(comesBack.amount, currency)} as well.`
    : (ABOVE[event] ?? "It came back too, so your books need nothing for it.");

  return `${inMoney(aboveTheGift, currency)} of this dispute was above what was left of this gift. ${then}`;
}

const fundInWords = (name: string | null) => name ?? "a missionary’s fund";

export function movesInWords({
  dispute,
  currency,
}: Pick<ReviewedRefund, "dispute" | "currency">) {
  const moves = dispute?.moves ?? [];

  if (moves.length === 0) {
    return null;
  }

  const parts = moves.map(
    ({ fromFundName, fundName, amount }, index) =>
      `${inMoney(amount, currency)} ${index === 0 ? "goes " : ""}from ${fundInWords(fromFundName)} to ${fundInWords(fundName)}`,
  );

  return `This gift belongs to another fund now than the one in your opening balances. So ${parts.join(", and ")}.`;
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
    `One release takes up to ${limit} refunds and disputes, so this part stops there.`,
  lines: () =>
    "The next one has more lines than fit in this release, so this part stops before it.",
};

export const refundPartWords = ({
  stoppedBy,
  limit,
  periodStart,
}: Pick<RefundReview, "stoppedBy" | "limit" | "periodStart">) =>
  [
    stoppedBy === null
      ? "This is the last part."
      : PART_WORDS[stoppedBy](limit),
    periodStart === null
      ? "None of these goes into a month yet. Other parts can hold some that do."
      : "A month counts only what is in this part. Other parts can hold more for the same month.",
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
