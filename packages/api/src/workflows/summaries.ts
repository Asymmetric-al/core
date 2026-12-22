import type { getAdminClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import { workflowDispatchRequestRowSchema } from "./ledger";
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

/**
 * The exact ledger columns a summary needs. The wide row also carries
 * last_error_message, event_ids, and the context jsonb — none of which may
 * reach staff summaries, so they are never selected in the first place.
 */
const SUMMARY_LEDGER_COLUMNS =
  "id, product_area, workflow_name, subject_type, subject_id, status, dispatch_attempts, last_error_code, created_at, dispatched_at";

const summaryFields = workflowDispatchRequestRowSchema.pick({
  id: true,
  product_area: true,
  workflow_name: true,
  subject_type: true,
  subject_id: true,
  status: true,
  dispatch_attempts: true,
  last_error_code: true,
  created_at: true,
  dispatched_at: true,
});

const postgresDate = z.date().transform((date) => date.toISOString());

const summaryLedgerRowSchema = summaryFields.extend({
  created_at: summaryFields.shape.created_at.or(postgresDate),
  dispatched_at: summaryFields.shape.dispatched_at.or(postgresDate),
});

type SummaryLedgerRow = z.infer<typeof summaryLedgerRowSchema>;

function dispatchStateFor(row: SummaryLedgerRow): WorkflowSummaryState {
  if (row.status === "dead_letter") {
    return "dead_letter";
  }

  if (row.status === "failed") {
    return "retrying";
  }

  if (row.status === "pending") {
    return "dispatching";
  }

  return row.status === "dispatched" ? "handed_off" : "processing";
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

async function loadDonationSagaOutcomes(
  client: SummariesClient,
  tenantId: string,
  subjectIds: string[],
): Promise<OutcomeBySubjectId> {
  const outcomes: OutcomeBySubjectId = new Map();

  if (subjectIds.length === 0) {
    return outcomes;
  }

  const { data, error } = await client
    .from("donation_saga_outbox")
    .select("id, status")
    .eq("tenant_id", tenantId)
    .in("id", subjectIds);

  if (error) {
    throw new Error("workflow_summaries_failed: donation_saga_outbox");
  }

  for (const row of data ?? []) {
    const status = row.status;

    if (status === "completed") {
      outcomes.set(row.id, "completed");
    } else if (status === "dead_letter") {
      outcomes.set(row.id, "dead_letter");
    } else if (status === "failed") {
      outcomes.set(row.id, "retrying");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  return outcomes;
}

async function loadStripeEventOutcomes(
  client: SummariesClient,
  tenantId: string,
  subjectIds: string[],
): Promise<OutcomeBySubjectId> {
  const outcomes: OutcomeBySubjectId = new Map();

  if (subjectIds.length === 0) {
    return outcomes;
  }

  const { data, error } = await client
    .from("stripe_raw_events")
    .select("id, processing_status")
    .eq("tenant_id", tenantId)
    .in("id", subjectIds);

  if (error) {
    throw new Error("workflow_summaries_failed: stripe_raw_events");
  }

  for (const row of data ?? []) {
    const status = row.processing_status;

    if (status === "processed" || status === "ignored") {
      outcomes.set(row.id, "completed");
    } else if (status === "dead_letter") {
      outcomes.set(row.id, "dead_letter");
    } else if (status === "failed") {
      outcomes.set(row.id, "retrying");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  return outcomes;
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

export interface SummarizeWorkflowRunsOptions {
  limit?: number;
}

/**
 * Workflow Run Summary Projector: project the tenant's recent dispatch
 * requests into staff-facing summaries. Handoff state comes from the
 * dispatch ledger; run outcomes come from the authoritative product records
 * (donation saga rows, stored Stripe events, inbound email records) — never
 * from a mirror of Inngest step logs.
 */
export async function summarizeWorkflowRuns(
  client: SummariesClient,
  tenantId: string,
  options: SummarizeWorkflowRunsOptions = {},
): Promise<WorkflowRunSummary[]> {
  const limit = options.limit ?? 50;

  const { data, error } = await client
    .from("workflow_dispatch_requests")
    .select(SUMMARY_LEDGER_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`workflow_summaries_failed: ${error.message}`);
  }

  const rows = z.array(summaryLedgerRowSchema).parse(data ?? []);

  const subjectIdsByType = new Map<string, string[]>();

  for (const row of rows) {
    if (
      row.status !== "dispatched" &&
      !(
        row.subject_type === "email_inbound_message" &&
        row.workflow_name === EMAIL_INBOUND_PROCESS_EVENT &&
        row.status !== "dead_letter"
      )
    ) {
      continue;
    }

    const list = subjectIdsByType.get(row.subject_type) ?? [];
    list.push(row.subject_id);
    subjectIdsByType.set(row.subject_type, list);
  }

  const [sagaOutcomes, stripeOutcomes, inboundOutcomes] = await Promise.all([
    loadDonationSagaOutcomes(
      client,
      tenantId,
      subjectIdsByType.get("donation_saga_outbox") ?? [],
    ),
    loadStripeEventOutcomes(
      client,
      tenantId,
      subjectIdsByType.get("stripe_raw_event") ?? [],
    ),
    loadInboundEmailOutcomes(
      client,
      tenantId,
      subjectIdsByType.get("email_inbound_message") ?? [],
    ),
  ]);

  return rows.map((row) => {
    let state = dispatchStateFor(row);

    if (row.status === "dispatched") {
      let outcome: WorkflowSummaryState | undefined;

      switch (row.subject_type) {
        case "donation_saga_outbox": {
          outcome = sagaOutcomes.get(row.subject_id);
          break;
        }

        case "stripe_raw_event": {
          outcome = stripeOutcomes.get(row.subject_id);
          break;
        }

        case "email_inbound_message": {
          outcome = inboundOutcomes.outcomes.get(row.subject_id);
          break;
        }

        default: {
          outcome = undefined;
          break;
        }
      }

      if (outcome) {
        state = outcome;
      }
    }

    return projectInboundRoutingFailure(
      {
        dispatchRequestId: row.id,
        productArea: row.product_area,
        workflowName: row.workflow_name,
        subjectType: row.subject_type,
        subjectId: row.subject_id,
        state,
        attempts: row.dispatch_attempts,
        lastErrorCode: row.last_error_code,
        createdAt: row.created_at,
        dispatchedAt: row.dispatched_at,
      },
      inboundOutcomes,
    );
  });
}
