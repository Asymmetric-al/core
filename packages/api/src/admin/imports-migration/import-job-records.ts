import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { columnUseSchema } from "./column-use";
import type { JobAuthority } from "./acting-person";
import { storedEffect } from "./import-effects";
import { DUPLICATE_KINDS, MATCH_REASONS } from "./import-owners";
import type { DuplicateAnswer, RowEffect, RowReason } from "./import-owners";
import { clearsConfirmedSchema, needSchema } from "./import-records";
import { namespaceOf, namespaceSchema } from "./source-namespaces";
import { outcomeCode } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import { LeaseLostError } from "./job-step";
import { fileSchema } from "./stored-file";
import type { StoredFile } from "./stored-file";
import { identifier, importFailure } from "./telemetry";

const LEASE_LOST_CODE = "55000";
const LEASE_LOST_MESSAGE = "workflow_chunk_lease_lost";

const count = z.int().nonnegative();
const row = z.int().positive();

export const valueSchema = z.object({
  field: z.string(),
  value: z.string(),
  date: z.string().optional(),
  country: z.string().optional(),
});

const profileSchema = z.object({
  outcome: z.enum([
    "found",
    "authority_lost",
    "ended",
    "organization_suspended",
  ]),
  tenant_id: z.guid(),
  profile_id: z.string(),
  profile_version: z.string(),
});

const jobSchema = z.object({
  outcome: z.literal("found"),
  is_stopping: z.boolean(),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
  acting_needs: z.tuple([needSchema], needSchema),
  waiting: z
    .object({
      upload: fileSchema.nullable(),
      mapping_version: row,
      content: z.string(),
      is_out_of_date: z.boolean(),
    })
    .nullish(),
});

const jobAnswerSchema = jobSchema.or(
  z.object({
    outcome: z.enum(["paused", "organization_suspended"]),
    tenant_id: z.guid(),
  }),
);

const waitingSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  is_waiting: z.boolean(),
  is_stopping: z.boolean(),
  has_ended: z.boolean(),
  is_filing: z.boolean(),
});

const startSchema = z.object({
  outcome: z.enum([
    "started",
    "paused",
    "not_switched_on",
    "check_out_of_date",
    "other_import_running",
  ]),
  tenant_id: z.guid(),
});

const stoppedSchema = z.object({
  outcome: z.enum(["stopped", "stopping", "filing", "unchanged"]),
  tenant_id: z.guid(),
});

const settledSchema = z.object({
  outcome: z.literal("settled"),
  tenant_id: z.guid(),
  reason: outcomeCode.nullable(),
  is_filing: z.boolean(),
});

const givenUpSchema = z.object({
  outcome: z.enum(["given_up", "unchanged"]),
  failure: importFailure.optional(),
  tenant_id: z.guid(),
});

export const changesSchema = z.array(
  z.discriminatedUnion("kept", [
    z.object({
      field: z.string(),
      kept: z.literal(true),
      alreadyRestricted: z.literal(true).optional(),
    }),
    z.object({
      field: z.string(),
      kept: z.literal(false),
      replaces: z.literal(true).optional(),
      clears: z.literal(true).optional(),
      result: z.string(),
    }),
  ]),
);

const contentSchema = z.object({
  ordinal: row,
  effects: z.array(valueSchema),
  household_rows: count,
  has_source_id: z.boolean(),
  withheld: z.array(z.string()),
  withheld_restrictions: z.array(z.string()),
});

export const matchedRowSchema = contentSchema.extend({
  record_id: z.guid(),
  record_revision: z.string().min(1),
  fitted_record_ids: z.array(z.guid()).min(1).nullable(),
  changes: changesSchema,
  withheld_changes: z.array(z.string()),
  withheld_replacements: z.array(z.string()).default([]),
  restores: z.boolean().default(false),
});

const chunkSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  is_replay: z.boolean(),
  resuming: z.boolean().optional(),
  row_offset: count.optional(),
  is_filing: z.boolean(),
  is_stopping: z.boolean(),
  plan_revision: row,
  confirmed_on: z.iso.date(),
  use: columnUseSchema,
  clears_confirmed: clearsConfirmedSchema
    .nullish()
    .transform((confirmed) => confirmed ?? {}),
  left_out_fields: z.array(z.string()),
  lost_fields: z.array(z.string()),
  lost_before: z
    .array(z.object({ field: z.string(), first_row: row }))
    .optional(),
  required_fields: z.array(z.string()),
  rows: z.array(
    z.union([
      z.object({
        omitted: z.literal(true),
        ordinal: row,
        planned: z.enum(["new", "fill_in", "kept"]),
      }),
      z.discriminatedUnion("planned", [
        contentSchema.extend({ planned: z.literal("new") }),
        matchedRowSchema.extend({ planned: z.enum(["fill_in", "kept"]) }),
      ]),
    ]),
  ),
});

