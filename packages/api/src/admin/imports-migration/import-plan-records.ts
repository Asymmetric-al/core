import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import type { ImportPlanRow } from "@asym/lib/import/text";
import { z } from "zod";

import type { JobAuthority } from "./acting-person";
import { columnModesSchema } from "./column-modes";
import { columnUseSchema } from "./column-use";
import { readJobFile } from "./import-file-records";
import {
  answered,
  readChunkSources,
  sourcesSchema,
  valueSchema,
} from "./import-job-records";
import type { Anchor, Reply } from "./import-job-records";
import { FILE_TYPES, mappingSchema } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import type { GroupedRow } from "./plan-groups";
import { identifier } from "./telemetry";

const count = z.int().nonnegative();
const row = z.int().positive();

const replacedSchema = z.object({ outcome: z.literal("replaced") });

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
});

const sourceSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  file_id: z.guid(),
  file_type: z.enum(FILE_TYPES),
  edit_source: z.string().nullable(),
  decisions_from: row.nullable(),
  option_choices: z
    .array(
      z.object({
        column: row,
        field: z.string().min(1),
        choices: z.array(
          z.object({
            source: z.string(),
            optionId: z.string().min(1).nullable(),
          }),
        ),
      }),
    )
    .optional(),
  mapping: mappingSchema,
  column_modes: columnModesSchema.nullable(),
});

const editsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  cells: z.array(
    z.object({
      row,
      column: count,
      value: z.string().nullable(),
      key: z.string().length(64),
      sourceRow: row,
      revision: row,
    }),
  ),
});

const effectsSchema = z.array(valueSchema.extend({ column: row }));

const rowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  source: z.object({
    file_id: z.guid(),
    mapping_version: row,
    catalog_revision: z.string(),
    policy_revision: z.string(),
    use: columnUseSchema,
  }),
  rows: z.array(
    z.object({
      row,
      source_id: z.string().nullable(),
      household_rows: count,
      effects: effectsSchema,
      matching: z
        .object({ source_id: z.string().nullable(), effects: effectsSchema })
        .nullish(),
    }),
  ),
});

const openedSchema = z.object({
  outcome: z.enum(["opened", "out_of_date"]),
  tenant_id: z.guid(),
});

const doneSchema = z.object({
  outcome: z.enum(["staged", "recorded", "stopped"]),
  tenant_id: z.guid(),
});

const finishedSchema = z.union([
  z.object({ outcome: z.literal("linking"), tenant_id: z.guid() }),
  z.object({
    outcome: z.literal("too_many_rows_at_address"),
    tenant_id: z.guid(),
  }),
  z.object({
    outcome: z.literal("finished"),
    tenant_id: z.guid(),
    row_count: count,
  }),
]);

const planAnswer = <Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  tenantId: string,
) =>
  reply.error === null && replacedSchema.safeParse(reply.data).success
    ? "replaced"
    : answered(schema, reply, tenantId);

type PlanChunk = z.output<typeof rowsSchema>;

export type ChunkRow = PlanChunk["rows"][number];

export type PlanSource = PlanChunk["source"];

export interface FileRow {
  readonly optionGroups?: Readonly<Record<string, string>>;
  readonly content: ImportPlanRow;
  readonly matching:
    | {
        readonly sourceId: string | undefined;
        readonly effects: ImportPlanRow["effects"];
      }
    | undefined;
  readonly sourceId: string | undefined;
  readonly contentKey: string;
  readonly fromAddressService: boolean;
  readonly restrictions: readonly string[];
  readonly householdKey: string | undefined;
}

export interface RecordedRow {
  readonly claims?: readonly string[] | undefined;
  readonly staged: ChunkRow;
  readonly group: GroupedRow;
}

export const sourceIdOf = ({ source_id: id, matching }: ChunkRow) =>
  id ?? matching?.source_id ?? undefined;

export const effectsToMatch = ({ effects, matching }: ChunkRow) =>
  matching
    ? [...effects, ...matching.effects].sort(
        (left, right) => left.column - right.column,
      )
    : effects;

function problemsOf(
  staged: ChunkRow,
  fields: readonly string[],
): readonly Json[] {
  const effects = effectsToMatch(staged);
  const refused = effects.filter(({ field }) => fields.includes(field));

  return (refused.length === 0 ? effects.slice(0, 1) : refused).map(
    ({ field, column, value }) => ({
      code: "value_not_accepted",
      field,
      column,
      value,
    }),
  );
}

