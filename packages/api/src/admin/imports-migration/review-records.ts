import { toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import { columnUseSchema } from "./column-use";
import { changesSchema, valueSchema } from "./import-job-records";
import { DUPLICATE_KINDS, MATCH_REASONS, ROW_REASONS } from "./import-owners";
import type { FieldChange, PersonToValidate } from "./import-owners";
import {
  answered,
  ownAnswer,
  problemSchema,
  savedSchema,
} from "./import-records";
import type { ProblemCode, RowOutcome, Saved } from "./import-records";
import { DECIDED_TOGETHER, REVIEW_GROUPS, ROW_CHOICES } from "./plan-groups";
import type { ReviewGroup, RowChoice } from "./plan-groups";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const matchSchema = z.object({
  set_records: z.array(z.guid()).nullish(),
  excluded: z.boolean().optional(),
  reason_code: z.enum(MATCH_REASONS).catch("uncertain_match").nullable(),
  record_id: z.guid().nullable(),
  multiple: z.boolean().optional(),
  refused_choice: z.enum(ROW_CHOICES).nullable(),
  left_out_fields: z.tuple([z.literal("email")]).nullable(),
  address_from_service: z.boolean(),
});

const visibleChanges = changesSchema.transform((changes) =>
  changes.filter((change) => !change.kept || !change.alreadyRestricted),
);

const cellsSchema = z.array(
  z.object({
    field: z.string().nullable(),
    column: z.int().positive(),
    value: z.string(),
  }),
);

const reviewRowSchema = matchSchema.extend({
  address: z
    .object({
      state: z.enum(["open", "holds", "shares"]),
      basis: z
        .enum(["source", "legacy_payer", "source_primary", "chosen", "in_asym"])
        .nullable(),
      seen: z.int().positive(),
      rows: z.int().positive(),
      first_rows: z.array(z.int().positive()).max(10),
      first_groups: z.array(z.enum(REVIEW_GROUPS)).optional(),
      holder_row: z.int().positive().nullable(),
      yours: z.boolean().nullable(),
      records: z.array(z.guid()).nullable(),
    })
    .nullish(),
  related: z
    .object({
      row: z.int().positive(),
      relation: z.enum(["same_source_id", "same_person", "possible_duplicate"]),
      same_household: z.boolean(),
      group: z.enum(REVIEW_GROUPS).nullish(),
      first_repeat: z.int().positive().nullish(),
      source_row: z.int().positive().nullish(),
      email_row: z.int().positive().nullish(),
    })
    .nullish(),
  row: z.int().positive(),
  group: z.enum(REVIEW_GROUPS),
  expired: z.boolean(),
  left_out_in_review: z.boolean(),
  brought_in: z.boolean().default(false),
  match_options: z
    .array(
      z.object({
        record_id: z.guid(),
        match_planned: z.enum(["fill_in", "no_change", "kept"]),
        changes: visibleChanges,
      }),
    )
    .optional(),
  cells: cellsSchema,
  file_cells: z
    .array(z.object({ column: z.int().positive(), value: z.string() }))
    .optional(),
  fixable: z
    .array(z.object({ column: z.int().positive(), value: z.string() }))
    .optional(),
  found_in: z.array(z.int().positive()).nullish(),
  problems: z.array(problemSchema),
  matched_by: z.enum(["source_id", "owner_rule"]).nullable(),
  match_planned: z.enum(["fill_in", "no_change", "kept"]).nullable(),
  changes: visibleChanges.nullable(),
  refused_fields: z.array(z.string()).nullable(),
  decision: z.enum(ROW_CHOICES).nullable(),
  decision_id: z.int().positive().nullable(),
  decided_by_viewer: z.boolean().nullable(),
  outcome_code: z.enum(ROW_REASONS).catch("changed_since_check").nullable(),
  unsure: z.boolean().default(false),
  added_record_id: z.guid().nullable().default(null),
  household_rows: z.int().nonnegative(),
});

export type ReviewRow = z.output<typeof reviewRowSchema>;

const optionPage = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  revision: z.int().positive(),
  values: z.array(
    z.object({
      row: z.int().positive(),
      field: z.string(),
      source: z.string(),
      spellings: z.array(z.string()),
      other_spellings: z.int().nonnegative(),
      rows: z.int().positive(),
      decided: z.boolean(),
      optionId: z.string().nullable(),
    }),
  ),
});

