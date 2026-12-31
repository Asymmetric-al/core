export const WITHOUT_A_SOURCE: ReadonlyMap<string, string> = new Map();

export const IN_CUSTODY: ReadonlyMap<string, string> = new Map([
  [
    "uploads",
    "The store must confirm that the bytes are gone before an upload can be deleted or logged.",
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
    "imports_migration_left_out_fields",
    "Only a confirmed import has them, and the row of a confirmed import is never deleted.",
  ],
  [
    "imports_migration_uploads",
    "It stops no deletion: deleting a draft empties the reference (ON DELETE SET NULL). The row stays until custody has deleted the bytes.",
  ],
]);

export const STATUS_RULES: ReadonlyMap<string, string> = new Map([
  [
    "draft",
    "An unconfirmed import: 14 days after its last step or change of name.",
  ],
  [
    "checking_file",
    "An unconfirmed import: 14 days after its last step or change of name.",
  ],
  [
    "ready_to_review",
    "An unconfirmed import: 14 days after its last step or change of name.",
  ],
  [
    "waiting_to_start",
    "In use: its staging stays until the import has started and ended.",
  ],
  ["importing", "In use: its staging stays until the import has ended."],
  ["stopping", "In use: its staging stays until the import has ended."],
  [
    "failed",
    "Nothing of it was written. Its staging and its held rows: 30 days after it failed.",
  ],
  [
    "stopped",
    "Nothing of it was written. Its staging and its held rows: 30 days after it stopped.",
  ],
  ["done", "Its staging: 30 days after it finished."],
  ["needs_attention", "Its staging: 30 days after it finished."],
]);

export const REVIEWED_RULES = {
  version: 10,
  digest: "12b754b42d7bd460d8f9bf553e8cc96d5f06a6dc07680dfa8a1d68157b584308",
} as const;
