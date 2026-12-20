import { sweepAgedPendingContributionRefunds } from "../../admin/contribution-operations/pending-refund-sweep";
import { trimSignInWindows } from "../../identity/sign-in-limits";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";
import { runDispatchRecoveryScan } from "../recovery";

async function settleDispatchRecovery(
  client: ReturnType<typeof requireWorkflowAdminClient>,
  scan: typeof runDispatchRecoveryScan,
) {
  try {
    return {
      ok: true as const,
      value: await scan({ client }),
    };
  } catch (error) {
    return { ok: false as const, error };
  }
}

async function trimEndedSignInWindows(): Promise<void> {
  try {
    await trimSignInWindows();
  } catch {
    console.error("[auth] sign_in_windows_trim_failed");
  }
}

/**
 * Scheduled dispatch recovery scan: finds workflow dispatch requests that
 * were stored but never successfully handed to workflow orchestration and
 * retries the handoff. It repairs handoffs only — business outcomes stay
 * with product records, work claims, and provider webhooks.
 */
export function createDispatchRecoveryScan({
  requireClient = requireWorkflowAdminClient,
  scan = runDispatchRecoveryScan,
  sweep = sweepAgedPendingContributionRefunds,
} = {}) {
  return inngest.createFunction(
    {
      id: "workflow-dispatch-recovery-scan",
      // Pre-launch free-tier cadence (30m): keeps all three recovery scans well
      // under Inngest's 50k/month execution cap until moving to a paid plan.
      triggers: [{ cron: "*/30 * * * *" }],
      retries: 2,
      concurrency: [{ limit: 1 }],
    },
    async ({ step }) =>
      await step.run("scan-dispatch-ledger", async () => {
        try {
          const client = requireClient("workflow_recovery");

          const [dispatch, refunds] = await Promise.all([
            settleDispatchRecovery(client, scan),
            sweep({ supabaseAdmin: client }),
          ]);

          if (!dispatch.ok) {
            throw dispatch.error;
          }

          return { ...dispatch.value, refunds };
        } finally {
          await trimEndedSignInWindows();
        }
      }),
  );
}

export const dispatchRecoveryScan = createDispatchRecoveryScan();
