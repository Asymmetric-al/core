import { z } from "zod";

import { readAllAfterId } from "../shared/read-all-pages";
import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";

import type { RequestSessionClient } from "../shared/request-session-client";

export type WorkflowSummaryState =
  | "dispatching"
  | "processing"
  | "retrying"
  | "action_required"
  | "handed_off"
  | "unconfirmed"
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
  routingReviewPending?: true;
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

function isRoutingOutcome(
  state: WorkflowSummaryState | undefined,
): state is "completed" | "action_required" {
  return state === "completed" || state === "action_required";
}

function isInboundEmailRun(summary: WorkflowRunSummary) {
  return (
    summary.productArea === "email" &&
    summary.workflowName === EMAIL_INBOUND_PROCESS_EVENT &&
    summary.subjectType === "email_inbound_message"
  );
}

export function canProjectInboundRouting(summary: WorkflowRunSummary) {
  return (
    (UNFINISHED_STATES.has(summary.state) || isRoutingOutcome(summary.state)) &&
    isInboundEmailRun(summary)
  );
}

export function projectInboundRoutingFailure(
  summary: WorkflowRunSummary,
  inbound: Awaited<ReturnType<typeof loadInboundEmailOutcomes>>,
): WorkflowRunSummary {
  const { subjectId, dispatchRequestId } = summary;

  if (
    !canProjectInboundRouting(summary) ||
    (inbound.failedDispatches.get(subjectId) !== dispatchRequestId &&
      !inbound.failedRuns.has(dispatchRequestId))
  ) {
    return summary;
  }

  const state = inbound.outcomes.get(subjectId);
  const winner = inbound.winners.get(subjectId);

  if (winner === dispatchRequestId && isRoutingOutcome(state)) {
    return { ...summary, state, lastErrorCode: null };
  }

  if (
    !winner &&
    !inbound.handedOff.has(dispatchRequestId) &&
    (isRoutingOutcome(summary.state) || isRoutingOutcome(state))
  ) {
    return {
      ...summary,
      state: "unconfirmed",
      lastErrorCode: null,
      ...(state === "action_required" && {
        routingReviewPending: true as const,
      }),
    };
  }

  return {
    ...summary,
    state: "failed",
    lastErrorCode: "inbound_routing_failed",
  };
}

const settlementIds = {
  inboundEmailId: z.guid(),
  dispatchRequestId: z.guid(),
};

const settlementSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    ...settlementIds,
    outcome: z.literal("completed"),
    supportMessageId: z.string().min(1),
  }),
  z.strictObject({
    ...settlementIds,
    outcome: z.literal("action_required"),
    routingReviewId: z.string().min(1),
  }),
]);

const failureIds = z.object({
  inboundEmailId: z.guid(),
  dispatchRequestId: z.string().min(1),
});

const routingAuditSchema = z.discriminatedUnion("verb", [
  z.object({ verb: z.literal("inbound_routing_failed"), metadata: failureIds }),
  z.object({
    verb: z.literal("inbound_routing_retry_requested"),
    metadata: failureIds,
  }),
  z.object({
    verb: z.literal("inbound_routing_settled"),
    metadata: settlementSchema,
  }),
]);

async function readRoutingAudit(
  client: RequestSessionClient,
  tenantId: string,
  subjectIds: string[],
  since: string,
) {
  return await readAllAfterId(async (afterId, pageSize) => {
    const page = client
      .from("support_audit_log")
      .select("id, verb, metadata")
      .eq("tenant_id", tenantId)
      .is("conversation_id", null)
      .gte("created_at", since)
      .in("verb", [
        "inbound_routing_failed",
        "inbound_routing_retry_requested",
        "inbound_routing_settled",
      ])
      .in("metadata->>inboundEmailId", subjectIds)
      .order("id")
      .limit(pageSize);

    const { data, error } = await (afterId ? page.gt("id", afterId) : page);

    if (error) {
      throw new Error("workflow_summaries_failed: support_audit_log");
    }

    return { data, error: null };
  });
}

const WITHDRAWN_MESSAGE = "withdrawn";

async function readInboundEmails(
  client: RequestSessionClient,
  tenantId: string,
  subjectIds: string[],
) {
  const { data, error } = await client
    .from("email_inbound_messages")
    .select(
      "id, body_retrieval_status, support_message_id, routing_failure_dispatch_id",
    )
    .eq("tenant_id", tenantId)
    .in("id", subjectIds);

  if (error) {
    throw new Error("workflow_summaries_failed: email_inbound_messages");
  }

  const emails = data ?? [];

  const linked = emails.flatMap((row) =>
    row.support_message_id && row.support_message_id !== WITHDRAWN_MESSAGE
      ? [row.support_message_id]
      : [],
  );

  const messageSubjects = new Map<string, string | null>();

  if (linked.length > 0) {
    const messages = await client
      .from("support_messages")
      .select("id, inbound_email_id")
      .eq("tenant_id", tenantId)
      .in("id", linked);

    if (messages.error) {
      throw new Error("workflow_summaries_failed: support_messages");
    }

    for (const message of messages.data ?? []) {
      messageSubjects.set(message.id, message.inbound_email_id);
    }
  }

  return { emails, messageSubjects };
}

