import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { TransactionClass } from "@asym/api/admin/accounting/payouts-answer";
import type {
  LateMoney,
  MoneyOfFund,
  MoneyRefusal,
  MoneyToDecide,
  MoneyToSettle,
  SettledState,
} from "@asym/api/admin/accounting/settle-money-answer";
import type {
  BookedAlready,
  MoneyEvent,
  MoneyKind,
  MoneyRole,
} from "@asym/api/admin/accounting/settle-money-facts";

import { inDollars } from "./amounts";
import { bookedAlready, isBookedAlready } from "./booked-words";
import { lateMonthWords } from "./evidence-words";
import { NAMELESS_FUND } from "./restrictions-words";

import type { EvidenceNames } from "./evidence-words";
import type { LeftOutWords } from "./release-words";

export const WAITING_TITLE = "Waiting for your decision";

export const DECIDED_TITLE = "Decided so far";

export const OPEN_TITLE = "Open with your payment processor";

interface BothWays {
  out: string;
  back: string;
}

const always = (words: string): BothWays => ({ out: words, back: words });

const wordsFor = ({ out, back }: BothWays, amount: number) =>
  amount < 0 ? out : back;

const BEFORE_THE_BOOKS = "of a payment from before your books opened";

const PASSED_ON = "of a gift that you had already passed on";

const REFUND_BEFORE: BothWays = {
  out: `Refund ${BEFORE_THE_BOOKS}`,
  back: `Failed refund ${BEFORE_THE_BOOKS}`,
};

const DISPUTE_BEFORE: BothWays = {
  out: `Lost dispute ${BEFORE_THE_BOOKS}`,
  back: `Dispute ${BEFORE_THE_BOOKS}, given back`,
};

const NAMES: Record<Exclude<MoneyKind, "movement" | "unposted">, BothWays> = {
  excess: {
    out: "Part of a dispute that was above its gift",
    back: "Part of a dispute that was above its gift, given back",
  },
  refund: { out: `Refund ${PASSED_ON}`, back: `Failed refund ${PASSED_ON}` },
  loss: {
    out: `Lost dispute ${PASSED_ON}`,
    back: `Won-back dispute ${PASSED_ON}`,
  },
};

const OF_A_PAYMENT: Partial<Record<NonNullable<TransactionClass>, string>> = {
  charge: "Payment",
  charge_failure: "Failed payment",
  refund: "Refund of a payment",
  refund_failure: "Failed refund of a payment",
  dispute: "Dispute of a payment",
  dispute_reversal: "Won dispute of a payment",
};

const TOPUP = "Money added to your account at the payment processor";

const TOPUPS: Partial<Record<NonNullable<TransactionClass>, string>> = {
  topup: TOPUP,
  topup_reversal: `${TOPUP}, taken back`,
};

const UNKNOWN: BothWays = {
  out: "Money the payment processor took, of a kind Asym doesn’t know",
  back: "Money the payment processor added, of a kind Asym doesn’t know",
};

type Named = Pick<MoneyToDecide, "kind" | "class" | "amount"> &
  Partial<Pick<MoneyToDecide, "contributionId">> & {
    neverAGift?: boolean;
  };

function ofWhichPayment({
  contributionId,
  neverAGift,
}: Pick<Named, "contributionId" | "neverAGift">) {
  if (contributionId === null) {
    return " taken outside Asym";
  }

  return neverAGift ? " that never became a gift" : "";
}

function movementNames({ class: sort, ...payment }: Named): BothWays {
  if (sort === null) {
    return UNKNOWN;
  }

  const topup = TOPUPS[sort];

  if (topup !== undefined) {
    return always(topup);
  }

  const words = OF_A_PAYMENT[sort];

  return words === undefined
    ? UNKNOWN
    : always(`${words}${ofWhichPayment(payment)}`);
}

function namesOf(money: Named): BothWays {
  const { kind, class: sort } = money;

  if (kind === "unposted") {
    return sort === "refund" ? REFUND_BEFORE : DISPUTE_BEFORE;
  }

  return kind === "movement" ? movementNames(money) : NAMES[kind];
}

export const moneyName = (money: Named) =>
  wordsFor(namesOf(money), money.amount);

const theOtherWay = (money: Named) =>
  moneyName({ ...money, amount: -money.amount });

export function settledName({
  event,
  ...money
}: Named & { event: MoneyEvent }) {
  if (event === "money_taken_back") {
    return `Taken back: ${theOtherWay(money)}`;
  }

  return event === "money_returned" && money.kind === "movement"
    ? `Moved back: ${theOtherWay(money)}`
    : moneyName(money);
}

export const waitingName = ({ confirm, belongsTo, ...money }: MoneyToDecide) =>
  confirm
    ? settledName({ ...money, event: "money_returned" })
    : moneyName({ ...money, neverAGift: belongsTo === null });

export const moneySize = ({ amount }: Pick<MoneyToDecide, "amount">) =>
  inDollars(Math.abs(amount));

