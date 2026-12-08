import { type AuthenticatedContext } from "@asym/auth/context";
import { type getAdminClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";

import { withPlatformOperation } from "../../shared/with-operation";
import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
  type WorkflowNotificationOverrides,
} from "../../workflows/notification-policy";
import { summarizeWorkflowRuns } from "../../workflows/summaries";

import type { WorkflowSummariesAnswer } from "./summaries-answers";

async function loadOverrides(
  client: NonNullable<ReturnType<typeof getAdminClient>["client"]>,
  tenantId: string,
): Promise<WorkflowNotificationOverrides> {
  const { data, error } = await client
    .from("workflow_notification_policies")
    .select("overrides")
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error)
    throw new Error(
      "workflow_summaries_failed: workflow_notification_policies",
    );

  return (data?.overrides ?? {}) as WorkflowNotificationOverrides;
}

/**
 * Mission Control workflow run summaries: product-owned status with
 * notification levels. No raw Inngest step logs, secrets, provider
 * internals, signed URLs, stack traces, or cross-tenant details.
 */
export const GET = withPlatformOperation(
  async ({ supabaseAdmin, auth }) => {
    const ctx = auth as AuthenticatedContext;

    const overrides = await loadOverrides(supabaseAdmin, ctx.tenantId);
    const summaries = await summarizeWorkflowRuns(supabaseAdmin, ctx.tenantId);

    // One policy evaluation per row, reused for both display and counts.
    const withNotifications = summaries.map((summary) => ({
      ...summary,
      notification: evaluateWorkflowNotification(summary, overrides),
    }));

    return NextResponse.json({
      summaries: withNotifications,
      counts: countWorkflowNotifications(
        withNotifications.map((summary) => summary.notification),
      ),
    } satisfies WorkflowSummariesAnswer);
  },
  { capability: "admin.dashboard.access" },
);
