import type { WorkflowSummaryState } from "./summaries";

export const WORKFLOW_NOTIFICATION_LEVELS = ["urgent", "visible"] as const;

export type WorkflowNotificationLevel =
  (typeof WORKFLOW_NOTIFICATION_LEVELS)[number];

export interface WorkflowNotificationDecision {
  level: WorkflowNotificationLevel;
  reason: string;
}

/**
 * Tenant/admin adjustable knobs. The default stays quiet: routine retryable
 * failures remain visible status, never urgent alerts.
 */
export interface WorkflowNotificationOverrides {
  /** Escalate retrying states for these product areas (default none). */
  urgentOnRetry?: string[];
  /** Demote failed states for these product areas to visible (default none). */
  muteFailed?: string[];
}

const MONEY_AREAS = new Set(["donations", "giving"]);

/**
 * Workflow Notification Policy Evaluator. Defaults prioritize donor trust,
 * money integrity, tenant-wide sync health, and stuck infrastructure:
 *
 * - dead-letter anywhere is urgent (stuck infrastructure / exhausted work)
 * - failed money workflows (donations, giving) are urgent (donor trust)
 * - everything else, including routine retryable failures and inbound email
 *   held for an administrator's routing review, stays visible
 */
export function evaluateWorkflowNotification(
  input: {
    productArea: string;
    state: WorkflowSummaryState;
  },
  overrides: WorkflowNotificationOverrides = {},
): WorkflowNotificationDecision {
  if (input.state === "dead_letter") {
    return {
      level: "urgent",
      reason: "Automatic recovery is exhausted; staff review is required.",
    };
  }

  // A held inbound email waits on an administrator: no staff screen routes
  // it, so it stays visible (with who resolves it) and never counts as
  // urgent staff work.
  if (input.state === "action_required") {
    return {
      level: "visible",
      reason: "Held for routing review until an administrator routes it.",
    };
  }

  if (input.state === "needs_attention") {
    return { level: "visible", reason: "Review the results of this import." };
  }

  if (input.state === "stopped") {
    return { level: "visible", reason: "This import was stopped." };
  }

  if (input.state === "unconfirmed") {
    return {
      level: "visible",
      reason:
        "The record does not show which run delivered this email or opened its routing review.",
    };
  }

  if (input.state === "failed") {
    if (overrides.muteFailed?.includes(input.productArea)) {
      return {
        level: "visible",
        reason:
          "Failure notifications are muted for this area by tenant policy.",
      };
    }

    if (MONEY_AREAS.has(input.productArea)) {
      return {
        level: "urgent",
        reason: "A payment-related workflow failed; donor trust is affected.",
      };
    }

    return {
      level: "visible",
      reason: "The workflow failed and is visible for staff follow-up.",
    };
  }

  if (input.state === "retrying") {
    if (overrides.urgentOnRetry?.includes(input.productArea)) {
      return {
        level: "urgent",
        reason: "Tenant policy escalates retries for this area.",
      };
    }

    return {
      level: "visible",
      reason: "Routine retryable failure; automatic recovery continues.",
    };
  }

  if (input.state === "handed_off") {
    return {
      level: "visible",
      reason: "Handed off; Core records no later outcome for this run.",
    };
  }

  return { level: "visible", reason: "Normal workflow progress." };
}

export interface WorkflowNotificationCounts {
  urgent: number;
  visible: number;
}

/**
 * Counts already-evaluated decisions so callers evaluate the policy exactly
 * once per row and reuse the same decisions for both display and counting.
 */
export function countWorkflowNotifications(
  decisions: Pick<WorkflowNotificationDecision, "level">[],
): WorkflowNotificationCounts {
  const counts: WorkflowNotificationCounts = { urgent: 0, visible: 0 };

  for (const decision of decisions) {
    if (decision.level === "urgent") {
      counts.urgent += 1;
    } else {
      counts.visible += 1;
    }
  }

  return counts;
}
