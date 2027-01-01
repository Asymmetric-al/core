import { z } from "zod";

import { ApiHttpError } from "../shared/api-http-error";
import { readAllAfterId } from "../shared/read-all-pages";
import { EMAIL_INBOUND_PROCESS_EVENT } from "./events";

import type { RequestSessionClient } from "../shared/request-session-client";

export type WorkflowSummaryState =
  | "dispatching"
  | "processing"
  | "retrying"
  | "action_required"
  | "needs_attention"
  | "stopped"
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

export function summaryRows<T>(
  result: { data: T[] | null; status: number; error: { code: string } | null },
  source: string,
): T[] {
  if (!result.error && result.status === 200 && Array.isArray(result.data)) {
    return result.data;
  }

  if (
    result.status === 401 ||
    ["PGRST301", "PGRST302", "PGRST303"].includes(result.error?.code ?? "")
  ) {
    throw new ApiHttpError(401, "Unauthorized.");
  }

  if (result.status === 403 || result.error?.code === "42501") {
    throw new ApiHttpError(403, "Forbidden.");
  }

  throw new Error(`workflow_summaries_failed: ${source}`);
}

const routingAuditRow = z.object({
  id: z.guid(),
  verb: z.enum([
    "inbound_routing_failed",
    "inbound_routing_retry_requested",
    "inbound_routing_settled",
  ]),
  metadata: z.object({ inboundEmailId: z.guid() }),
});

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
      .in("verb", routingAuditRow.shape.verb.options)
      .in("metadata->>inboundEmailId", subjectIds)
      .order("id")
      .limit(pageSize);

    const result = await (afterId ? page.gt("id", afterId) : page);

    const data = summaryRows(result, "support_audit_log");
    let previous = afterId;

    for (const row of data) {
      const parsed = routingAuditRow.safeParse(row);

      if (
        !parsed.success ||
        !subjectIds.includes(parsed.data.metadata.inboundEmailId) ||
        (parsed.data.verb !== "inbound_routing_settled" &&
          !failureIds.safeParse(row.metadata).success) ||
        (previous !== null && row.id <= previous)
      ) {
        throw new Error("workflow_summaries_failed: support_audit_log");
      }

      previous = row.id;
    }

    return { data, error: null };
  });
}

const WITHDRAWN_MESSAGE = "withdrawn";

export async function deferNonRefusal<T>(read: PromiseLike<T>) {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ApiHttpError) {
      throw error;
    }

    return error instanceof Error
      ? error
      : new Error("workflow_summaries_failed: inbound routing");
  }
}

async function readInboundEmails(
  client: RequestSessionClient,
  tenantId: string,
  subjectIds: string[],
) {
  const result = await client
    .from("email_inbound_messages")
    .select(
      "id, body_retrieval_status, support_message_id, routing_failure_dispatch_id",
    )
    .eq("tenant_id", tenantId)
    .in("id", subjectIds);

  const emails = summaryRows(result, "email_inbound_messages");

  const linked = emails.flatMap((row) =>
    row.support_message_id && row.support_message_id !== WITHDRAWN_MESSAGE
      ? [row.support_message_id]
      : [],
  );

  const messageSubjects = new Map<string, string | null>();

  if (linked.length > 0) {
    const messages = await deferNonRefusal(
      client
        .from("support_messages")
        .select("id, inbound_email_id")
        .eq("tenant_id", tenantId)
        .in("id", linked)
        .then((rows) => summaryRows(rows, "support_messages")),
    );

    if (messages instanceof Error) {
      return { emails, messageSubjects: messages };
    }

    for (const message of messages) {
      messageSubjects.set(message.id, message.inbound_email_id);
    }
  }

  return { emails, messageSubjects };
}

export const SUPPORT_MAIL_LET_IN = "support_mail_let_in";

const keptMailSchema = z.array(
  z.object({
    id: z.guid(),
    state: z.enum([
      "held",
      "waiting",
      "check",
      "confirmation",
      "repeat",
      "expired",
    ]),
    reason: z.string().nullable(),
  }),
);

const EXPLAINED_HOLDS = new Set<string | null>([
  "in_setup",
  "setup_ended",
  "address_unknown",
  "several_inboxes",
  "not_delivered",
]);

function keptMailCode({
  state,
  reason,
}: z.infer<typeof keptMailSchema>[number]) {
  if (state === "expired" && reason === "organization_paused") {
    return "support_mail_expired_paused";
  }

  if (state !== "held") {
    return `support_mail_${state}`;
  }

  return EXPLAINED_HOLDS.has(reason)
    ? `support_mail_${reason}`
    : "support_mail_address_unclear";
}

