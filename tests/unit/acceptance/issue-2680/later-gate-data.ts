import {
  ownMinistryEntries,
  reviewedOwnMinistryHelpers,
} from "../../../../scripts/verify/command-entry-boundaries.mjs";

type GateFailure = {
  code: string;
  table?: string;
  function?: string;
  detail?: string;
};

const CHILD_TABLES = [
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
] as const;

const MAIL_POLICIES_ADDED_IN_20261229010000 = [
  "contribution_receipt_snapshots",
  "email_send_logs",
  "tenant_email_settings",
];
export const REVIEW_LATER = [
  ...MAIL_POLICIES_ADDED_IN_20261229010000.map(
    (table) => `NO_POLICY_UNLISTED|${table}|`,
  ),
  ...[
    ...Object.keys(reviewedOwnMinistryHelpers),
    ...ownMinistryEntries.map((entry: { function: string }) => entry.function),
  ].map((signature) => `COMMAND_EXCEPTION_UNREVIEWED|${signature}`),
  ...CHILD_TABLES.map(
    (table) => `PARENT_SCOPED_POLICY_NOT_PINNED|${table}|tanstack browser read`,
  ),
  "TENANT_CONDITION_MISSING|posts|tanstack browser read",
  "TENANT_CONDITION_MISSING|locations|tanstack browser read",
  "STALE_HAS_POLICY|locations|",
].sort();

export function reviewKey(failure: GateFailure) {
  if (failure.function) return `${failure.code}|${failure.function}`;
  const policy = /policy "([^"]+)"/.exec(failure.detail ?? "")?.[1] ?? "";
  return `${failure.code}|${failure.table ?? ""}|${policy}`;
}

export function reviewLater(failure: GateFailure) {
  return REVIEW_LATER.includes(reviewKey(failure));
}
