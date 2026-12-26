export const PROPOSED_AS = ["same_name", "suggested"] as const;

export type ProposedAs = (typeof PROPOSED_AS)[number];

export type ColumnLabel = ProposedAs | "chosen";

export const LEFT_OUT_REASONS = [
  "not_needed",
  "no_field",
  "not_sure",
  "cannot_edit",
] as const;

export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];

const YES = new Set(["yes", "y", "true", "1", "x"]);

export const isYes = (value: string): boolean =>
  YES.has(value.trim().toLowerCase());
