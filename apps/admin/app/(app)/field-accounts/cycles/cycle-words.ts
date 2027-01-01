import { formatMoney } from "@asym/api/money";

import type {
  OpenSupportCycle,
  SupportCadence,
  SupportCycleAdvisory,
  SupportCycleHold,
  SupportCycleReview,
  SupportCycleScope,
  SupportCycleState,
  SupportItemKind,
} from "@asym/api/field-accounts/cycles/answer";

type DayName = (on: string) => string;

export const money = (minor: string, currency: string) =>
  formatMoney(Number(minor), currency, "en-US");

export const sizeOf = (minor: string, currency: string) =>
  money(minor.replace("-", ""), currency);

export const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const scopeName = ({ legalEntityName, currency }: SupportCycleScope) =>
  `${legalEntityName}, ${currency.toUpperCase()}`;

export const cycleName = (number: number) => `Support cycle ${number}`;

export const contents = ({
  accounts,
  items,
}: Pick<SupportCycleReview, "accounts" | "items">) =>
  `${counted(accounts, "field account", "field accounts")} and ${counted(items, "item", "items")}`;

export const followUps = (count: number) =>
  counted(count, "thing to follow up", "things to follow up");

export const CADENCES: Record<SupportCadence, string> = {
  monthly: "every month",
  biweekly: "every two weeks",
};

export const STATES: Record<
  SupportCycleState,
  { label: string; tone: "outline" | "info" | "warning" | "success" }
> = {
  not_started: { label: "Not started", tone: "outline" },
  collecting: { label: "Collecting", tone: "outline" },
  waiting_for_evidence: {
    label: "Waiting for source information",
    tone: "info",
  },
  needs_finance_review: { label: "Needs review", tone: "warning" },
  blocked_by_integrity: { label: "Needs review", tone: "warning" },
  ready_for_close: { label: "Ready to close", tone: "success" },
};

const STANDING: Record<
  Exclude<SupportCycleState, "not_started">,
  (cycle: string, through: string) => string
> = {
  collecting: (cycle, through) => `${cycle} collects gifts through ${through}.`,
  waiting_for_evidence: (cycle, through) =>
    `${cycle}, through ${through}, is waiting for source information.`,
  needs_finance_review: (cycle, through) =>
    `${cycle}, through ${through}, needs review before it can close.`,
  blocked_by_integrity: (cycle, through) =>
    `${cycle}, through ${through}, needs review before it can close.`,
  ready_for_close: (cycle, through) =>
    `${cycle}, through ${through}, is ready to close.`,
};

export function standingOf(
  { state, review }: OpenSupportCycle,
  dayName: DayName,
) {
  return state === "not_started" || !review
    ? null
    : STANDING[state](cycleName(review.number), dayName(review.through));
}

type HoldWords = {
  happened: (count: number) => string;
  affects: string;
  matters: string;
  next: string;
  owner: string;
};

const FOR_SUPPORT = {
  affects:
    "This cycle and the ones after it. Gifts go on as before, and no support balance waits for this.",
  next: "Contact support and name this cycle. There’s nothing for your team to repair.",
  owner: "Asym support",
};

const always = (words: string) => () => words;

