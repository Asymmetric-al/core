import { RELEASE_BLOCKED } from "@asym/api/admin/accounting/releases-answer";
import type {
  LeftOutReason,
  RecordedLine,
  ReleaseHeld,
  ReleaseReview,
  ReleaseRole,
  ReviewMonth,
  ReviewedGift,
} from "@asym/api/admin/accounting/releases-answer";

import { inDollars } from "./amounts";
import {
  BOOKED_TITLES,
  bookedAlready,
  isBookedAlready,
  takeBackFirst,
} from "./booked-words";

export function inMoney(amount: number, currency: string) {
  if (currency === "usd") {
    return inDollars(amount);
  }

  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  });

  const { maximumFractionDigits: digits = 2 } = format.resolvedOptions();

  return format.format(amount / 10 ** digits);
}

export const CLOSED: Record<ReviewMonth["state"], string> = {
  open: "",
  soft_closed: ", soft closed",
  hard_closed: ", hard closed",
};

export const giftsInWords = (count: number) =>
  count === 1 ? "1 gift" : `${count.toLocaleString("en-US")} gifts`;

const LATER = "Asym can’t record these yet. Nothing for your team to do.";

const NEVER = "Nothing to settle: they never go into these books.";

export const NEWER_RULES =
  "Your team confirms the newest rules under “How your books record gifts”.";

export interface LeftOutWords {
  title: string;
  who: string;
}

const BOOKED_FIRST = takeBackFirst("the gift");

export const LEFT_OUT: Record<LeftOutReason, LeftOutWords> = {
  gift_recorded_outside_asym: {
    title: "Recorded outside Asym first",
    who: "No release takes these. In books that Asym keeps, a person records them under “Entries”, with “Record gifts from another system”.",
  },
  test_payment: { title: "Test payments", who: NEVER },
  gift_void: { title: "Voided gifts", who: LATER },
  gift_write_off: { title: "Written-off gifts", who: LATER },
  gift_correction: { title: "Corrected after they were posted", who: LATER },
  gift_in_kind: { title: "Gifts in kind and securities", who: LATER },
  exchange_payment: {
    title: "Gifts the donor got something for",
    who: LATER,
  },
  gift_toward_missionary: {
    title: "Gifts toward a missionary",
    who: NEWER_RULES,
  },
  gift_outside_online_processor: {
    title: "Checks, cash and other offline gifts",
    who: LATER,
  },
  gift_in_other_currency: { title: "Gifts in another currency", who: LATER },
  contribution_not_confirmed: {
    title: "What the donor received isn’t settled",
    who: "Your team opens each gift in Contributions and answers “What the donor received” on its lines, or answers it once for a whole fund under “Funds” in Settings. “The gift is an item, not money” is no answer for money paid online. If your team changed the split, every line may need the same answer.",
  },
  gift_date_basis_not_recorded: {
    title: "No record of which date counts",
    who: LATER,
  },
  gift_with_undecided_terms: {
    title: "Donor terms not decided",
    who: "Your team settles this under “Donor terms” on this page, and at its end for the gifts your team placed. A few gifts can’t be decided there yet, and it says which.",
  },
  conditional_gift: { title: "Gifts with a condition", who: NEWER_RULES },
  gift_held_as_agent: {
    title: "Gifts held for someone else",
    who: NEWER_RULES,
  },
  agent_choice_not_decided: {
    title: "Gifts held for someone else, with a rule still to decide",
    who: "Your team decides this under “How your books record gifts”.",
  },
  preference_choice_not_decided: {
    title: "Gifts toward a missionary, with a rule still to decide",
    who: "Your team decides this under “How your books record gifts”.",
  },
  gift_dated_before_the_books: {
    title: "Dated before your books opened",
    who: NEVER,
  },
  gift_dated_in_a_closed_period: {
    title: "In a hard-closed month",
    who: "Your team can reopen the month under “Periods”.",
  },
  books_or_owner_not_recorded: {
    title: "No books on that date",
    who: LATER,
  },
  posted_by_another_owner: {
    title: "Recorded by other accounting software",
    who: NEVER,
  },
  gift_in_another_period: {
    title: "Recorded in another month than their gift date",
    who: LATER,
  },
  fund_not_settled: {
    title: "No open fund chosen for the missionary",
    who: "Your team settles this under “Funds for your missionaries”.",
  },
  booked_by_hand: { title: BOOKED_TITLES.booked_by_hand, who: BOOKED_FIRST },
  booked_by_core: { title: BOOKED_TITLES.booked_by_core, who: LATER },
  more_than_moved: { title: BOOKED_TITLES.more_than_moved, who: LATER },
};

