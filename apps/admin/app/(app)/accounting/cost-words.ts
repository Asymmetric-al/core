import type {
  CostDecision,
  CostReview,
  CostTreatment,
  LateCost,
  ReviewedCost,
  UnreadCost,
} from "@asym/api/admin/accounting/cost-releases-answer";
import type { ListedEntry } from "@asym/api/admin/accounting/entries-answer";
import type { TransactionClass } from "@asym/api/admin/accounting/payouts-answer";
import type {
  CostEvent,
  CostOfEntry,
  CostTotals,
} from "@asym/api/admin/accounting/processor-costs";
import type { RecordedLine } from "@asym/api/admin/accounting/releases-answer";

import { inDollars } from "./amounts";
import { HELD } from "./release-words";

import type { ListedGift } from "./release-lines";
import type { LeftOutWords } from "./release-words";

const COST_NAMES: Partial<
  Record<NonNullable<TransactionClass>, { one: string; many: string }>
> = {
  charge: { one: "Fee for a payment", many: "Fees for payments" },
  charge_failure: {
    one: "Fee for a failed payment",
    many: "Fees for failed payments",
  },
  refund: { one: "Fee for a refund", many: "Fees for refunds" },
  refund_failure: {
    one: "Fee for a refund that failed",
    many: "Fees for refunds that failed",
  },
  dispute: { one: "Fee for a dispute", many: "Fees for disputes" },
  dispute_reversal: {
    one: "Fee for a dispute won back",
    many: "Fees for disputes won back",
  },
  provider_fee: {
    one: "Other fee of the payment processor",
    many: "Other fees of the payment processor",
  },
  tax: { one: "Tax on fees", many: "Taxes on fees" },
};

const OTHER = {
  one: "Fee for another transaction",
  many: "Fees for other transactions",
};

const UNKNOWN = {
  one: "A kind of transaction Asym doesn’t know",
  many: "Kinds of transactions Asym doesn’t know",
};

interface Named {
  class: TransactionClass;
  event: NonNullable<ListedEntry["source"]>["event"] | null;
}

const wordsOf = (name: TransactionClass) =>
  name === null ? UNKNOWN : (COST_NAMES[name] ?? OTHER);

const givenBack = ({ event }: Named) =>
  event === "processor_cost_returned" ? ", given back" : "";

export const costName = (cost: Named) =>
  `${wordsOf(cost.class).one}${givenBack(cost)}`;

const costNames = (cost: Named) =>
  `${wordsOf(cost.class).many}${givenBack(cost)}`;

export const costsCounted = (count: number) =>
  count === 1 ? "1 fee" : `${count.toLocaleString("en-US")} fees`;

export function costTotalsInWords({ charged, returned }: CostTotals) {
  const out = `${costsCounted(charged.costs)}, ${inDollars(charged.amount)}`;
  const back = `${costsCounted(returned.costs)} given back, ${inDollars(returned.amount)}`;

  if (returned.costs === 0) {
    return out;
  }

  return charged.costs === 0 ? back : `${out}; ${back}`;
}

type Moved = Pick<ReviewedCost, "event" | "amount">;

const sumOf = (costs: readonly Moved[]) =>
  costs.reduce((sum, { amount }) => sum + (amount ?? 0), 0);

export function costsInWords(costs: readonly Moved[]) {
  const tallyOf = (asked: CostEvent) => {
    const some = costs.filter(({ event }) => event === asked);

    return { costs: some.length, amount: sumOf(some) };
  };

  return costTotalsInWords({
    charged: tallyOf("processor_cost"),
    returned: tallyOf("processor_cost_returned"),
  });
}

export const revisedInWords = ({
  bookedBefore,
  whole,
}: Omit<CostOfEntry, "class" | "componentId">) =>
  bookedBefore === 0
    ? null
    : `The payment processor changed this fee: from ${inDollars(bookedBefore)}, already in your books, to ${inDollars(whole)}.`;

const READS_AGAIN =
  "Asym reads it again by itself. Contact support if this doesn’t change.";

const NEEDS_SUPPORT =
  "Your team can’t settle this. Contact support so Asym can add it.";

const UNCLEAR: LeftOutWords = {
  title: "Its details don’t add up",
  who: `Asym never guesses a fee. ${READS_AGAIN}`,
};

const UNREAD: Record<UnreadCost, LeftOutWords> = {
  cost_not_read: {
    title: "Not confirmed by the payment processor yet",
    who: READS_AGAIN,
  },
  cost_unknown_kind: {
    title: "A kind of transaction Asym doesn’t know yet",
    who: NEEDS_SUPPORT,
  },
  cost_unknown_part: {
    title: "It holds a kind of fee Asym doesn’t know yet",
    who: NEEDS_SUPPORT,
  },
  cost_other_currency: {
    title: "Part of it is in another currency",
    who: "Asym can’t record these yet. Nothing for your team to do.",
  },
  cost_transfer_conflict: UNCLEAR,
  cost_two_costs: UNCLEAR,
  cost_repeated_part: UNCLEAR,
  cost_mixed_signs: UNCLEAR,
  cost_fee_differs: UNCLEAR,
};