async function readKeptMail(
  client: RequestSessionClient,
  tenantId: string,
  inboundEmailIds: string[],
) {
  const result = await client.rpc("read_support_mail_status", {
    p_tenant_id: tenantId,
    p_inbound_email_ids: inboundEmailIds,
  });

  const { data } = result;

  const kept = keptMailSchema.safeParse(
    summaryRows(
      { ...result, data: Array.isArray(data) ? data : null },
      "kept Support mail",
    ),
  );

  if (!kept.success) {
    throw new Error("workflow_summaries_failed: kept Support mail");
  }

  return kept.data;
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
  const hidden = new Set(subjectIds);
  const unavailable = new Map<string, Error>();
  const kept = new Map<string, string>();

  const result = {
    outcomes,
    failedDispatches,
    failedRuns,
    handedOff,
    winners,
    withdrawn,
    hidden,
    unavailable,
    kept,
  };

  if (subjectIds.length === 0) {
    return result;
  }

  const [pendingReviews, history] = await Promise.all([
    deferNonRefusal(
      client
        .from("support_inbound_routing_reviews")
        .select("id, inbound_email_id, reason")
        .eq("tenant_id", tenantId)
        .eq("status", "pending")
        .in("inbound_email_id", subjectIds)
        .then((reviews) =>
          summaryRows(reviews, "support_inbound_routing_reviews"),
        ),
    ),
    audit
      ? deferNonRefusal(
          readRoutingAudit(client, tenantId, subjectIds, audit.since),
        )
      : [],
  ]);

  if (pendingReviews instanceof Error) {
    throw pendingReviews;
  }

  if (history instanceof Error) {
    throw history;
  }

  const reviewIds = new Map(
    pendingReviews.map((review) => [review.inbound_email_id, review.id]),
  );

  const inSetup = new Set(
    pendingReviews
      .filter((review) => review.reason === "address_in_setup")
      .map((review) => review.inbound_email_id),
  );

  const { emails, messageSubjects } = await readInboundEmails(
    client,
    tenantId,
    subjectIds,
  );

  const currentIds = new Map<string, string>();
  const missing: string[] = [];

  for (const row of emails) {
    hidden.delete(row.id);

    if (row.support_message_id === WITHDRAWN_MESSAGE) {
      withdrawn.add(row.id);
      continue;
    }

    failedDispatches.set(row.id, row.routing_failure_dispatch_id);

    const reviewId = reviewIds.get(row.id);

    if (row.support_message_id) {
      if (messageSubjects instanceof Error) {
        unavailable.set(row.id, messageSubjects);
        continue;
      }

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

      if (inSetup.has(row.id)) {
        kept.set(row.id, SUPPORT_MAIL_LET_IN);
      }

      if (reviewId) {
        currentIds.set(row.id, reviewId);
      }
    } else if (row.body_retrieval_status === "failed") {
      outcomes.set(row.id, "failed");
    } else {
      outcomes.set(row.id, "processing");
    }
  }

  const unexplained = [...outcomes.keys()].filter(
    (id) => outcomes.get(id) === "processing",
  );

  if (unexplained.length > 0) {
    const keptMail = await deferNonRefusal(
      readKeptMail(client, tenantId, unexplained),
    );

    if (keptMail instanceof Error) {
      for (const id of unexplained) {
        unavailable.set(id, keptMail);
      }
    } else {
      for (const mail of keptMail) {
        if (mail.state !== "waiting") {
          kept.set(mail.id, keptMailCode(mail));
        }
      }
    }
  }

  if (missing.length > 0) {
    const probe = await deferNonRefusal(
      client
        .from("email_inbound_messages")
        .select("id, support_message_id")
        .eq("tenant_id", tenantId)
        .in("id", missing)
        .then((rows) => summaryRows(rows, "email_inbound_messages")),
    );

    if (probe instanceof Error) {
      for (const id of missing) {
        unavailable.set(id, probe);
      }
    } else {
      const visible = new Map(
        probe.map((row) => [row.id, row.support_message_id]),
      );

      for (const id of missing) {
        if (!visible.has(id)) {
          hidden.add(id);
        } else if (visible.get(id) === WITHDRAWN_MESSAGE) {
          withdrawn.add(id);
        }
      }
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
