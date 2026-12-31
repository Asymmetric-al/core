export const RECONCILIATION_MIGRATION =
  "20270357366793_al3702_bank_reconciliation.sql";

const FILES = [
  "20270357366772_al3702_dispute_above_balance.sql",
  RECONCILIATION_MIGRATION,
] as const;

export type BooksFile = (typeof FILES)[number];

export const filesFrom = (first: BooksFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);
