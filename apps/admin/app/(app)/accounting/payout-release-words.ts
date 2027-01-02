import type {
  BalanceRule,
  LatePayout,
  MovementWait,
  PayoutReview,
  PayoutWait,
  ReviewedPayout,
} from "@asym/api/admin/accounting/payout-releases-answer";
import type {
  BookedPayoutEvent,
  PayoutEvent,
  PayoutTotals,
} from "@asym/api/admin/accounting/processor-payouts";
import type { RecordedLine } from "@asym/api/admin/accounting/releases-answer";

import { inDollars } from "./amounts";
import { counted } from "./bank-words";
import {
  DATE_TO_COME,
  NEEDS_SUPPORT,
  NOT_RECORDED_YET,
  READS_AGAIN,
  lateMonthWords,
} from "./evidence-words";
import { REASONS } from "./settlements/payout-words";

import type { EvidenceNames } from "./evidence-words";
import type { ListedGift } from "./release-lines";
import type { LeftOutWords } from "./release-words";

export const PAYOUTS: EvidenceNames = { one: "payout", many: "payouts" };

export const DESTINATIONS_TITLE = "Where your payouts go";

export const bankName = ({
  label,
  last4,
}: {
  label: string;
  last4: string | null;
}) => (last4 === null ? label : `${label} (ends in ${last4})`);

const TAKEN_BACK = "Payout step, taken back";

const SENT: Record<BookedPayoutEvent, string> = {
  payout_left: "Payout left your payment processor",
  payout_arrived: "Payout arrived at your bank",
  payout_returned: "Payout came back to your payment processor",
  payout_taken_back: TAKEN_BACK,
};

const TAKEN: Record<BookedPayoutEvent, string> = {
  payout_left: "Your payment processor started to take money from your bank",
  payout_arrived: "Your bank paid your payment processor",
  payout_returned: "Your bank didn’t pay your payment processor",
  payout_taken_back: TAKEN_BACK,
};

export const payoutName = ({
  event,
  amount,
}: {
  event: BookedPayoutEvent;
  amount: number;
}) => (amount < 0 ? TAKEN : SENT)[event];

export const payoutsCounted = (count: number) =>
  count === 1 ? "1 payout" : `${count.toLocaleString("en-US")} payouts`;

export const stepsCounted = (count: number) =>
  count === 1
    ? "1 payout step"
    : `${count.toLocaleString("en-US")} payout steps`;

export const payoutTotalsInWords = ({
  left,
  arrived,
  returned,
  takenBack,
}: PayoutTotals) =>
  [
    {
      tally: left,
      counted: payoutsCounted,
      does: "left your payment processor",
    },
    { tally: arrived, counted: payoutsCounted, does: "arrived at your bank" },
    { tally: returned, counted: payoutsCounted, does: "came back" },
    { tally: takenBack, counted: stepsCounted, does: "taken back" },
  ]
    .flatMap(({ tally: { payouts, amount }, counted: countOf, does }) =>
      payouts === 0
        ? []
        : [`${countOf(payouts)} ${does}, ${inDollars(amount)}`],
    )
    .join("; ");

type Moved = Pick<ReviewedPayout, "event" | "amount">;

export function payoutsInWords(steps: readonly Moved[]) {
  const tallyOf = (asked: PayoutEvent) => {
    const some = steps.filter(({ event }) => event === asked);

    return {
      payouts: some.length,
      amount: some.reduce((sum, { amount }) => sum + amount, 0),
    };
  };

  return payoutTotalsInWords({
    left: tallyOf("payout_left"),
    arrived: tallyOf("payout_arrived"),
    returned: tallyOf("payout_returned"),
    takenBack: { payouts: 0, amount: 0 },
  });
}

const CHECK_DEPOSIT =
  "Check the deposit date on your bank statement against your opening balances. Contact support to reconcile the payout.";

export function unclearArrival(count: number) {
  const advice =
    count === 1
      ? CHECK_DEPOSIT
      : "Check the deposit dates on your bank statement against your opening balances. Contact support to reconcile the payouts.";

  return `Asym can’t tell whether ${counted(count, "payout")} reached your bank before your books opened. ${advice}`;
}

export const PAYOUT_WAITS: Record<
  Exclude<PayoutWait, "bank_balance_reconciled">,
  LeftOutWords
