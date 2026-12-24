import { rpcArgs } from "@asym/database/types";
import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import {
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type { WorkflowDispatchRequest } from "./ledger";

import type { ChunkClaimClient, ChunkLeaseClient } from "./ledger-client";

const LEASE_LOST_CODE = "55000";
const LEASE_LOST_MESSAGE = "workflow_chunk_lease_lost";

export class ChunkLeaseError extends Error {
  readonly reason: "lease_lost" | "request_unknown";

  constructor(reason: "lease_lost" | "request_unknown") {
    super(`workflow_chunk_${reason}`);
    this.name = "ChunkLeaseError";
    this.reason = reason;
  }
}

const unknownSchema = z.object({ outcome: z.literal("unknown_anchor") });

const nextRequestSchema = workflowDispatchRequestRowSchema.extend({
  lease_expires_at: z.string().nullable(),
});

const finishedFields = {
  tenant_id: z.string(),
  result: z.record(z.string(), z.json()),
  next_request: nextRequestSchema.nullable(),
};

const claimSchema = z.discriminatedUnion("outcome", [
  unknownSchema,
  z.object({
    outcome: z.literal("claimed"),
    tenant_id: z.string(),
    fencing_token: z.int(),
    chunk_size: z.int().nullable(),
    lease_expires_at: z.string(),
  }),
  z.object({
    outcome: z.literal("not_acquired"),
    tenant_id: z.string(),
    retry_after_seconds: z.int(),
  }),
  z.object({ outcome: z.literal("completed"), ...finishedFields }),
  z.object({ outcome: z.literal("abandoned"), tenant_id: z.string() }),
]);

const stopSchema = z.discriminatedUnion("outcome", [
  unknownSchema,
  z.object({ outcome: z.literal("stopped"), tenant_id: z.string() }),
]);

const pauseSchema = z.discriminatedUnion("outcome", [
  unknownSchema,
  z.object({ outcome: z.literal("paused"), tenant_id: z.string() }),
]);

const renewSchema = z.discriminatedUnion("outcome", [
  unknownSchema,
  z.object({
    outcome: z.literal("renewed"),
    tenant_id: z.string(),
    lease_expires_at: z.string(),
  }),
]);

const completeSchema = z.discriminatedUnion("outcome", [
  unknownSchema,
  z.object({ outcome: z.enum(["completed", "replayed"]), ...finishedFields }),
]);

export interface ChunkRequestRef {
  tenantId: string;
  dispatchRequestId: string;
}

export interface NextChunkRequest extends WorkflowDispatchRequest {
  leaseExpiresAt: string | null;
}

export interface FinishedChunk {
  result: JsonObject;
  nextRequest: NextChunkRequest | null;
}

export type ChunkClaim =
  | {
      outcome: "claimed";
      fencingToken: number;
      chunkSize: number | null;
      expiresAt: string;
    }
  | { outcome: "not_acquired"; retryAfterSeconds: number }
  | ({ outcome: "completed" } & FinishedChunk)
  | { outcome: "abandoned" };

interface Answer {
  data: Json | null;
  error: { message: string; code?: string } | null;
}

function readAnswer<Known extends { outcome: string; tenant_id: string }>(
  name: string,
  schema: z.ZodType<Known | { outcome: "unknown_anchor" }>,
  answer: Answer,
  tenantId: string,
): Known {
  const { data, error } = answer;

  if (error) {
    if (
      error.code === LEASE_LOST_CODE &&
      error.message === LEASE_LOST_MESSAGE
    ) {
      throw new ChunkLeaseError("lease_lost");
    }

    throw new Error(`${name}_failed: ${error.message}`);
  }

  const parsed = schema.safeParse(data);

  if (!parsed.success) {
    throw new Error(`${name}_failed: unexpected answer`);
  }

  if (!("tenant_id" in parsed.data)) {
    throw new ChunkLeaseError("request_unknown");
  }

  if (parsed.data.tenant_id !== tenantId.toLowerCase()) {
    throw new Error(`${name}_failed: tenant mismatch`);
  }

  return parsed.data;
}

function finished(answer: {
  result: JsonObject;
  next_request: z.output<typeof nextRequestSchema> | null;
}): FinishedChunk {
  const { result, next_request: next } = answer;

  return {
    result,
    nextRequest: next && {
      ...mapWorkflowDispatchRequestRow(next),
      leaseExpiresAt: next.lease_expires_at,
    },
  };
}

export async function claimChunk(
  client: ChunkClaimClient,
  ref: ChunkRequestRef,
  options: {
    leaseSeconds: number;
    heldToken?: number;
    recoveryLimit?: number;
    chunkSize?: number;
  },
): Promise<ChunkClaim> {
  const name = "claim_workflow_chunk";

  const answer = readAnswer<
    Exclude<z.output<typeof claimSchema>, { outcome: "unknown_anchor" }>
  >(
    name,
    claimSchema,
    await client.rpc(
      name,
      rpcArgs(name, {
        p_expected_tenant_id: ref.tenantId,
        p_dispatch_request_id: ref.dispatchRequestId,
        p_lease_seconds: options.leaseSeconds,
        p_held_token: options.heldToken ?? null,
        p_recovery_limit: options.recoveryLimit ?? null,
        p_chunk_size: options.chunkSize ?? null,
      }),
    ),
    ref.tenantId,
  );

  if (answer.outcome === "claimed") {
    return {
      outcome: "claimed",
      fencingToken: answer.fencing_token,
      chunkSize: answer.chunk_size,
      expiresAt: answer.lease_expires_at,
    };
  }

  if (answer.outcome === "not_acquired") {
    return {
      outcome: "not_acquired",
      retryAfterSeconds: answer.retry_after_seconds,
    };
  }

  if (answer.outcome === "completed") {
    return { outcome: "completed", ...finished(answer) };
  }

  return { outcome: "abandoned" };
}

export async function stopChunk(
  client: ChunkClaimClient,
  ref: ChunkRequestRef,
  heldToken?: number,
): Promise<void> {
  const name = "claim_workflow_chunk";

  readAnswer<{ outcome: "stopped"; tenant_id: string }>(
    name,
    stopSchema,
    await client.rpc(
      name,
      rpcArgs(name, {
        p_expected_tenant_id: ref.tenantId,
        p_dispatch_request_id: ref.dispatchRequestId,
        p_lease_seconds: null,
        p_held_token: heldToken ?? null,
        p_stop: true,
      }),
    ),
    ref.tenantId,
  );
}

export async function pauseChunk(
  client: ChunkLeaseClient,
  ref: ChunkRequestRef,
  pauseSeconds: number,
  heldToken?: number,
): Promise<void> {
  const name = "pause_workflow_chunk";

  readAnswer<{ outcome: "paused"; tenant_id: string }>(
    name,
    pauseSchema,
    await client.rpc(
      name,
      rpcArgs(name, {
        p_expected_tenant_id: ref.tenantId,
        p_dispatch_request_id: ref.dispatchRequestId,
        p_held_token: heldToken ?? null,
        p_pause_seconds: pauseSeconds,
      }),
    ),
    ref.tenantId,
  );
}

export async function renewChunk(
  client: ChunkLeaseClient,
  ref: ChunkRequestRef,
  fencingToken: number,
  leaseSeconds: number,
): Promise<string> {
  const name = "renew_workflow_chunk";

  const answer = readAnswer<
    Exclude<z.output<typeof renewSchema>, { outcome: "unknown_anchor" }>
  >(
    name,
    renewSchema,
    await client.rpc(name, {
      p_expected_tenant_id: ref.tenantId,
      p_dispatch_request_id: ref.dispatchRequestId,
      p_fencing_token: fencingToken,
      p_lease_seconds: leaseSeconds,
    }),
    ref.tenantId,
  );

  return answer.lease_expires_at;
}

export async function completeChunk(
  client: ChunkLeaseClient,
  ref: ChunkRequestRef,
  completion: { fencingToken: number; result: JsonObject; hasNext: boolean },
): Promise<FinishedChunk & { replayed: boolean }> {
  const name = "complete_workflow_chunk";

  const answer = readAnswer<
    Exclude<z.output<typeof completeSchema>, { outcome: "unknown_anchor" }>
  >(
    name,
    completeSchema,
    await client.rpc(name, {
      p_expected_tenant_id: ref.tenantId,
      p_dispatch_request_id: ref.dispatchRequestId,
      p_fencing_token: completion.fencingToken,
      p_result: completion.result,
      p_has_next: completion.hasNext,
    }),
    ref.tenantId,
  );

  return { replayed: answer.outcome === "replayed", ...finished(answer) };
}

export const isWaiting = (request: NextChunkRequest): boolean =>
  request.leaseExpiresAt !== null &&
  (request.status === "pending" || request.status === "failed");