export const HOLDS: Record<SupportCycleHold["code"], HoldWords> = {
  opening_missing: {
    ...FOR_SUPPORT,
    happened: always("The starting position of the accounts is missing"),
    matters:
      "Without it nobody can tell where the first cycle begins, or what the accounts held then.",
  },
  opening_boundary: {
    ...FOR_SUPPORT,
    happened: always(
      "The starting position doesn’t fit the day the accounts started",
    ),
    matters:
      "The first cycle has to begin exactly where the starting position ends. Otherwise a gift counts twice or not at all.",
  },
  opening_incomplete: {
    ...FOR_SUPPORT,
    happened: always("The starting position leaves out an account"),
    matters:
      "An account without a starting position would look as if it had held nothing.",
  },
  opening_negative: {
    ...FOR_SUPPORT,
    happened: always("The starting position puts an account below zero"),
    matters:
      "What an account owed before the start has to be settled where it belongs. Asym starts no account below zero, and it doesn’t set the amount to zero either.",
  },
  opening_differs: {
    ...FOR_SUPPORT,
    happened: always("The starting position doesn’t add up to its records"),
    matters:
      "Every cycle builds on it, so the difference would be in each of them.",
  },
  opening_overlaps: {
    ...FOR_SUPPORT,
    happened: always("Some activity is on the wrong side of the start"),
    matters: "It would count twice or not at all.",
  },
  opening_history: {
    ...FOR_SUPPORT,
    happened: always(
      "The accounts start from nothing, but there are earlier gifts for them",
    ),
    matters: "Asym never takes missing history for zero.",
  },
  opening_changed: {
    ...FOR_SUPPORT,
    happened: always("The starting position changed after a cycle was closed"),
    matters: "Closed cycles rest on it, and they have to stay as they are.",
  },
  earlier_close_differs: {
    ...FOR_SUPPORT,
    happened: always("A closed cycle doesn’t add up any more"),
    matters: "This cycle starts from what that one ended with.",
  },
  occurrence_kind_unknown: {
    ...FOR_SUPPORT,
    happened: always("This cycle has activity that Asym can’t check yet"),
    matters: "A cycle locks only what was checked in full.",
  },
  occurrence_unbalanced: {
    ...FOR_SUPPORT,
    happened: always("An item doesn’t add up to its gift records"),
    matters: "The figures of its account would be wrong for good.",
  },
  balance_differs: {
    ...FOR_SUPPORT,
    happened: always("A support balance differs from the items behind it"),
    matters:
      "The locked figures and the balance of today have to come from the same items.",
  },
  policy_missing: {
    ...FOR_SUPPORT,
    happened: always("The policy for the monthly assessment is missing"),
    matters: "A missing policy isn’t the same as no assessment.",
  },
  gift_on_wrong_account: {
    ...FOR_SUPPORT,
    happened: (count) =>
      `${counted(count, "gift is", "gifts are")} on the wrong field account`,
    affects: "The accounts affected by the gifts shown here",
    matters: "Closing now would put the wrong balances on these statements.",
    next: "Contact support about these accounts. Close the cycle once the balances are correct.",
  },
  gift_missing: {
    happened: (count) =>
      `${counted(count, "gift isn’t", "gifts aren’t")} counted in full`,
    affects:
      "This cycle, and the support balances that these gifts are for. No other account waits.",
    matters:
      "The balances may be missing a gift or a later change, such as a refund.",
    next: "We’ll check these gifts again. Open Account checks to see what’s missing.",
    owner: "Asym does this by itself",
  },
  gift_error: {
    happened: (count) =>
      `Asym couldn’t check ${counted(count, "gift", "gifts")} in full`,
    affects: "This cycle and the accounts the gifts are for.",
    matters: "A gift or a later change may be missing from a support balance.",
    next: "Open each gift and check what it’s for and any later changes. If it looks right, contact support.",
    owner: "Your finance team",
  },
  gift_before_start: {
    happened: (count) =>
      `${counted(count, "gift is", "gifts are")} from before Field Accounts started`,
    affects:
      "This cycle and the accounts these gifts affect. A gift or a later change to it is missing from the balance.",
    matters:
      "Review what the starting position already counted before recording a correction.",
    next: "Open each gift and check its date and any later changes against the starting position. For a practice start, review Earlier gifts in Set up Field Accounts. If you can’t find the gifts there, contact support.",
    owner: "Your finance team",
  },
  gift_waiting: {
    happened: (count) =>
      `${counted(count, "gift is", "gifts are")} still being checked`,
    affects: "This cycle. Other cycles and accounts go on.",
    matters: "The cycle could leave them out if it closed now.",
    next: "Wait a few minutes, then use Refresh. If this is still here after an hour, contact support.",
    owner: "Asym does this by itself",
  },
};

export const FOLLOW_UPS: Record<
  SupportCycleAdvisory["code"],
  { found: (count: number) => string; next: string }
> = {
  gift_without_account: {
    found: (count) =>
      `${counted(count, "gift is", "gifts are")} for an account that is kept in another currency, so no support balance has ${count === 1 ? "it" : "them"}.`,
    next: "Contact support if this should count.",
  },
  missionary_without_account: {
    found: (count) =>
      `${counted(count, "gift names", "gifts name")} a missionary who counts for no support assignment, so no support balance has ${count === 1 ? "it" : "them"}.`,
    next: "Add the missionary to a support assignment in Field Accounts. Gifts count from then on.",
  },
  settlement_not_seen: {
    found: (count) =>
      `${counted(count, "item isn’t", "items aren’t")} in your payment processor’s records. ${count === 1 ? "It counts" : "They count"} all the same.`,
    next: "Look for this before you compare the period with your bank.",
  },
  provider_day_differs: {
    found: (count) =>
      `${counted(count, "refund or dispute counts", "refunds or disputes count")} on another day than your payment processor shows.`,
    next: "Keep this in mind when you compare the two.",
  },
};

const KINDS: Record<SupportItemKind, [one: string, many: string]> = {
  gift: ["gift", "gifts"],
  gift_reversal: ["gift reversal", "gift reversals"],
  gift_reinstated: ["reinstated gift", "reinstated gifts"],
  gift_correction: ["correction", "corrections"],
  gift_moved: ["move between accounts", "moves between accounts"],
  unknown: ["item of another kind", "items of another kind"],
};

export function kindInWords(
  { kind, items, increase, decrease }: SupportCycleReview["kinds"][number],
  currency: string,
) {
  const parts = [
    increase === "0" ? null : `${sizeOf(increase, currency)} added`,
    decrease === "0" ? null : `${sizeOf(decrease, currency)} taken off`,
  ].filter((part) => part !== null);

  return `${counted(items, ...KINDS[kind])}: ${parts.join(" and ") || "no change"}`;
}

