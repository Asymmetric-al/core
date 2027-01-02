import { LEFT_OUT_REASONS } from "@asym/api/admin/accounting/releases-answer";
import type {
  AccountingClose,
  CloseBankAccount,
  CloseUnexplained,
  CloseCode,
  CloseFinding,
  CloseItem,
  CloseLiability,
} from "@asym/api/admin/accounting/close-answer";
import { NO_CARDS } from "@asym/api/admin/accounting/close-answer";
import { z } from "zod";

import { inDollars } from "./amounts";
import { reasonProblem } from "./books-words";
import { needsMoneyTakeBack, providerWords } from "./close-payout-words";
import { LEFT_OUT, giftsInWords, inMoney } from "./release-words";
import type { Section } from "./section-ids";

interface Place {
  label: string;
  section?: Section;
  href?: string;
}

interface CloseWords {
  open: (found: number, items: readonly CloseItem[]) => string;
  waits: string;
  done: string;
  place?: Place;
}

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

const ENTRIES: Place = { label: "Go to Entries", section: "entries" };

const RESTRICTIONS: Place = {
  label: "Go to Donor restrictions",
  section: "restrictions",
};

const REFUNDS: Place = { label: "Go to Refunds", section: "refunds" };

const RECONCILIATION: Place = {
  label: "Go to Reconciliation",
  href: "/accounting/reconciliation",
};

const HISTORY: Place = {
  label: "Record gifts from another system",
  section: "entries",
};

const PERIOD_WORDS = new Map([
  ["period_not_over", "This month isn’t over yet."],
  ["period_is_open", "Soft close this month first."],
  [
    "period_is_hard_closed",
    "This month is already closed for good, and nothing in it is out of date.",
  ],
]);

const isCorrection = ({ what }: CloseItem) =>
  what === "void" || what === "correction";

