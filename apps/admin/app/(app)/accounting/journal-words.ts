import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type {
  JournalProblem,
  JournalReason,
} from "@asym/api/admin/accounting/journal-answer";
import { inDollars } from "./amounts";

const problems: Record<JournalReason, string> = {
  unbalanced: "Debits and credits differ for this journal.",
  fund_closed: "This fund is closed. Choose an open fund for this code.",
  gift_release:
    "A gift reaches the books only through its release. Check the gift in Contributions and release it in Accounting.",
  currency: "Only US dollars can go into these books.",
  function_unknown: "Choose the function this code stands for.",
  line_invalid: "Check the account, fund and amount on this line.",
  source_required:
    "Book processor activity through its own release. Other activity needs its source record first.",
  payment_unknown:
    "Name the recorded reimbursement payment on the bank line. Check its date and amount. It cannot be an accrual.",
  payment_booked:
    "This payment or the one it replaced is already booked. Reverse the entry that still stands before you book the replacement.",
  file_limit:
    "Split the file into at most 2,000 lines and 60 journals, counting each offset.",
  correction_stands:
    "This balance still stands. Choose “Post a correction” and enter the opposite of each line below. Clear both the journal and any offset before reusing the reference.",
  reference_repeated: "Use a different reference for each journal in the file.",
  reference_changed:
    "This reference is in use. Reverse the incorrect entry and any offset before importing its replacement.",
  same_journal:
    "The same reference or amounts appear on this date. If this is a separate event, say so and give a reason below.",
  already_imported: "This journal is already in the books. We left it out.",
  look_again: "Check the journals again before posting.",
};

const changes = {
  date: "Each pay run needs its own reference. You can leave out the reference column to use each day as its reference.",
  kind: "The entry type changed.",
  lines: "The amounts or the way they are divided changed.",
  offset: "The accrual reversal changed.",
};

const reasons = { ...ENTRY_REFUSED, ...problems };

export function journalWords(problem: JournalProblem, fund?: string) {
  if (problem.possible) {
    return "This payment may already be booked. If this is a separate event, say so and give a reason below.";
  }

  if (problem.differenceKind === "payment") {
    return "The payment differs from the one already booked. Check the bank line and choose the right payment.";
  }

  return [
    problem.turn
      ? "On the first day of the next month, the offset can’t post."
      : "",
    fund ?? "",
    problem.reason === "same_journal" &&
    !problem.entryId &&
    problem.entryReference
      ? `Compare with ${problem.entryReference} in this file.`
      : "",
    problem.differenceKind ? changes[problem.differenceKind] : "",
    reasons[problem.reason],
    problem.difference === undefined
      ? ""
      : `${problem.difference > 0 ? "Debits" : "Credits"} are higher by ${inDollars(Math.abs(problem.difference))}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
