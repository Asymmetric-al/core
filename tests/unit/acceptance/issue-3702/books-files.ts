const FILES = [
  "20270357366772_al3702_dispute_above_balance.sql",
  "20270357366797_al3702_late_refund_excess.sql",
] as const;

export type BooksFile = (typeof FILES)[number];

export const filesFrom = (first: BooksFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);