export const decisionTotalsInWords = (amount: number) =>
  `Money your team decided about, ${inDollars(amount)}`;

const NO_GIFT = "No gift in Contributions explains this money.";

const PASSED_ON_WHY =
  "You had already passed this gift on, so your books no longer hold enough of it to take this back from there.";

const WHY: Record<Exclude<MoneyKind, "movement">, BothWays> = {
  excess: {
    out: "The payment processor took more than the gift, and Asym can’t tell what the rest was.",
    back: "The payment processor gave back more than the gift, and Asym can’t tell what the rest was.",
  },
  refund: always(PASSED_ON_WHY),
  loss: always(PASSED_ON_WHY),
  unposted: {
    out: "Nobody had posted this payment when your books opened. Your opening balances still have it, but its money has gone back since.",
    back: "Nobody had posted this payment when your books opened. Your opening balances show that the payment processor owed you this money. It has now paid you back.",
  },
};

const MAY_BE_A_GIFT = new Set<TransactionClass>(["charge", null]);

function whyNoGift({
  amount,
  class: sort,
  category,
}: Pick<MoneyToDecide, "amount" | "class" | "category">) {
  const called =
    sort === null && category !== null
      ? ` Your payment processor calls it “${category.replaceAll("_", " ")}”.`
      : "";

  const gift =
    amount > 0 && MAY_BE_A_GIFT.has(sort)
      ? " If this is a gift, it belongs in Contributions, not here."
      : "";

  return `${NO_GIFT}${called}${gift}`;
}

function clearsOpening({
  kind,
  belongsTo,
}: Pick<MoneyToDecide, "kind" | "belongsTo">) {
  return kind === "unposted" && belongsTo === null;
}

export function confirmationWords(money: MoneyToDecide) {
  if (clearsOpening(money)) {
    return "Your opening balances show that the payment processor owed you this money. This entry clears that amount.";
  }

  return money.amount < 0
    ? "Asym reverses the entry that put this money into your books."
    : "Asym reverses the entry that took this money out of your books.";
}

export function whyItWaits(
  {
    kind,
    confirm,
    belongsTo,
    ...money
  }: Pick<
    MoneyToDecide,
    "kind" | "confirm" | "belongsTo" | "amount" | "class" | "category"
  >,
  dayName: (day: string) => string,
) {
  if (confirm) {
    if (clearsOpening({ kind, belongsTo })) {
      return WHY.unposted.back;
    }

    return "The money moved back. Asym knows where it goes, so you only confirm it.";
  }

  if (belongsTo) {
    return `It may belong to the entry of ${dayName(belongsTo.entryDate)} for ${moneySize(belongsTo)} that your team decided about. It isn’t exactly that money, so your team says what it was.`;
  }

  return kind === "movement"
    ? whyNoGift(money)
    : wordsFor(WHY[kind], money.amount);
}

const ANSWERS: Record<MoneyRole, BothWays> = {
  expense: always("A cost of your organization"),
  other_asset: {
    out: "Money that someone owes your organization",
    back: "Money that someone owed your organization",
  },
  other_income: always("Other income, not a gift"),
  other_liability: always("Money that your organization owes someone"),
  bank: {
    out: "Money back to your own bank account",
    back: "Money from your own bank account",
  },
};

export const answersFor = ({
  roles,
  amount,
}: Pick<MoneyToDecide, "roles" | "amount">) =>
  roles.map((role) => ({
    value: role,
    label: wordsFor(ANSWERS[role], amount),
  }));

export const NO_ACCOUNT =
  "Your books have no account for this yet. Add one first, under “Chart of accounts”.";

export const AMOUNTS: EvidenceNames = { one: "amount", many: "amounts" };

export const LATE_MONEY_WORDS: Record<LateMoney, LeftOutWords> = {
  ...lateMonthWords(AMOUNTS),
  money_date_not_usable: {
    title: "The day of this money is still to come",
    who: "It can go into your books once that day is here.",
  },
};

type Reason = MoneyRefusal["reason"];

type Late = Exclude<LateMoney, "restore_check_due" | "restore_check_failed">;

