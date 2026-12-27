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

const FINISHED_RUN_MARKERS = [
  {
    workflowName: "email/inbound-email.process.requested",
    code: "inbound_routing_unconfirmed",
    state: "unconfirmed",
    reason:
      "The record does not show which run delivered this email or opened its routing review.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "attachment_retry_unconfirmed_available",
    state: "unconfirmed",
    reason: "Retry outcome unknown. Attachments are available now.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "attachment_retry_unconfirmed_none",
    state: "unconfirmed",
    reason: "Retry outcome unknown. The latest check found no attachments.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "attachment_retry_unconfirmed",
    state: "unconfirmed",
    reason: "No result was recorded for this attachment retry.",
  },
  {
    workflowName: "contributions/receipt-resend.requested",
    code: "receipt_resend_unconfirmed",
    state: "unconfirmed",
    reason:
      "No result was recorded for this receipt resend. Check the gift’s receipt before sending another copy.",
  },
  {
    workflowName: "membership/invitation.requested",
    code: "invitation_closed_before_email",
    state: "not_needed",
    reason:
      "The invitation was revoked or had expired before its email was sent, so no email went out.",
  },
];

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

async function readPage(
  client: RequestSessionClient,
  tenantId: string,
  withdrawn?: ReadonlySet<string>,
) {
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

  const projected = summaries.filter(
    (row) =>
      canProjectInboundRouting(row) &&
      !withdrawn?.has(row.subjectId) &&
      z.guid().safeParse(row.subjectId).success,
  );

  const oldest = projected.at(-1);

  const inbound = await loadInboundEmailOutcomes(
    client,
    tenantId,
    [...new Set(projected.map((row) => row.subjectId))],
    oldest && {
      since: oldest.createdAt,
      runs: summaries,
    },
  );

  return { summaries, inbound };
}

async function loadSummaries(
  client: RequestSessionClient,
  tenantId: string,
): Promise<WorkflowRunSummary[]> {
  let page = await readPage(client, tenantId);

  if (page.inbound.withdrawn.size > 0) {
    page = await readPage(client, tenantId, page.inbound.withdrawn);

    if (page.inbound.withdrawn.size > 0) {
      throw new Error("workflow_summaries_failed: run summaries");
    }
  }

  return page.summaries.map((row) =>
    projectInboundRoutingFailure(row, page.inbound),
  );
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
    const finished =
      summary.state === "processing"
        ? FINISHED_RUN_MARKERS.find(
            (marker) =>
              marker.workflowName === summary.workflowName &&
              marker.code === summary.lastErrorCode,
          )
        : undefined;

    if (finished) {
      return {
        ...summary,
        state: finished.state,
        lastErrorCode: null,
        notification: { level: "visible" as const, reason: finished.reason },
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
