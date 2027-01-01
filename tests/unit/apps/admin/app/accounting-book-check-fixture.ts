import type { BookCheck } from "../../../../../packages/api/src/admin/accounting/book-check-answer";
import { ENTITY } from "./accounting-chart-fixture";

export const HELD_BOOKS: BookCheck = {
  legalEntityId: ENTITY,
  state: "native",
  hold: "restore_check_due",
  mayCheck: true,
  progress: {
    sequence: 2,
    entries: 3,
    checked: 0,
    lastEntryId: null,
    complete: false,
  },
  result: null,
  earlier: [],
};

export const CHECKED_BOOKS: BookCheck = {
  ...HELD_BOOKS,
  hold: null,
  progress: null,
  earlier: [
    {
      entries: 3,
      periodChanges: 0,
      lastEntry: null,
      months: [],
      closedMonth: "none_to_test",
      findings: [],
      findingsTotal: 0,
      settledBefore: 0,
      canPass: true,
      sequence: 3,
      ended: "passed",
      reason: "All agrees.",
      recordedAt: "2026-04-02T10:00:00Z",
      recordedByName: "Ada Finance",
      commandId: "aaaaaaaa-0000-4000-8000-000000000000",
    },
  ],
};
