import { z } from "zod";

import type { ImportReview } from "../../identity/tenant-guard";
import { MATCH_REASONS } from "./import-owners";
import { answered, problemSchema, savedSchema } from "./import-records";
import type { ProblemCode, Saved } from "./import-records";
import { REVIEW_GROUPS, ROW_CHOICES } from "./plan-groups";
import type { ReviewGroup, RowChoice } from "./plan-groups";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const reviewRowSchema = z.object({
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
  refused_choice: z.enum(ROW_CHOICES).nullable(),
  decision: z.enum(ROW_CHOICES).nullable(),
  decision_id: z.int().positive().nullable(),
  decided_by_viewer: z.boolean().nullable(),
});

export type ReviewRow = z.output<typeof reviewRowSchema>;

const reviewRowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  rows: z.array(reviewRowSchema),
});

const decidedSchema = savedSchema.extend({
  tenant_id: z.guid(),
  decided: z.int().nonnegative(),
});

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

export interface RowsDecided {
  readonly operationId: string;
  readonly importId: string;
  readonly planRevision: number;
  readonly choice: RowChoice;
  readonly reason: string;
  readonly rows: readonly number[];
  readonly seenDecision: number | null;
  readonly skipChanged: boolean;
}

export const ROWS_AT_ONCE = 1000;

export const choicesOf = ({
  record_id: recordId,
  refused_choice: refusedChoice,
}: ReviewRow): readonly RowChoice[] =>
  ROW_CHOICES.filter(
    (choice) =>
      choice !== refusedChoice && (choice !== "use_match" || recordId !== null),
  );

export function createReviewRecords(review: ImportReview, tenantId: string) {
  const own = <Answer extends { readonly tenant_id: string }>(
    answer: Answer | Refused,
  ): Answer | Refused =>
    "tenant_id" in answer && answer.tenant_id !== tenantId
      ? refuse("unexpected_failure")
      : answer;

  return {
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
            p_after_row: wanted.afterRow,
            p_limit: wanted.limit,
          }),
        ),
      ),

    decideRows: async (
      asked: RowsDecided,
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
            p_rows: [...asked.rows],
            p_seen_decision: asked.seenDecision,
            p_skip_changed: asked.skipChanged,
          }),
        ),
      ),
  };
}