const plannedRowsSchema = chunkSchema.transform(({ rows, ...rest }) => ({
  ...rest,
  omitted: rows.flatMap((given) => ("omitted" in given ? [given] : [])),
  rows: rows.flatMap((given) => ("omitted" in given ? [] : [given])),
}));

const sweptRowsSchema = chunkSchema.extend({
  is_filing: z.literal(true),
  use: z.null(),
  required_fields: z.null(),
  rows: z.tuple([]),
});

const rowsSchema = plannedRowsSchema.or(sweptRowsSchema);

export const sourcesSchema = z
  .object({
    outcome: z.literal("found"),
    tenant_id: z.guid(),
    namespace: namespaceSchema.nullable(),
    rows: z.array(
      z.object({
        row,
        source_id: z.string().min(1).nullable(),
        address: z
          .object({
            keeps: z.boolean(),
            holder: z.object({
              row,
              source_id: z.string().nullable(),
              record_id: z.guid().nullable(),
            }),
          })
          .nullish(),
        repeats: z.object({ row, came_in: z.boolean() }).nullish(),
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
      reason_code: z
        .enum([...MATCH_REASONS, "same_in_file"])
        .catch("uncertain_match"),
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
  status: z.enum([
    "importing",
    "stopping",
    "done",
    "needs_attention",
    "stopped",
    "failed",
  ]),
  chunk_counts: chunkCounts,
  written_count: count,
  not_written_count: count,
});

const refusedSchema = z.object({
  outcome: z.enum(["unknown_anchor", "not_found", "replaced"]),
});

const lostSchema = z.object({ outcome: z.literal("authority_lost") });

const endedSchema = z.object({ outcome: z.literal("ended") });

const pausedSchema = z.object({ outcome: z.literal("paused") });

interface Captured {
  readonly effects: readonly RowEffect[];
}

export type MatchedResult = Captured & { readonly changed: boolean } & (
    | { readonly matched: "filled_in" | "not_filled_in" }
    | { readonly matched: "kept"; readonly savedWithKept: boolean }
  );

export type MatchedOutcome = MatchedResult["matched"];

export type RowOutcome =
  | (Captured & {
      readonly row: number;
      readonly addedRecordId: string;
      readonly leftOut?: readonly string[] | undefined;
      readonly reasonCode?: RowReason | undefined;
    })
  | (Captured & { readonly row: number; readonly reasonCode: RowReason })
  | (MatchedResult & {
      readonly leftOut?: readonly string[] | undefined;
      readonly row: number;
      readonly reasonCode?: RowReason | undefined;
    });

export const storedOutcome = (outcome: RowOutcome) => {
  const stored = {
    row_number: outcome.row,
    reason_code: outcome.reasonCode ?? null,
    added_record_id: null,
    effects: outcome.effects.map(storedEffect),
  };

  if ("matched" in outcome) {
    return {
      ...stored,
      outcome: outcome.matched,
      changed: outcome.changed,
      ...(outcome.leftOut && { left_out_fields: [...outcome.leftOut] }),
      ...(outcome.matched === "kept" && {
        saved_with_kept: outcome.savedWithKept,
      }),
    };
  }

  return "addedRecordId" in outcome
    ? {
        ...stored,
        outcome: "added",
        added_record_id: outcome.addedRecordId,
        left_out_fields: outcome.leftOut ? [...outcome.leftOut] : null,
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

const preparationStopped = z.object({
  outcome: z.enum(["replaced", "organization_suspended"]),
});

export function preparationAnswer<
  Answer extends { readonly tenant_id: string },
>(schema: z.ZodType<Answer>, reply: Reply, tenantId: string) {
  if (reply.error === null) {
    const stopped = preparationStopped.safeParse(reply.data);

    if (stopped.success) {
      return stopped.data.outcome;
    }
  }

  return answered(schema, reply, tenantId);
}

const answeredOrEnded = <Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  tenantId: string,
): Answer | Unavailable | "ended" =>
  reply.error === null && endedSchema.safeParse(reply.data).success
    ? "ended"
    : answered(schema, reply, tenantId);

const answeredInBatch = <Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  tenantId: string,
): Answer | Unavailable | "ended" | "paused" =>
  reply.error === null && pausedSchema.safeParse(reply.data).success
    ? "paused"
    : answeredOrEnded(schema, reply, tenantId);

const isUnavailable = (
  answer: { readonly tenant_id: string } | Unavailable | "ended",
): answer is Unavailable | "ended" =>
  answer === "authority_lost" ||
  answer === "ended" ||
  answer === "lease_lost" ||
  answer === "refused";

export interface Anchor {
  readonly tenantId: string;
  readonly dispatchRequestId: string;
}

export const anchorOf = ({ tenantId, dispatchRequestId }: Anchor) => ({
  p_expected_tenant_id: tenantId,
  p_dispatch_request_id: dispatchRequestId,
});

export function checked<Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  anchor: Anchor,
): Answer | undefined {
  const result = answered(schema, reply, anchor.tenantId);

  if (result === "lease_lost") {
    throw new LeaseLostError("lease_lost");
  }

  if (result === "authority_lost" || result === "refused") {
    return undefined;
  }

  return result;
}

export interface WaitingImport {
  readonly upload: StoredFile | undefined;
  readonly mappingVersion: number;
  readonly content: string;
  readonly isOutOfDate: boolean;
}

const askJob = async (
  client: RpcClient,
  { dispatchRequestId }: Pick<Anchor, "dispatchRequestId">,
) =>
  await client.rpc(
    "read_import_job",
    rpcArgs("read_import_job", { p_dispatch_request_id: dispatchRequestId }),
  );

export async function readImportProfile(
  client: RpcClient,
  anchor: Anchor,
): Promise<
  { readonly id: string; readonly version: string } | "paused" | undefined
> {
  const { data, error } = await askJob(client, anchor);
  const rules = profileSchema.safeParse(data).data;

  if (rules === undefined || error !== null) {
    const answer = answeredOrEnded(
      jobAnswerSchema,
      { data, error },
      anchor.tenantId,
    );

    if (isUnavailable(answer)) {
      return undefined;
    }

    if (answer.outcome === "paused") {
      return "paused";
    }

    throw new Error("unexpected_failure");
  }

  if (rules.tenant_id !== anchor.tenantId.toLowerCase()) {
    throw new Error("unexpected_failure");
  }

  return { id: rules.profile_id, version: rules.profile_version };
}

export async function readImportJob(
  client: RpcClient,
  anchor: Anchor,
): Promise<
  | (JobAuthority & { readonly waiting: WaitingImport | undefined })
  | "authority_lost"
  | "ended"
  | "organization_suspended"
  | "paused"
  | undefined
> {
  const answer = answeredOrEnded(
    jobAnswerSchema,
    await askJob(client, anchor),
    anchor.tenantId,
  );

  if (answer === "authority_lost" || answer === "ended") {
    return answer;
  }

  if (answer === "lease_lost" || answer === "refused") {
    return undefined;
  }

  if (answer.outcome !== "found") {
    return answer.outcome;
  }

  return {
    actingPerson: {
      tenantId: identifier(answer.tenant_id),
      personId: identifier(answer.acting_profile_id),
    },
    needs: answer.acting_needs,
    isStopping: answer.is_stopping,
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

export async function readImportState(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<"ended" | "filing" | "other" | "stopping" | "waiting"> {
  const answer = answeredOrEnded(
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

  if (isUnavailable(answer)) {
    return "other";
  }

  if (answer.is_filing) {
    return "filing";
  }

  if (answer.has_ended) {
    return "ended";
  }

  if (answer.is_stopping) {
    return "stopping";
  }

  return answer.is_waiting ? "waiting" : "other";
}

export async function startWaitingImport(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<z.output<typeof startSchema>["outcome"] | Unavailable | "ended"> {
  const answer = answeredOrEnded(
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
): Promise<z.output<typeof stoppedSchema>["outcome"]> {
  const answer = answeredOrEnded(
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

  return isUnavailable(answer) ? "stopped" : answer.outcome;
}

export async function giveUpImport(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
  heldToken: number | undefined,
) {
  const answer = answeredOrEnded(
    givenUpSchema,
    await client.rpc(
      "give_up_import",
      rpcArgs("give_up_import", {
        p_expected_tenant_id: tenantId,
        p_dispatch_request_id: dispatchRequestId,
        p_held_token: heldToken ?? null,
      }),
    ),
    tenantId,
  );

  return isUnavailable(answer) ? undefined : answer.failure;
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
    stop: async (code: "authority_lost" | "write_not_confirmed") =>
      answeredInBatch(
        stoppedSchema,
        await client.rpc(
          "stop_claimed_import",
          rpcArgs("stop_claimed_import", {
            p_expected_tenant_id: tenantId,
            ...held,
            p_code: code,
          }),
        ),
        tenantId,
      ),

    settle: async ({
      isSure,
      unsureRows,
      partRows,
    }: {
      readonly isSure: boolean;
      readonly unsureRows: number;
      readonly partRows: number;
    }) =>
      answeredInBatch(
        settledSchema,
        await client.rpc(
          "settle_import_stop",
          rpcArgs("settle_import_stop", {
            p_expected_tenant_id: tenantId,
            ...held,
            p_is_sure: isSure,
            p_unsure_rows: unsureRows,
            p_part_rows: partRows,
          }),
        ),
        tenantId,
      ),

    readRows: async () =>
      answeredInBatch(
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
      answeredInBatch(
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
      answeredInBatch(
        sourcesSchema,
        await readChunkSources(client, anchor),
        tenantId,
      ),

    readUnfiled: async () =>
      answeredInBatch(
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
      answeredInBatch(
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
      answeredInBatch(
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
