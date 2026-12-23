import type { Database, Json, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import type {
  ChunkBoundary,
  ChunkJob,
  ChunkWork,
} from "../../../../packages/api/src/workflows/chunk-job";
import { runChunkEvent } from "../../../../packages/api/src/workflows/chunk-job";
import { recoverStaleChunks } from "../../../../packages/api/src/workflows/chunk-recovery";
import { createWorkflowDispatcher } from "../../../../packages/api/src/workflows/dispatch";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "../../../../packages/api/src/workflows/ledger";

export const CHUNK_SIZE = 3;
export const LEASE_SECONDS = 40;
export const SUBJECT_TYPE = "fixture_record";

export const leaseRowSchema = z.object({
  tenant_id: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  plan_revision: z.int(),
  chunk_key: z.int(),
  idempotency_key: z.string(),
  dispatch_request_id: z.string(),
  fencing_token: z.int(),
  status: z.enum(["leased", "completed"]),
  lease_expires_at: z.string().nullable(),
  result: z.record(z.string(), z.json()).nullable(),
});

export type LeaseRow = z.output<typeof leaseRowSchema>;

export const requestRowSchema = workflowDispatchRequestRowSchema.extend({
  lease_expires_at: z.string().nullable(),
});

export type RequestRow = z.output<typeof requestRowSchema>;

export type Answer = { data: Json } | { code: string; message: string };

export interface NewRequest {
  readonly tenantId: string;
  readonly subjectId: string;
  readonly chunk?: number;
  readonly planRevision?: number;
}

export interface World {
  readonly A: string;
  readonly B: string;
  readonly rpc: (name: string, args: JsonObject) => Promise<Answer>;
  readonly start: (input: NewRequest) => Promise<string>;
  readonly requests: () => Promise<readonly RequestRow[]>;
  readonly leases: () => Promise<readonly LeaseRow[]>;
  readonly expireLeases: () => Promise<void>;
}

const jsonObject = z.record(z.string(), z.json());

function matches(row: JsonObject, column: string, filter: string): boolean {
  const [operator, ...rest] = filter.split(".");
  const wanted = rest.join(".");
  const value = z.string().safeParse(row[column]).data;

  if (operator === "eq") {
    return value === wanted;
  }

  if (operator === "lte") {
    return value !== undefined && Date.parse(value) <= Date.parse(wanted);
  }

  throw new Error(`Unexpected filter ${column}=${filter}`);
}

export function clientOf(world: World) {
  return createClient<Database>("http://127.0.0.1:54321", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { pathname, searchParams } = new URL(request.url);
        const name = pathname.split("/").at(-1) ?? "";

        if (request.method === "POST" && pathname.includes("/rpc/")) {
          const answer = await world.rpc(
            name,
            jsonObject.parse(await request.json()),
          );

          return "code" in answer
            ? Response.json(
                { ...answer, details: null, hint: null },
                { status: 400 },
              )
            : Response.json(answer.data);
        }

        if (request.method !== "GET" || name !== "workflow_dispatch_requests") {
          throw new Error(`Unexpected request ${request.method} ${pathname}`);
        }

        const filters = [...searchParams].filter(
          ([key]) => !["select", "order", "limit"].includes(key),
        );

        const rows = await world.requests();

        return Response.json(
          rows
            .filter((row) =>
              filters.every(([column, filter]) => matches(row, column, filter)),
            )
            .slice(0, Number(searchParams.get("limit") ?? rows.length)),
        );
      },
    },
  });
}

const sentEvent = z.object({
  id: z.string().optional(),
  name: z.string(),
  data: z.record(z.string(), z.json()),
});

export type SentEvent = z.output<typeof sentEvent>;

export function outbox() {
  const events: SentEvent[] = [];
  const seen = new Set<string>();
  const state = { down: false };

  const dispatcher = createWorkflowDispatcher({
    send: async (payload) => {
      if (state.down) {
        throw new Error("executor unavailable");
      }

      const event = sentEvent.parse(payload);

      if (event.id === undefined || !seen.has(event.id)) {
        events.push(event);
        seen.add(event.id ?? "");
      }

      return await Promise.resolve({ ids: [event.id ?? "event"] });
    },
  });

  return { events, dispatcher, state };
}

export type StopReason = "authority_lost" | "kind_off";

