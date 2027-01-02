import { NextResponse } from "next/server";
import { z } from "zod";

import { reportOperationFailure } from "../../shared/http-errors";
import { preserveDataApiErrors } from "../../shared/request-session-client";
import type { OperationContext } from "../../shared/with-operation";
import { withOperation } from "../../shared/with-operation";
import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
} from "../../workflows/notification-policy";
import type { WorkflowNotificationOverrides } from "../../workflows/notification-policy";
import {
  canProjectInboundRouting,
  deferNonRefusal,
  summaryRows,
  loadInboundEmailOutcomes,
  projectInboundRoutingFailure,
  SUPPORT_MAIL_LET_IN,
} from "../../workflows/summaries";

import type { WorkflowRunSummary } from "../../workflows/summaries";
import type {
  InboundProcessingIssue,
  UnreadMailReason,
  WorkflowSummariesAnswer,
} from "./summaries-answers";
import { unreadMailReasons } from "./summaries-answers";
import type { RequestSessionClient } from "../../shared/request-session-client";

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
    "needs_attention",
    "stopped",
    "completed",
    "failed",
    "dead_letter",
  ]),
  attempts: z.number().int().nonnegative(),
  last_error_code: z.string().nullable(),
  created_at: z.string(),
  dispatched_at: z.string().nullable(),
});

