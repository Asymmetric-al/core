import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { columnUseSchema } from "./column-use";
import { DATA_TOOLS_KEYS } from "./data-tools-levels";
import type { JobAuthority } from "./acting-person";
import { DUPLICATE_KINDS, MATCH_REASONS } from "./import-owners";
import type { DuplicateAnswer, RowReason } from "./import-owners";
import { namespaceOf, namespaceSchema } from "./source-namespaces";
import { identifier } from "./telemetry";

const LEASE_LOST_CODE = "55000";
const LEASE_LOST_MESSAGE = "workflow_chunk_lease_lost";

const count = z.int().nonnegative();
const row = z.int().positive();

const needSchema = z.strictObject({ key: z.enum(DATA_TOOLS_KEYS) });

export const valueSchema = z.object({
  field: z.string(),
  value: z.string(),
  date: z.string().optional(),
  country: z.string().optional(),
});

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
  acting_needs: z.tuple([needSchema], needSchema),
  profile_id: z.string(),
  profile_version: z.string(),
});

export const changesSchema = z.array(
  z.discriminatedUnion("kept", [
    z.object({ field: z.string(), kept: z.literal(true) }),
    z.object({
      field: z.string(),
      kept: z.literal(false),
      result: z.string(),
    }),
  ]),
);

const contentSchema = z.object({
  ordinal: row,
  effects: z.array(valueSchema),
  household_rows: count,
});

const plannedRowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  plan_revision: row,
  confirmed_on: z.iso.date(),
  use: columnUseSchema,
  rows: z.array(
    z.discriminatedUnion("planned", [
      contentSchema.extend({ planned: z.literal("new") }),
      contentSchema.extend({
        planned: z.enum(["fill_in", "kept"]),
        record_id: z.guid(),
        record_revision: z.string().min(1),
        changes: changesSchema,
      }),
    ]),
  ),
});

const rowsSchema = plannedRowsSchema.or(
  plannedRowsSchema.extend({ use: z.null(), rows: z.tuple([]) }),
);

export const sourcesSchema = z
  .object({
    outcome: z.literal("found"),
    tenant_id: z.guid(),
    namespace: namespaceSchema.nullable(),
    rows: z.array(
      z.object({
        row,
        source_id: z.string().min(1).nullable(),
        separate_from: z.array(z.guid()).nullable(),
        fitted_record_ids: z.array(z.guid()).nullable(),
        chosen: z.boolean(),
      }),
    ),
  })
  .refine(
    ({ tenant_id: tenantId, namespace }) =>
      namespace === null || namespace.tenant_id === tenantId,
  )
  .transform(({ tenant_id: tenantId, namespace, rows }) => ({
    tenant_id: tenantId,
    source:
      namespace === null
        ? undefined
        : { id: namespace.id, namespace: namespaceOf(namespace) },
    rows,
  }));

const unfiledSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  more: z.boolean(),
  rows: z.array(
    z.object({
      row,
      added_record_id: z.guid(),
      matched_id: z.guid().nullable(),
      reason_code: z.enum(MATCH_REASONS).catch("uncertain_match"),
    }),
  ),
});

const filedSchema = z.object({
  outcome: z.literal("recorded"),
  tenant_id: z.guid(),
});

export const duplicateAnswers = z.array(
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("filed"),
      duplicateId: z.guid(),
      kind: z.enum(DUPLICATE_KINDS),
      otherId: z.guid(),
    }),
    z.object({ outcome: z.literal("nothing_to_file") }),
  ]),
);

const chunkCounts = z.object({
  added: count,
  not_added: count,
  filled_in: count,
  not_filled_in: count,
  kept: count,
});

export type ChunkCounts = z.output<typeof chunkCounts>;

const recordedSchema = z.object({
  outcome: z.literal("recorded"),
  tenant_id: z.guid(),
  status: z.enum(["importing", "done", "needs_attention"]),
  chunk_counts: chunkCounts,
  written_count: count,
  not_written_count: count,
});

const refusedSchema = z.object({
  outcome: z.enum(["unknown_anchor", "not_found", "replaced"]),
});

const lostSchema = z.object({ outcome: z.literal("authority_lost") });

export type MatchedOutcome = "filled_in" | "kept" | "not_filled_in";

export type RowOutcome =
  | {
      readonly row: number;
      readonly addedRecordId: string;
      readonly leftOut?: readonly string[] | undefined;
      readonly reasonCode?: RowReason | undefined;
    }
  | { readonly row: number; readonly reasonCode: RowReason }
  | {
      readonly row: number;
      readonly matched: MatchedOutcome;
      readonly reasonCode?: RowReason | undefined;
    };

const storedOutcome = (outcome: RowOutcome) => {
  const stored = {
    row_number: outcome.row,
    reason_code: outcome.reasonCode ?? null,
    added_record_id: null,
    left_out_fields: null,
  };

  if ("matched" in outcome) {
    return { ...stored, outcome: outcome.matched };
  }

  return "addedRecordId" in outcome
    ? {
        ...stored,
        outcome: "added",
        added_record_id: outcome.addedRecordId,
        left_out_fields:
          outcome.leftOut === undefined ? null : [...outcome.leftOut],
      }
    : { ...stored, outcome: "not_added" };
};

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
  };
}

type HeldAnchor = Anchor & { readonly fencingToken: number };

export const readChunkSources = async (
  client: RpcClient,
  { dispatchRequestId, fencingToken }: HeldAnchor,
) =>
  await client.rpc(
    "read_import_chunk_sources",
    rpcArgs("read_import_chunk_sources", {
      p_dispatch_request_id: dispatchRequestId,
      p_fencing_token: fencingToken,
    }),
  );

export function openImportChunk(client: RpcClient, anchor: HeldAnchor) {
  const { tenantId, dispatchRequestId, fencingToken } = anchor;

  const held = {
    p_dispatch_request_id: dispatchRequestId,
    p_fencing_token: fencingToken,
  };

  return {
    readRows: async () =>
      answered(
        rowsSchema,
        await client.rpc(
          "read_import_chunk",
          rpcArgs("read_import_chunk", held),
        ),
        tenantId,
      ),

    readSources: async () =>
      answered(sourcesSchema, await readChunkSources(client, anchor), tenantId),

    readUnfiled: async () =>
      answered(
        unfiledSchema,
        await client.rpc(
          "read_import_unfiled_duplicates",
          rpcArgs("read_import_unfiled_duplicates", held),
        ),
        tenantId,
      ),

    recordFiled: async (
      filed: readonly {
        readonly row: number;
        readonly answer: DuplicateAnswer;
      }[],
    ) =>
      answered(
        filedSchema,
        await client.rpc(
          "record_import_duplicates",
          rpcArgs("record_import_duplicates", {
            ...held,
            p_duplicates: filed.map(({ row: rowNumber, answer }) => ({
              row_number: rowNumber,
              duplicate_id:
                answer.outcome === "filed" ? answer.duplicateId : null,
              duplicate_kind: answer.outcome === "filed" ? answer.kind : null,
              other_record_id:
                answer.outcome === "filed" ? answer.otherId : null,
            })),
          }),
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
            p_outcomes: outcomes.map(storedOutcome),
          }),
        ),
        tenantId,
      ),
  };
}

export type ImportChunkRecords = ReturnType<typeof openImportChunk>;

export type ImportChunkRows = Readonly<z.output<typeof plannedRowsSchema>>;
