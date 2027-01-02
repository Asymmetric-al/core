import { sweepAgedPendingContributionRefunds } from "../../admin/contribution-operations/pending-refund-sweep";
import { trimAgentCredentials } from "../../agents/database";
import { identityService } from "../../identity/obligation-store";
import { runIdentityWork } from "../../identity/obligations";
import { trimSignInWindows } from "../../identity/sign-in-limits";
import { logApiError } from "../../shared/http-errors";
import { requireWorkflowAdminClient } from "../admin-client";
import { CHUNK_RETRIES, runChunkEvent } from "../chunk-job";
import { CHUNK_JOBS } from "../chunk-jobs";
import { recoverStaleChunks } from "../chunk-recovery";
import { WORKFLOW_CHUNK_EVENT } from "../events";
import { inngest } from "../inngest/client";
import {
  recoverReceivedMail,
  reportReceivedMailFailure,
} from "../received-mail-recovery";
import { runDispatchRecoveryScan } from "../recovery";
import {
  reportSweepRequestFailure,
  requestImportSweeps,
} from "../sweep-requests";
import {
  reportWaitingImportFailure,
  requestWaitingImports,
} from "../waiting-imports";

const recoverChunkJobs = async (
  deps: Parameters<typeof recoverStaleChunks>[0],
) => await recoverStaleChunks(deps, { jobs: CHUNK_JOBS });

function workflowClient(errorPrefix: string) {
  return requireWorkflowAdminClient(errorPrefix);
}

type WorkflowClient = ReturnType<typeof workflowClient>;

async function settleRecovery<Summary>(
  client: WorkflowClient,
  scan: (deps: { client: WorkflowClient }) => Promise<Summary>,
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

async function recoverIdentityWork({ client }: { client: WorkflowClient }) {
  await runIdentityWork(identityService(client));
}

async function trimEndedSignInWindows(): Promise<void> {
  try {
    await trimSignInWindows();
  } catch {
    console.error("[auth] sign_in_windows_trim_failed");
  }
}

async function trimOldAgentCredentials(
  trim: typeof trimAgentCredentials,
): Promise<void> {
  try {
    await trim();
  } catch (error) {
    logApiError("agents.trim_credentials", error);
  }
}

/**
 * Scheduled dispatch recovery scan: finds workflow dispatch requests that
 * were stored but never successfully handed to workflow orchestration and
 * retries the handoff. It repairs handoffs only — business outcomes stay
 * with product records, work claims, and provider webhooks.
 */
export function createDispatchRecoveryScan({
  requireClient = workflowClient,
  scan = runDispatchRecoveryScan,
  sweep = sweepAgedPendingContributionRefunds,
  recoverChunks = recoverChunkJobs,
  requestSweeps = requestImportSweeps,
  reportSweepFailure = reportSweepRequestFailure,
  requestWaiting = requestWaitingImports,
  reportWaitingFailure = reportWaitingImportFailure,
  trimCredentials = trimAgentCredentials,
  recoverIdentity = recoverIdentityWork,
  recoverMail = recoverReceivedMail,
  reportMailFailure = reportReceivedMailFailure,
} = {}) {
  const recoverAndRequestWaiting = async (client: WorkflowClient) => {
    const chunks = await settleRecovery(client, recoverChunks);
    const waiting = await settleRecovery(client, requestWaiting);

    return { chunks, waiting };
  };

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

          const [
            dispatch,
            { chunks, waiting },
            refunds,
            sweeps,
            identity,
            mail,
          ] = await Promise.all([
            settleRecovery(client, scan),
            recoverAndRequestWaiting(client),
            sweep({ supabaseAdmin: client }),
            settleRecovery(client, requestSweeps),
            settleRecovery(client, recoverIdentity),
            settleRecovery(client, recoverMail),
          ]);

          if (!identity.ok) {
            console.error("[auth] identity_cleanup_failed");
          }

          if (!sweeps.ok || sweeps.value.failed > 0) {
            reportSweepFailure();
          }

          if (!waiting.ok || waiting.value.failed > 0) {
            reportWaitingFailure();
          }

          if (!mail.ok || mail.value.failed > 0) {
            reportMailFailure();
          }

          if (!dispatch.ok) {
            throw dispatch.error;
          }

          if (!chunks.ok) {
            throw chunks.error;
          }

          return {
            ...dispatch.value,
            chunks: chunks.value,
            refunds,
            receivedMail: mail.ok ? mail.value : null,
          };
        } finally {
          await Promise.all([
            trimEndedSignInWindows(),
            trimOldAgentCredentials(trimCredentials),
          ]);
        }
      }),
  );
}

export const dispatchRecoveryScan = createDispatchRecoveryScan();

export function createChunkContinuation({
  requireClient = workflowClient,
  jobs = CHUNK_JOBS,
  run = runChunkEvent<string>,
} = {}) {
  return inngest.createFunction(
    {
      id: "workflow-chunk-continuation",
      triggers: [{ event: WORKFLOW_CHUNK_EVENT }],
      retries: CHUNK_RETRIES,
    },
    async ({ event, attempt }) =>
      await run(
        { client: requireClient("workflow_chunk"), jobs },
        event.data,
        attempt,
      ),
  );
}

export const chunkContinuation = createChunkContinuation();