> = {
  original_not_released: {
    title: "The payout it takes back isn’t released yet",
    who: "Release that payout first.",
  },
  payout_gone: {
    title: "The payment processor no longer knows this payout",
    who: "Contact support if your bank received it.",
  },
  payout_not_read: {
    title: "Asym hasn’t read what is in this payout yet",
    who: READS_AGAIN,
  },
  payout_waiting: {
    title: "The payment processor hasn’t finished its list for this payout",
    who: "Asym reads it when it’s ready.",
  },
  payout_differs: {
    title: "Its transactions don’t add up to the payout",
    who: READS_AGAIN,
  },
  payout_unknown_kind: {
    title: "It holds a kind of transaction Asym doesn’t know yet",
    who: NEEDS_SUPPORT,
  },
  movements_waiting: {
    title: "Not everything in this payout is in your books yet",
    who: "It comes in once all of these are settled.",
  },
  balance_not_read: {
    title:
      "Asym hasn’t read your payment processor’s transactions up to this payout yet",
    who: READS_AGAIN,
  },
  balance_differs: {
    title: "This payout doesn’t match the amount available",
    who: "Check the payout amount against the processor’s records. Asym can’t release it while the amounts differ. Contact support if the difference remains.",
  },
  later_payout_booked: {
    title: "A payout that left later is already in your books",
    who: "Asym worked out that one without this one, so it can’t tell any more which funds this money came from.",
  },
  opening_holds_less: {
    title:
      "It holds money from before your books opened, and your opening balances hold less than that",
    who: "Asym never fills in a difference. Contact support.",
  },
  payout_arrival_unclear: {
    title:
      "Asym can’t tell whether this payout reached your bank before your books opened",
    who: CHECK_DEPOSIT,
  },
  payout_crosses_the_opening: {
    title:
      "Asym counts this payout as in your bank before your books opened, but it came back after that",
    who: NOT_RECORDED_YET,
  },
  payout_not_left: {
    title: "The step before it isn’t released yet",
    who: "First release that this payout left your payment processor.",
  },
  destination_missing: {
    title: "The payment processor doesn’t say which bank account it went to",
    who: READS_AGAIN,
  },
  destination_not_linked: {
    title: "Nobody has said which bank account it went to",
    who: `Your team chooses it under “${DESTINATIONS_TITLE}”.`,
  },
  bank_not_in_books: {
    title: "Its bank account has no account in your books",
    who: "Your team chooses one under “Bank reconciliation”.",
  },
  bank_account_retired: {
    title: "The account of its bank account is retired",
    who: "Your team chooses another one under “Bank reconciliation”.",
  },
  bank_money_moved: {
    title:
      "The account it had arrived in is retired and no longer holds this money",
    who: "Your team reverses the entry that moved the money out of it, under “Entries”.",
  },
  return_not_read: {
    title: "Asym hasn’t read yet how the money came back",
    who: READS_AGAIN,
  },
  amount_differs: {
    title: "What your books hold for it isn’t the payout’s amount",
    who: "Asym never fills in a difference. Contact support.",
  },
  too_many_funds: {
    title: "It holds money of more than 500 funds",
    who: "Asym can’t record it yet. Contact support.",
  },
};

export const LATE_PAYOUT_WORDS: Record<LatePayout, LeftOutWords> = {
  ...lateMonthWords(PAYOUTS),
  payout_date_not_usable: DATE_TO_COME,
};

const isWait = (reason: string | null): reason is keyof typeof PAYOUT_WAITS =>
  reason !== null && Object.hasOwn(PAYOUT_WAITS, reason);

const SHARED: Record<BalanceRule, (held: string) => string> = {
  shared: (held) =>
    `Your books show ${held} at the payment processor. This payout takes part of that balance. Each fund with a positive balance contributes in proportion to its share.`,
  swept: () =>
    "This payout takes everything your payment processor held for you in your books then, so each fund gives exactly what it had there.",
};

export const sharedInWords = ({
  byBalance,
}: Pick<ReviewedPayout, "byBalance">) =>
  byBalance?.rule
    ? SHARED[byBalance.rule](inDollars(byBalance.held ?? 0))
    : null;

const ofABalance = (reason: PayoutWait, held: number | null) => {
  if (reason === "movements_waiting") {
    return {
      title:
        "Not everything your payment processor held for you when this payout left is in your books yet",
      who: PAYOUT_WAITS.movements_waiting.who,
    };
  }

  return reason === "balance_differs" && held !== null
    ? {
        title: `${PAYOUT_WAITS.balance_differs.title}. Your books show a total of ${inDollars(held)} at the payment processor.`,
        who: PAYOUT_WAITS.balance_differs.who,
      }
    : null;
};

