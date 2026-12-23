import { NextResponse } from "next/server";
import { z } from "zod";

import type { OperationContext } from "../../shared/with-operation";
import { withOperation } from "../../shared/with-operation";
import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
} from "../../workflows/notification-policy";
import type { WorkflowNotificationOverrides } from "../../workflows/notification-policy";
import {
  canProjectInboundRouting,
  loadInboundEmailOutcomes,
  projectInboundRoutingFailure,
} from "../../workflows/summaries";

import type { WorkflowSummariesAnswer } from "./summaries-answers";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { WorkflowRunSummary } from "../../workflows/summaries";

const summaryRowSchema = z.object({
  dispatch_request_id: z.string(),
  product_area: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  state: z.enum([
    "dispatching",
    "processing",
    "retrying",
    "action_required",
    "completed",
    "failed",
    "dead_letter",
  ]),
  attempts: z.number(),
  last_error_code: z.string().nullable(),
  created_at: z.string(),
  dispatched_at: z.string().nullable(),
});

const SUBJECTS_WITH_A_RECORDED_OUTCOME = new Set([
  "donation_saga_outbox",
  "stripe_raw_event",
  "email_inbound_message",
  "membership_invitation",
  "staged_gift",
]);

const unconfirmedAttachmentReasons = new Map([
  [
    "attachment_retry_unconfirmed_available",
    "Retry outcome unknown. Attachments are available now.",
  ],
  [
    "attachment_retry_unconfirmed_none",
    "Retry outcome unknown. The latest check found no attachments.",
  ],
  [
    "attachment_retry_unconfirmed",
    "No result was recorded for this attachment retry.",
  ],
]);

const workflowNotificationOverridesSchema = z.object({
  urgentOnRetry: z.array(z.string()).optional(),
  muteFailed: z.array(z.string()).optional(),
});

async function loadOverrides(
  client: RequestSessionClient,
  tenantId: string,
): Promise<WorkflowNotificationOverrides> {
  const { data, error } = await client
    .from("workflow_notification_policies")
    .select("overrides")
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(
      "workflow_summaries_failed: workflow_notification_policies",
    );
  }

  const parsed = workflowNotificationOverridesSchema.safeParse(
    data?.overrides ?? {},
  );

  return parsed.success ? parsed.data : {};
}

async function loadSummaries(
  client: RequestSessionClient,
  tenantId: string,
): Promise<WorkflowRunSummary[]> {
  const { data, error } = await client.rpc("admin_workflow_run_summaries");

  if (error) {
    throw new Error("workflow_summaries_failed: run summaries");
  }

  const summaries = z
    .array(summaryRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      dispatchRequestId: row.dispatch_request_id,
      productArea: row.product_area,
      workflowName: row.workflow_name,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      state:
        row.state === "processing" &&
        row.dispatched_at !== null &&
        !SUBJECTS_WITH_A_RECORDED_OUTCOME.has(row.subject_type)
          ? ("handed_off" as const)
          : row.state,
      attempts: row.attempts,
      lastErrorCode: row.last_error_code,
      createdAt: row.created_at,
      dispatchedAt: row.dispatched_at,
    }));

  const ids = summaries
    .filter(
      (row) =>
        canProjectInboundRouting(row) &&
        z.guid().safeParse(row.subjectId).success,
    )
    .map((row) => row.subjectId);

  const inbound = await loadInboundEmailOutcomes(client, tenantId, ids);

  return summaries.map((row) => projectInboundRoutingFailure(row, inbound));
}

/**
 * Mission Control workflow run summaries: product-owned status with
 * notification levels. No raw Inngest step logs, secrets, provider
 * internals, signed URLs, stack traces, or cross-tenant details.
 */
export async function readWorkflowSummaries({
  sessionClient,
  auth,
}: OperationContext) {
  const overrides = await loadOverrides(sessionClient, auth.tenantId);
  const summaries = await loadSummaries(sessionClient, auth.tenantId);

  const withNotifications = summaries.map((summary) => {
    const reason =
      summary.state === "processing" &&
      summary.productArea === "email" &&
      summary.subjectType === "email_inbound_message" &&
      summary.workflowName === "email/inbound-email.process.requested" &&
      summary.lastErrorCode
        ? unconfirmedAttachmentReasons.get(summary.lastErrorCode)
        : undefined;

    if (reason) {
      return {
        ...summary,
        state: "unconfirmed",
        lastErrorCode: null,
        notification: { level: "visible" as const, reason },
      };
    }

    return {
      ...summary,
      notification: evaluateWorkflowNotification(summary, overrides),
    };
  });

  return NextResponse.json({
    summaries: withNotifications,
    counts: countWorkflowNotifications(
      withNotifications.map((summary) => summary.notification),
    ),
  } satisfies WorkflowSummariesAnswer);
}

export const GET = withOperation(readWorkflowSummaries, {
  capability: "admin.dashboard.access",
});
