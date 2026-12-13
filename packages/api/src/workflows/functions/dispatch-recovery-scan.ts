import { sweepAgedPendingContributionRefunds } from "../../admin/contribution-operations/pending-refund-sweep";
import { trimSignInWindows } from "../../identity/sign-in-limits";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";
import { runDispatchRecoveryScan } from "../recovery";

/**
 * Scheduled dispatch recovery scan: finds workflow dispatch requests that
 * were stored but never successfully handed to workflow orchestration and
 * retries the handoff. It repairs handoffs only — business outcomes stay
 * with product records, work claims, and provider webhooks.
 */
export const dispatchRecoveryScan = inngest.createFunction(
  {
    id: "workflow-dispatch-recovery-scan",
    // Pre-launch free-tier cadence (30m): keeps all three recovery scans well
    // under Inngest's 50k/month execution cap until moving to a paid plan.
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 2,
    concurrency: [{ limit: 1 }],
  },
  async ({ step }) => {
    return await step.run("scan-dispatch-ledger", async () => {
      try {
        const client = requireWorkflowAdminClient("workflow_recovery");

        const [dispatch, refunds] = await Promise.all([
          runDispatchRecoveryScan({ client }).then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
          sweepAgedPendingContributionRefunds({ supabaseAdmin: client }),
        ]);

        if (!dispatch.ok) {
          throw dispatch.error;
        }

        return { ...dispatch.value, refunds };
      } finally {
        await trimEndedSignInWindows();
      }
    });
  },
);

async function trimEndedSignInWindows(): Promise<void> {
  try {
    await trimSignInWindows();
  } catch {
    console.error("[auth] sign_in_windows_trim_failed");
  }
}
