export const RECONCILIATION_MIGRATION =
  "20270357366793_al3702_bank_reconciliation.sql";

const FILES = [
  "20270357366772_al3702_dispute_above_balance.sql",
  RECONCILIATION_MIGRATION,
  "20270357366794_al1091_refunds.sql",
  "20270357366795_al3702_restrictions.sql",
  "20270357366796_al3702_opening_ends_by_date.sql",
  "20270357366797_al3702_late_refund_excess.sql",
] as const;

export type BooksFile = (typeof FILES)[number];

export const filesFrom = (first: BooksFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);
