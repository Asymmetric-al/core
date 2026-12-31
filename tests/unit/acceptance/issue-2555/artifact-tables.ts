export const WITHOUT_A_SOURCE: ReadonlyMap<string, string> = new Map([
  [
    "imports_migration_imports",
    "Discard keeps the import summary as evidence. Its file and rows have their own sources.",
  ],
]);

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
    "imports_migration_import_effects",
    "Only a confirmed import has effects, and the row of a confirmed import is never deleted. Their earlier values have a source of their own.",
  ],
  [
    "imports_migration_import_reversals",
    "Only a confirmed import has reversals, and the row of a confirmed import is never deleted.",
  ],
  [
    "imports_migration_reversal_items",
    "The corrections of a reversal. They hold no value and stay with the reversal of a confirmed import.",
  ],
  [
    "imports_migration_reversal_outcomes",
    "What became of a correction. It stays with the reversal of a confirmed import.",
  ],
  [
    "imports_migration_reversal_steps",
    "Who prepared, confirmed or stopped a reversal and when. It stays with the reversal of a confirmed import.",
  ],
  [
    "imports_migration_job_turns",
    "When a long job of a confirmed import waited, ran and ended. The row of a confirmed import is never deleted.",
  ],
  [
    "imports_migration_left_out_fields",
    "Only a confirmed import has them, and the row of a confirmed import is never deleted.",
  ],
  [
    "imports_migration_uploads",
    "The reference points to the retained summary. The upload stays until custody has deleted the bytes.",
  ],
  [
    "imports_migration_held_review_requests",
    "The ordered row numbers and reviewer stay with the confirmed import so a retry cannot start a second job.",
  ],
  [
    "imports_migration_held_reviews",
    "Only a confirmed import has reviews, and the row of a confirmed import is never deleted.",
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
  [
    "discarded",
    "The summary stays. Its staging and file are due once discarded.",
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
  version: 16,
  digest: "d863070e990c64edea5f291995cec5d0422535bd6dd9322bbc6453fd978a179b",
} as const;