const LATE: Record<LateCost, LeftOutWords> = {
  restore_check_due: HELD,
  restore_check_failed: HELD,
  cost_date_not_usable: {
    title: "One of their dates is still to come",
    who: "They come in once that day is here.",
  },
  choice_needs_permission: {
    title: "You can’t choose where these fees go",
    who: "Someone who may post to closed months can.",
  },
  correction_rules_not_confirmed: {
    title: "This month is closed, and you have no rules for later changes yet",
    who: "Your team confirms them under “When something changes later”.",
  },
  month_soft_closed: {
    title: "This month is soft closed",
    who: "Someone who may post to closed months can release its fees, or reopen the month under “Periods”.",
  },
  month_must_be_reopened: {
    title: "This month is hard closed",
    who: "Reopen the month under “Periods”. Then each fee goes in on its own day.",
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
    who: "Choose where its fees go.",
  },
  several_ways: {
    title: "This month is hard closed",
    who: "Choose where its fees go.",
  },
};

const isUnread = (reason: ReviewedCost["reason"]): reason is UnreadCost =>
  reason !== null && Object.hasOwn(UNREAD, reason);

export function decisionInWords(
  { state, reason }: CostDecision,
  mayChoose: boolean,
): LeftOutWords | null {
  if (reason === null) {
    return null;
  }

  return state === "choose" && !mayChoose
    ? {
        ...LATE[reason],
        who: "Someone who may post to closed months chooses where its fees go.",
      }
    : LATE[reason];
}

export const COST_TREATMENT_WORDS = {
  first_open_month: (month: string | null) =>
    month === null
      ? "The first open month"
      : `The first day of the first open month, ${month}`,
  reopen_own_month: () => "Their own month, once a person reopens it",
  own_date: () => "Their own days",
} satisfies Record<CostTreatment, (month: string | null) => string>;

export interface CostGroup {
  key: string;
  title: string;
  who: string | null;
  sum: string | null;
  costs: ReviewedCost[];
}

function grouped(
  costs: readonly ReviewedCost[],
  wordsFor: (cost: ReviewedCost) => { title: string; who: string | null },
) {
  const groups = new Map<string, CostGroup>();

  for (const cost of costs) {
    const words = wordsFor(cost);

    const group = groups.get(words.title) ?? {
      ...words,
      key: words.title,
      sum: null,
      costs: [],
    };

    group.costs.push(cost);
    groups.set(words.title, group);
  }

  return [...groups.values()]
    .map((group) => ({
      ...group,
      sum: group.costs.some(({ amount }) => amount === null)
        ? null
        : inDollars(sumOf(group.costs)),
    }))
    .sort((one, other) => other.costs.length - one.costs.length);
}

export const costsIn = ({ costs }: Pick<CostReview, "costs">) =>
  costs.filter(({ state }) => state === "in");

export const costGroups = (costs: readonly ReviewedCost[]) =>
  grouped(
    costs.filter(({ reason }) => !isUnread(reason)),
    (cost) => ({ title: costNames(cost), who: null }),
  );

export const unreadGroups = (costs: readonly ReviewedCost[]) =>
  grouped(
    costs.filter(({ reason }) => isUnread(reason)),
    ({ reason }) => (isUnread(reason) ? UNREAD[reason] : UNCLEAR),
  );

export const listedCost = ({
  costId,
  happenedOn,
  amount,
}: Pick<ReviewedCost, "costId" | "happenedOn" | "amount">): ListedGift => ({
  postedGiftId: costId,
  contributionId: null,
  date: happenedOn,
  amount: amount ?? 0,
  currency: "usd",
  returned: 0,
});

export function costChanges(seen: CostReview, now: CostReview) {
  const before = new Map(costsIn(seen).map((one) => [one.componentId, one]));
  const after = new Map(costsIn(now).map((one) => [one.componentId, one]));
  const had = [...before.values()];
  const has = [...after.values()];

  return [
    {
      label: "No longer in this release",
      costs: had.filter(({ componentId }) => !after.has(componentId)),
    },
    {
      label: "New in this release",
      costs: has.filter(({ componentId }) => !before.has(componentId)),
    },
    {
      label: "Now with another amount or another date",
      costs: has.filter((one) => {
        const was = before.get(one.componentId);

        return (
          was !== undefined &&
          (was.amount !== one.amount ||
            was.event !== one.event ||
            was.accountingDate !== one.accountingDate)
        );
      }),
    },
  ].map(({ label, costs }) => ({
    label,
    sums: costsInWords(costs),
    gifts: costs.map(listedCost),
  }));
}

export function costLineInWords({
  side,
  accountRole,
}: Pick<RecordedLine, "side" | "accountRole">) {
  if (accountRole === "processor_clearing") {
    return side === "credit"
      ? "Kept by the payment processor"
      : "Given back by the payment processor";
  }

  const fees =
    accountRole === "dispute_fee" ? "fees for disputes" : "processing fees";

  return side === "debit"
    ? `Cost of your organization: ${fees}`
    : `Less in ${fees}`;
}

export const costPartWords = ({
  stoppedBy,
  limit,
}: Pick<CostReview, "stoppedBy" | "limit">) =>
  stoppedBy === null
    ? "These are the last fees of this month."
    : `One release takes up to ${limit} fees, so this part stops there.`;

export const costsBeforeTheBooks = (count: number) =>
  count === 1
    ? "1 fee from before your books opened is already in your opening balances, so it isn’t released here."
    : `${costsCounted(count)} from before your books opened are already in your opening balances, so they aren’t released here.`;

export const costsInOtherCurrency = (count: number) =>
  count === 1
    ? "1 fee in another currency isn’t released here. Asym can’t record it yet."
    : `${costsCounted(count)} in another currency aren’t released here. Asym can’t record these yet.`;