const SUBJECTS_WITH_A_RECORDED_OUTCOME = new Set([
  "import",
  "import_reversal",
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
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_in_setup",
    state: "on_hold",
    reason:
      "Its address is still being set up. Support can take it in for up to 14 days from first receipt.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: SUPPORT_MAIL_LET_IN,
    from: "action_required",
    state: "on_hold",
    reason:
      "It names an address that an administrator sets up for Support. Once that address is live, an administrator can let this email in where the address is shown in the inbox settings.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_setup_ended",
    state: "on_hold",
    reason: "The setup of its address was canceled. Set it up again.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_address_unknown",
    state: "on_hold",
    reason: "No inbox has the exact address it came to.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_several_inboxes",
    state: "on_hold",
    reason: "Several inboxes claim the address it came to.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_address_unclear",
    state: "on_hold",
    reason: "It isn’t certain which address it came to.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_not_delivered",
    state: "on_hold",
    reason:
      "Delivery stopped after five failed attempts. The message expires 14 days after first receipt. Ask the sender to write again.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_check",
    state: "not_needed",
    reason: "Test mail from an address setup. Nobody needs to answer it.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_confirmation",
    state: "not_needed",
    reason:
      "Google asks to confirm a forwarding. The setup of the address shows its code.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_repeat",
    state: "not_needed",
    reason: "Support already has this email.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_expired_paused",
    state: "expired",
    reason:
      "Your organization was paused when the message expired 14 days after first receipt. Its text was deleted.",
  },
  {
    workflowName: "email/inbound-email.process.requested",
    code: "support_mail_expired",
    state: "expired",
    reason:
      "The message expired 14 days after first receipt. Support can no longer take it in.",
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

function finishedRunMarker(summary: WorkflowRunSummary) {
  return FINISHED_RUN_MARKERS.find(
    (marker) =>
      summary.state === (marker.from ?? "processing") &&
      marker.workflowName === summary.workflowName &&
      marker.code === summary.lastErrorCode,
  );
}

const workflowNotificationOverridesSchema = z.object({
  urgentOnRetry: z.array(z.string()).optional(),
  muteFailed: z.array(z.string()).optional(),
});

async function loadOverrides(
  client: RequestSessionClient,
  tenantId: string,
): Promise<WorkflowNotificationOverrides> {
  const result = await client
    .from("workflow_notification_policies")
    .select("overrides")
    .eq("tenant_id", tenantId);

  const policies = summaryRows(result, "workflow_notification_policies");

  if (policies.length > 1) {
    throw new Error(
      "workflow_summaries_failed: workflow_notification_policies",
    );
  }

  const parsed = workflowNotificationOverridesSchema.safeParse(
    policies[0]?.overrides ?? {},
  );

  return parsed.success ? parsed.data : {};
}

const issuePageSchema = z.array(
  z.object({
    inbound_email_id: z.guid(),
    failed_dispatch_id: z.guid(),
    retry_kind: z.enum(["body", "routing"]),
  }),
);

async function readUnreadReasons(
  client: RequestSessionClient,
  tenantId: string,
  inboundEmailIds: string[],
) {
  if (inboundEmailIds.length === 0) {
    return new Map<string, UnreadMailReason>();
  }

  const result = await client.rpc("admin_unread_mail_reasons", {
    p_tenant_id: tenantId,
    p_inbound_email_ids: inboundEmailIds,
  });

  const rows = unreadMailReasons.parse(
    summaryRows(result, "reasons for unread mail"),
  );

  return new Map(
    rows.map(({ inbound_email_id: id, reason }) => [id, reason] as const),
  );
}

async function loadInboundIssues(
  client: RequestSessionClient,
  tenantId: string,
) {
  const issues: InboundProcessingIssue[] = [];
  let after: string | null = null;

  for (;;) {
    const result = await client.rpc("admin_inbound_processing_issues", {
      p_tenant_id: tenantId,
      p_after_id: after,
    });

    const page = issuePageSchema.parse(
      summaryRows(result, "inbound processing issues"),
    );

    for (const row of page) {
      if (after !== null && row.inbound_email_id <= after) {
        throw new Error("workflow_summaries_failed: inbound issue order");
      }

      after = row.inbound_email_id;
    }

    const reasons = await readUnreadReasons(
      client,
      tenantId,
      page.flatMap((row) =>
        row.retry_kind === "body" ? [row.inbound_email_id] : [],
      ),
    );

    issues.push(
      ...page.map((row) => ({
        inboundEmailRowId: row.inbound_email_id,
        failedDispatchRequestId: row.failed_dispatch_id,
        kind: row.retry_kind,
        reason: reasons.get(row.inbound_email_id),
      })),
    );

    if (page.length < 100) {
      return issues;
    }
  }
}

async function readPage(
  client: RequestSessionClient,
  tenantId: string,
  withdrawn?: ReadonlySet<string>,
) {
  const result = await client.rpc("admin_workflow_run_summaries");

  const runs = z
    .array(summaryRowSchema)
    .safeParse(summaryRows(result, "run summaries"));

  if (!runs.success) {
    throw new Error("workflow_summaries_failed: run summaries");
  }

  const summaries = runs.data.map((row) => ({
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

  const inbound = await deferNonRefusal(
    loadInboundEmailOutcomes(
      client,
      tenantId,
      [...new Set(projected.map((row) => row.subjectId))],
      oldest && {
        since: oldest.createdAt,
        runs: summaries,
      },
    ),
  );

  const candidates = new Set(projected);
  const retained: WorkflowRunSummary[] = [];
  let unavailable: Error | undefined;

  for (const row of summaries) {
    if (!candidates.has(row)) {
      retained.push(row);
    } else if (
      inbound instanceof Error ||
      inbound.unavailable.has(row.subjectId)
    ) {
      unavailable =
        inbound instanceof Error
          ? inbound
          : inbound.unavailable.get(row.subjectId);

      if (finishedRunMarker(row)) {
        retained.push(row);
      }
    } else {
      const run = projectInboundRoutingFailure(row, inbound);
      const code = inbound.kept.get(run.subjectId);

      retained.push(
        code &&
          run.state ===
            (code === SUPPORT_MAIL_LET_IN ? "action_required" : "processing") &&
          !finishedRunMarker(run)
          ? { ...run, lastErrorCode: code }
          : run,
      );
    }
  }

  return {
    summaries: retained,
    routingUnavailable: unavailable ? (true as const) : undefined,
    routingError: unavailable,
    withdrawn: inbound instanceof Error ? undefined : inbound.withdrawn,
    hidden: inbound instanceof Error ? undefined : inbound.hidden,
  };
}

async function loadSummaries(client: RequestSessionClient, tenantId: string) {
  const page = await readPage(client, tenantId);

  if ((page.withdrawn?.size ?? 0) === 0 && (page.hidden?.size ?? 0) === 0) {
    return page;
  }

  const refreshed = await readPage(client, tenantId, page.withdrawn);

  if (refreshed.withdrawn && refreshed.withdrawn.size > 0) {
    throw new Error("workflow_summaries_failed: run summaries");
  }

  return refreshed;
}

/**
 * Mission Control workflow run summaries: product-owned status with
 * notification levels. No raw Inngest step logs, secrets, provider
 * internals, signed URLs, stack traces, or cross-tenant details.
 */
export async function readWorkflowSummaries({
  sessionClient,
  auth,
  request,
  requestId,
}: OperationContext) {
  preserveDataApiErrors(request);
  const overrides = await loadOverrides(sessionClient, auth.tenantId);

  const [page, issues] = await Promise.all([
    deferNonRefusal(loadSummaries(sessionClient, auth.tenantId)),
    deferNonRefusal(loadInboundIssues(sessionClient, auth.tenantId)),
  ]);

  if (page instanceof Error) {
    throw page;
  }

  const { summaries, routingUnavailable, routingError } = page;
  const allowPartial = request.nextUrl.searchParams.get("allowPartial") === "1";
  const hasRecoveryIssues = !(issues instanceof Error) && issues.length > 0;

  if (
    routingError &&
    summaries.length === 0 &&
    (!allowPartial || !hasRecoveryIssues)
  ) {
    throw routingError;
  }

  if (allowPartial) {
    if (routingUnavailable && routingError) {
      await reportOperationFailure(
        "admin.workflow_summaries.inbound_routing",
        routingError,
        requestId,
        200,
      );
    }

    if (issues instanceof Error) {
      await reportOperationFailure(
        "admin.workflow_summaries.inbound_recovery",
        issues,
        requestId,
        200,
      );
    }
  } else {
    if (issues instanceof Error) {
      throw issues;
    }

    if (routingUnavailable && routingError) {
      throw new Error("workflow_summaries_failed: inbound routing", {
        cause: routingError,
      });
    }
  }

  const withNotifications = summaries.map((summary) => {
    const finished = finishedRunMarker(summary);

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
    ...(issues instanceof Error
      ? { recoveryUnavailable: true as const }
      : { inboundRecovery: { tenantId: auth.tenantId, issues } }),
    summaries: withNotifications,
    routingUnavailable,
    counts: countWorkflowNotifications(
      withNotifications.map((summary) => summary.notification),
    ),
  } satisfies WorkflowSummariesAnswer);
}

export const GET = withOperation(readWorkflowSummaries, {
  capability: "admin.dashboard.access",
});