const BY_HAND_WHO: Partial<Record<PayoutWait, string>> = {
  opening_holds_less:
    "Check which Funds held this money when your books opened.",
  amount_differs:
    "Check how much belongs to each Fund against the payout record.",
  balance_differs: "Check each Fund’s share against the processor’s records.",
  payout_differs: "Check each Fund’s share against the payout record.",
  payout_crosses_the_opening:
    "Asym can’t tell which funds its money came from.",
  payout_unknown_kind:
    "Asym can’t work out which funds its money belongs to by itself.",
  movements_waiting:
    "Asym can’t work out which funds every part belongs to by itself.",
};

export function waitInWords(
  {
    reason,
    byBalance,
    byHand = null,
    reversesPayoutId = null,
    reconciledUntil,
  }: Pick<ReviewedPayout, "byBalance" | "reconciledUntil"> & {
    reason: string | null;
    byHand?: ReviewedPayout["byHand"];
    reversesPayoutId?: ReviewedPayout["reversesPayoutId"];
  },
  dayName: (day: string) => string,
): LeftOutWords | null {
  if (reason === "bank_balance_reconciled") {
    return {
      title: reconciledUntil
        ? `Its bank account is already reconciled to ${dayName(reconciledUntil)}`
        : "Its bank account is already reconciled for that day",
      who: "Your team reopens that reconciliation first, under “Bank reconciliation”.",
    };
  }

  if (!isWait(reason)) {
    return null;
  }

  const base =
    (byBalance ? ofABalance(reason, byBalance.held) : null) ??
    PAYOUT_WAITS[reason];

  const title =
    reason === "payout_crosses_the_opening" && reversesPayoutId !== null
      ? "Asym counts the payout it takes back as in your bank before your books opened"
      : base.title;

  const who = (byHand === null ? undefined : BY_HAND_WHO[reason]) ?? base.who;

  return { title, who };
}

export const waitsByItself = ({ reason }: Pick<ReviewedPayout, "reason">) =>
  reason === "bank_balance_reconciled" || isWait(reason);

const NOT_IN_YET = (one: string, many: string, under: string) => ({
  title: (count: number) =>
    `${count === 1 ? `1 ${one} isn’t` : `${count.toLocaleString("en-US")} ${many} aren’t`} released yet`,
  who: `Your team releases ${under}.`,
});

const asOnThePayout = (reason: keyof typeof REASONS) => ({
  title: (count: number) =>
    `${count === 1 ? "1 transaction" : `${count.toLocaleString("en-US")} transactions`}: ${REASONS[reason].title.toLowerCase()}`,
  who: REASONS[reason].says,
});

const some = (says: (what: string) => string) => (count: number) =>
  says(
    count === 1
      ? "1 transaction is"
      : `${count.toLocaleString("en-US")} transactions are`,
  );

const MOVEMENTS: Record<
  MovementWait,
  { title: (count: number) => string; who: string }
> = {
  gift_not_released: NOT_IN_YET("gift", "gifts", "gifts under “Releases”"),
  refund_not_released: NOT_IN_YET(
    "refund",
    "refunds",
    "refunds under “Refunds and disputes”",
  ),
  dispute_not_released: NOT_IN_YET(
    "step of a dispute",
    "steps of disputes",
    "disputes under “Refunds and disputes”",
  ),
  cost_not_ready: {
    title: (count) =>
      count === 1
        ? "1 transaction has a fee Asym can’t work out"
        : `${count.toLocaleString("en-US")} transactions have fees Asym can’t work out`,
    who: "“Processing fees” says what Asym is waiting for.",
  },
  cost_not_released: NOT_IN_YET("fee", "fees", "fees under “Processing fees”"),
  payout_not_released: NOT_IN_YET(
    "earlier payout step",
    "earlier payout steps",
    "payouts here",
  ),
  dispute_above_gift: {
    title: some(
      (what) => `${what} part of a dispute above what its gift had left`,
    ),
    who: "Asym can’t record this transaction yet.",
  },
  before_the_opening: {
    title: some((what) => `${what} only partly in your opening balances`),
    who: "Asym can’t record this transaction yet.",
  },
  opening_gift_unknown: {
    title: (count) =>
      count === 1
        ? "1 gift has no matching fund at the opening"
        : `${count.toLocaleString("en-US")} gifts have no matching fund at the opening`,
    who: "Check the gift in Giving against your opening balances.",
  },
  movement_not_ready: {
    title: some((what) => `${what} of a kind Asym can’t record yet`),
    who: "Asym can’t record this transaction yet.",
  },
  already_taken: {
    title: some((what) => `${what} already in another payout in your books`),
    who: "Asym can’t tell which payout holds it. Contact support.",
  },
  other_currency: {
    title: some((what) => `${what} in another currency`),
    who: "Asym can’t record this transaction yet.",
  },
  gift_given_back: {
    title: some(
      (what) =>
        `${what} of a gift that was refunded, failed or was disputed before your team posted it`,
    ),
    who: "Your books have no entry of its own for this transaction, so Asym can’t tell by itself whose money it is.",
  },
  payment_failed: asOnThePayout("payment_failed"),
  identity_differs: asOnThePayout("identity_differs"),
  repeated: asOnThePayout("repeated"),
  not_in_giving: asOnThePayout("not_in_giving"),
  gift_not_posted: asOnThePayout("gift_not_posted"),
  amount_differs: {
    title: some(
      (what) => `${what} recorded with another amount or fee in your books`,
    ),
    who: "Compare the gift in Contributions and its fee under “Processing fees” with the payout. Asym never fills in a difference.",
  },
};

