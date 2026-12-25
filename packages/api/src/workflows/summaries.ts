import type { getAdminClient } from "@asym/database/supabase/admin";
import { z } from "zod";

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

const UNFINISHED_STATES = new Set<WorkflowSummaryState>([
  "processing",
  "dispatching",
  "retrying",
]);

const MESSAGE_STATES = new Set<WorkflowSummaryState>([
  "completed",
  "action_required",
]);

export function canProjectInboundRouting(summary: WorkflowRunSummary) {
  return (
    (UNFINISHED_STATES.has(summary.state) ||
      MESSAGE_STATES.has(summary.state)) &&
    summary.workflowName === EMAIL_INBOUND_PROCESS_EVENT &&
    summary.subjectType === "email_inbound_message"
  );
}

export function projectInboundRoutingFailure(
  summary: WorkflowRunSummary,
  inbound: Awaited<ReturnType<typeof loadInboundEmailOutcomes>>,
): WorkflowRunSummary {
  if (!canProjectInboundRouting(summary)) {
    return summary;
  }

  const failed = {
    ...summary,
    state: "failed" as const,
    lastErrorCode: "inbound_routing_failed",
  };

  if (
    inbound.failedDispatches.get(summary.subjectId) ===
    summary.dispatchRequestId
  ) {
    if (!UNFINISHED_STATES.has(summary.state)) {
      return summary;
    }

    const state = inbound.outcomes.get(summary.subjectId);

    if (state === "completed" || state === "action_required") {
      return { ...summary, state };
    }

    return failed;
  }

  return inbound.failedRuns.get(summary.dispatchRequestId) === summary.subjectId
    ? failed
    : summary;
}

const routingFailureAuditSchema = z.object({
  inboundEmailId: z.string(),
  dispatchRequestId: z.string(),
});

export async function loadInboundEmailOutcomes(
  client: SummariesClient,
  tenantId: string,
  subjectIds: string[],
  failures?: { since: string; dispatchIds: string[] },
) {
  const outcomes: OutcomeBySubjectId = new Map();
  const failedDispatches = new Map<string, string | null>();
  const failedRuns = new Map<string, string>();

  if (subjectIds.length === 0) {
    return { outcomes, failedDispatches, failedRuns };
  }

  const [emailResult, reviewResult, auditResult] = await Promise.all([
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
    failures === undefined
      ? { data: [], error: null }
      : client
          .from("support_audit_log")
          .select("metadata")
          .eq("tenant_id", tenantId)
          .is("conversation_id", null)
          .eq("verb", "inbound_routing_failed")
          .gte("created_at", failures.since)
          .in("metadata->>dispatchRequestId", failures.dispatchIds),
  ]);

  if (emailResult.error) {
    throw new Error("workflow_summaries_failed: email_inbound_messages");
  }

  if (reviewResult.error) {
    throw new Error(
      "workflow_summaries_failed: support_inbound_routing_reviews",
    );
  }

  if (auditResult.error) {
    throw new Error("workflow_summaries_failed: support_audit_log");
  }

  const subjects = new Set(subjectIds);

  for (const row of auditResult.data ?? []) {
    const audit = routingFailureAuditSchema.safeParse(row.metadata);

    if (audit.success && subjects.has(audit.data.inboundEmailId)) {
      failedRuns.set(audit.data.dispatchRequestId, audit.data.inboundEmailId);
    }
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

  return { outcomes, failedDispatches, failedRuns };
}
