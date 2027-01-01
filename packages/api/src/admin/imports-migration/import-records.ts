import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import {
  findingsSchema,
  refusedSchema as refusedColumnSchema,
  rulesSchema,
} from "./column-schemas";
import type { SentRules } from "./column-schemas";
import { COLUMN_MODES, LEFT_OUT_REASONS, PROPOSED_AS } from "./column-labels";
import type { ClearAction, ColumnMode } from "./column-labels";
import {
  columnClearsSchema,
  columnModesSchema,
  withModes,
} from "./column-modes";
import { DATA_TOOLS_KEYS } from "./data-tools-levels";
import type { DataToolsKey } from "./data-tools-levels";
import { historySchema } from "./import-history";
import { READING_CHANGED } from "./import-words";
import { outcomeCode } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import type { ReviewGroup } from "./plan-groups";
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
  "waiting_to_start",
  "importing",
  "stopping",
  "done",
  "needs_attention",
  "stopped",
  "failed",
  "discarded",
] as const;

export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const FILE_TYPES = ["csv", "tsv", "txt", "xlsx"] as const;

export const SEPARATORS = [",", ";", "\t"] as const;

const count = z.int().nonnegative();

const replacedSchema = z.object({
  needs_fixing: count,
  needs_decision: count,
  new: count,
  fill_in: count,
  no_change: count,
  kept: count,
  left_out: count,
  held: count,
  replaces: z.record(z.string(), count).optional(),
  clears: z.record(z.string(), count).optional(),
} satisfies Record<ReviewGroup, typeof count> &
  Record<"clears" | "replaces", z.ZodType>);

const fileChoiceSchema = z
  .object({
    file_id: z.guid(),
    read_revision: z.int().positive(),
    separator: z.enum(SEPARATORS).nullable(),
    header_row: z.int().positive().nullable(),
  })
  .transform((row) => ({
    fileId: row.file_id,
    readRevision: row.read_revision,
    separator: row.separator ?? undefined,
    headerRow: row.header_row ?? undefined,
  }));

