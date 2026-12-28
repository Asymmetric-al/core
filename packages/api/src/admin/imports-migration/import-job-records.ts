import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { columnUseSchema } from "./column-use";
import { DATA_TOOLS_KEYS } from "./data-tools-levels";
import type { JobAuthority } from "./acting-person";
import { DUPLICATE_KINDS, MATCH_REASONS } from "./import-owners";
import type { DuplicateAnswer, RowReason } from "./import-owners";
import { namespaceOf, namespaceSchema } from "./source-namespaces";
import type { OutcomeCode } from "./outcome-codes";
import { fileSchema } from "./stored-file";
import type { StoredFile } from "./stored-file";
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
  waiting: z
    .object({
      upload: fileSchema.nullable(),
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
  withheld: z.array(z.string()),
  withheld_restrictions: z.array(z.string()),
});

const rowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  plan_revision: row,
  confirmed_on: z.iso.date(),
  use: columnUseSchema,
  left_out_fields: z.array(z.string()),
  lost_fields: z.array(z.string()),
  required_fields: z.array(z.string()),
  rows: z.array(
    z.discriminatedUnion("planned", [
      contentSchema.extend({ planned: z.literal("new") }),
      contentSchema.extend({
        planned: z.enum(["fill_in", "kept"]),
        record_id: z.guid(),
        record_revision: z.string().min(1),
        fitted_record_ids: z.array(z.guid()).min(1).nullable(),
        changes: changesSchema,
        withheld_changes: z.array(z.string()),
      }),
    ]),
  ),
});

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

const doneSchema = z.object({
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

export type MatchedOutcome = "filled_in" | "kept" | "not_filled_in";

export type RowOutcome =
  | {
      readonly row: number;
      readonly addedRecordId: string;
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
  };

  if ("matched" in outcome) {
    return { ...stored, outcome: outcome.matched };
  }

  return "addedRecordId" in outcome
    ? {
        ...stored,
        outcome: "added",
        added_record_id: outcome.addedRecordId,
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

export interface WaitingImport {
  readonly upload: StoredFile | undefined;
  readonly mappingVersion: number;
  readonly content: string;
  readonly isOutOfDate: boolean;
}

export async function readImportJob(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<
  | (JobAuthority & {
      readonly profile: { readonly id: string; readonly version: string };
      readonly waiting: WaitingImport | undefined;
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
          upload: answer.waiting.upload ?? undefined,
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
        p_expected_tenant_id: tenantId,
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
        p_expected_tenant_id: tenantId,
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
        p_expected_tenant_id: tenantId,
        p_dispatch_request_id: dispatchRequestId,
        p_code: code,
        p_only_waiting: isStartCheck,
      }),
    ),
    tenantId,
  );

  return isUnavailable(answer) || answer.outcome === "stopped";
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

    recordLostFields: async (
      fields: readonly string[],
      outcomes: readonly RowOutcome[],
    ) =>
      answered(
        recordedSchema,
        await client.rpc(
          "record_import_lost_fields",
          rpcArgs("record_import_lost_fields", {
            ...held,
            p_fields: [...fields],
            p_outcomes: outcomes.map(storedOutcome),
          }),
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
        doneSchema,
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

export type ImportChunkRows = Readonly<z.output<typeof rowsSchema>>;