export const CLOSE_WORDS: Record<CloseCode, CloseWords> = {
  period: {
    open: (_, [first]) =>
      PERIOD_WORDS.get(first?.why ?? "") ?? "This month can’t close yet.",
    waits: "The state of this month",
    done: "This month is over and soft closed.",
  },
  earlier_periods: {
    open: (found) =>
      `Close ${counted(found, "earlier month", "earlier months")} for good first.`,
    waits: "The months before this one",
    done: "Every earlier month is closed for good.",
    place: { label: "Go to Periods", section: "periods" },
  },
  books_check: {
    open: () => "These books wait for a check, because they were restored.",
    waits: "The check after a restore",
    done: "These books don’t wait for a check.",
    place: { label: "Go to the check", section: "bookCheck" },
  },
  gifts: {
    open: (found) =>
      `${giftsInWords(found)} from this month or earlier ${found === 1 ? "isn’t" : "aren’t"} in these books.`,
    waits: "Gifts",
    done: "Every gift up to the end of this month is in these books.",
    place: { label: "Go to Releases", section: "releases" },
  },
  gift_changes: {
    open: (found, items) =>
      `${giftsInWords(found)} changed later, and these books don’t show it yet.${items.some(isCorrection) ? " Asym can’t record corrections yet." : ""}`,
    waits: "Refunds and other changes to gifts",
    done: "Every refund and other change to a gift is in these books.",
    place: REFUNDS,
  },
  provider_messages: {
    open: (found) =>
      `Your payment processor reported ${counted(found, "refund or dispute", "refunds or disputes")} that Asym couldn’t record.`,
    waits: "Messages from your payment processor",
    done: "Asym recorded every refund and dispute your payment processor reported.",
    place: { label: "Go to Contributions", href: "/contributions" },
  },
  payouts: {
    open: (found) =>
      `${counted(found, "thing", "things")} about your payouts and processor fees ${found === 1 ? "doesn’t" : "don’t"} agree with these books yet.`,
    waits: "Payouts and processor fees",
    done: "Every payout and processor fee is in these books.",
    place: { label: "Go to Payouts to your bank", section: "payouts" },
  },
  due_releases: {
    open: (found) =>
      `${counted(found, "amount is", "amounts are")} due to be released from a donor restriction. Release ${found === 1 ? "it" : "them"}, or say why not.`,
    waits: "Releases from donor restrictions",
    done: "Every release from a donor restriction that was due is made or explained.",
    place: RESTRICTIONS,
  },
  restrictions_short: {
    open: (found) =>
      `${counted(found, "donor restriction holds", "donor restrictions hold")} less than nothing. Correct the entries behind ${found === 1 ? "it" : "them"}.`,
    waits: "What donor restrictions hold",
    done: "No donor restriction holds less than nothing.",
    place: RESTRICTIONS,
  },
  released_too_much: {
    open: (found) =>
      `More was released for ${counted(found, "expense or purchase than it", "expenses or purchases than they")} cost. Reverse the part above the cost.`,
    waits: "Releases above what something cost",
    done: "No release is above what something cost.",
    place: ENTRIES,
  },
  expenses: {
    open: (found) =>
      `${counted(found, "expense doesn’t", "expenses don’t")} say what the money was spent on: program, management or fundraising.`,
    waits: "What expenses were for",
    done: "Every expense says what it was for.",
    place: ENTRIES,
  },
  shared_costs: {
    open: (found) =>
      `${counted(found, "shared cost isn’t", "shared costs aren’t")} divided yet. Post an entry that divides ${found === 1 ? "it" : "them"}.`,
    waits: "Shared costs",
    done: "Every shared cost is divided.",
    place: ENTRIES,
  },
  subledgers: {
    open: (found) =>
      `${counted(found, "account", "accounts")} for bills or organization cards ${found === 1 ? "has" : "have"} entries. Asym can’t check them against the bills and cards yet, so the month has to wait.`,
    waits: "Accounts for bills and cards",
    done: "No account for bills or organization cards has entries that Asym can’t check.",
  },
  ended_disputes: {
    open: (found) =>
      `${counted(found, "dispute isn’t", "disputes aren’t")} finished in these books yet.`,
    waits: "Disputes",
    done: "Everything that happened in a dispute up to the end of this month is in these books, and no dispute that ended still has an amount in them.",
    place: REFUNDS,
  },
  bank_accounts: {
    open: (found) =>
      `${counted(found, "bank account isn’t", "bank accounts aren’t")} reconciled to the last day of this month.`,
    waits: "Bank accounts",
    done: "Every bank account is reconciled to the last day of this month.",
    place: RECONCILIATION,
  },
  bank_accounts_at_year_end: {
    open: (found) =>
      `${counted(found, "bank account isn’t", "bank accounts aren’t")} explained to the cent at the end of the fiscal year.`,
    waits: "Bank accounts at the end of the fiscal year",
    done: "Every bank account is explained to the cent at the end of the fiscal year.",
    place: RECONCILIATION,
  },
  card_debt: {
    open: () => "What you owe on organization cards isn’t confirmed.",
    waits: "Organization cards",
    done: "What you owe on organization cards is confirmed.",
  },
  designations: {
    open: () => "What the board set aside couldn’t be compared.",
    waits: "What the board set aside",
    done: "What the board set aside was compared with what you hold without donor restrictions.",
  },
  attestation: {
    open: () => "Some statements aren’t confirmed.",
    waits: "What a person confirms",
    done: "Every statement is confirmed.",
  },
  outside_record: {
    open: () => "Some entries aren’t in the record outside these books yet.",
    waits: "The record outside these books",
    done: "Asym doesn’t keep a record outside these books yet, so nothing waits for it.",
  },
  errors: {
    open: (found) =>
      `${counted(found, "error", "errors")} placed in this month ${found === 1 ? "isn’t" : "aren’t"} corrected yet.`,
    waits: "Errors placed in this month",
    done: "No error placed in this month waits for a correction.",
    place: ENTRIES,
  },
};

function placeFor({ code, items }: CloseFinding) {
  if (
    code === "gift_changes" &&
    !items.some(({ what }) => what === "refund" || what === "dispute")
  ) {
    return null;
  }

  if (
    isAboutBanks(code) &&
    items.length > 0 &&
    items.every(({ why }) => why === "account_retired")
  ) {
    return ENTRIES;
  }

  return CLOSE_WORDS[code].place;
}

const WAITS_FOR = new Map([
  ["earlier_expense", "Decide the rule for earlier expenses first."],
  ["terms", "Decide the donor’s terms first."],
]);

const CHANGES = new Map([
  ["refund", "Refund"],
  ["dispute", "Dispute"],
  ["correction", "Correction"],
  ["void", "Voided or written off"],
]);

const DISPUTE_STEPS = new Map([
  ["step_not_booked", "Not released yet"],
  ["still_owed", "It ended, but these books still show it as owed"],
]);

const BY_HAND = new Set([
  "gift_recorded_outside_asym",
  "history_entry_differs",
]);

const ELSEWHERE: readonly [ReadonlySet<string>, Place][] = [
  [new Set(["by_hand_differs"]), ENTRIES],
  [
    new Set([
      "before_the_opening",
      "dispute_above_gift",
      "movement_not_ready",
      "not_in_giving",
    ]),
    REFUNDS,
  ],
];