const importSchema = z
  .object({
    tenant_id: z.guid(),
    id: z.guid(),
    kind: z.enum(IMPORT_KINDS),
    name: z.string(),
    status: z.enum(IMPORT_STATUSES),
    revision: z.int().positive(),
    updated_at: z.string().optional(),
    edited_plan_revision: z.int().positive().nullable().optional(),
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
    expired_count: count,
    reviewed_count: count,
    review_left_out_count: count,
    review_filled_in_count: count.default(0),
    review_not_filled_in_count: count.default(0),
    review_no_change_count: count.default(0),
    review_kept_count: count.default(0),
    review_saved: z.boolean().default(false),
    replaced_counts: replacedSchema.nullable(),
    update_count: count.nullable(),
    checking_started_at: z.string().nullable(),
    checking_stopped: outcomeCode.catch("unexpected_failure").nullable(),
    checking_revision: z.int().positive().nullable(),
    checking_profile_id: z.guid().nullable(),
    written_count: count,
    not_written_count: count,
    filled_in_count: count,
    not_filled_in_count: count,
    kept_outcome_count: count,
    kept_saved_count: count,
    moved_to_kept_count: count,
    handed_out_to: count,
    part_saved: z.boolean(),
    saved_before_resume: z.boolean().default(false),
    finished_at: z.string().nullable(),
    confirmed_at: z.string().nullable(),
    acting_profile_id: z.guid().nullable(),
    importing_stopped: outcomeCode.catch("unexpected_failure").nullable(),
    source_namespace_id: z.guid().nullish(),
    file_choice: fileChoiceSchema.nullish(),
    prepares: z.boolean().optional(),
    column_modes: columnModesSchema.nullish(),
    column_clears: columnClearsSchema.nullish(),
  })
  .transform((row) => ({
    tenantId: row.tenant_id,
    id: row.id,
    kind: row.kind,
    name: row.name,
    status: row.status,
    revision: row.revision,
    ...(row.status === "discarded" && { discardedRows: row.row_count }),
    ...(row.updated_at && { updatedAt: row.updated_at }),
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
            ...(row.edited_plan_revision === row.plan_revision && {
              needsCheck: true,
            }),
            rows: row.row_count ?? 0,
            new: row.new_count ?? 0,
            updates: row.update_count ?? 0,
            needsFixing: row.needs_fixing_count ?? 0,
            groups: {
              needs_fixing: row.needs_fixing_count ?? 0,
              needs_decision: row.needs_decision_count ?? 0,
              new: row.new_count ?? 0,
              fill_in:
                (row.fill_in_count ?? 0) -
                row.moved_to_kept_count +
                row.review_filled_in_count +
                row.review_not_filled_in_count,
              no_change:
                (row.no_change_count ?? 0) + row.review_no_change_count,
              kept:
                (row.kept_count ?? 0) +
                row.moved_to_kept_count +
                row.review_kept_count,
              left_out:
                (row.left_out_count ?? 0) +
                row.expired_count +
                row.review_left_out_count,
              held:
                (row.held_count ?? 0) - row.expired_count - row.reviewed_count,
            } satisfies Record<ReviewGroup, number>,
          },
    replaced: row.replaced_counts ?? undefined,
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
    filledIn: row.filled_in_count,
    notFilledIn: row.not_filled_in_count,
    keptOutcomes: row.kept_outcome_count,
    keptSaved: row.kept_saved_count,
    notReviewedInTime: row.expired_count,
    leftOutInReview: row.review_left_out_count,
    confirmed: row.confirmed_at !== null,
    broughtIn: row.reviewed_count - row.review_left_out_count,
    inReview: row.review_filled_in_count + row.review_not_filled_in_count,
    reviewSaved: row.review_saved,
    hasStartedSaving:
      row.handed_out_to > 0 || row.saved_before_resume || row.review_saved,
    partSaved: row.part_saved,
    endedAt: row.finished_at ?? undefined,
    actingPersonId: row.acting_profile_id ?? undefined,
    stopped: row.importing_stopped ?? undefined,
    sourceNamespaceId: row.source_namespace_id ?? undefined,
    fileChoice: row.file_choice ?? undefined,
    prepares: row.prepares !== false,
    columnModes: row.column_modes ?? [],
    columnClears: row.column_clears ?? [],
  }));

export type ImportRecord = Readonly<z.output<typeof importSchema>>;

const columnSchema = z.object({
  column: z.int().positive(),
  header: z.string(),
  empty: z.boolean(),
  refused: refusedColumnSchema.optional(),
  proposed: z.string().nullable(),
  proposedAs: z.enum(PROPOSED_AS).optional(),
  restrictionField: z.string().optional(),
  examples: z.array(z.string()).readonly().optional(),
  field: z.string().nullable(),
  chosen: z.boolean().optional(),
  reason: z.enum(LEFT_OUT_REASONS).optional(),
  fromAddressService: z.boolean().optional(),
  rules: rulesSchema.optional(),
  found: findingsSchema.optional(),
  mode: z.enum(COLUMN_MODES).optional(),
  clears: z.literal(true).optional(),
});

export type ImportColumn = Readonly<z.output<typeof columnSchema>>;

const rememberedSchema = z.object({
  id: z.guid(),
  version: z.int().positive(),
  tenantId: z.guid(),
  environment: z.enum(["production", "preview"]),
  sourceId: z.guid(),
  kind: z.enum(IMPORT_KINDS),
  headers: z.array(z.string()),
  fields: z.array(z.string().nullable()),
});

export type RememberedVersion = Readonly<
  Pick<z.output<typeof rememberedSchema>, "id" | "version">
>;