export const HELD: LeftOutWords = {
  title: "Wait for the points above",
  who: "They come in once those are settled.",
};

export interface LeftOutGroup extends LeftOutWords {
  key: string;
  gifts: ReviewedGift[];
}

function whyLeft(
  { reason, inTheWay }: Pick<ReviewedGift, "reason" | "inTheWay">,
  dayName: (day: string) => string,
) {
  if (isBookedAlready(reason)) {
    return bookedAlready(reason, inTheWay, { dayName, takeBack: BOOKED_FIRST });
  }

  return reason === null ? HELD : LEFT_OUT[reason];
}

export function leftOutGroups(
  gifts: readonly ReviewedGift[],
  dayName: (day: string) => string,
) {
  const groups = new Map<string, LeftOutGroup>();

  for (const gift of gifts) {
    if (gift.state !== "in" && gift.state !== "released") {
      const words = whyLeft(gift, dayName);
      const key = `${gift.reason ?? gift.state}-${words.title}`;
      const group = groups.get(key) ?? { key, ...words, gifts: [] };
      group.gifts.push(gift);
      groups.set(key, group);
    }
  }

  return [...groups.values()].sort(
    (one, other) => other.gifts.length - one.gifts.length,
  );
}

export function sumsOf(gifts: readonly { amount: number; currency: string }[]) {
  const sums = new Map<string, number>();

  for (const { amount, currency } of gifts) {
    sums.set(currency, (sums.get(currency) ?? 0) + amount);
  }

  return [...sums]
    .map(([currency, amount]) => inMoney(amount, currency))
    .join(" and ");
}

export function returnedInWords(gifts: readonly ReviewedGift[]) {
  const back = gifts.filter(({ returned }) => returned > 0);

  const sums = sumsOf(
    back.map(({ returned: amount, currency }) => ({ amount, currency })),
  );

  return back.length === 0
    ? null
    : `Money went back for ${giftsInWords(back.length)}: ${sums}. This release still records the full amount of every gift. Release each refund and dispute on its own, under “Refunds and disputes”.`;
}

const ROLE_WORDS: Record<ReleaseRole, string> = {
  processor_clearing: "money on its way from the payment processor",
  contribution_income: "contribution income",
  conditional_gift_liability: "gifts with a condition",
  agent_gift_liability: "gifts you hold for someone else",
  refund: "refunds",
  dispute: "lost disputes",
  processor_dispute_receivable:
    "what the payment processor owes you for disputes",
  promise_receivable: "promises donors still owe",
  processor_fee: "fees of the payment processor",
  dispute_fee: "fees for disputes",
  payout_in_transit: "payouts on their way to your bank",
  bank: "your bank account",
  expense: "costs",
  other_asset: "what others owe you",
  other_income: "other income",
  other_liability: "what you owe others",
};

export const heldInWords = (
  { reason, accountRole }: ReleaseHeld,
  blocked: typeof RELEASE_BLOCKED = RELEASE_BLOCKED,
) =>
  accountRole
    ? `For ${ROLE_WORDS[accountRole]}: ${blocked[reason]}`
    : blocked[reason];

const LOWERED: Partial<Record<ReleaseRole, string>> = {
  conditional_gift_liability: "Less owed on gifts with a condition",
  agent_gift_liability: "Less held for someone else",
};

const ROLE_LINES: Partial<Record<ReleaseRole, string>> = {
  conditional_gift_liability: "Gifts with a condition, not income yet",
  agent_gift_liability: "Gifts you hold for someone else, never income",
  refund: "Refunds, shown under contribution income",
  dispute: "Lost disputes, shown under contribution income",
};

const SETTLED_LINES: Partial<
  Record<ReleaseRole, Record<RecordedLine["side"], string>>
> = {
  expense: {
    debit: "A cost of your organization",
    credit: "Less cost of your organization",
  },
  other_asset: {
    debit: "Owed to your organization",
    credit: "No longer owed to your organization",
  },
  other_income: {
    debit: "Less other income",
    credit: "Other income, not a gift",
  },
  other_liability: {
    debit: "No longer owed by your organization",
    credit: "Owed by your organization",
  },
  bank: {
    debit: "More in your bank account",
    credit: "Less in your bank account",
  },
};

