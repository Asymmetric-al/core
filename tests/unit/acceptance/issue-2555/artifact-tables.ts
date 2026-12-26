export const WITHOUT_A_SOURCE: ReadonlyMap<string, string> = new Map([
  [
    "imports_migration_uploads",
    "The row says which bytes custody holds, and a file counts as deleted only after custody says that it is gone. No live custody is connected yet (#2437, #2606), so nobody can ask it. Part B of #2555 adds the source of files and deletes the bytes and the row.",
  ],
]);

export const STAYS_WITH_THE_IMPORT: ReadonlyMap<string, string> = new Map([
  [
    "imports_migration_row_outcomes",
    "Only a confirmed import has outcomes, and the row of a confirmed import is never deleted.",
  ],
  [
    "imports_migration_row_duplicates",
    "What was filed for an added row. It refers to the row's outcome, which stays with its import.",
  ],
  [
    "imports_migration_uploads",
    "It stops no deletion: deleting a draft empties the reference (ON DELETE SET NULL). The row stays until custody has deleted the bytes.",
  ],
]);

export const STATUS_RULES: ReadonlyMap<string, string> = new Map([
  ["draft", "An unconfirmed import: 14 days after its last step."],
  ["checking_file", "An unconfirmed import: 14 days after its last step."],
  ["ready_to_review", "An unconfirmed import: 14 days after its last step."],
  ["importing", "In use: its staging stays until the import has ended."],
  ["done", "Its staging: 30 days after it finished."],
  ["needs_attention", "Its staging: 30 days after it finished."],
]);

export const REVIEWED_RULES = {
  version: 1,
  digest: "34fa4bace2bd52418c1873aa563388fb82b95f86f41c322aedd4023d1156a153",
} as const;
