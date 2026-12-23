import type { Json, JsonObject } from "@asym/database/types";
import { NonRetriableError, RetryAfterError } from "inngest";

import type { requireWorkflowAdminClient } from "./admin-client";
import {
  ChunkLeaseError,
  claimChunk,
  completeChunk,
  renewChunk,
} from "./chunk-lease";
import type { ChunkRequestRef, FinishedChunk } from "./chunk-lease";
import { envelopeInvalidMessage } from "./envelope-guard";
import { WORKFLOW_CHUNK_EVENT, workflowChunkEvent } from "./events";
import { dispatchLedgerRequest } from "./ledger";
import type {
  CreateDispatchRequestInput,
  RequestWorkflowDispatchDeps,
} from "./ledger";

type ChunkJobClient = ReturnType<typeof requireWorkflowAdminClient>;

export interface ChunkRef {
  tenantId: string;
  subject: { type: string; id: string };
  planRevision: number;
  chunk: number;
}

export interface ChunkLimits {
  chunkSize: number;
  leaseSeconds: number;
}

export type ChunkBoundary<Reason extends string> =
  | { proceed: true }
  | { proceed: false; reason: Reason };

export interface ChunkWork extends ChunkRef, ChunkRequestRef, ChunkLimits {
  client: ChunkJobClient;
  offset: number;
  fencingToken: number;
  renew: () => Promise<string>;
}

export interface ChunkJob<Reason extends string = string> {
  subjectType: string;
  limits: (ref: ChunkRef, client: ChunkJobClient) => Promise<ChunkLimits>;
  boundaryCheck: (
    ref: ChunkRef,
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
  | { outcome: "stopped"; reason: Reason }
  | { outcome: "not_acquired" }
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
}: Omit<ChunkRef, "chunk"> & {
  productArea: string;
  chunk?: number;
}): CreateDispatchRequestInput {
  return {
    tenantId,
    productArea,
    workflowName: WORKFLOW_CHUNK_EVENT,
    subject,
    idempotencyKey: `workflow-chunk/${subject.type}/${subject.id}/${planRevision}/${chunk}`,
    context: { planRevision, chunk },
  };
}

async function dispatchNext<Reason extends string>(
  { client, dispatcher }: ChunkJobDeps<Reason>,
  { nextRequest }: FinishedChunk,
): Promise<"none" | "dispatched" | "failed"> {
  if (nextRequest === null) {
    return "none";
  }

  if (nextRequest.status !== "pending" && nextRequest.status !== "failed") {
    return "dispatched";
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

  if (!boundary.proceed) {
    return { outcome: "stopped", reason: boundary.reason };
  }

  const limits = await job.limits(ref, client);

  const claim = await claimChunk(client, ref, {
    leaseSeconds: limits.leaseSeconds,
    heldToken,
  });

  if (claim.outcome === "completed") {
    return {
      outcome: "completed",
      replayed: true,
      result: claim.result,
      next: await dispatchNext(deps, claim),
    };
  }

  if (claim.outcome !== "claimed") {
    if (claim.outcome === "not_acquired" && attempt > 0) {
      throw new RetryAfterError(
        "workflow_chunk_lease_held",
        (claim.retryAfterSeconds + 1) * 1000,
      );
    }

    return { outcome: "not_acquired" };
  }

  const { fencingToken } = claim;

  try {
    const { result, hasNext } = await job.processChunk({
      ...ref,
      ...limits,
      client,
      fencingToken,
      offset: (ref.chunk - 1) * limits.chunkSize,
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
      next: await dispatchNext(deps, completion),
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
    return await runChunk(
      deps,
      job,
      {
        tenantId,
        subject,
        dispatchRequestId,
        planRevision: context.planRevision,
        chunk: context.chunk,
      },
      context.fence,
      attempt,
    );
  } catch (error) {
    if (error instanceof ChunkLeaseError) {
      throw new NonRetriableError(error.message);
    }

    throw error;
  }
}