export const mappingSchema = z
  .object({
    version: z.int().positive(),
    environment: z.enum(["production", "preview"]).optional(),
    remembered: rememberedSchema.nullish(),
    header_row: z.int().positive(),
    has_edits: z.boolean().optional(),
    separator: z.enum(SEPARATORS).nullable(),
    text_encoding: z.literal("windows-1252").nullable(),
    sheet: z.int().positive().nullish(),
    sheet_name: z.string().nullish(),
    columns: z.array(columnSchema),
    confirmed: z.boolean(),
  })
  .transform((row, context) => {
    const { version, header_row: headerRow, columns, confirmed } = row;

    const shared = {
      version,
      headerRow,
      columns,
      confirmed,
      ...(row.remembered &&
        row.environment && {
          remembered: { saved: row.remembered, environment: row.environment },
        }),
      ...(row.has_edits && { hasEdits: true }),
    };

    if (row.separator !== null) {
      return {
        ...shared,
        separator: row.separator,
        encoding: row.text_encoding ?? undefined,
        sheet: undefined,
      };
    }

    const ordinal = row.sheet ?? undefined;
    const name = row.sheet_name ?? undefined;

    if (ordinal === undefined || name === undefined) {
      context.addIssue({
        code: "custom",
        message: "A mapping has a separator or a sheet",
      });

      return z.NEVER;
    }

    return {
      ...shared,
      separator: undefined,
      encoding: undefined,
      sheet: { ordinal, name },
    };
  });

export interface GivenColumn extends Omit<ImportColumn, "rules"> {
  readonly rules?: SentRules | undefined;
}

export type ImportMapping = Readonly<z.output<typeof mappingSchema>>;

export const PROBLEM_CODES = [
  "conflicting_value",
  "date_not_read",
  "date_with_zone",
  "decimal_id",
  "extra_cell",
  "lost_zeros",
  "malformed_quote",
  "merged_cell",
  "missing_value",
  "number_for_word",
  "partial_date",
  "scientific_id",
  "scientific_number",
  "shifted_row",
  "spreadsheet_error",
  "totals_row",
  "unknown_option",
  "unusable_id",
  "value_not_accepted",
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

export const problemSchema = z.object({
  code: z.enum(PROBLEM_CODES),
  column: z.int().positive(),
  field: z.string().nullable(),
  cells: z
    .object({ found: count.positive(), named: count.positive() })
    .optional(),
});

export type Problem = Readonly<z.output<typeof problemSchema>>;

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
  check_out_of_date: "check_out_of_date",
  needs_fixing: "rows_need_fixing",
  needs_decision: "rows_need_decision",
  nothing_to_add: "nothing_to_add",
  nothing_editable: "nothing_editable",
  other_import_running: "other_import_running",
  source_not_found: "source_not_named",
  has_started_saving: "import_has_started_saving",
  already_ended: "import_ended",
  already_running: "already_running",
  rows_no_longer_kept: "rows_no_longer_kept",
  column_closed: "access_refused",
  name_needed: "name_needed",
  column_always_used: "column_always_used",
  column_cannot_replace: "column_cannot_replace",
  replace_not_held: "replace_not_held",
  column_cannot_clear: "column_cannot_clear",
  clear_not_held: "clear_not_held",
  clear_not_confirmed: "clear_not_confirmed",
  held_row_not_found: "held_row_not_found",
  already_reviewed: "held_row_already_reviewed",
  review_time_over: "not_reviewed_in_time",
  not_eligible: "reversal_not_possible",
  window_closed: "reversal_window_closed",
  still_writing: "reversal_still_writing",
  evidence_unavailable: "reversal_evidence_missing",
  already_confirmed: "reversal_already_confirmed",
  import_reversal_off: "import_reversal_off",
  refresh_required: "reversal_out_of_date",
  superseded: "reversal_out_of_date",
  expired: "reversal_expired",
  nothing_to_reverse: "nothing_to_reverse",
  already_finished: "reversal_already_finished",
  already_stopped: "reversal_already_stopped",
  import_reversal_confirmed: "import_reversal_confirmed",
  has_to_be_kept: "draft_must_be_kept",
} as const satisfies Readonly<Record<string, OutcomeCode>>;

