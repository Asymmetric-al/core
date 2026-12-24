import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { MATCH_REASONS, PERSON_REFUSALS } from "./import-owners";
import { outcomeCode } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import { REVIEW_GROUPS, ROW_CHOICES } from "./plan-groups";
import type { ReviewGroup, RowChoice } from "./plan-groups";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { failureCode } from "./source-namespaces";
import type { Reply } from "./source-namespaces";

export const IMPORT_KINDS = ["people_import"] as const;

export type ImportKind = (typeof IMPORT_KINDS)[number];

const IMPORT_STATUSES = [
  "draft",
  "checking_file",
  "ready_to_review",
  "importing",
  "done",
  "needs_attention",
] as const;

export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const FILE_TYPES = ["csv", "tsv", "txt"] as const;

export const SEPARATORS = [",", ";", "\t"] as const;

const count = z.int().nonnegative();

const importSchema = z
  .object({
    tenant_id: z.guid(),
    id: z.guid(),
    kind: z.enum(IMPORT_KINDS),
    name: z.string(),
    status: z.enum(IMPORT_STATUSES),
    revision: z.int().positive(),
    file_id: z.guid().nullable(),
    file_name: z.string().nullable(),
    file_type: z.enum(FILE_TYPES).nullable(),
    file_bytes: count.nullable(),
    mapping_version: z.int().positive().nullable(),
    plan_revision: z.int().positive().nullable(),
    row_count: count.nullable(),
    new_count: count.nullable(),
    needs_fixing_count: count.nullable(),
    needs_decision_count: count.nullable(),
    fill_in_count: count.nullable(),
    no_change_count: count.nullable(),
    kept_count: count.nullable(),
    left_out_count: count.nullable(),
    held_count: count.nullable(),
    checking_started_at: z.string().nullable(),
    checking_stopped: outcomeCode.catch("unexpected_failure").nullable(),
    checking_revision: z.int().positive().nullable(),
    checking_profile_id: z.guid().nullable(),
    written_count: count,
    not_written_count: count,
    confirmed_at: z.string().nullable(),
    acting_profile_id: z.guid().nullable(),
  })
  .transform((row) => ({
    tenantId: row.tenant_id,
    id: row.id,
    kind: row.kind,
    name: row.name,
    status: row.status,
    revision: row.revision,
    file:
      row.file_id === null || row.file_type === null
        ? undefined
        : { id: row.file_id, name: row.file_name, type: row.file_type },
    mappingVersion: row.mapping_version ?? undefined,
    plan:
      row.plan_revision === null
        ? undefined
        : {
            revision: row.plan_revision,
            rows: row.row_count ?? 0,
            new: row.new_count ?? 0,
            needsFixing: row.needs_fixing_count ?? 0,
            groups: {
              needs_fixing: row.needs_fixing_count ?? 0,
              needs_decision: row.needs_decision_count ?? 0,
              new: row.new_count ?? 0,
              fill_in: row.fill_in_count ?? 0,
              no_change: row.no_change_count ?? 0,
              kept: row.kept_count ?? 0,
              left_out: row.left_out_count ?? 0,
              held: row.held_count ?? 0,
            } satisfies Record<ReviewGroup, number>,
          },
    check:
      row.checking_revision === null ||
      row.checking_started_at === null ||
      row.checking_profile_id === null
        ? undefined
        : {
            revision: row.checking_revision,
            startedAt: row.checking_started_at,
            personId: row.checking_profile_id,
            stopped: row.checking_stopped ?? undefined,
          },
    written: row.written_count,
    notWritten: row.not_written_count,
    confirmed: row.confirmed_at !== null,
    actingPersonId: row.acting_profile_id ?? undefined,
  }));

export type ImportRecord = Readonly<z.output<typeof importSchema>>;

const columnSchema = z.object({
  column: z.int().positive(),
  header: z.string(),
  empty: z.boolean(),
  proposed: z.string().nullable(),
  field: z.string().nullable(),
});

export type ImportColumn = Readonly<z.output<typeof columnSchema>>;

export const mappingSchema = z
  .object({
    version: z.int().positive(),
    header_row: z.int().positive(),
    separator: z.enum(SEPARATORS),
    text_encoding: z.literal("windows-1252").nullable(),
    columns: z.array(columnSchema),
    confirmed: z.boolean(),
  })
  .transform((row) => ({
    version: row.version,
    headerRow: row.header_row,
    separator: row.separator,
    encoding: row.text_encoding ?? undefined,
    columns: row.columns,
    confirmed: row.confirmed,
  }));

