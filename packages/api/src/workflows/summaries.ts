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

function isInboundEmailRun(summary: WorkflowRunSummary) {
  return (
    summary.workflowName === EMAIL_INBOUND_PROCESS_EVENT &&
    summary.subjectType === "email_inbound_message"
  );
}

export function canProjectInboundRouting(summary: WorkflowRunSummary) {
  return (
    (UNFINISHED_STATES.has(summary.state) ||
      MESSAGE_STATES.has(summary.state)) &&
    isInboundEmailRun(summary)
  );
}

function settledByLaterRun(
  summary: WorkflowRunSummary,
  runs: WorkflowRunSummary[],
  settledAt: string | undefined,
) {
  if (settledAt === undefined) {
    return false;
  }

  const created = Date.parse(summary.createdAt);
  const settled = Date.parse(settledAt);

  return runs.some((run) => {
    const started = Date.parse(run.createdAt);

    return (
      isInboundEmailRun(run) &&
      run.subjectId === summary.subjectId &&
      started > created &&
      started <= settled
    );
  });
}

export function projectInboundRoutingFailure(
  summary: WorkflowRunSummary,
  inbound: Awaited<ReturnType<typeof loadInboundEmailOutcomes>>,
  runs: WorkflowRunSummary[],
): WorkflowRunSummary {
  if (!canProjectInboundRouting(summary)) {
    return summary;
  }

  const failed = {
    ...summary,
    state: "failed" as const,
    lastErrorCode: "inbound_routing_failed",
  };

  const failedRouting =
    inbound.failedDispatches.get(summary.subjectId) ===
      summary.dispatchRequestId ||
    inbound.failedRuns.get(summary.dispatchRequestId) === summary.subjectId;

  if (!failedRouting) {
    return summary;
  }

  const state = UNFINISHED_STATES.has(summary.state)
    ? inbound.outcomes.get(summary.subjectId)
    : summary.state;

  if (state !== "completed" && state !== "action_required") {
    return failed;
  }

  const settledAt = inbound.settledAt[state].get(summary.subjectId);

  return settledByLaterRun(summary, runs, settledAt)
    ? failed
    : { ...summary, state };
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

  const settledAt = {
    completed: new Map<string, string>(),
    action_required: new Map<string, string>(),
  };

  if (subjectIds.length === 0) {
    return { outcomes, failedDispatches, failedRuns, settledAt };
  }

  const [emailResult, reviewResult, messageResult, auditResult] =
    await Promise.all([
      client
        .from("email_inbound_messages")
        .select(
          "id, body_retrieval_status, support_message_id, routing_failure_dispatch_id",
        )
        .eq("tenant_id", tenantId)
        .in("id", subjectIds),
      client
        .from("support_inbound_routing_reviews")
        .select("inbound_email_id, created_at")
        .eq("tenant_id", tenantId)
        .eq("status", "pending")
        .in("inbound_email_id", subjectIds),
      client
        .from("support_messages")
        .select("id, created_at")
        .eq("tenant_id", tenantId)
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

  if (messageResult.error) {
    throw new Error("workflow_summaries_failed: support_messages");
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

  for (const review of reviewResult.data ?? []) {
    settledAt.action_required.set(review.inbound_email_id, review.created_at);
  }

  const messagesCreatedAt = new Map(
    (messageResult.data ?? []).map((message) => [
      message.id,
      message.created_at,
    ]),
  );

  for (const row of emailResult.data ?? []) {
    failedDispatches.set(row.id, row.routing_failure_dispatch_id);

    if (row.support_message_id) {
      const deliveredAt = messagesCreatedAt.get(row.support_message_id);

      outcomes.set(row.id, "completed");

      if (deliveredAt) {
        settledAt.completed.set(row.id, deliveredAt);
      }
    } else if (settledAt.action_required.has(row.id)) {
      // Held for tenant routing review: the one state in the pipeline that
      // needs a person must never look like routine progress.
      outcomes.set(row.id, "action_required");
    } else if (row.body_retrieval_status === "failed") {
      outcomes.set(row.id, "failed");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  return { outcomes, failedDispatches, failedRuns, settledAt };
}
