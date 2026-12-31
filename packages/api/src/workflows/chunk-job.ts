import type { Json, JsonObject } from "@asym/database/types";
import { NonRetriableError, RetryAfterError } from "inngest";

import type { requireWorkflowAdminClient } from "./admin-client";
import {
  ChunkLeaseError,
  claimChunk,
  completeChunk,
  isWaiting,
  pauseChunk,
  renewChunk,
  stopChunk,
} from "./chunk-lease";
import type { ChunkRequestRef, FinishedChunk } from "./chunk-lease";
import { envelopeInvalidMessage } from "./envelope-guard";
import { WORKFLOW_CHUNK_EVENT, workflowChunkEvent } from "./events";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type {
  CreateDispatchRequestInput,
  RequestWorkflowDispatchDeps,
} from "./ledger";

import type { WorkflowReader } from "./ledger-client";

export type ChunkJobClient = ReturnType<typeof requireWorkflowAdminClient>;

export const CHUNK_RETRIES = 4;

const PAUSE_SECONDS = 30;
const WAITING_LIMIT = 5;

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

export type ChunkPart<Reason extends string> =
  | { result: JsonObject; hasNext: boolean }
  | { paused: true }
  | { stopped: Reason; actorId?: string };

type WaitingRef = ChunkRequestRef & Pick<ChunkRef, "subject">;

export interface WaitingSubject {
  types: readonly string[];
  resolveId?: (
    ref: WaitingRef,
    client: ChunkJobClient,
  ) => Promise<string | undefined>;
}