function giftsLine({
  side,
  purpose,
  donorRestriction,
}: Pick<RecordedLine, "side" | "purpose" | "donorRestriction">) {
  const less = side === "debit";

  if (purpose === "fee_cover") {
    return less
      ? "Less from fees the donors covered"
      : "Fees the donors covered";
  }

  const restricted =
    donorRestriction === "with_donor_restrictions"
      ? "with donor restrictions"
      : "without donor restrictions";

  return less ? `Less from gifts ${restricted}` : `Gifts ${restricted}`;
}

export function lineInWords(line: RecordedLine) {
  const { side, accountRole } = line;

  if (accountRole === "processor_clearing") {
    return side === "debit"
      ? "Money on its way from the payment processor"
      : "Money going back through the payment processor";
  }

  if (accountRole === "processor_dispute_receivable") {
    return side === "debit"
      ? "Owed by the payment processor for a dispute"
      : "No longer owed by the payment processor for a dispute";
  }

  if (accountRole === "promise_receivable") {
    return side === "debit"
      ? "Promises the donors owe again"
      : "Promises the donors have paid again";
  }

  return (
    SETTLED_LINES[accountRole]?.[side] ??
    (side === "debit" ? LOWERED[accountRole] : undefined) ??
    ROLE_LINES[accountRole] ??
    giftsLine(line)
  );
}

export function fundsOf(lines: readonly RecordedLine[]) {
  const funds = new Map<
    string,
    {
      id: string;
      name: string;
      debits: number;
      credits: number;
      lines: RecordedLine[];
    }
  >();

  for (const line of lines) {
    const fund = funds.get(line.fundId) ?? {
      id: line.fundId,
      name: line.fundName ?? "A missionary’s fund",
      debits: 0,
      credits: 0,
      lines: [],
    };

    fund.lines.push(line);
    fund.debits += line.side === "debit" ? line.amount : 0;
    fund.credits += line.side === "credit" ? line.amount : 0;
    funds.set(line.fundId, fund);
  }

  return [...funds.values()].sort((one, other) =>
    one.name.localeCompare(other.name),
  );
}

export const isBalanced = (lines: readonly RecordedLine[]) =>
  fundsOf(lines).every(({ debits, credits }) => debits === credits);

export const includedIn = ({ gifts }: ReleaseReview) =>
  gifts.filter(({ state }) => state === "in");

export interface Differences {
  dropped: ReviewedGift[];
  added: ReviewedGift[];
}

export function differences(
  seen: ReleaseReview,
  now: ReleaseReview,
): Differences | null {
  const before = includedIn(seen);
  const after = includedIn(now);
  const had = new Set(before.map(({ postedGiftId }) => postedGiftId));
  const has = new Set(after.map(({ postedGiftId }) => postedGiftId));
  const dropped = before.filter(({ postedGiftId }) => !has.has(postedGiftId));
  const added = after.filter(({ postedGiftId }) => !had.has(postedGiftId));

  return dropped.length === 0 &&
    added.length === 0 &&
    seen.periodStart === now.periodStart &&
    seen.reviewSha256 === now.reviewSha256
    ? null
    : { dropped, added };
}

export function partWords({
  stoppedBy,
  limit,
  lineLimit,
}: Pick<ReleaseReview, "stoppedBy" | "limit" | "lineLimit">) {
  if (stoppedBy === null) {
    return "This is the last part of the month.";
  }

  return stoppedBy === "gifts"
    ? `One release takes up to ${limit} gifts, so this part stops there.`
    : `One release takes up to ${lineLimit} lines. The next gift doesn’t fit anymore, so this part stops before it.`;
}

export function statesOf(review: ReleaseReview) {
  const covered =
    review.source.status === "ready" ||
    (review.source.status === "partly_ready" &&
      !review.blocks.some(({ cause }) => cause === "source"));

  const recorded = review.recorded.length > 0;
  const balanced = recorded && isBalanced(review.recorded);
  const unbalanced = recorded ? "No" : "Nothing to record";

  return [
    { name: "Sources covered", met: covered, says: covered ? "Yes" : "No" },
    {
      name: "Balanced",
      met: balanced,
      says: balanced ? "Yes" : unbalanced,
    },
    {
      name: "Ready for accounting",
      met: review.reviewSha256 !== null,
      says: review.reviewSha256 === null ? "Not yet" : "Yes",
    },
    { name: "Released and posted", met: false, says: "Not yet" },
  ];
}