export async function loadInboundEmailOutcomes(
  client: RequestSessionClient,
  tenantId: string,
  subjectIds: string[],
  audit?: { since: string; runs: WorkflowRunSummary[] },
) {
  const outcomes: OutcomeBySubjectId = new Map();
  const failedDispatches = new Map<string, string | null>();
  const failedRuns = new Set<string>();
  const handedOff = new Set<string>();
  const winners = new Map<string, string | null>();
  const withdrawn = new Set<string>();

  const result = {
    outcomes,
    failedDispatches,
    failedRuns,
    handedOff,
    winners,
    withdrawn,
  };

  if (subjectIds.length === 0) {
    return result;
  }

  const [reviewResult, history] = await Promise.all([
    client
      .from("support_inbound_routing_reviews")
      .select("id, inbound_email_id")
      .eq("tenant_id", tenantId)
      .eq("status", "pending")
      .in("inbound_email_id", subjectIds),
    audit ? readRoutingAudit(client, tenantId, subjectIds, audit.since) : [],
  ]);

  if (reviewResult.error) {
    throw new Error(
      "workflow_summaries_failed: support_inbound_routing_reviews",
    );
  }

  const reviewIds = new Map(
    (reviewResult.data ?? []).map((review) => [
      review.inbound_email_id,
      review.id,
    ]),
  );

  const { emails, messageSubjects } = await readInboundEmails(
    client,
    tenantId,
    subjectIds,
  );

  const currentIds = new Map<string, string>();
  const missing: string[] = [];

  for (const row of emails) {
    if (row.support_message_id === WITHDRAWN_MESSAGE) {
      withdrawn.add(row.id);
      continue;
    }

    failedDispatches.set(row.id, row.routing_failure_dispatch_id);

    const reviewId = reviewIds.get(row.id);

    if (row.support_message_id) {
      outcomes.set(row.id, "completed");

      if (messageSubjects.get(row.support_message_id) === row.id) {
        currentIds.set(row.id, row.support_message_id);
      } else if (!messageSubjects.has(row.support_message_id)) {
        missing.push(row.id);
      }
    } else if (reviewIds.has(row.id)) {
      // Held for tenant routing review: the one state in the pipeline that
      // needs a person must never look like routine progress.
      outcomes.set(row.id, "action_required");

      if (reviewId) {
        currentIds.set(row.id, reviewId);
      }
    } else if (row.body_retrieval_status === "failed") {
      outcomes.set(row.id, "failed");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  if (missing.length > 0) {
    const { data, error } = await client
      .from("email_inbound_messages")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("support_message_id", WITHDRAWN_MESSAGE)
      .in("id", missing);

    if (error) {
      throw new Error("workflow_summaries_failed: email_inbound_messages");
    }

    for (const row of data ?? []) {
      withdrawn.add(row.id);
    }
  }

  const runs = new Map(audit?.runs.map((run) => [run.dispatchRequestId, run]));

  for (const row of history) {
    const parsed = routingAuditSchema.safeParse(row);

    if (!parsed.success) {
      continue;
    }

    const { verb, metadata } = parsed.data;
    const { inboundEmailId, dispatchRequestId } = metadata;
    const run = runs.get(dispatchRequestId);

    if (run && (!isInboundEmailRun(run) || run.subjectId !== inboundEmailId)) {
      continue;
    }

    if (verb === "inbound_routing_failed") {
      failedRuns.add(dispatchRequestId);
      continue;
    }

    if (verb === "inbound_routing_retry_requested") {
      handedOff.add(dispatchRequestId);
      continue;
    }

    const settledId =
      metadata.outcome === "completed"
        ? metadata.supportMessageId
        : metadata.routingReviewId;

    if (
      metadata.outcome !== outcomes.get(inboundEmailId) ||
      settledId !== currentIds.get(inboundEmailId)
    ) {
      continue;
    }

    const previous = winners.get(inboundEmailId);

    winners.set(
      inboundEmailId,
      previous === undefined || previous === dispatchRequestId
        ? dispatchRequestId
        : null,
    );
  }

  return result;
}