function storedRow({ staged, group, claims }: RecordedRow): Json {
  const matched = "matched" in group ? group.matched : undefined;
  const record = "record" in group ? group.record : matched?.record;
  const refused = "refused" in group ? group.refused : undefined;
  const leftOut = "leftOut" in group ? group.leftOut : undefined;
  const heldFor = group.planned === "held" ? group.heldFor : undefined;

  return {
    row_number: staged.row,
    ...(claims !== undefined &&
      claims.length > 0 && { address_claims: [...claims] }),
    planned: group.planned,
    reason_code: group.planned === "needs_decision" ? group.reason : null,
    record_id: record?.id ?? null,
    record_revision: record?.revision ?? null,
    fitted_record_ids: "fitted" in group ? [...group.fitted] : null,
    ...(group.planned === "needs_decision" &&
      group.options && {
        match_options: group.options.map(
          ({ record: option, matchPlanned, changes }) => ({
            record_id: option.id,
            record_revision: option.revision,
            match_planned: matchPlanned,
            changes: changes.map((change) => ({ ...change })),
          }),
        ),
      }),
    matched_by: "by" in group ? group.by : null,
    match_planned: matched?.matchPlanned ?? null,
    changes: matched?.changes.map((change) => ({ ...change })) ?? null,
    refused_choice: refused?.choice ?? null,
    refused_fields: refused === undefined ? null : [...refused.fields],
    left_out_fields: leftOut ? [...leftOut] : null,
    problems:
      group.planned === "needs_fixing"
        ? [...problemsOf(staged, group.fields)]
        : null,
    held_record_id: heldFor?.id ?? null,
    held_record_revision: heldFor?.revision ?? null,
  };
}

export async function readPlanJob(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<JobAuthority | "authority_lost" | "replaced" | undefined> {
  const answer = planAnswer(
    jobSchema,
    await client.rpc(
      "read_import_plan_job",
      rpcArgs("read_import_plan_job", {
        p_dispatch_request_id: dispatchRequestId,
      }),
    ),
    tenantId,
  );

  if (answer === "authority_lost" || answer === "replaced") {
    return answer;
  }

  return answer === "lease_lost" || answer === "refused"
    ? undefined
    : {
        actingPerson: {
          tenantId: identifier(answer.tenant_id),
          personId: identifier(answer.acting_profile_id),
        },
        needs: [{ key: "imports.prepare" }],
      };
}

export const stopPlan = async (
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
  code: OutcomeCode,
) =>
  planAnswer(
    doneSchema,
    await client.rpc(
      "stop_import_plan",
      rpcArgs("stop_import_plan", {
        p_dispatch_request_id: dispatchRequestId,
        p_code: code,
      }),
    ),
    tenantId,
  );

export function openPlanChunk(
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) {
  const { tenantId, dispatchRequestId, fencingToken } = anchor;

  const held = {
    p_dispatch_request_id: dispatchRequestId,
    p_fencing_token: fencingToken,
  };

  const readChunk = async () =>
    await client.rpc(
      "read_import_plan_chunk",
      rpcArgs("read_import_plan_chunk", held),
    );

  return {
    readEdits: async (afterRow: number, afterColumn: number) =>
      planAnswer(
        editsSchema,
        await client.rpc(
          "read_import_cell_edits",
          rpcArgs("read_import_cell_edits", {
            ...held,
            p_after_row: afterRow,
            p_after_column: afterColumn,
          }),
        ),
        tenantId,
      ),

    readSource: async () =>
      planAnswer(sourceSchema, await readChunk(), tenantId),

    readFile: async () => await readJobFile(client, anchor),

    readRows: async () => planAnswer(rowsSchema, await readChunk(), tenantId),

    readSources: async () =>
      planAnswer(
        sourcesSchema,
        await readChunkSources(client, anchor),
        tenantId,
      ),

    open: async (content: string) =>
      planAnswer(
        openedSchema,
        await client.rpc(
          "open_import_plan",
          rpcArgs("open_import_plan", { ...held, p_content: content }),
        ),
        tenantId,
      ),

    stage: async (firstPosition: number, rows: readonly FileRow[]) =>
      planAnswer(
        doneSchema,
        await client.rpc(
          "stage_import_plan_rows",
          rpcArgs("stage_import_plan_rows", {
            ...held,
            p_first_position: firstPosition,
            p_rows: z.json().parse(
              rows.map((staged) => ({
                content: {
                  ...staged.content,
                  ...(staged.optionGroups !== undefined && {
                    option_groups: staged.optionGroups,
                  }),
                  restrictions: staged.restrictions,
                  ...(staged.fromAddressService && {
                    address_from_service: true,
                  }),
                  ...(staged.matching && {
                    matching: {
                      source_id: staged.matching.sourceId ?? null,
                      effects: staged.matching.effects,
                    },
                  }),
                },
                source_id: staged.sourceId ?? null,
                content_key: staged.contentKey,
                household_key: staged.householdKey ?? null,
              })),
            ),
          }),
        ),
        tenantId,
      ),

    record: async (rows: readonly RecordedRow[]) =>
      planAnswer(
        doneSchema,
        await client.rpc(
          "record_import_plan_rows",
          rpcArgs("record_import_plan_rows", {
            ...held,
            p_rows: rows.map(storedRow),
          }),
        ),
        tenantId,
      ),

    finish: async () =>
      planAnswer(
        finishedSchema,
        await client.rpc(
          "finish_import_plan",
          rpcArgs("finish_import_plan", held),
        ),
        tenantId,
      ),

    stop: async (code: OutcomeCode) => await stopPlan(client, anchor, code),
  };
}

export type PlanChunkRecords = ReturnType<typeof openPlanChunk>;
