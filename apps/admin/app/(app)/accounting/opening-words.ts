import type { AccountKind } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type {
  AccountRole,
  ChartEntry,
} from "@asym/api/admin/accounting/native-choices";
import type {
  OpeningFileShows,
  OpeningFinding,
  OpeningReview,
  OpeningReviewLine,
} from "@asym/api/admin/accounting/opening-answer";
import type { OpeningLine } from "@asym/api/admin/accounting/opening-package";

import { inDollars } from "./amounts";
import { takesNoRestrictedMoney } from "./entries-words";

export const OPENING_PRIVACY =
  "Don’t write the name of a donor or a worker in anything you type here.";

export const SHOWS_WORDS: Record<OpeningFileShows, string> = {
  donor_terms: "The terms the donors accepted",
  accountant_schedule: "A schedule from your accountant",
  unpaid_bills: "A list of unpaid bills",
  other_record: "Another record",
};

const RULES = "“How your books record gifts”";

const FINDING_WORDS: Record<OpeningFinding["reason"], string> = {
  account_missing: "Choose an account.",
  account_unknown:
    "Your chart has no account with this number. Choose another one, or add it under “Change these answers”.",
  account_starts_at_zero:
    "This account starts at zero in new books. Put the balance where it belongs in net assets.",
  control_account:
    "This account only takes bills and card charges from their own records. Put unpaid bills in accrued expenses, with a list of them.",
  fund_missing: "Choose a fund.",
  fund_unknown: "This fund isn’t one of this legal entity’s funds.",
  fund_of_one_worker:
    "This fund serves one worker. Use the fund you chose for this person under “Funds for your missionaries”.",
  fund_takes_no_restricted_money: ENTRY_REFUSED.fund_takes_no_restricted_money,
  balance_missing: "Enter the balance.",
  balance_on_wrong_side: "The balance is on the wrong side for this account.",
  closing_not_expected:
    "You said there are no old books, so leave their balance out.",
  source_missing: "Say which record this figure comes from.",
  closing_missing: "Enter the closing balance in the old books.",
  difference_without_reason: "Say why it opens with a different balance.",
  purpose_missing: "Say what donors restricted this money to.",
  duration_missing: "Say how long the restriction lasts.",
  date_effect_missing:
    "Say whether the money is free as soon as its last day has passed.",
  perpetual_with_end: "Money that is kept forever has no end date.",
  restriction_ended:
    "This restriction ended before the opening, so the money isn’t restricted any more.",
  evidence_unknown: "The file isn’t here any more. Choose another one.",
  evidence_rule_not_decided: `First decide under ${RULES} what proves a restriction in an opening balance.`,
  evidence_missing: "Choose the file that proves this restriction.",
  evidence_of_other_kind:
    "This file doesn’t show what your rules ask for here. Choose another one.",
  bills_missing: "Choose the file with the list of unpaid bills.",
  gift_missing: "Say which gift this is about.",
  gift_named_twice: "Name the gift in one way only.",
  gift_unknown: "Asym has no posted gift with this address.",
  gift_after_opening:
    "This gift is dated on or after the opening, so it can’t be in the opening balances.",
  gift_of_other_fund:
    "This gift doesn’t count for this fund. If it was for a missionary, use the open fund you chose for them under “Funds for your missionaries”.",
  gift_repeated: "Another line already names this gift for this fund.",
  gift_amount_too_large:
    "This is more than what was left of the gift in this fund before the opening.",
  gift_owed_too_much:
    "Together with another line, more is owed on this gift in this fund than was left of it before the opening.",
  dispute_not_carried:
    "The money the payment provider keeps back in an open dispute has to be on a line that names the gift.",
  dispute_above_the_gift:
    "The payment provider keeps back more than was left of the gift. Put that part on a line for other assets that names the gift, or say on a line of 0.00 why nobody owes it to you.",
  dispute_not_recorded:
    "The payment provider reported a dispute that Asym hasn’t finished recording. These books can open once it has.",
  dispute_without_program_fund:
    "Part of this dispute is for missionary gifts with no open fund assigned.",
  gifts_on_one_line:
    "This line names more than one gift with an open dispute, so it counts for none of them. Name one gift on each line.",
  gift_change_unfinished:
    "A refund or a dispute of this gift isn’t finished. Until it is, what is left of the gift isn’t certain, so this line can’t be complete.",
  lines_missing: "Add the balances.",
  fund_unbalanced: "Debits and credits must be equal within this fund.",
  closing_unbalanced:
    "The closing balances of the old books must be equal in debits and credits.",
  fund_loans_unmatchable:
    "Check what this fund lent and borrowed. The amounts would have the fund lending to itself.",
  fund_loans_unequal:
    "What funds are owed by other funds must equal what other funds owe.",
  old_books_not_answered:
    "Say whether the old books hold anything dated on or after the opening.",
  old_books_not_closed:
    "The old books still hold something dated on or after the opening. Close them at that date first.",
};

const NEEDS_FILE = new Set<OpeningFinding["reason"]>([
  "evidence_unknown",
  "evidence_missing",
  "evidence_of_other_kind",
  "bills_missing",
]);

export const FILE_HAS_TO_WAIT =
  "Files can’t be added yet, so what needs a file that isn’t here has to wait.";