const NOT_PLACED_BY_ASYM: ReadonlySet<MovementWait> = new Set([
  "dispute_above_gift",
  "before_the_opening",
  "movement_not_ready",
  "other_currency",
  "cost_not_ready",
]);

export function movementInWords(
  { reason, count, amount, gift }: ReviewedPayout["waits"][number],
  byHand = false,
): LeftOutWords {
  const { title, who } = MOVEMENTS[reason];

  const reference = gift ? ` (${gift})` : "";

  return {
    title: `${title(count)}${reference}, ${inDollars(amount)}`,
    who:
      byHand && NOT_PLACED_BY_ASYM.has(reason)
        ? "Asym can’t place it in a fund by itself."
        : who,
  };
}

export const payoutsIn = ({ payouts }: Pick<PayoutReview, "payouts">) =>
  payouts.filter(({ state }) => state === "in");

export const listedPayout = ({
  factId,
  happenedOn,
  amount,
}: Pick<ReviewedPayout, "factId" | "happenedOn" | "amount">): ListedGift => ({
  postedGiftId: factId,
  contributionId: null,
  date: happenedOn,
  amount,
  currency: "usd",
  returned: 0,
});

const recordedAs = ({ amount, accountingDate, bank, shares }: ReviewedPayout) =>
  JSON.stringify([amount, accountingDate, bank, shares]);

export function payoutChanges(seen: PayoutReview, now: PayoutReview) {
  const before = new Map(payoutsIn(seen).map((one) => [one.factId, one]));
  const after = new Map(payoutsIn(now).map((one) => [one.factId, one]));
  const had = [...before.values()];
  const has = [...after.values()];

  return [
    {
      label: "No longer in this release",
      steps: had.filter(({ factId }) => !after.has(factId)),
    },
    {
      label: "New in this release",
      steps: has.filter(({ factId }) => !before.has(factId)),
    },
    {
      label: "Now with other funds, another bank account or another date",
      steps: has.filter((one) => {
        const was = before.get(one.factId);

        return was !== undefined && recordedAs(was) !== recordedAs(one);
      }),
    },
  ].map(({ label, steps }) => ({
    label,
    sums: payoutsInWords(steps),
    gifts: steps.map(listedPayout),
  }));
}

export function payoutLineInWords({
  side,
  accountRole,
}: Pick<RecordedLine, "side" | "accountRole">) {
  const change = side === "debit" ? "More" : "Less";

  if (accountRole === "bank") {
    return `${change} in your bank account`;
  }

  return accountRole === "payout_in_transit"
    ? `${change} on its way to your bank`
    : `${change} held by your payment processor`;
}

export const payoutPartWords = ({
  stoppedBy,
  limit,
}: {
  stoppedBy: string | null;
  limit: number;
}) => {
  if (stoppedBy === null) {
    return "These are the last payouts of this month.";
  }

  return stoppedBy === "payouts"
    ? `One release takes up to ${limit} payout steps, so this part stops there.`
    : "The next payout doesn’t fit in one release anymore, so this part stops before it.";
};

export const payoutsBeforeTheBooks = (count: number) =>
  count === 1
    ? "1 payout from before your books opened is already in your opening balances, so it isn’t released here."
    : `${payoutsCounted(count)} from before your books opened are already in your opening balances, so they aren’t released here.`;

export const payoutsInOtherCurrency = (count: number) =>
  count === 1
    ? "1 payout in another currency isn’t released here. Asym can’t record it yet."
    : `${payoutsCounted(count)} in another currency aren’t released here. Asym can’t record these yet.`;