export interface ChunkJob<Reason extends string = string> {
  subjectType: string;
  mismatchReason?: Reason;
  sendsWaiting?: boolean;
  waitingSubjects?: readonly WaitingSubject[];
  limits: (
    ref: ChunkRef & ChunkRequestRef,
    client: ChunkJobClient,
  ) => Promise<ChunkLimits>;
  boundaryCheck: (
    ref: ChunkRef & ChunkRequestRef,
    client: ChunkJobClient,
    heldToken?: number,
  ) => Promise<ChunkBoundary<Reason>>;
  processChunk: (work: ChunkWork) => Promise<ChunkPart<Reason>>;
  onGivenUp?: (
    ref: ChunkRequestRef,
    client: ChunkJobClient,
    heldToken: number | undefined,
  ) => Promise<void>;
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

async function dispatchNext<Reason extends string>(
  { client, dispatcher }: ChunkJobDeps<Reason>,
  { nextRequest }: FinishedChunk,
): Promise<"none" | "dispatched" | "failed"> {
  if (nextRequest === null) {
    return "none";
  }

  if (!isWaiting(nextRequest)) {
    return nextRequest.status === "dispatched" ? "dispatched" : "failed";
  }

  const { outcome } = await dispatchLedgerRequest(
    dispatcher ? { client, dispatcher } : { client },
    nextRequest,
  );

  return outcome;
}

type WaitingJob<Reason extends string> = Pick<
  ChunkJob<Reason>,
  "sendsWaiting" | "waitingSubjects"
>;

async function sendSubject<Reason extends string>(
  { client, dispatcher }: Omit<ChunkJobDeps<Reason>, "jobs">,
  ref: WaitingRef,
  { types, resolveId }: WaitingSubject,
): Promise<void> {
  const { tenantId, dispatchRequestId } = ref;

  try {
    let requests = client
      .from("workflow_dispatch_requests")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("workflow_name", WORKFLOW_CHUNK_EVENT)
      .in("subject_type", [...types]);

    if (resolveId) {
      const id = await resolveId(ref, client);

      if (id === undefined) {
        return;
      }

      requests = requests.eq("subject_id", id);
    }

    const { data, error } = await requests
      .in("status", ["pending", "dispatched"])
      .not("lease_expires_at", "is", null)
      .order("next_attempt_at", { ascending: true })
      .limit(WAITING_LIMIT * types.length);

    if (error) {
      throw new Error(`workflow_chunk_waiting_read_failed: ${error.message}`);
    }

    for (const row of data) {
      if (row.id === dispatchRequestId) {
        continue;
      }

      await dispatchLedgerRequest(
        dispatcher ? { client, dispatcher } : { client },
        mapWorkflowDispatchRequestRow(
          workflowDispatchRequestRowSchema.parse(row),
        ),
        { afterRequestId: dispatchRequestId },
      );
    }
  } catch {
    console.error("[workflows] chunk_waiting_send_failed");
  }
}

async function sendWaiting<Reason extends string>(
  deps: Omit<ChunkJobDeps<Reason>, "jobs">,
  ref: WaitingRef,
  { sendsWaiting, waitingSubjects }: WaitingJob<Reason>,
): Promise<void> {
  if (sendsWaiting !== true) {
    return;
  }

  for (const waiting of waitingSubjects ?? [{ types: [ref.subject.type] }]) {
    await sendSubject(deps, ref, waiting);
  }
}

interface HeldChunk {
  token: number | undefined;
}

export async function giveUpChunk<Reason extends string>(
  deps: Omit<ChunkJobDeps<Reason>, "jobs">,
  job: (WaitingJob<Reason> & Pick<ChunkJob<Reason>, "onGivenUp">) | undefined,
  ref: WaitingRef,
  held?: HeldChunk,
): Promise<void> {
  if (job?.onGivenUp === undefined) {
    return;
  }

  try {
    await job.onGivenUp(ref, deps.client, held?.token);
  } catch {
    console.error("[workflows] chunk_give_up_failed");
  }

  await sendWaiting(deps, ref, job);
}

const hasEnded = <Reason extends string>(
  outcome: ChunkOutcome<Reason>,
): boolean =>
  outcome.outcome === "stopped" ||
  (outcome.outcome === "completed" && outcome.next === "none");

async function stop<Reason extends string>(
  client: ChunkJobClient,
  ref: ChunkRequestRef,
  heldToken: number | undefined,
  reason: Reason,
  actorId: string | undefined,
): Promise<ChunkOutcome<Reason>> {
  await stopChunk(client, ref, heldToken);

  return actorId === undefined
    ? { outcome: "stopped", reason }
    : { outcome: "stopped", reason, actorId };
}

async function runChunk<Reason extends string>(
  deps: ChunkJobDeps<Reason>,
  job: ChunkJob<Reason>,
  ref: ChunkRef & ChunkRequestRef,
  held: HeldChunk,
  attempt: number,
): Promise<ChunkOutcome<Reason>> {
  const { client } = deps;
  const { token: heldToken } = held;
  const boundary = await job.boundaryCheck(ref, client, heldToken);

  if ("paused" in boundary) {
    if (attempt < CHUNK_RETRIES) {
      throw new RetryAfterError("workflow_chunk_paused", PAUSE_SECONDS * 1000);
    }

    await pauseChunk(client, ref, PAUSE_SECONDS, heldToken);

    return { outcome: "paused" };
  }

  if (!boundary.proceed) {
    const { reason, actorId } = boundary;

    return await stop(client, ref, heldToken, reason, actorId);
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
      next: await dispatchNext(deps, claim),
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
  held.token = fencingToken;
  const chunkSize = claim.chunkSize ?? limits.chunkSize;

  try {
    const part = await job.processChunk({
      ...ref,
      leaseSeconds: limits.leaseSeconds,
      chunkSize,
      client,
      fencingToken,
      offset: (ref.chunk - 1) * chunkSize,
      renew: async () =>
        await renewChunk(client, ref, fencingToken, limits.leaseSeconds),
    });

    if ("stopped" in part) {
      return await stop(client, ref, fencingToken, part.stopped, part.actorId);
    }

    if ("paused" in part) {
      await pauseChunk(client, ref, PAUSE_SECONDS, fencingToken);

      return { outcome: "paused" };
    }

    const completion = await completeChunk(client, ref, {
      fencingToken,
      result: part.result,
      hasNext: part.hasNext,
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

    const held: HeldChunk = { token: context.fence };

    let outcome: ChunkOutcome<Reason>;

    try {
      outcome = await runChunk(deps, job, stored, held, attempt);
    } catch (error) {
      if (
        !(error instanceof RetryAfterError) &&
        (attempt >= CHUNK_RETRIES ||
          error instanceof NonRetriableError ||
          error instanceof ChunkLeaseError)
      ) {
        await giveUpChunk(deps, job, stored, held);
      }

      throw error;
    }

    if (outcome.outcome === "abandoned") {
      await giveUpChunk(deps, job, stored);
    }

    if (hasEnded(outcome)) {
      await sendWaiting(deps, stored, job);
    }

    return outcome;
  } catch (error) {
    if (error instanceof ChunkLeaseError) {
      throw new NonRetriableError(error.message);
    }

    throw error;
  }
}