export const waitsForFile = (
  findings: readonly OpeningFinding[],
  filesCanBeAdded: boolean,
) => !filesCanBeAdded && findings.some(({ reason }) => NEEDS_FILE.has(reason));

export function excessWords(cents: number) {
  if (cents === 0) {
    return "Debits and credits are equal.";
  }

  const [more, less] =
    cents > 0 ? ["Debits", "credits"] : ["Credits", "debits"];

  return `${more} are ${inDollars(Math.abs(cents))} more than ${less}.`;
}

export const balanceWords = (cents: number) =>
  cents === 0
    ? inDollars(0)
    : `${inDollars(Math.abs(cents))} ${cents > 0 ? "debit" : "credit"}`;

export function findingWords(
  { reason, fundId, amount }: OpeningFinding,
  fundNameOf: (fundId: string) => string,
) {
  const words = FINDING_WORDS[reason];

  if (reason === "fund_takes_no_restricted_money" && fundId !== null) {
    return takesNoRestrictedMoney(fundNameOf(fundId));
  }

  if (reason === "difference_without_reason" && amount !== null) {
    return `It opens ${balanceWords(amount)} away from the old books. ${words}`;
  }

  if (
    (reason === "gift_amount_too_large" || reason === "gift_owed_too_much") &&
    amount !== null
  ) {
    return `${words} It is ${inDollars(amount)} too much.`;
  }

  if (reason === "fund_of_one_worker" && amount !== null) {
    return `${inDollars(amount)} of an open dispute is money for individual workers. Opening balances can’t hold such money yet, so these books can’t open with it.`;
  }

  if (reason === "dispute_without_program_fund" && amount !== null) {
    return `${inDollars(amount)} of this dispute is for missionary gifts with no open fund assigned.`;
  }

  if (
    (reason === "dispute_not_carried" || reason === "dispute_above_the_gift") &&
    amount !== null
  ) {
    const missing = `${words} ${
      amount > 0
        ? `${inDollars(amount)} is missing.`
        : `It is ${inDollars(-amount)} too much.`
    }`;

    return fundId === null ? missing : `${fundNameOf(fundId)}: ${missing}`;
  }

  const said =
    amount === null || amount === 0 ? words : `${words} ${excessWords(amount)}`;

  return fundId === null ? said : `${fundNameOf(fundId)}: ${said}`;
}

type DisputePart = OpeningReview["openDisputes"][number]["parts"][number];

const apart = (missing: number) =>
  `${inDollars(Math.abs(missing))} ${missing > 0 ? "missing" : "too much"}`;

export function disputePartWords({
  amount,
  carried,
  ofOneWorker,
}: DisputePart) {
  if (ofOneWorker) {
    return `${inDollars(amount)}, which opening balances can’t hold yet`;
  }

  if (carried === amount) {
    return `${inDollars(amount)}, all on your lines`;
  }

  if (carried === 0) {
    return `${inDollars(amount)}, on no line yet`;
  }

  if (carried < 0) {
    return `${inDollars(amount)}, on the wrong side of your lines`;
  }

  return `${inDollars(amount)}, ${inDollars(carried)} on your lines: ${apart(amount - carried)}`;
}

export function disputePartName(
  { fundId, withoutProgramFund, ofOneWorker }: DisputePart,
  fundNameOf: (fundId: string) => string,
) {
  if (ofOneWorker) {
    return "For individual workers";
  }

  if (withoutProgramFund) {
    return "No open fund chosen";
  }

  return fundId === null ? "Any funds, together" : fundNameOf(fundId);
}

const STARTS_AT_ZERO = new Set([
  "revenue",
  "reduction_of_contributions",
  "reclassification",
  "transfer",
  "expense",
]);

const FROM_RECORDS = new Set<AccountRole>(["payable", "organization_card"]);

export const openingAccounts = (
  chart: readonly ChartEntry[],
  kinds: readonly AccountKind[],
) =>
  chart.filter(({ accountRole }) => {
    const kind = kinds.find((one) => one.accountRole === accountRole);

    return (
      kind !== undefined &&
      !STARTS_AT_ZERO.has(kind.accountClass) &&
      !FROM_RECORDS.has(accountRole)
    );
  });

const GIFT_ROLES = new Set<AccountRole>([
  "conditional_gift_liability",
  "agent_gift_liability",
  "processor_dispute_receivable",
]);

export const questionsOf = (role: AccountRole | null) => ({
  restricted: role === "net_assets_with_donor_restrictions",
  bills: role === "accrued_expense",
  gift: role !== null && GIFT_ROLES.has(role),
  aboveGift: role === "other_asset",
});

export const fundNames = ({ funds, fundChoices }: OpeningReview) => {
  const names = new Map(
    [...funds, ...fundChoices].map(({ fundId, fundName }) => [
      fundId,
      fundName,
    ]),
  );

  return (fundId: string) => names.get(fundId) ?? "A fund without a name here";
};

export const plainLine = ({
  line: _line,
  accountRole: _role,
  accountName: _name,
  ...line
}: OpeningReviewLine): OpeningLine => line;

export const accountTitle = ({
  account,
  accountName,
}: Pick<OpeningReviewLine, "account" | "accountName">) =>
  [account, accountName].filter(Boolean).join(" ") || "No account yet";