export const lateItems = (count: number, startsOn: string) =>
  count === 1
    ? `1 item is dated before ${startsOn}. It came in after the cycle before was closed, so it counts here.`
    : `${counted(count, "item is", "items are")} dated before ${startsOn}. They came in after the cycle before was closed, so they count here.`;

export const laterItems = (count: number, through: string) =>
  count === 1
    ? `1 item is dated after ${through}. It’s in the support balances already and belongs to a later cycle.`
    : `${counted(count, "item is", "items are")} dated after ${through}. They’re in the support balances already and belong to a later cycle.`;

const START: Record<SupportCycleReview["audit"]["openingBasis"], string> = {
  no_prior_position: "from nothing, because there was nothing before",
  reconciled_position: "from the starting position that was agreed then",
};

type Proof = {
  checks: readonly string[];
  words: (
    review: SupportCycleReview,
    scope: SupportCycleScope,
    dayName: DayName,
  ) => string;
};

const PROOFS: readonly Proof[] = [
  {
    checks: [],
    words: (_, scope) =>
      `Only gifts of ${scope.legalEntityName} in ${scope.currency.toUpperCase()} are in it.`,
  },
  {
    checks: [
      "gift_coverage",
      "occurrence_coverage",
      "order",
      "items",
      "earlier_closes",
    ],
    words: ({ through }, _, dayName) =>
      `Every gift and gift reversal for these accounts through ${dayName(through)} is counted once: in this cycle or in an earlier one.`,
  },
  {
    checks: ["occurrence_balance", "totals"],
    words: () =>
      "The accounts and your organization’s own side changed by the same amounts. A move between two accounts takes off as much as it adds.",
  },
  {
    checks: ["opening", "boundary", "continuity"],
    words: ({ number, audit }) =>
      number === 1
        ? `It begins where Field Accounts started, ${START[audit.openingBasis]}.`
        : `It begins exactly where support cycle ${number - 1} ended, on the day and in every account.`,
  },
  {
    checks: ["lines", "live_balance"],
    words: () =>
      "These figures and the support balances were worked out again from the single items and came to the same.",
  },
];

export const proofsOf = (
  checks: readonly string[] | null,
  review: SupportCycleReview,
  scope: SupportCycleScope,
  dayName: DayName,
) =>
  PROOFS.flatMap((proof) =>
    checks === null || proof.checks.every((check) => checks.includes(check))
      ? [proof.words(review, scope, dayName)]
      : [],
  );

export function evidenceOf(
  {
    assessment,
    settlement,
    openReimbursements,
    overpaidReimbursements,
    unlinked: { funds, missionaries },
  }: SupportCycleReview,
  currency: string,
  dayName: DayName,
) {
  const { available, pending, notSeen, notRead, noSource, notMoney } =
    settlement;

  const known = available + pending + notSeen;

  return [
    assessment
      ? `Monthly assessment, ${dayName(assessment.startsOn)} to ${dayName(assessment.through)}: none for ${counted(assessment.accounts, "field account", "field accounts")}, by version ${assessment.policyVersion} of the policy.`
      : "This cycle doesn’t reach the end of a month, so it sets no monthly assessment.",
    known > 0
      ? `At your payment processor at the end of the period: ${counted(available, "item was", "items were")} cleared, ${pending} on the way and ${notSeen} not in its records. No gift and no cycle waits for this.`
      : null,
    notRead > 0
      ? `When this was checked, Asym hadn’t read your payment processor’s records to the end of the period yet, so it can’t say for ${counted(notRead, "item", "items")} where the money was. That holds nothing back.`
      : null,
    noSource > 0
      ? `Asym has no processor record to look at for ${counted(noSource, "item", "items")}, such as a check or cash.`
      : null,
    notMoney > 0
      ? `No money moved for ${counted(notMoney, "item", "items")}, such as a correction or a move between accounts.`
      : null,
    openReimbursements.count > 0
      ? `Not in these figures: ${counted(openReimbursements.count, "expense", "expenses")} approved by the end of the period and still owed to people when this was checked, ${money(openReimbursements.amountMinor, currency)} in all.`
      : null,
    overpaidReimbursements.count > 0
      ? `Not in these figures: ${counted(overpaidReimbursements.count, "expense", "expenses")} approved by the end of the period for which people had got more than they were owed when this was checked, ${money(overpaidReimbursements.amountMinor, currency)} too much in all.`
      : null,
    funds.count > 0
      ? `Not in these figures: ${counted(funds.count, "gift", "gifts")} to a fund that counts for no support assignment, ${money(funds.amountMinor, currency)} in all.`
      : null,
    missionaries.count > 0
      ? `Not in these figures: ${counted(missionaries.count, "gift", "gifts")} to a missionary who counts for no support assignment, ${money(missionaries.amountMinor, currency)} in all.`
      : null,
  ].filter((words) => words !== null);
}