const refusedSchema = z.object({
  outcome: z.enum([
    "not_found",
    "not_switched_on",
    "changed_elsewhere",
    "check_out_of_date",
    "needs_fixing",
    "needs_decision",
    "nothing_to_add",
    "nothing_editable",
    "other_import_running",
    "source_not_found",
    "has_started_saving",
    "already_ended",
    "already_running",
    "rows_no_longer_kept",
    "column_closed",
    "name_needed",
    "column_always_used",
    "column_cannot_replace",
    "replace_not_held",
    "column_cannot_clear",
    "clear_not_held",
    "clear_not_confirmed",
    "held_row_not_found",
    "already_reviewed",
    "review_time_over",
    "not_eligible",
    "window_closed",
    "still_writing",
    "evidence_unavailable",
    "already_confirmed",
    "import_reversal_off",
    "refresh_required",
    "superseded",
    "expired",
    "nothing_to_reverse",
    "already_finished",
    "already_stopped",
    "import_reversal_confirmed",
    "has_to_be_kept",
  ]),
  reading_changed: z.literal(true).optional(),
});

export const savedSchema = z.object({
  outcome: z.enum(["recorded", "existing"]),
  import: importSchema,
});

const requestedSchema = savedSchema.extend({
  request_id: z.guid().nullable(),
});

export const nextRequest = z
  .object({
    id: z.guid(),
    import_id: z.guid(),
    context: z.object({
      planRevision: z.int().positive(),
      chunk: z.int().positive(),
      actorId: z.guid(),
    }),
  })
  .nullable();

export type NextRequest = Readonly<z.output<typeof nextRequest>>;

const endedSchema = savedSchema.extend({ request: nextRequest });

export type EndWish = "cancel" | "stop";

export const waitsForSchema = z.object({
  in_front: z.enum([
    "import",
    "import_reversal",
    "review",
    "first_importer",
    "older_job",
  ]),
  kind: z.enum(IMPORT_KINDS).nullable(),
  started_at: z.string().nullable(),
  started_by: z.string().nullable(),
});

export type WaitsFor = Readonly<z.output<typeof waitsForSchema>>;

const valuesPerField = z.record(z.string(), count);

const peopleSchema = z.object({
  new: count,
  updates: count,
  uncertain: z.boolean().optional(),
  source_conflict: z.boolean().optional(),
  replaces: valuesPerField.optional(),
  clears: valuesPerField.optional(),
});

export const clearsConfirmedSchema = z.record(
  z.string(),
  z.object({
    values: count,
    operation_id: z.guid(),
    matches_changed: z.boolean().optional(),
  }),
);

export const needSchema = z.strictObject({ key: z.enum(DATA_TOOLS_KEYS) });

const ONLY_RUN: readonly DataToolsKey[] = ["imports.run"];

const confirmationMapping = z
  .strictObject({
    confirmed: z.boolean(),
    columns: z.array(
      z.strictObject({
        field: z.string().nullable(),
        mode: z.enum(["ignore", "replace"]).optional(),
        clears: z.literal(true).optional(),
        override: z
          .strictObject({
            column: z.int().positive(),
            at: z.iso.datetime({ offset: true }),
            yours: z.boolean(),
          })
          .optional(),
      }),
    ),
  })
  .transform(({ confirmed, columns }) => ({
    confirmed,
    columns: columns.map((column, index) => ({
      ...column,
      column: index + 1,
      header: "",
      empty: false,
      proposed: null,
    })),
  }));

const dateOfDiscard = z.iso.datetime({ offset: true }).nullish();

export const discardFields = {
  discard_at: dateOfDiscard,
  discarded_at: dateOfDiscard,
  expired: z.boolean().optional(),
};

export const renameSchema = z
  .object({
    version: z.int().positive(),
    renamed_at: z.string(),
    renamed_by_name: z.string().nullable(),
  })
  .nullish();

