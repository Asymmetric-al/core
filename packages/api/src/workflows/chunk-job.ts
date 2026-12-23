import type { Json, JsonObject } from "@asym/database/types";
import { NonRetriableError, RetryAfterError } from "inngest";

import type { requireWorkflowAdminClient } from "./admin-client";
import {
  ChunkLeaseError,
  claimChunk,
  completeChunk,
  pauseChunk,
  renewChunk,
  stopChunk,
} from "./chunk-lease";
import type { ChunkRequestRef, FinishedChunk } from "./chunk-lease";
import { envelopeInvalidMessage } from "./envelope-guard";
import { WORKFLOW_CHUNK_EVENT, workflowChunkEvent } from "./events";
import {
  createOrReuseDispatchRequest,
  dispatchLedgerRequest,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type {
  CreateDispatchRequestInput,
  RequestWorkflowDispatchDeps,
  WorkflowDispatchRequest,
} from "./ledger";

import type { WorkflowReader } from "./ledger-client";

export type ChunkJobClient = ReturnType<typeof requireWorkflowAdminClient>;

export const CHUNK_RETRIES = 4;

const PAUSE_SECONDS = 30;

export interface ChunkRef {
  tenantId: string;
  subject: { type: string; id: string };
  planRevision: number;
  chunk: number;
  actorId?: string;
}

export interface ChunkLimits {
  chunkSize: number;
  leaseSeconds: number;
}

export type ChunkBoundary<Reason extends string> =
  | { proceed: true }
  | { proceed: false; reason: Reason; actorId?: string }
  | { proceed: false; paused: true };

export interface ChunkWork extends ChunkRef, ChunkRequestRef, ChunkLimits {
  client: ChunkJobClient;
  offset: number;
  fencingToken: number;
  renew: () => Promise<string>;
}

export interface ChunkJob<Reason extends string = string> {
  subjectType: string;
  mismatchReason?: Reason;
  limits: (ref: ChunkRef, client: ChunkJobClient) => Promise<ChunkLimits>;
  boundaryCheck: (
    ref: ChunkRef & ChunkRequestRef,
    client: ChunkJobClient,
  ) => Promise<ChunkBoundary<Reason>>;
  processChunk: (
    work: ChunkWork,
  ) => Promise<{ result: JsonObject; hasNext: boolean }>;
}

export interface ChunkJobDeps<Reason extends string = string> {
  client: ChunkJobClient;
  jobs: readonly ChunkJob<Reason>[];
  dispatcher?: RequestWorkflowDispatchDeps["dispatcher"];
}

export type ChunkOutcome<Reason extends string = string> =
  | { outcome: "stopped"; reason: Reason; actorId?: string }
  | { outcome: "paused" }
  | { outcome: "not_acquired" }
  | { outcome: "abandoned" }
  | { outcome: "lease_lost" }
  | {
      outcome: "completed";
      replayed: boolean;
      result: JsonObject;
      next: "none" | "dispatched" | "failed";
    };

export function chunkDispatchRequest({
  tenantId,
  productArea,
  subject,
  planRevision,
  chunk = 1,
  actorId,
  resumeId,
}: Omit<ChunkRef, "chunk"> & {
  productArea: string;
  chunk?: number;
  resumeId?: string;
}): CreateDispatchRequestInput {
  const key = `workflow-chunk/${subject.type}/${subject.id}/${planRevision}/${chunk}`;

  return {
    tenantId,
    productArea,
    workflowName: WORKFLOW_CHUNK_EVENT,
    subject,
    idempotencyKey: resumeId === undefined ? key : `${key}/${resumeId}`,
    context:
      actorId === undefined
        ? { planRevision, chunk }
        : { planRevision, chunk, actorId },
  };
}

async function readStoredChunk(
  client: WorkflowReader<"workflow_dispatch_requests">,
  { tenantId, dispatchRequestId }: ChunkRequestRef,
): Promise<ChunkRef & ChunkRequestRef> {
  const { data, error } = await client
    .from("workflow_dispatch_requests")
    .select("*")
    .eq("id", dispatchRequestId)
    .eq("tenant_id", tenantId)
    .eq("workflow_name", WORKFLOW_CHUNK_EVENT)
    .maybeSingle();

  if (error) {
    throw new Error(`workflow_chunk_request_read_failed: ${error.message}`);
  }

  if (data === null) {
    throw new ChunkLeaseError("request_unknown");
  }

  const row = workflowDispatchRequestRowSchema.parse(data);

  const stored = workflowChunkEvent.safeParse({
    tenantId: row.tenant_id,
    workflowName: row.workflow_name,
    schemaVersion: row.schema_version,
    subject: { type: row.subject_type, id: row.subject_id },
    dispatchRequestId: row.id,
    context: row.context,
  });

  if (!stored.success) {
    throw new NonRetriableError(envelopeInvalidMessage(stored.error));
  }

  const { subject, context } = stored.data;

  return {
    tenantId: row.tenant_id,
    dispatchRequestId: row.id,
    subject,
    planRevision: context.planRevision,
    chunk: context.chunk,
    actorId: context.actorId,
  };
}

async function requestForSamePerson<Reason extends string>(
  { client }: ChunkJobDeps<Reason>,
  ref: ChunkRef & ChunkRequestRef,
  next: WorkflowDispatchRequest,
): Promise<WorkflowDispatchRequest> {
  if (ref.actorId === undefined || next.context.actorId === ref.actorId) {
    return next;
  }

  const { request } = await createOrReuseDispatchRequest(
    client,
    chunkDispatchRequest({
      ...ref,
      productArea: next.productArea,
      chunk: ref.chunk + 1,
      resumeId: ref.dispatchRequestId,
    }),
  );

  return request;
}

async function dispatchNext<Reason extends string>(
  deps: ChunkJobDeps<Reason>,
  ref: ChunkRef & ChunkRequestRef,
  finished: FinishedChunk,
): Promise<"none" | "dispatched" | "failed"> {
  if (finished.nextRequest === null) {
    return "none";
  }

  const { client, dispatcher } = deps;

  const nextRequest = await requestForSamePerson(
    deps,
    ref,
    finished.nextRequest,
  );

  if (nextRequest.status !== "pending" && nextRequest.status !== "failed") {
    return nextRequest.status === "dispatched" ? "dispatched" : "failed";
  }

  const { outcome } = await dispatchLedgerRequest(
    dispatcher ? { client, dispatcher } : { client },
    nextRequest,
  );

  return outcome;
}

async function runChunk<Reason extends string>(
  deps: ChunkJobDeps<Reason>,
  job: ChunkJob<Reason>,
  ref: ChunkRef & ChunkRequestRef,
  heldToken: number | undefined,
  attempt: number,
): Promise<ChunkOutcome<Reason>> {
  const { client } = deps;
  const boundary = await job.boundaryCheck(ref, client);

  if ("paused" in boundary) {
    if (attempt < CHUNK_RETRIES) {
      throw new RetryAfterError("workflow_chunk_paused", PAUSE_SECONDS * 1000);
    }

    await pauseChunk(client, ref, PAUSE_SECONDS, heldToken);

    return { outcome: "paused" };
  }

  if (!boundary.proceed) {
    await stopChunk(client, ref, heldToken);

    const { reason, actorId } = boundary;

    return actorId === undefined
      ? { outcome: "stopped", reason }
      : { outcome: "stopped", reason, actorId };
  }

  const limits = await job.limits(ref, client);

  const claim = await claimChunk(client, ref, {
    leaseSeconds: limits.leaseSeconds,
    chunkSize: limits.chunkSize,
    heldToken,
  });

  if (claim.outcome === "completed") {
    return {
      outcome: "completed",
      replayed: true,
      result: claim.result,
      next: await dispatchNext(deps, ref, claim),
    };
  }

  if (claim.outcome === "abandoned") {
    return { outcome: "abandoned" };
  }

  if (claim.outcome === "not_acquired") {
    if (attempt > 0) {
      throw new RetryAfterError(
        "workflow_chunk_lease_held",
        (claim.retryAfterSeconds + 1) * 1000,
      );
    }

    return { outcome: "not_acquired" };
  }

  const { fencingToken } = claim;
  const chunkSize = claim.chunkSize ?? limits.chunkSize;

  try {
    const { result, hasNext } = await job.processChunk({
      ...ref,
      leaseSeconds: limits.leaseSeconds,
      chunkSize,
      client,
      fencingToken,
      offset: (ref.chunk - 1) * chunkSize,
      renew: async () =>
        await renewChunk(client, ref, fencingToken, limits.leaseSeconds),
    });

    const completion = await completeChunk(client, ref, {
      fencingToken,
      result,
      hasNext,
    });

    return {
      outcome: "completed",
      replayed: completion.replayed,
      result: completion.result,
      next: await dispatchNext(deps, ref, completion),
    };
  } catch (error) {
    if (error instanceof ChunkLeaseError && error.reason === "lease_lost") {
      return { outcome: "lease_lost" };
    }

    throw error;
  }
}

export async function runChunkEvent<Reason extends string>(
  deps: ChunkJobDeps<Reason>,
  data: Json | undefined,
  attempt: number,
): Promise<ChunkOutcome<Reason>> {
  const parsed = workflowChunkEvent.safeParse(data);

  if (!parsed.success) {
    throw new NonRetriableError(envelopeInvalidMessage(parsed.error));
  }

  const { tenantId, subject, dispatchRequestId, context } = parsed.data;
  const job = deps.jobs.find(({ subjectType }) => subjectType === subject.type);

  if (!job) {
    throw new NonRetriableError("workflow_chunk_job_unknown");
  }

  try {
    const stored = await readStoredChunk(deps.client, {
      tenantId,
      dispatchRequestId,
    });

    if (
      stored.subject.type !== subject.type ||
      stored.subject.id !== subject.id ||
      stored.planRevision !== context.planRevision ||
      stored.chunk !== context.chunk ||
      stored.actorId !== context.actorId
    ) {
      throw new NonRetriableError(
        job.mismatchReason ?? "workflow_chunk_request_mismatch",
      );
    }

    return await runChunk(deps, job, stored, context.fence, attempt);
  } catch (error) {
    if (error instanceof ChunkLeaseError) {
      throw new NonRetriableError(error.message);
    }

    throw error;
  }
}
