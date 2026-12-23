import type { getAdminClient } from "@asym/database/supabase/admin";

import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";

type SummariesClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

export type WorkflowSummaryState =
  | "dispatching"
  | "processing"
  | "retrying"
  | "action_required"
  | "handed_off"
  | "completed"
  | "failed"
  | "dead_letter";

/**
 * Product-owned workflow run summary. The latest useful status for staff —
 * never raw Inngest step logs, secrets, provider internals, signed URLs,
 * stack traces, or cross-tenant details. Inngest keeps the detailed
 * orchestration timeline; product records stay authoritative.
 */
export interface WorkflowRunSummary {
  dispatchRequestId: string;
  productArea: string;
  workflowName: string;
  subjectType: string;
  subjectId: string;
  state: WorkflowSummaryState;
  attempts: number;
  /** Safe machine code only (e.g. workflow_dispatch_failed); never raw text. */
  lastErrorCode: string | null;
  createdAt: string;
  dispatchedAt: string | null;
}

type OutcomeBySubjectId = Map<string, WorkflowSummaryState>;

export function canProjectInboundRouting(summary: WorkflowRunSummary) {
  return (
    (summary.state === "processing" ||
      summary.state === "dispatching" ||
      summary.state === "retrying") &&
    summary.workflowName === EMAIL_INBOUND_PROCESS_EVENT &&
    summary.subjectType === "email_inbound_message"
  );
}

export function projectInboundRoutingFailure(
  summary: WorkflowRunSummary,
  inbound: Awaited<ReturnType<typeof loadInboundEmailOutcomes>>,
): WorkflowRunSummary {
  if (
    canProjectInboundRouting(summary) &&
    inbound.failedDispatches.get(summary.subjectId) ===
      summary.dispatchRequestId
  ) {
    const state = inbound.outcomes.get(summary.subjectId);

    if (state === "completed" || state === "action_required") {
      return { ...summary, state };
    }

    return {
      ...summary,
      state: "failed",
      lastErrorCode: "inbound_routing_failed",
    };
  }

  return summary;
}

export async function loadInboundEmailOutcomes(
  client: SummariesClient,
  tenantId: string,
  subjectIds: string[],
) {
  const outcomes: OutcomeBySubjectId = new Map();
  const failedDispatches = new Map<string, string | null>();

  if (subjectIds.length === 0) {
    return { outcomes, failedDispatches };
  }

  const [emailResult, reviewResult] = await Promise.all([
    client
      .from("email_inbound_messages")
      .select(
        "id, body_retrieval_status, support_message_id, routing_failure_dispatch_id",
      )
      .eq("tenant_id", tenantId)
      .in("id", subjectIds),
    client
      .from("support_inbound_routing_reviews")
      .select("inbound_email_id")
      .eq("tenant_id", tenantId)
      .eq("status", "pending")
      .in("inbound_email_id", subjectIds),
  ]);

  if (emailResult.error) {
    throw new Error("workflow_summaries_failed: email_inbound_messages");
  }

  if (reviewResult.error) {
    throw new Error(
      "workflow_summaries_failed: support_inbound_routing_reviews",
    );
  }

  const reviewHeld = new Set(
    (reviewResult.data ?? []).map((review) => review.inbound_email_id),
  );

  for (const row of emailResult.data ?? []) {
    failedDispatches.set(row.id, row.routing_failure_dispatch_id);

    if (row.support_message_id) {
      outcomes.set(row.id, "completed");
    } else if (reviewHeld.has(row.id)) {
      // Held for tenant routing review: the one state in the pipeline that
      // needs a person must never look like routine progress.
      outcomes.set(row.id, "action_required");
    } else if (row.body_retrieval_status === "failed") {
      outcomes.set(row.id, "failed");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  return { outcomes, failedDispatches };
}