const foundSchema = z
  .object({
    outcome: z.literal("found"),
    import: z.preprocess(
      (value) => ({
        file_id: null,
        file_name: null,
        file_type: null,
        file_bytes: null,
        mapping_version: null,
        checking_profile_id: null,
        acting_profile_id: null,
        ...z.record(z.string(), z.unknown()).safeParse(value).data,
      }),
      importSchema,
    ),
    outcomes: z.record(z.string(), count).nullable(),
    reversal_deadline: z.string().nullable(),
    reversal_confirmed: z.boolean().default(false),
    review_deadline: z.string().nullable(),
    review_ended: z.boolean(),
    people_saved: z.boolean().default(false),
    rows_kept: z.boolean().default(false),
    started_by_name: z.string().nullable(),
    ...discardFields,
    last_rename: renameSchema,
    shown_status: z.enum(IMPORT_STATUSES),
    history: historySchema.default([]),
    resume_fields: z.array(z.string()).optional(),
    resume_replaces: z
      .array(z.object({ key: z.string(), kind: z.string() }))
      .default([]),
    time_zone: z.string(),
    stopped_for: z.string().nullable(),
    waits_for: waitsForSchema.nullable(),
    people: peopleSchema.nullable(),
    needs: z
      .array(needSchema)
      .nullish()
      .transform((needs) => needs?.map(({ key }) => key) ?? ONLY_RUN),
    replaces: valuesPerField
      .nullish()
      .transform((replaces) => replaces ?? undefined),
    clears: valuesPerField.nullish().transform((clears) => clears ?? undefined),
    clears_since: valuesPerField
      .nullish()
      .transform((since) => since ?? undefined),
    clears_confirmed: clearsConfirmedSchema
      .nullish()
      .transform((confirmed) => confirmed ?? undefined),
    check_opened: z.boolean(),
    reading_changed: z.boolean().default(false),
    mapping: z.union([mappingSchema, confirmationMapping]).nullable(),
    left_out_fields: z.array(
      z.discriminatedUnion("reason_code", [
        z.object({
          field_key: z.string(),
          reason_code: z.literal("confirmer_cannot_edit"),
        }),
        z.object({
          field_key: z.string(),
          reason_code: z.literal("right_ended"),
          first_row: z.int().positive(),
          last_row: z.int().nonnegative().nullish(),
        }),
      ]),
    ),
  })
  .transform(({ mapping, ...rest }) => {
    const prepared =
      mapping !== null && "version" in mapping
        ? {
            ...mapping,
            columns: withModes(
              mapping.columns,
              rest.import.columnModes,
              rest.import.columnClears,
            ),
          }
        : null;

    return {
      ...rest,
      mapping: prepared,
      confirmationMapping: prepared ?? mapping,
    };
  });

export type FoundImport = Readonly<z.output<typeof foundSchema>>;

export const needsBesideRun = ({ needs }: Pick<FoundImport, "needs">) =>
  needs.filter((key) => key !== "imports.run");

export const isClearConfirmed = (
  confirmation: z.infer<typeof clearsConfirmedSchema>[string] | undefined,
  values: number | undefined,
) =>
  values !== undefined &&
  confirmation?.values === values &&
  !confirmation.matches_changed;

export const isClearOpen = (
  {
    clears = {},
    clears_confirmed: confirmed = {},
  }: Pick<FoundImport, "clears" | "clears_confirmed">,
  leftOut: readonly string[],
): boolean =>
  Object.entries(clears).some(
    ([field, values]) =>
      values > 0 &&
      !leftOut.includes(field) &&
      !isClearConfirmed(confirmed[field], values),
  );

const writableSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  people: peopleSchema.extend({ not_writable: count }),
});

const contentSchema = z.object({
  outcome: z.literal("found"),
  content: z.string(),
});

const problemsSchema = z.object({
  outcome: z.literal("found"),
  rows: problemRowsSchema,
});

export const ROW_OUTCOMES = [
  "added",
  "not_added",
  "filled_in",
  "not_filled_in",
  "kept",
] as const;

export type RowOutcome = (typeof ROW_OUTCOMES)[number];

