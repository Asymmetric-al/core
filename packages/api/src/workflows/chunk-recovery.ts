import { z } from "zod";

import { giveUpChunk } from "./chunk-job";
import type { ChunkJob, ChunkJobClient } from "./chunk-job";
import { claimChunk, isWaiting } from "./chunk-lease";
import { dispatchWorkflowEvent } from "./dispatch";
import type { WorkflowDispatchInput, WorkflowDispatchResult } from "./dispatch";
import { WORKFLOW_CHUNK_EVENT, workflowChunkEvent } from "./events";
import {
  dispatchLedgerRequest,
  workflowDispatchEventId,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type { WorkflowDispatchRequestRow } from "./ledger";

const HAND_OVER_SECONDS = 300;
const MAX_SENDS = 10;

export interface ChunkRecoveryDeps {
  client: ChunkJobClient;
  dispatcher?: (
    input: WorkflowDispatchInput,
  ) => Promise<WorkflowDispatchResult>;
}

export interface ChunkRecoverySummary {
  scanned: number;
  dispatched: number;
  failed: number;
  abandoned: number;
  skipped: number;
}

async function recoverChunk(
  { client, dispatcher = dispatchWorkflowEvent }: ChunkRecoveryDeps,
  row: WorkflowDispatchRequestRow,
  handOverSeconds: number,
  maxSends: number,
  jobs: readonly ChunkJob[],
): Promise<"dispatched" | "failed" | "abandoned" | "skipped"> {
  const claim = await claimChunk(
    client,
    { tenantId: row.tenant_id, dispatchRequestId: row.id },
    { leaseSeconds: handOverSeconds, recoveryLimit: maxSends },
  );

  if (claim.outcome === "abandoned") {
    await giveUpChunk(
      { client, dispatcher },
      jobs.find(({ subjectType }) => subjectType === row.subject_type),
      {
        tenantId: row.tenant_id,
        dispatchRequestId: row.id,
        subject: { type: row.subject_type, id: row.subject_id },
      },
    );

    return "abandoned";
  }

  if (claim.outcome === "completed") {
    const { nextRequest } = claim;

    if (nextRequest === null || !isWaiting(nextRequest)) {
      return "skipped";
    }

    const { outcome } = await dispatchLedgerRequest(
      { client, dispatcher },
      nextRequest,
    );

    return outcome;
  }

  if (claim.outcome !== "claimed") {
    return "skipped";
  }

  const envelope = workflowChunkEvent.parse({
    tenantId: row.tenant_id,
    workflowName: WORKFLOW_CHUNK_EVENT,
    schemaVersion: 1,
    subject: { type: row.subject_type, id: row.subject_id },
    dispatchRequestId: row.id,
    context: { ...row.context, fence: claim.fencingToken },
  });

  const sent = await dispatcher({
    name: WORKFLOW_CHUNK_EVENT,
    envelope,
    dedupeId: `${workflowDispatchEventId(WORKFLOW_CHUNK_EVENT, row.id)}:${claim.fencingToken}`,
  });

  return sent.dispatched ? "dispatched" : "failed";
}

export async function recoverStaleChunks(
  deps: ChunkRecoveryDeps,
  {
    limit = 25,
    now = new Date(),
    handOverSeconds = HAND_OVER_SECONDS,
    maxSends = MAX_SENDS,
    jobs = [],
  }: {
    limit?: number;
    now?: Date;
    handOverSeconds?: number;
    maxSends?: number;
    jobs?: readonly ChunkJob[];
  } = {},
): Promise<ChunkRecoverySummary> {
  const { data, error } = await deps.client
    .from("workflow_dispatch_requests")
    .select("*")
    .eq("workflow_name", WORKFLOW_CHUNK_EVENT)
    .eq("status", "dispatched")
    .lte("lease_expires_at", now.toISOString())
    .order("lease_expires_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`workflow_chunk_recovery_scan_failed: ${error.message}`);
  }

  const rows = z.array(workflowDispatchRequestRowSchema).parse(data ?? []);

  const summary: ChunkRecoverySummary = {
    scanned: rows.length,
    dispatched: 0,
    failed: 0,
    abandoned: 0,
    skipped: 0,
  };

  for (const row of rows) {
    try {
      summary[await recoverChunk(deps, row, handOverSeconds, maxSends, jobs)] +=
        1;
    } catch {
      summary.failed += 1;
      console.error("[workflows] chunk_recovery_failed", { requestId: row.id });
    }
  }

  return summary;
}