export function placesOf(finding: CloseFinding): readonly Place[] {
  const { code, items } = finding;
  const place = placeFor(finding);

  if (code === "payouts") {
    const first = ELSEWHERE.flatMap(([states, elsewhere]) =>
      items.some(({ state }) => states.has(state ?? "")) ? [elsewhere] : [],
    );

    if (items.some(needsMoneyTakeBack)) {
      return [
        REFUNDS,
        ...first.filter((item) => item !== REFUNDS),
        ...(place ? [place] : []),
      ];
    }

    return place ? [...first, place] : first;
  }

  const byHand = items.filter(({ state }) => BY_HAND.has(state ?? ""));

  if (code !== "gifts" || byHand.length === 0) {
    return place ? [place] : [];
  }

  return place && byHand.length < items.length ? [place, HISTORY] : [HISTORY];
}

const leftOut = z.enum(LEFT_OUT_REASONS);

function whyOf({ kind, state, what, waitsFor }: CloseItem) {
  if (kind === "gift") {
    if (state === "history_entry_differs") {
      return "Changed after its entry was posted";
    }

    const reason = leftOut.safeParse(state);

    return reason.success ? LEFT_OUT[reason.data].title : "Not released yet";
  }

  if (kind === "dispute") {
    return DISPUTE_STEPS.get(what ?? "");
  }

  return (
    CHANGES.get(what?.split("_")[0] ?? "") ?? WAITS_FOR.get(waitsFor ?? "")
  );
}

const moneyOf = ({ amountCents, differenceCents, currency }: CloseItem) => [
  amountCents === null ? undefined : inMoney(amountCents, currency ?? "usd"),
  differenceCents !== null && differenceCents !== 0
    ? `Difference ${inMoney(differenceCents, currency ?? "usd")}`
    : undefined,
];

export const itemWords = (code: CloseCode, item: CloseItem) => ({
  date: item.kind === "period" ? item.id : item.date,
  rest: [
    ...moneyOf(item),
    ...(code === "payouts" ? providerWords(item) : [whyOf(item)]),
  ].filter((part) => part !== undefined),
});

export const stillOpen = ({ state }: CloseFinding) => state !== "clear";

export const pointsLeft = (count: number) =>
  count === 1
    ? "1 point is left before you can close this month for good."
    : `${count} points are left before you can close this month for good.`;

export const intakeWords = (count: number) =>
  `${giftsInWords(count)} ${count === 1 ? "is" : "are"} still in intake. ${count === 1 ? "It counts" : "They count"} once someone posts ${count === 1 ? "it" : "them"}.`;

export const boardWords = (cents: number) =>
  `The board set aside ${inDollars(cents)} more than you hold without donor restrictions at the end of this month. The record of this close says so. It doesn’t keep the month open.`;

const byNumber = (one: CloseLiability, other: CloseLiability) => {
  if (one.number === other.number) {
    return 0;
  }

  return one.number < other.number ? -1 : 1;
};

export function cardsText(chosen: readonly CloseLiability[]) {
  if (chosen.length === 0) {
    return NO_CARDS;
  }

  const owed = chosen.reduce((sum, { owedCents }) => sum + owedCents, 0);

  const named = [...chosen]
    .sort(byNumber)
    .map(({ number, name }) => `${number} ${name}`)
    .join(", ");

  return `What we owe on organization cards is ${inDollars(owed)} in these books (${named}). It agrees with the card statement, with later charges added.`;
}

const BANK_CODES = new Set<CloseCode>([
  "bank_accounts",
  "bank_accounts_at_year_end",
]);

export const isAboutBanks = (code: CloseCode) => BANK_CODES.has(code);

export const openBanks = ({ bankAccounts }: AccountingClose) =>
  bankAccounts.filter(({ status }) => status !== "reconciled");

export const canBeAccepted = (close: AccountingClose) =>
  openBanks(close).length > 0 &&
  openBanks(close).every(({ mayAccept }) => mayAccept);

export const onlyBanksLeft = ({ findings }: AccountingClose) =>
  findings
    .filter(stillOpen)
    .every(({ code, state }) => state === "open" && isAboutBanks(code));

export const bankName = ({ number, name }: CloseBankAccount) =>
  [number, name].filter(Boolean).join(" ");

interface Names {
  dayName: (day: string) => string;
  monthName: (month: string) => string;
}