const OPEN_OUTCOMES = ["partly_saved", "no_result", "not_reached"] as const;

const MISSING_OUTCOMES = [
  ...OPEN_OUTCOMES,
  "not_added",
  "not_filled_in",
  "left_out",
  "held",
] as const;

export interface RowsThatDidNotComeIn {
  readonly rows: number;
  readonly open: number;
}

export function didNotComeIn(
  outcomes: FoundImport["outcomes"],
): RowsThatDidNotComeIn {
  const countOf = (codes: readonly string[]) =>
    codes.reduce((sum, code) => sum + (outcomes?.[code] ?? 0), 0);

  return { rows: countOf(MISSING_OUTCOMES), open: countOf(OPEN_OUTCOMES) };
}

export function answered<Answer>(
  schema: z.ZodType<Answer>,
  { data, error }: Reply,
): Answer | Refused {
  if (error !== null) {
    return refuse(failureCode(error));
  }

  const refused = refusedSchema.safeParse(data).data;

  if (refused !== undefined) {
    const refusal = refuse(REFUSALS[refused.outcome]);

    return refused.reading_changed
      ? { ...refusal, advice: READING_CHANGED }
      : refusal;
  }

  return schema.safeParse(data).data ?? refuse("unexpected_failure");
}

export const ownAnswer =
  (tenantId: string) =>
  <Answer extends { readonly tenant_id: string }>(
    answer: Answer | Refused,
  ): Answer | Refused =>
    "tenant_id" in answer && answer.tenant_id !== tenantId
      ? refuse("unexpected_failure")
      : answer;

export interface Saved {
  readonly outcome: "recorded" | "existing";
  readonly import: ImportRecord;
}

export type FileChoice = Partial<
  Pick<NonNullable<ImportRecord["fileChoice"]>, "headerRow" | "separator">
>;

export interface EditTarget {
  readonly operationId: string;
  readonly importId: string;
  readonly expectedRevision: number;
}

export type ChosenSource =
  | { readonly id: string }
  | { readonly newSource: string };

