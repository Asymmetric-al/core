import { z } from "zod";

import { missingRow } from "../support-assignment-rows";
import {
  expenseProgramAnswerSchema,
  expenseProgramBlockSchema,
  expenseProgramSavedSchema,
  expenseReviewerProblemSchema,
} from "./program-answer";

const versionRow = z
  .object({
    state: z.string(),
    starts_on: z.string(),
    currency: z.string().nullable(),
    reviewer_assignment_id: z.string().nullable(),
  })
  .transform((row) => ({
    state: row.state,
    startsOn: row.starts_on,
    currency: row.currency,
    reviewerId: row.reviewer_assignment_id,
  }));

const setupRow = z
  .object({
    legal_entity_id: z.string(),
    version: z.number(),
    current: versionRow.nullable(),
    planned: versionRow.nullable(),
    can_start: z.boolean(),
    time_zone: z.string().nullable(),
    today: z.string().nullable(),
    currency: z.string().nullable(),
    reviewers: z.array(
      z.object({
        assignment_id: z.string(),
        name: z.string(),
        problem: expenseReviewerProblemSchema.nullable(),
      }),
    ),
    observed_at: z.string(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    version: row.version,
    current: row.current,
    planned: row.planned,
    canStart: row.can_start,
    timeZone: row.time_zone,
    today: row.today,
    currency: row.currency,
    reviewers: row.reviewers.map((reviewer) => ({
      reviewerId: reviewer.assignment_id,
      name: reviewer.name,
      problem: reviewer.problem,
    })),
    observedAt: row.observed_at,
  }));

export const expenseProgramRow = z
  .object({
    outcome: z.literal("found"),
    legal_entities: z.array(z.object({ id: z.string(), name: z.string() })),
    setup: setupRow.nullable(),
  })
  .transform((row) => ({
    legalEntities: row.legal_entities,
    setup: row.setup,
  }))
  .pipe(expenseProgramAnswerSchema);

const savedRow = z
  .object({
    outcome: z.string(),
    state: z.string(),
    version: z.number(),
    starts_on: z.string(),
    superseded: z.boolean(),
  })
  .transform(({ starts_on: startsOn, ...row }) => ({ ...row, startsOn }))
  .pipe(expenseProgramSavedSchema);

export const expenseProgramSaveRow = z.union([
  savedRow,
  missingRow,
  z.object({ outcome: z.literal("stale") }),
  z.object({
    outcome: z.literal("semantic_conflict"),
    reason: z.literal("command_reused"),
  }),
  z.object({
    outcome: z.literal("blocked"),
    reason: expenseProgramBlockSchema,
  }),
]);
