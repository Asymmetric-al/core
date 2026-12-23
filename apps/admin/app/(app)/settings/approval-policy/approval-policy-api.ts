import {
  approvalPolicySettingsSchema,
  savedApprovalPolicySchema,
} from "@asym/api/admin/contribution-operations/approval-policy-answer";
import type { ApprovalPolicySettings } from "@asym/api/admin/contribution-operations/approval-policy-answer";
import { ownApiFetch } from "@asym/database/own-api";

import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";

export const APPROVAL_POLICY_QUERY_KEY = [
  "admin",
  "contribution-approval-policy",
] as const;

const PATH = "/api/admin/contribution-operations/policy";

export async function loadApprovalPolicy(signal?: AbortSignal) {
  return await readRoute(
    () => ownApiFetch(PATH, { signal }),
    approvalPolicySettingsSchema,
    {
      refused: "The approval policy couldn’t be read.",
      unread: unreadAnswer("The approval policy"),
    },
  );
}

export type ApprovalPolicyChange = Pick<
  ApprovalPolicySettings,
  | "ownershipMode"
  | "stronger"
  | "suppressed"
  | "secondApproverAmountCents"
  | "revision"
> & { reason: string; confirmed: true };

export type SavedApprovalPolicy = Pick<
  ApprovalPolicySettings,
  "ownershipMode" | "stronger" | "suppressed" | "secondApproverAmountCents"
>;

export async function saveApprovalPolicy(change: ApprovalPolicyChange) {
  return await writeRoute(
    () =>
      ownApiFetch(PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      }),
    savedApprovalPolicySchema,
    { refused: "The approval policy couldn’t be saved." },
  );
}