const REFUSED: Record<Exclude<Reason, Late | BookedAlready>, string> = {
  decide_the_other_first:
    "This money went both ways. Decide about the other half first.",
  dispute_still_open: "This dispute is still open. Wait until it ends.",
  core_books_it:
    "Asym can book this by itself now. Release it with the others, under “Refunds and disputes”.",
  release_first:
    "Other steps of this gift aren’t in your books yet. Release them first, under “Refunds and disputes”.",
  opening_restriction_unknown:
    "Donors restricted this gift, and your opening balances don’t say which part of the fund it is. Asym can’t book this yet.",
  money_came_back:
    "This money moved back since, and your books have that too. Take that entry back first.",
  comes_with_the_step:
    "This goes into your books when you release the won dispute, under “Refunds and disputes”.",
  choice_needed: "Say what this money was, and check it again.",
  account_not_allowed:
    "This money can’t be that. Choose another answer to “What was it?”.",
  account_needed: NO_ACCOUNT,
  account_unknown: ENTRY_REFUSED.account_unknown,
  account_retired: "This account is retired. Choose another one.",
  expense_function_needed: ENTRY_REFUSED.expense_function_needed,
  activity_region_needed: ENTRY_REFUSED.activity_region_needed,
  expense_answers_not_taken: ENTRY_REFUSED.expense_answers_not_taken,
  fund_is_fixed:
    "Asym takes this from the fund that has it in your books. Leave the fund out.",
  fund_needed: "Choose the fund of this money.",
  fund_unknown: ENTRY_REFUSED.fund_unknown,
  fund_not_in_the_opening:
    "Your opening balances have none of this money in that fund. Choose another one.",
  bank_balance_reconciled:
    "The bank account is already reconciled for that day. Your team reopens that reconciliation first, under “Bank reconciliation”.",
  second_person_needed: ENTRY_REFUSED.second_person_needed,
  restore_check_due: ENTRY_REFUSED.restore_check_due,
  restore_check_failed: ENTRY_REFUSED.restore_check_failed,
};

const isLate = (reason: Exclude<Reason, BookedAlready>): reason is Late =>
  !Object.hasOwn(REFUSED, reason);

export function moneyRefusalWords(
  { reason, fundId, until, inTheWay }: MoneyRefusal,
  {
    nameOf,
    dayName,
  }: {
    nameOf: (fundId: string) => string | undefined;
    dayName: (day: string) => string;
  },
) {
  if (isBookedAlready(reason)) {
    const { title, who } = bookedAlready(reason, inTheWay, {
      dayName,
      takeBack: `Take that entry back first, under “${DECIDED_TITLE}”.`,
    });

    return `${title}. ${who}`;
  }

  if (isLate(reason)) {
    const { title, who } = LATE_MONEY_WORDS[reason];

    return `${title}. ${who}`;
  }

  if (reason === "bank_balance_reconciled" && until !== null) {
    return `The bank account is already reconciled to ${dayName(until)}. Your team reopens that reconciliation first, under “Bank reconciliation”.`;
  }

  const fund = fundId === null ? undefined : nameOf(fundId);

  return fund === undefined ? REFUSED[reason] : `${fund}: ${REFUSED[reason]}`;
}

export const PAYOUT_COUNTED =
  "A payout already counted this entry and stays as it is: each fund’s own total is right, and only the split by fund of what is left at your payment processor can be uneven.";

const HAS_TO_GO: Partial<Record<SettledState, string>> = {
  gift_found:
    "A gift in Contributions explains this money now, so your books can have it twice. Take this entry back.",
  cost_found:
    "Your payment processor calls this a fee now, and Asym books fees by itself. Take this entry back.",
  changed:
    "Your payment processor changed this since, so this entry isn’t right any more. Take it back, then decide again.",
};

export function afterTakeBack(state: SettledState) {
  switch (state) {
    case "gift_found": {
      return "Asym can then book the gift.";
    }

    case "cost_found": {
      return "Asym can then book the fee.";
    }

    case "changed": {
      return "Check the updated list for any decision still needed.";
    }

    default: {
      return "After that this money waits for a decision again.";
    }
  }
}

export const whyItHasToGo = (state: SettledState) => HAS_TO_GO[state] ?? null;

const STANDING = new Set<SettledState>(["stands", "returned"]);

export const canBeTakenBack = (state: SettledState) =>
  STANDING.has(state) || whyItHasToGo(state) !== null;

export const waitingInWords = ({
  count,
  waiting,
}: Pick<MoneyToSettle["decide"], "count" | "waiting">) =>
  waiting === 0 || waiting === count
    ? null
    : `What your team can decide now comes first. ${waiting.toLocaleString("en-US")} of these ${count.toLocaleString("en-US")} wait for something else.`;

type HeldBack = MoneyToSettle["heldBack"][number];

const HELD_BACK_WORDS: Record<HeldBack["class"], string> = {
  reserve: "a reserve",
  minimum_balance: "a minimum balance",
};

export const heldBackInWords = (held: readonly HeldBack[]) =>
  `Your payment processor holds back ${held
    .map(
      ({ class: sort, amount }) =>
        `${inDollars(amount)} as ${HELD_BACK_WORDS[sort]}`,
    )
    .join(
      " and ",
    )}. That is still your money: it’s no cost, and it gets no entry.`;

export const aboveTheGiftInWords = (amount: number) =>
  `Another ${inDollars(amount)} is above the gift. If you lose the dispute, it comes under “${WAITING_TITLE}”.`;

export const fundsInWords = (
  funds: readonly Pick<MoneyOfFund, "fundName" | "amount">[],
) =>
  funds
    .map(
      ({ fundName, amount }) =>
        `${fundName ?? NAMELESS_FUND}: ${inDollars(amount)}`,
    )
    .join(" · ");
