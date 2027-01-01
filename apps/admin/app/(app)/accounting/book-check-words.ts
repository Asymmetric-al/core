import type {
  BookFault,
  BookFinding,
} from "@asym/api/admin/accounting/book-check-answer";

export const NOTICE =
  "The database of these books was restored or moved. Asym checks every entry before anything can be posted.";

export const FOUND_WRONG =
  "The last check found something wrong in these books, so these figures may be wrong.";

export const COMPARE =
  "The newest entries, closes and reopenings may be missing, and Asym can’t tell which. Compare the last entries and the months with your own records.";

export const EARLIER = "Earlier checks of these books";

export const wereMissing = (count: number) =>
  count === 1
    ? "1 entry or close was missing when these books were checked."
    : `${count.toLocaleString("en-US")} entries or closes were missing when these books were checked.`;

export const enterOnce = (count: number) =>
  `Enter ${count === 1 ? "it" : "each one"} again once. This list doesn’t change when you do. It stays under “${EARLIER}”, under the books.`;

export const missingBefore = (count: number) =>
  count === 1
    ? "1 entry or close from an earlier check was missing too."
    : `${count.toLocaleString("en-US")} entries or closes from an earlier check were missing too.`;

export const WAITS =
  "Waits until these books are checked. See “Check these books” at the top of this page.";

export const WAITS_ON_ACCOUNTING =
  "Waits until these books are checked. See “Check these books” at the top of the Accounting page.";

export const WHO_CAN =
  "Finance staff and administrators of this organization can check them.";

export const entriesInWords = (count: number) =>
  count === 1 ? "1 entry" : `${count.toLocaleString("en-US")} entries`;

export const closesInWords = (count: number) =>
  count === 1
    ? "1 close or reopening of a month"
    : `${count.toLocaleString("en-US")} closes and reopenings of months`;

const CHANGED = "The stored entry isn’t the one that was posted.";

const FAULTS: Record<BookFault, string> = {
  text_changed: CHANGED,
  unbalanced: "The debits and credits of this entry aren’t equal.",
  wrong_books:
    "This entry uses an account, a fund or a date that isn’t in these books.",
  reversal_differs: "This reversal doesn’t match the entry it reverses.",
  source_differs: "This entry doesn’t match what it was posted from.",
  terms_decision_differs:
    "The decision about the donor’s terms that this entry names is missing or says something else.",
  audit_log_differs: "This entry doesn’t match the audit log.",
  corrected_entry_missing:
    "This entry corrects an entry that these books don’t have.",
  entry_in_other_books:
    "This entry belongs to these books but is stored under other books.",
  gift_posted_twice:
    "This gift, refund, dispute, fee or payout was posted more than once.",
  opening_missing:
    "The opening balances of these books are approved, but their entry is missing.",
  opening_posted_twice: "The opening balances were posted more than once.",
  lines_without_entry: "Lines of this entry are here, but the entry isn’t.",
  gift_entry_missing:
    "A gift, refund, dispute, fee or payout was released, but its entry is missing.",
  release_incomplete:
    "A release doesn’t match its own gifts, refunds, disputes, fees or payouts, or its record.",
  entry_missing: "The audit log names an entry that these books don’t have.",
  source_entry_missing:
    "The audit log names a posted entry that these books don’t have, and it wasn’t entered by hand.",
  close_missing:
    "The audit log names a close or reopening that these books don’t have.",
  period_change_differs: "A close or reopening doesn’t match the audit log.",
  period_changes_broken:
    "The closes and reopenings of this month don’t follow from each other.",
  entry_after_hard_close:
    "This entry went into the month after it was hard closed.",
  guard_missing: "A protection of these books is missing or off.",
  closed_month_accepts: "This month is hard closed but still takes entries.",
  closed_month_not_tested:
    "Asym couldn’t test whether this hard-closed month still refuses entries.",
};

const DECISION_DIFFERS =
  "This saved decision about the donor’s terms doesn’t match the audit log or the donor’s words.";

export const faultWords = ({
  fault,
  decisionId,
}: Pick<BookFinding, "fault" | "decisionId">) =>
  decisionId === null ? FAULTS[fault] : DECISION_DIFFERS;

export const REENTER =
  "Your team will enter these again, or close these months again.";

export const LOOKED = "I looked at these months.";