function ownWords(
  { status, reconciledThrough, differenceCents }: CloseBankAccount,
  dayName: Names["dayName"],
) {
  if (status === "account_retired") {
    return "This retired account still has a balance at month end. Check its entries to see when the balance reached zero.";
  }

  if (status === "account_not_linked") {
    return differenceCents === null
      ? "No bank account in Asym belongs to it, and nobody knows yet how much it holds."
      : `No bank account in Asym belongs to it, so no statement proves its ${inDollars(differenceCents)}. That is the balance of each fund, added up without minus signs.`;
  }

  const off =
    differenceCents === null
      ? "Nobody knows yet how far it is off."
      : `Off by ${inDollars(differenceCents)}.`;

  return [
    status === "evidence_changed"
      ? "Its bank evidence changed after it was reconciled. Bank rows that replaced others are unmatched until the statement is finished again."
      : null,
    reconciledThrough === null
      ? null
      : `Reconciled to ${dayName(reconciledThrough)}.`,
    status === "not_reconciled" && reconciledThrough === null
      ? "Not reconciled yet."
      : null,
    differenceCents === 0 ? "Nothing is off, but it isn’t finished." : off,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

const LINK_FIRST = {
  linked: null,
  replaced: "Link it to an account of its own under “Bank reconciliation” and",
  unlinked: "Link it to an account again under “Bank reconciliation” and",
} satisfies Record<CloseUnexplained["link"], string | null>;

function lastDayOf(month: string) {
  const day = new Date(`${month}T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + 1, 0);

  return day.toISOString().slice(0, 10);
}

function unexplainedWords(
  { bankAccount, link, month, amountCents }: CloseUnexplained,
  { dayName, monthName }: Names,
) {
  const linkFirst = LINK_FIRST[link];

  if (month === null) {
    return `The bank account “${bankAccount}” belongs to no account any more, but Asym still has bank rows or a statement balance of it, so nobody knows how far it is off. ${linkFirst} finish its statement, or withdraw its statement file under “Bank” if it doesn’t belong here.`;
  }

  const amount =
    amountCents === null ? "an unknown amount" : inDollars(amountCents);

  const [found, statement] =
    bankAccount === null
      ? ["here when no bank account belonged to it", "this account"]
      : [`unexplained at “${bankAccount}”`, "it"];

  return [
    `${monthName(month)} was closed with ${amount} ${found},`,
    `and since then nobody finished a statement of ${statement} that reaches ${dayName(lastDayOf(month))}.`,
    linkFirst === null ? "Finish one," : `${linkFirst} finish one,`,
    `or correct what is wrong, reopen ${monthName(month)} and close it without this exception.`,
  ].join(" ");
}

export function bankWords(bank: CloseBankAccount, names: Names) {
  const beforeTheBooks = bank.openItemsCents - bank.takenBackCents;

  return [
    bank.status === "not_explained" ? null : ownWords(bank, names.dayName),
    beforeTheBooks > 0
      ? `${inDollars(beforeTheBooks)} of that is from before your books began: the bank hasn’t shown it yet, or your books don’t have it.`
      : null,
    bank.takenBackCents > 0
      ? `An entry that the bank had confirmed was taken back: ${inDollars(bank.takenBackCents)}. Match the reversal with the entry that replaces it, or enter what this money was.`
      : null,
    ...bank.unexplained.map((one) => unexplainedWords(one, names)),
  ]
    .filter((part) => part !== null)
    .join(" ");
}

const isNotLinked = ({ status }: CloseBankAccount) =>
  status === "account_not_linked" || status === "account_retired";

export const reasonHint = (bank: CloseBankAccount) =>
  isNotLinked(bank)
    ? "If it is cash, say when it was counted and how much there was, for example: “Counted on September 30: 50.00.”"
    : null;

function reconcileFirst(banks: readonly CloseBankAccount[]) {
  if (banks.some(isNotLinked)) {
    return "First reconcile what has a bank statement, if you can.";
  }

  return `Reconcile ${banks.length === 1 ? "it" : "them"} first if you can.`;
}

export const acceptLater = (banks: readonly CloseBankAccount[]) =>
  `${reconcileFirst(banks)} Otherwise, once nothing else is left to do, you can accept ${banks.length === 1 ? "it as it is, with a reason" : "them as they are, with a reason for each"}.`;

export const acceptNow = (banks: readonly CloseBankAccount[]) =>
  `${reconcileFirst(banks)} Or accept ${banks.length === 1 ? "it as it is: say why below" : "them as they are: say why for each below"}, and close the month.`;

export const yearEndWords = (
  cents: number | null,
  banks: readonly CloseBankAccount[],
) =>
  [
    cents === null
      ? "Your accounting rules allow no difference at the end of a fiscal year, so every cent has to be explained first."
      : `Your accounting rules allow a difference of up to ${inDollars(cents)} for all bank accounts together at the end of a fiscal year, and only when every difference is known.`,
    banks.some(isNotLinked)
      ? "An account that no bank account in Asym belongs to counts with all of its balance."
      : null,
    banks.some(({ unexplained }) => unexplained.length > 0)
      ? "For each bank account the larger amount counts: what is off now, or what an earlier month was closed with."
      : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

export function exceptionProblem(bank: CloseBankAccount, reason: string) {
  const why = reason.trim();

  if (why === "") {
    return `Say why you accept ${bankName(bank)} as it is.`;
  }

  const problem = reasonProblem(why);

  return problem === undefined ? undefined : `${bankName(bank)}: ${problem}`;
}