export interface FixtureJob extends ChunkJob<StopReason> {
  readonly rows: number[];
  readonly writes: Map<number, number>;
  readonly processed: number[];
  readonly boundaries: number[];
}

export function fixtureJob({
  total = CHUNK_SIZE * 3 - 1,
  leaseSeconds = LEASE_SECONDS,
  boundary = () => ({ proceed: true }),
  during,
}: {
  total?: number;
  leaseSeconds?: number;
  boundary?: (chunk: number) => ChunkBoundary<StopReason>;
  during?: (work: ChunkWork) => Promise<void>;
} = {}): FixtureJob {
  const rows = Array.from({ length: total }, (_value, index) => index);
  const writes = new Map<number, number>();
  const processed: number[] = [];
  const boundaries: number[] = [];

  return {
    subjectType: SUBJECT_TYPE,
    rows,
    writes,
    processed,
    boundaries,
    limits: async () =>
      await Promise.resolve({ chunkSize: CHUNK_SIZE, leaseSeconds }),
    boundaryCheck: async ({ chunk }) => {
      boundaries.push(chunk);

      return await Promise.resolve(boundary(chunk));
    },
    processChunk: async (work) => {
      processed.push(work.chunk);
      const part = rows.slice(work.offset, work.offset + work.chunkSize);

      for (const row of part) {
        writes.set(row, (writes.get(row) ?? 0) + 1);
      }

      await during?.(work);

      return {
        result: { saved: part.length, attempt: processed.length },
        hasNext: work.offset + work.chunkSize < total,
      };
    },
  };
}

export async function deliver(
  world: World,
  job: ChunkJob<StopReason>,
  box: ReturnType<typeof outbox>,
  event: SentEvent,
  attempt = 0,
) {
  return await runChunkEvent(
    { client: clientOf(world), dispatcher: box.dispatcher, jobs: [job] },
    event.data,
    attempt,
  );
}

export async function send(
  world: World,
  box: ReturnType<typeof outbox>,
  requestId: string,
) {
  const rows = await world.requests();

  return await dispatchLedgerRequest(
    { client: clientOf(world), dispatcher: box.dispatcher },
    mapWorkflowDispatchRequestRow(
      requestRowSchema.parse(rows.find(({ id }) => id === requestId)),
    ),
  );
}

export async function drain(
  world: World,
  job: ChunkJob<StopReason>,
  box: ReturnType<typeof outbox>,
) {
  const outcomes: Awaited<ReturnType<typeof deliver>>[] = [];

  for (
    let event = box.events.shift();
    event !== undefined;
    event = box.events.shift()
  ) {
    outcomes.push(await deliver(world, job, box, event));
  }

  return outcomes;
}

export async function recover(
  world: World,
  box: ReturnType<typeof outbox>,
  options?: Parameters<typeof recoverStaleChunks>[1],
) {
  return await recoverStaleChunks(
    { client: clientOf(world), dispatcher: box.dispatcher },
    options,
  );
}

export const claimArgs = (
  tenantId: string,
  requestId: string,
  held: number | null = null,
  recoveryLimit: number | null = null,
): JsonObject => ({
  p_expected_tenant_id: tenantId,
  p_dispatch_request_id: requestId,
  p_lease_seconds: LEASE_SECONDS,
  p_held_token: held,
  p_recovery_limit: recoveryLimit,
});

export const renewArgs = (
  tenantId: string,
  requestId: string,
  token: number,
  seconds = LEASE_SECONDS * 2,
): JsonObject => ({
  p_expected_tenant_id: tenantId,
  p_dispatch_request_id: requestId,
  p_fencing_token: token,
  p_lease_seconds: seconds,
});

const SAVED = { saved: 1 };

export const completeArgs = (
  tenantId: string,
  requestId: string,
  token: number,
  result: JsonObject = SAVED,
  hasNext = false,
): JsonObject => ({
  p_expected_tenant_id: tenantId,
  p_dispatch_request_id: requestId,
  p_fencing_token: token,
  p_result: result,
  p_has_next: hasNext,
});

export function dataOf(answer: Answer): JsonObject {
  if ("code" in answer) {
    throw new Error(`${answer.code}: ${answer.message}`);
  }

  return jsonObject.parse(answer.data);
}

export const LEASE_LOST = {
  code: "55000",
  message: "workflow_chunk_lease_lost",
};
