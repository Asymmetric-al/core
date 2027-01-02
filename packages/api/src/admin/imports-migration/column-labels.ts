import { offeredBlankTokens } from "@asym/lib/import/cells";

export const PROPOSED_AS = ["same_name", "remembered", "suggested"] as const;

export type ProposedAs = (typeof PROPOSED_AS)[number];

export type ColumnLabel = ProposedAs | "chosen";

export const LEFT_OUT_REASONS = [
  "not_needed",
  "no_field",
  "not_sure",
  "cannot_edit",
] as const;

export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];

export const COLUMN_MODES = ["fill_empty", "replace", "ignore"] as const;

export type ColumnMode = (typeof COLUMN_MODES)[number];

export const CLEAR_ACTIONS = ["add", "confirm", "take_back"] as const;

export type ClearAction = (typeof CLEAR_ACTIONS)[number];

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

export const sameToken = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

export const hasToken = (tokens: readonly string[], token: string) =>
  tokens.some((each) => sameToken(each, token));

export function repeatedRestrictions<T>(
  columns: readonly T[],
  keyOf: (column: T) => string | null | undefined,
): readonly T[][] {
  const groups = new Map<string, T[]>();

  for (const column of columns) {
    const key = keyOf(column);

    if (key !== undefined && key !== null) {
      const group = groups.get(key) ?? [];
      group.push(column);
      groups.set(key, group);
    }
  }

  return [...groups.values()].filter((group) => group.length > 1);
}

export function columnReference(column: number, header: string): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let name = "";

  for (let n = column; n > 0; n = Math.floor((n - 1) / letters.length)) {
    name = letters.charAt((n - 1) % letters.length) + name;
  }

  return `${name} (${header})`;
}