export type ImportMapping = Readonly<z.output<typeof mappingSchema>>;

export const PROBLEM_CODES = [
  "conflicting_value",
  "extra_cell",
  "malformed_quote",
  "merged_cell",
  "missing_value",
  "totals_row",
  "value_not_accepted",
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

const problemSchema = z.object({
  code: z.enum(PROBLEM_CODES),
  column: z.int().positive(),
  field: z.string().nullable(),
});

const problemRowsSchema = z.array(
  z.object({
    ordinal: z.int().positive(),
    problems: z.array(problemSchema),
  }),
);

export type ProblemRow = z.output<typeof problemRowsSchema>[number];

const REFUSALS = {
  not_found: "import_not_found",
  not_switched_on: "not_switched_on",
  changed_elsewhere: "changed_elsewhere",
  needs_fixing: "rows_need_fixing",
  needs_decision: "rows_need_decision",
  nothing_to_add: "nothing_to_add",
  other_import_running: "other_import_running",
} as const satisfies Readonly<Record<string, OutcomeCode>>;

const refusedSchema = z.object({
  outcome: z.enum([
    "not_found",
    "not_switched_on",
    "changed_elsewhere",
    "needs_fixing",
    "needs_decision",
    "nothing_to_add",
    "other_import_running",
  ]),
});

const savedSchema = z.object({
  outcome: z.enum(["recorded", "existing"]),
  import: importSchema,
});

const requestedSchema = savedSchema.extend({
  request_id: z.guid().nullable(),
});

const foundSchema = z.object({
  outcome: z.literal("found"),
  import: importSchema,
  mapping: mappingSchema.nullable(),
});

const contentSchema = z.object({
  outcome: z.literal("found"),
  content: z.string(),
});

const problemsSchema = z.object({
  outcome: z.literal("found"),
  rows: problemRowsSchema,
});

const reviewRowsSchema = z.object({
  outcome: z.literal("found"),
  rows: z.array(
    z.object({
      row: z.int().positive(),
      group: z.enum(REVIEW_GROUPS),
      cells: z.array(
        z.object({
          field: z.string().nullable(),
          column: z.int().positive(),
          value: z.string(),
        }),
      ),
      problems: z.array(problemSchema),
      reason_code: z.enum(MATCH_REASONS).catch("uncertain_match").nullable(),
      record_id: z.guid().nullable(),
      matched_by: z.enum(["source_id", "owner_rule"]).nullable(),
      match_planned: z.enum(["fill_in", "no_change", "kept"]).nullable(),
      changes: z
        .array(
          z.discriminatedUnion("kept", [
            z.object({ field: z.string(), kept: z.literal(true) }),
            z.object({
              field: z.string(),
              kept: z.literal(false),
              result: z.string(),
            }),
          ]),
        )
        .nullable(),
      decision: z.enum(ROW_CHOICES).nullable(),
    }),
  ),
});

export type ReviewRow = z.output<typeof reviewRowsSchema>["rows"][number];

export interface RowsWanted {
  readonly importId: string;
  readonly planRevision: number;
  readonly group?: ReviewGroup | undefined;
  readonly reason?: string | undefined;
  readonly problem?: ProblemCode | undefined;
  readonly search?: string | undefined;
  readonly afterRow: number;
  readonly limit: number;
}

const outcomesSchema = z.object({
  outcome: z.literal("found"),
  rows: z.array(
    z.object({
      ordinal: z.int().positive(),
      code: z.enum(PERSON_REFUSALS).catch("owner_refused").nullable(),
    }),
  ),
});

export const ROW_OUTCOMES = ["added", "not_added"] as const;

function answered<Answer>(
  schema: z.ZodType<Answer>,
  { data, error }: Reply,
): Answer | Refused {
  if (error !== null) {
    return refuse(failureCode(error));
  }

  const refused = refusedSchema.safeParse(data).data;

  if (refused !== undefined) {
    return refuse(REFUSALS[refused.outcome]);
  }

  return schema.safeParse(data).data ?? refuse("unexpected_failure");
}

export interface Saved {
  readonly outcome: "recorded" | "existing";
  readonly import: ImportRecord;
}

export interface EditTarget {
  readonly operationId: string;
  readonly importId: string;
  readonly expectedRevision: number;
}

export function createImportRecords(client: RpcClient, tenantId: string) {
  const own = <Answer extends { readonly import: ImportRecord }>(
    answer: Answer | Refused,
  ): Answer | Refused =>
    "import" in answer && answer.import.tenantId !== tenantId
      ? refuse("unexpected_failure")
      : answer;

  const edit = ({ operationId, importId, expectedRevision }: EditTarget) => ({
    p_tenant_id: tenantId,
    p_operation_id: operationId,
    p_import_id: importId,
    p_expected_revision: expectedRevision,
  });

  return {
    start: async (operationId: string, kind: ImportKind) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "start_data_import",
            rpcArgs("start_data_import", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_kind: kind,
            }),
          ),
        ),
      ),

    recordFile: async (
      target: EditTarget,
      file: {
        readonly id: string;
        readonly name: string;
        readonly type: string;
        readonly sizeBytes: number;
      },
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "record_data_import_file",
            rpcArgs("record_data_import_file", {
              ...edit(target),
              p_file_id: file.id,
              p_file_name: file.name,
              p_file_type: file.type,
              p_file_bytes: file.sizeBytes,
            }),
          ),
        ),
      ),

    recordColumns: async (
      target: EditTarget,
      mapping: Omit<ImportMapping, "version">,
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "record_data_import_columns",
            rpcArgs("record_data_import_columns", {
              ...edit(target),
              p_header_row: mapping.headerRow,
              p_separator: mapping.separator,
              p_text_encoding: mapping.encoding ?? null,
              p_columns: mapping.columns.map((column) => ({ ...column })),
              p_confirmed: mapping.confirmed,
            }),
          ),
        ),
      ),

    requestPlan: async (target: EditTarget) =>
      own(
        answered(
          requestedSchema,
          await client.rpc(
            "request_data_import_plan",
            rpcArgs("request_data_import_plan", edit(target)),
          ),
        ),
      ),

    decideRows: async (
      operationId: string,
      {
        importId,
        planRevision,
        choice,
        reason,
        rows,
      }: {
        readonly importId: string;
        readonly planRevision: number;
        readonly choice: RowChoice;
        readonly reason: string;
        readonly rows: readonly number[];
      },
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "decide_data_import_rows",
            rpcArgs("decide_data_import_rows", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_plan_revision: planRevision,
              p_choice: choice,
              p_reason_code: reason,
              p_rows: [...rows],
            }),
          ),
        ),
      ),

    readRows: async (wanted: RowsWanted) =>
      answered(
        reviewRowsSchema,
        await client.rpc(
          "read_data_import_rows",
          rpcArgs("read_data_import_rows", {
            p_tenant_id: tenantId,
            p_import_id: wanted.importId,
            p_plan_revision: wanted.planRevision,
            p_group: wanted.group ?? null,
            p_reason_code: wanted.reason ?? null,
            p_problem_code: wanted.problem ?? null,
            p_search: wanted.search ?? null,
            p_after_row: wanted.afterRow,
            p_limit: wanted.limit,
          }),
        ),
      ),

    confirm: async (
      operationId: string,
      importId: string,
      planRevision: number,
    ) =>
      own(
        answered(
          requestedSchema,
          await client.rpc(
            "confirm_data_import",
            rpcArgs("confirm_data_import", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_plan_revision: planRevision,
            }),
          ),
        ),
      ),

    read: async (importId: string) =>
      own(
        answered(
          foundSchema,
          await client.rpc(
            "read_data_import",
            rpcArgs("read_data_import", {
              p_tenant_id: tenantId,
              p_import_id: importId,
            }),
          ),
        ),
      ),

    readPlan: async (importId: string, planRevision: number) =>
      answered(
        contentSchema,
        await client.rpc(
          "read_data_import_plan",
          rpcArgs("read_data_import_plan", {
            p_tenant_id: tenantId,
            p_import_id: importId,
            p_plan_revision: planRevision,
          }),
        ),
      ),

    readProblems: async (importId: string, afterRow: number, limit: number) =>
      answered(
        problemsSchema,
        await client.rpc(
          "read_data_import_problems",
          rpcArgs("read_data_import_problems", {
            p_tenant_id: tenantId,
            p_import_id: importId,
            p_after_row: afterRow,
            p_limit: limit,
          }),
        ),
      ),

    readOutcomes: async (
      importId: string,
      outcome: (typeof ROW_OUTCOMES)[number],
      afterRow: number,
      limit: number,
    ) =>
      answered(
        outcomesSchema,
        await client.rpc(
          "read_data_import_outcomes",
          rpcArgs("read_data_import_outcomes", {
            p_tenant_id: tenantId,
            p_import_id: importId,
            p_outcome: outcome,
            p_after_row: afterRow,
            p_limit: limit,
          }),
        ),
      ),
  };
}

export type ImportRecords = ReturnType<typeof createImportRecords>;
