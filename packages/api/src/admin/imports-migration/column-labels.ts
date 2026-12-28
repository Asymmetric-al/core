import { offeredBlankTokens } from "@asym/lib/import/cells";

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

const NO = new Set(["no", "n", "false", "0"]);

export const isNo = (value: string): boolean =>
  NO.has(value.trim().toLowerCase());

const OFFERED = new Set(
  offeredBlankTokens("text").map((token) => token.toLowerCase()),
);

export const risksRestriction = (token: string): boolean =>
  !isNo(token) && !OFFERED.has(token.trim().toLowerCase());
