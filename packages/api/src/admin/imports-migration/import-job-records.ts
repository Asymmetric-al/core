import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { DATA_TOOLS_KEYS } from "./data-tools-levels";
import type { JobAuthority } from "./acting-person";
import { FILE_TYPES } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import type { ConfirmedPlan } from "./plan-currency";
import { identifier } from "./telemetry";

const LEASE_LOST_CODE = "55000";
const LEASE_LOST_MESSAGE = "workflow_chunk_lease_lost";

const count = z.int().nonnegative();
const row = z.int().positive();

const needSchema = z.strictObject({ key: z.enum(DATA_TOOLS_KEYS) });

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
  acting_needs: z.tuple([needSchema], needSchema),
  profile_id: z.string(),
  profile_version: z.string(),
  waiting: z
    .object({
      file_id: z.guid(),
      file_type: z.enum(FILE_TYPES),
      mapping_version: row,
      content: z.string(),
      is_out_of_date: z.boolean(),
    })
    .nullish(),
});

const waitingSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  is_waiting: z.boolean(),
});

const startSchema = z.object({
  outcome: z.enum([
    "started",
    "not_switched_on",
    "check_out_of_date",
    "other_import_running",
  ]),
  tenant_id: z.guid(),
});

const stoppedSchema = z.object({
  outcome: z.enum(["stopped", "unchanged"]),
  tenant_id: z.guid(),
});

const rowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  rows: z.array(
    z.object({
      ordinal: row,
      effects: z.array(z.object({ field: z.string(), value: z.string() })),
    }),
  ),
});

const recordedSchema = z.object({
  outcome: z.literal("recorded"),
  tenant_id: z.guid(),
  status: z.enum(["importing", "done", "needs_attention"]),
  written_count: count,
  not_written_count: count,
});

const refusedSchema = z.object({
  outcome: z.enum(["unknown_anchor", "not_found", "replaced"]),
});

const lostSchema = z.object({ outcome: z.literal("authority_lost") });

export type RowOutcome =
  | { readonly row: number; readonly addedRecordId: string }
  | { readonly row: number; readonly reasonCode: string };

type Unavailable = "authority_lost" | "lease_lost" | "refused";

export interface Reply {
  readonly data: Json | null;
  readonly error: (Error & { readonly code: string }) | null;
}

export function answered<Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  { data, error }: Reply,
  tenantId: string,
): Answer | Unavailable {
  if (error !== null) {
    if (
      error.code === LEASE_LOST_CODE &&
      error.message === LEASE_LOST_MESSAGE
    ) {
      return "lease_lost";
    }

    throw error;
  }

  if (lostSchema.safeParse(data).success) {
    return "authority_lost";
  }

  if (refusedSchema.safeParse(data).success) {
    return "refused";
  }

  const answer = schema.parse(data);

  if (answer.tenant_id !== tenantId.toLowerCase()) {
    throw new Error("unexpected_failure");
  }

  return answer;
}

const isUnavailable = (
  answer: { readonly tenant_id: string } | Unavailable,
): answer is Unavailable =>
  answer === "authority_lost" ||
  answer === "lease_lost" ||
  answer === "refused";

export interface Anchor {
  readonly tenantId: string;
  readonly dispatchRequestId: string;
}

export async function readImportJob(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<
  | (JobAuthority & {
      readonly profile: { readonly id: string; readonly version: string };
      readonly waiting:
        | (ConfirmedPlan & { readonly isOutOfDate: boolean })
        | undefined;
    })
  | "authority_lost"
  | undefined
> {
  const answer = answered(
    jobSchema,
    await client.rpc(
      "read_import_job",
      rpcArgs("read_import_job", { p_dispatch_request_id: dispatchRequestId }),
    ),
    tenantId,
  );

  if (answer === "authority_lost") {
    return answer;
  }

  if (answer === "lease_lost" || answer === "refused") {
    return undefined;
  }

  return {
    actingPerson: {
      tenantId: identifier(answer.tenant_id),
      personId: identifier(answer.acting_profile_id),
    },
    needs: answer.acting_needs,
    profile: { id: answer.profile_id, version: answer.profile_version },
    waiting: answer.waiting
      ? {
          tenantId: answer.tenant_id,
          file: { id: answer.waiting.file_id, type: answer.waiting.file_type },
          mappingVersion: answer.waiting.mapping_version,
          content: answer.waiting.content,
          isOutOfDate: answer.waiting.is_out_of_date,
        }
      : undefined,
  };
}

export async function isWaitingImport(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<boolean> {
  const answer = answered(
    waitingSchema,
    await client.rpc(
      "read_waiting_import",
      rpcArgs("read_waiting_import", {
        p_dispatch_request_id: dispatchRequestId,
      }),
    ),
    tenantId,
  );

  return !isUnavailable(answer) && answer.is_waiting;
}

export async function startWaitingImport(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<z.output<typeof startSchema>["outcome"] | Unavailable> {
  const answer = answered(
    startSchema,
    await client.rpc(
      "start_waiting_import",
      rpcArgs("start_waiting_import", {
        p_dispatch_request_id: dispatchRequestId,
      }),
    ),
    tenantId,
  );

  return isUnavailable(answer) ? answer : answer.outcome;
}

export async function stopImport(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
  code: OutcomeCode,
  isStartCheck = false,
): Promise<boolean> {
  const answer = answered(
    stoppedSchema,
    await client.rpc(
      "stop_import_job",
      rpcArgs("stop_import_job", {
        p_dispatch_request_id: dispatchRequestId,
        p_code: code,
        p_only_waiting: isStartCheck,
      }),
    ),
    tenantId,
  );

  return isUnavailable(answer) || answer.outcome === "stopped";
}

export function openImportChunk(
  client: RpcClient,
  {
    tenantId,
    dispatchRequestId,
    fencingToken,
  }: Anchor & { readonly fencingToken: number },
) {
  const held = {
    p_dispatch_request_id: dispatchRequestId,
    p_fencing_token: fencingToken,
  };

  return {
    stop: async (code: OutcomeCode) => {
      await stopImport(client, { tenantId, dispatchRequestId }, code);
    },

    readRows: async () =>
      answered(
        rowsSchema,
        await client.rpc(
          "read_import_chunk",
          rpcArgs("read_import_chunk", held),
        ),
        tenantId,
      ),

    recordOutcomes: async (outcomes: readonly RowOutcome[]) =>
      answered(
        recordedSchema,
        await client.rpc(
          "record_import_outcomes",
          rpcArgs("record_import_outcomes", {
            ...held,
            p_outcomes: outcomes.map((outcome) =>
              "addedRecordId" in outcome
                ? {
                    row_number: outcome.row,
                    outcome: "added",
                    reason_code: null,
                    added_record_id: outcome.addedRecordId,
                  }
                : {
                    row_number: outcome.row,
                    outcome: "not_added",
                    reason_code: outcome.reasonCode,
                    added_record_id: null,
                  },
            ),
          }),
        ),
        tenantId,
      ),
  };
}

export type ImportChunkRecords = ReturnType<typeof openImportChunk>;