const omittedRowsSchema = z
  .array(
    z.object({
      first_row: z.int().positive(),
      last_row: z.int().nonnegative().nullable(),
    }),
  )
  .nullish();

const omittedSchema = z.object({
  email: omittedRowsSchema,
  source_id: omittedRowsSchema,
});

export type OmittedIdentifiers = z.output<typeof omittedSchema>;

export type OmittedRows = z.output<typeof omittedRowsSchema>;

const reviewRowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  confirmed: z.boolean(),
  omitted_identifiers: omittedSchema.optional(),
  revision: z.int().positive().optional(),
  complete: z.boolean().optional(),
  brought_in_count: z.int().nonnegative().default(0),
  rows: z.array(reviewRowSchema),
});

const reviewRecordsSchema = z.object({
  revision: z.int().positive().optional(),
  brought_in_count: z.int().nonnegative().default(0),
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  records: z.array(
    matchSchema.extend({
      address_open: z.boolean().optional(),
      related: z.boolean().optional(),
      expired: z.boolean().optional(),
      left_out_in_review: z.boolean().optional(),
      brought_in: z.boolean().optional(),
      rows: z.int().positive(),
      last_row: z.int().positive(),
    }),
  ),
});

export type ReviewRecord = z.output<
  typeof reviewRecordsSchema
>["records"][number];

const resumeMatchesSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  match_ids: z.array(z.guid()),
  left_out_fields: z.array(z.string()),
});

const duplicatesSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  plan_revision: z.int().positive().nullable(),
  waiting: z.boolean(),
  unfinished: z.boolean(),
  filing_stopped: z.literal("authority_lost").nullish(),
  unfiled: z.array(z.int().positive()),
  fitted: z.array(
    z.object({ row: z.int().positive(), record_ids: z.array(z.guid()) }),
  ),
  rows: z.array(
    z.object({
      row: z.int().positive(),
      added_record_id: z.guid(),
      duplicate_id: z.guid(),
      duplicate_kind: z.enum(DUPLICATE_KINDS),
      other_record_id: z.guid(),
    }),
  ),
});

export type FiledDuplicate = z.output<typeof duplicatesSchema>["rows"][number];

const peopleSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  people: z.array(z.guid()),
  next_after: z.guid().nullable(),
});

const restrictionsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  people: z.array(
    z.object({
      record_id: z.guid(),
      restrictions: z.array(z.string()),
      restored_in: z.array(z.int().positive()),
    }),
  ),
  rows: z.array(
    z.object({
      row: z.int().positive(),
      restrictions: z.array(z.string()),
    }),
  ),
});

type AskedRestrictions = Pick<
  z.output<typeof restrictionsSchema>,
  "people" | "rows"
>;

export interface AskedAbout {
  readonly people: Iterable<string>;
  readonly rows: readonly number[];
}

const ownSavedSchema = savedSchema.extend({ tenant_id: z.guid() });

const decidedSchema = ownSavedSchema.extend({
  decided: z.int().nonnegative(),
});

const reviewCode = z.enum([
  "authority_lost",
  "person_unavailable",
  "organization_suspended",
  "not_switched_on",
  "replace_not_held",
  "held_row_has_closed_column",
  "repeated_failure",
  "stopped_by_person",
  "held_row_cannot_be_used",
]);

const heldRowSchema = z.object({
  row: z.int32().positive(),
  record_id: z.guid(),
  state: z.enum(["held", "reviewed", "expired"]),
  cells: cellsSchema,
  open: z.boolean().optional(),
  own: z.boolean().optional(),
  review_code: reviewCode.nullish(),
  prior_request_id: z.guid().nullable().optional(),
});

const freeHeldRowSchema = heldRowSchema.extend({
  state: z.literal("held"),
  open: z.literal(false),
  record_revision: z.string().min(1),
  prior_request_id: z.guid().nullable(),
  effects: z.array(valueSchema),
  household_rows: z.int().nonnegative(),
  has_source_id: z.boolean(),
  withheld: z.array(z.string()),
  withheld_restrictions: z.array(z.string()),
  address_from_service: z.boolean(),
});

const heldRowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  use: columnUseSchema.nullish(),
  required_fields: z.array(z.string()).nullish(),
  left_out_fields: z.array(z.string()).optional(),
  rows: z.array(z.union([freeHeldRowSchema, heldRowSchema])),
});

export type HeldRows = z.output<typeof heldRowsSchema>;

export type HeldRow = HeldRows["rows"][number];

const heldStatusSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  request_id: z.guid().nullable(),
  rows: z
    .array(
      heldRowSchema.pick({ row: true, record_id: true, state: true }).extend({
        code: reviewCode.nullable(),
        outcome: z
          .enum(["filled_in", "not_filled_in", "kept", "no_change"])
          .nullable(),
        reason_code: z.enum(ROW_REASONS).nullable(),
        saved_with_kept: z.boolean(),
      }),
    )
    .max(100),
});

export type HeldStatus = z.output<typeof heldStatusSchema>;

const readySchema = z.object({
  outcome: z.literal("ready"),
  tenant_id: z.guid(),
  pointers: z.record(z.string(), z.guid().nullable()),
});

const receiptSchema = ownSavedSchema.extend({
  refused: z.array(z.int32().positive()).max(100),
});

const existingReview = receiptSchema.extend({
  outcome: z.literal("existing"),
  request_id: z.null(),
  review_id: z.null(),
});

const recordedReview = receiptSchema.extend({
  outcome: z.literal("recorded"),
  request_id: z.guid(),
  review_id: z.guid(),
});

const probeSchema = z.discriminatedUnion("outcome", [
  readySchema,
  existingReview,
]);

const admissionSchema = z.discriminatedUnion("outcome", [
  recordedReview,
  existingReview,
]);

export interface HeldTarget {
  readonly row_number: number;
  readonly record_id: string;
}

export interface HeldSubmission extends HeldTarget {
  readonly prior_request_id: string | null;
  readonly changes: readonly FieldChange[];
  readonly household_rows: number;
  readonly may_replace: boolean;
  readonly email_match?: PersonToValidate["emailMatch"];
}

type HeldOperation = Pick<
  HeldRowLeftOut,
  "importId" | "operationId" | "planRevision"
>;

export interface RowsWanted {
  readonly importId: string;
  readonly planRevision: number;
  readonly group?: ReviewGroup | undefined;
  readonly reason?: string | undefined;
  readonly problem?: ProblemCode | undefined;
  readonly search?: string | undefined;
  readonly outcome?: RowOutcome | "did_not_come_in" | undefined;
  readonly afterRow: number;
  readonly limit: number;
}

export type RecordsWanted = Pick<
  RowsWanted,
  "importId" | "outcome" | "planRevision"
> & { readonly group?: ReviewGroup | undefined };

export interface RowsDecided {
  readonly operationId: string;
  readonly importId: string;
  readonly planRevision: number;
  readonly choice: RowChoice;
  readonly reason: string;
  readonly rows: readonly number[];
  readonly recordId?: string | undefined;
  readonly seenDecision: number | null;
  readonly skipChanged: boolean;
}

export type DecidedTogether = Pick<
  RowsDecided,
  "choice" | "importId" | "operationId" | "planRevision" | "seenDecision"
> & { readonly count: number };

export type HeldRowsWanted = Pick<RowsWanted, "importId" | "planRevision"> &
  ({ readonly afterRow: number } | { readonly row: number });

export interface HeldRowLeftOut {
  readonly operationId: string;
  readonly importId: string;
  readonly planRevision: number;
  readonly row: number;
  readonly recordId: string;
}

export const ROWS_AT_ONCE = 1000;

export const isDecidedTogether = ({
  reason_code: reason,
}: Pick<ReviewRow, "reason_code">): boolean => reason === DECIDED_TOGETHER;

export const rowsOf = (records: readonly Pick<ReviewRecord, "rows">[]) =>
  records.reduce((sum, { rows }) => sum + rows, 0);

