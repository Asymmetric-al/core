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
  version: 2,
  digest: "8bb75e0e9fc691462fef2013992b523bdf84f8e90d00b34a93ea523ce2eeb0e0",
} as const;