const sentColumns = (
  given: readonly GivenColumn[],
  areChoices: boolean,
  resetEdits: boolean,
  newSource: string | undefined,
  remembered?: RememberedVersion,
  mappingOnly = false,
) => {
  const columns = z
    .json()
    .parse(given.map(({ mode: _, clears: __, ...column }) => column));

  return areChoices ||
    resetEdits ||
    newSource !== undefined ||
    mappingOnly ||
    remembered !== undefined
    ? {
        ...(mappingOnly && { mappingOnly }),
        ...(remembered && { remembered }),
        ...(areChoices && { choices: true }),
        ...(resetEdits && { resetEdits }),
        ...(newSource !== undefined && { newSource }),
        columns,
      }
    : columns;
};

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

    recordColumns: async (
      target: EditTarget & { readonly resetEdits?: boolean | undefined },
      {
        columns,
        areChoices = false,
        ...mapping
      }: Pick<
        ImportMapping,
        "confirmed" | "encoding" | "headerRow" | "separator"
      > & {
        readonly columns: readonly GivenColumn[];
        readonly areChoices?: boolean;
      },
      source?: ChosenSource,
      remembered?: RememberedVersion,
      mappingOnly = false,
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "record_data_import_columns",
            rpcArgs("record_data_import_columns", {
              ...edit(target),
              p_header_row: mapping.headerRow,
              p_separator: mapping.separator ?? null,
              p_text_encoding: mapping.encoding ?? null,
              p_columns: sentColumns(
                columns,
                areChoices,
                target.resetEdits === true,
                source && "newSource" in source ? source.newSource : undefined,
                remembered,
                mappingOnly,
              ),
              p_confirmed: mapping.confirmed,
              p_source_namespace_id:
                source && "id" in source ? source.id : null,
            }),
          ),
        ),
      ),

    recordFileChoice: async (
      target: EditTarget,
      { headerRow, separator }: FileChoice,
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "record_data_import_columns",
            rpcArgs("record_data_import_columns", {
              ...edit(target),
              p_header_row: headerRow ?? null,
              p_separator: separator ?? null,
              p_text_encoding: null,
              p_columns: { fileChoice: true },
              p_confirmed: false,
              p_source_namespace_id: null,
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

    chooseMode: async (
      target: EditTarget,
      choice: {
        readonly planRevision: number;
        readonly column: number;
        readonly mode: ColumnMode;
      },
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "set_data_import_column_mode",
            rpcArgs("set_data_import_column_mode", {
              ...edit(target),
              p_plan_revision: choice.planRevision,
              p_column: choice.column,
              p_mode: choice.mode,
            }),
          ),
        ),
      ),

    clearColumn: async (
      target: EditTarget,
      choice: {
        readonly planRevision: number;
        readonly column: number;
        readonly action: ClearAction;
        readonly values?: number | undefined;
      },
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "set_data_import_column_clear",
            rpcArgs("set_data_import_column_clear", {
              ...edit(target),
              p_plan_revision: choice.planRevision,
              p_column: choice.column,
              p_action: choice.action,
              p_values: choice.values ?? null,
            }),
          ),
        ),
      ),

    confirm: async (
      target: EditTarget,
      planRevision: number,
      mayWait: boolean,
      leftOutFields: readonly string[],
      omittedRows: readonly number[],
    ) =>
      own(
        answered(
          requestedSchema,
          await client.rpc(
            "confirm_data_import",
            rpcArgs("confirm_data_import", {
              ...edit(target),
              p_plan_revision: planRevision,
              p_may_wait: mayWait,
              p_left_out_fields: [...leftOutFields],
              p_omitted_rows: [...omittedRows],
            }),
          ),
        ),
      ),

    resume: async (target: EditTarget, leftOut: readonly string[]) =>
      own(
        answered(
          endedSchema,
          await client.rpc(
            "resume_data_import",
            rpcArgs("resume_data_import", {
              ...edit(target),
              p_left_out_fields: [...leftOut],
            }),
          ),
        ),
      ),

    end: async (operationId: string, importId: string, wish: EndWish) =>
      own(
        answered(
          endedSchema,
          await client.rpc(
            "end_data_import",
            rpcArgs("end_data_import", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_wish: wish,
            }),
          ),
        ),
      ),

    chooseValue: async (
      request: EditTarget & {
        readonly column: number;
        readonly row: number;
        readonly optionId: string | null;
      },
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "record_data_import_value",
            rpcArgs("record_data_import_value", {
              p_tenant_id: tenantId,
              p_operation_id: request.operationId,
              p_import_id: request.importId,
              p_expected_revision: request.expectedRevision,
              p_column: request.column,
              p_row: request.row,
              p_option_id: request.optionId,
            }),
          ),
        ),
      ),

    discard: async (
      operationId: string,
      importId: string,
      expectedRevision: number,
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "discard_data_import",
            rpcArgs("discard_data_import", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_expected_revision: expectedRevision,
            }),
          ),
        ),
      ),

    rename: async (
      operationId: string,
      importId: string,
      expectedVersion: number,
      name: string,
    ) =>
      own(
        answered<Saved>(
          savedSchema,
          await client.rpc(
            "rename_data_import",
            rpcArgs("rename_data_import", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_expected_name_version: expectedVersion,
              p_name: name,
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

    countWritable: async (
      importId: string,
      leftOutFields: readonly string[],
    ): Promise<z.output<typeof writableSchema> | Refused> => {
      const answer = answered(
        writableSchema,
        await client.rpc(
          "count_data_import_people",
          rpcArgs("count_data_import_people", {
            p_tenant_id: tenantId,
            p_import_id: importId,
            p_left_out_fields: [...leftOutFields],
          }),
        ),
      );

      return answer.outcome === "found" && answer.tenant_id !== tenantId
        ? refuse("unexpected_failure")
        : answer;
    },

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
  };
}

export type ImportRecords = ReturnType<typeof createImportRecords>;