export const choicesOf = (
  row: Pick<ReviewRow, "reason_code" | "record_id" | "refused_choice">,
): readonly RowChoice[] =>
  isDecidedTogether(row)
    ? []
    : ROW_CHOICES.filter(
        (choice) =>
          choice !== row.refused_choice &&
          (choice !== "use_match" || row.record_id !== null),
      );

export const groupChoices = (row: ReviewRecord | ReviewRow) =>
  choicesOf(row).filter((choice) => choice !== "use_match" || !row.multiple);

export function createReviewRecords(review: ImportReview, tenantId: string) {
  const own = ownAnswer(tenantId);

  const bringIn = async (
    asked: HeldOperation,
    items: readonly HeldTarget[],
    probe: boolean,
  ) =>
    await review.bringInHeld({
      p_operation_id: asked.operationId,
      p_import_id: asked.importId,
      p_plan_revision: asked.planRevision,
      p_items: toJson(items),
      p_probe: probe,
    });

  const decide = async (
    asked: Omit<RowsDecided, "recordId" | "rows">,
    rows: Json,
  ): Promise<(Saved & { readonly decided: number }) | Refused> =>
    own(
      answered(
        decidedSchema,
        await review.decideRows({
          p_operation_id: asked.operationId,
          p_import_id: asked.importId,
          p_plan_revision: asked.planRevision,
          p_choice: asked.choice,
          p_reason_code: asked.reason,
          p_rows: rows,
          p_seen_decision: asked.seenDecision,
          p_skip_changed: asked.skipChanged,
        }),
      ),
    );

  return {
    readValues: async (
      wanted: {
        readonly importId: string;
        readonly column: number;
        readonly afterRow: number;
        readonly search?: string | undefined;
        readonly spellingAfter?: number | undefined;
      },
      limit: number,
    ) =>
      own(
        answered(
          optionPage,
          await review.readValues({
            p_import_id: wanted.importId,
            p_column: wanted.column,
            p_after_row: wanted.afterRow,
            p_limit: limit,
            p_search: wanted.search ?? null,
            p_spelling_after: wanted.spellingAfter ?? 0,
          }),
        ),
      ),

    readRows: async (wanted: RowsWanted) =>
      own(
        answered(
          reviewRowsSchema,
          await review.readRows({
            p_import_id: wanted.importId,
            p_plan_revision: wanted.planRevision,
            p_group: wanted.group ?? null,
            p_reason_code: wanted.reason ?? null,
            p_problem_code: wanted.problem ?? null,
            p_search: wanted.search ?? null,
            p_outcome: wanted.outcome ?? null,
            p_after_row: wanted.afterRow,
            p_limit: wanted.limit,
          }),
        ),
      ),

    readResumeMatches: async (importId: string, planRevision: number) =>
      own(
        answered(
          resumeMatchesSchema,
          await review.readRecords({
            p_import_id: importId,
            p_plan_revision: planRevision,
            p_group: null,
            p_outcome: "awaiting_resume",
          }),
        ),
      ),

    readRecords: async (wanted: RecordsWanted) =>
      own(
        answered(
          reviewRecordsSchema,
          await review.readRecords({
            p_import_id: wanted.importId,
            p_plan_revision: wanted.planRevision,
            p_group: wanted.group ?? null,
            p_outcome: wanted.outcome ?? null,
          }),
        ),
      ),

    readDuplicates: async (importId: string, rows: readonly number[]) =>
      own(
        answered(
          duplicatesSchema,
          await review.readDuplicates({
            p_import_id: importId,
            p_rows: [...rows],
          }),
        ),
      ),

    readPeople: async (importId: string, after?: string) =>
      own(
        answered(
          peopleSchema,
          await review.readPeople({
            p_import_id: importId,
            p_after: after ?? null,
            p_limit: ROWS_AT_ONCE,
          }),
        ),
      ),

    readRestrictions: async (
      { importId, planRevision }: Pick<RowsWanted, "importId" | "planRevision">,
      { people, rows }: AskedAbout,
      leftOut: Iterable<string>,
    ): Promise<
      ({ readonly outcome: "found" } & AskedRestrictions) | Refused
    > => {
      const ids = [...new Set(people)];
      const found: AskedRestrictions = { people: [], rows: [] };
      const asked = Math.max(ids.length, rows.length);

      for (let first = 0; first < asked; first += ROWS_AT_ONCE) {
        const answer = own(
          answered(
            restrictionsSchema,
            await review.readRestrictions({
              p_import_id: importId,
              p_plan_revision: planRevision,
              p_people: ids.slice(first, first + ROWS_AT_ONCE),
              p_row_numbers: rows.slice(first, first + ROWS_AT_ONCE),
              p_left_out_fields: [...leftOut],
            }),
          ),
        );

        if (answer.outcome === "refused") {
          return answer;
        }

        found.people.push(...answer.people);
        found.rows.push(...answer.rows);
      }

      return { outcome: "found", ...found };
    },

    decideHolder: async (asked: {
      readonly operationId: string;
      readonly importId: string;
      readonly planRevision: number;
      readonly row: number;
      readonly seenAddress: number;
    }): Promise<(Saved & { readonly decided: number }) | Refused> =>
      own(
        answered(
          decidedSchema,
          await review.decideHolder({
            p_operation_id: asked.operationId,
            p_import_id: asked.importId,
            p_plan_revision: asked.planRevision,
            p_row_number: asked.row,
            p_seen_revision: asked.seenAddress,
          }),
        ),
      ),

    decideRows: async ({ rows, recordId, ...asked }: RowsDecided) =>
      await decide(
        asked,
        recordId === undefined
          ? [...rows]
          : rows.map((row) => ({ row, record_id: recordId })),
      ),

    decideTogether: async ({ count, ...asked }: DecidedTogether) =>
      await decide(
        { ...asked, reason: DECIDED_TOGETHER, skipChanged: false },
        count,
      ),

    readHeld: async ({ importId, planRevision, ...wanted }: HeldRowsWanted) =>
      own(
        answered(
          heldRowsSchema,
          await review.readHeld({
            p_import_id: importId,
            p_plan_revision: planRevision,
            p_row_number: "row" in wanted ? wanted.row : null,
            p_after_row: "afterRow" in wanted ? wanted.afterRow : 0,
            p_limit: ROWS_AT_ONCE,
          }),
        ),
      ),

    readHeldStatus: async (
      importId: string,
      planRevision: number,
    ): Promise<HeldStatus | Refused> => {
      const reply = await review.readHeldStatus({
        p_import_id: importId,
        p_plan_revision: planRevision,
      });

      if (reply.error?.code === "PGRST202" || reply.error?.code === "42883") {
        return {
          outcome: "found",
          tenant_id: tenantId,
          request_id: null,
          rows: [],
        };
      }

      return own(answered(heldStatusSchema, reply));
    },

    stopHeldReview: async ({
      importId,
      planRevision,
      requestId,
    }: {
      readonly importId: string;
      readonly planRevision: number;
      readonly requestId: string;
    }): Promise<Saved | Refused> => {
      const saved = own(
        answered(
          ownSavedSchema,
          await review.stopHeldReview({
            p_import_id: importId,
            p_plan_revision: planRevision,
            p_request_id: requestId,
          }),
        ),
      );

      return saved.outcome !== "refused" &&
        (saved.import.tenantId !== tenantId ||
          saved.import.id !== importId ||
          saved.import.plan?.revision !== planRevision)
        ? refuse("unexpected_failure")
        : saved;
    },

    probeHeld: async (asked: HeldOperation, items: readonly HeldTarget[]) =>
      own(answered(probeSchema, await bringIn(asked, items, true))),

    bringInHeld: async (
      asked: HeldOperation,
      items: readonly HeldSubmission[],
    ) => own(answered(admissionSchema, await bringIn(asked, items, false))),

    leaveOutHeld: async (asked: HeldRowLeftOut): Promise<Saved | Refused> =>
      own(
        answered(
          ownSavedSchema,
          await review.leaveOutHeld({
            p_operation_id: asked.operationId,
            p_import_id: asked.importId,
            p_plan_revision: asked.planRevision,
            p_row_number: asked.row,
            p_record_id: asked.recordId,
          }),
        ),
      ),
  };
}
