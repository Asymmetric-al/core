export const RECORD_FAMILIES = [
  "people",
  "gift_batches",
  "website",
  "giving_history",
  "recurring_tail",
  "records",
  "created_fields",
  "retired_designations",
  "protections",
] as const;

export type RecordFamily = (typeof RECORD_FAMILIES)[number];

export const REVERSAL_BUCKETS = ["now", "owner", "stays"] as const;

export type ReversalBucket = (typeof REVERSAL_BUCKETS)[number];
