import { z } from "zod";

import { RECORD_FAMILIES, REVERSAL_BUCKETS } from "./reversal-groups";

export const REVERSAL_STATES = [
  "preparing",
  "prepared",
  "running",
  "stopping",
  "stopped",
  "failed",
  "finished",
  "finished_left",
  "expired",
] as const;

export const preparedReversalAnswer = z.object({
  reversalId: z.guid(),
  version: z.int().positive(),
  state: z.enum(REVERSAL_STATES),
});

export type PreparedReversalAnswer = z.output<typeof preparedReversalAnswer>;

export const changedReversalAnswer = z.object({
  outcome: z.enum(["recorded", "stopped", "resumed"]),
  reversalId: z.guid(),
  version: z.int().positive(),
});

export type ChangedReversalAnswer = z.output<typeof changedReversalAnswer>;

const count = z.int().nonnegative();
const nullableText = z.string().nullable();

export const reversalCounts = z.strictObject({
  total: count,
  effects: count,
  ready: count,
  owner: count,
  stays: count,
  restores: count,
  empties: count,
  removals: count,
  people: count,
  households: count,
  trashes: count,
  revisions: count,
});

export type ReversalCounts = z.output<typeof reversalCounts>;

const SECOND_LABEL_CODES = [
  "prepared",
  "reversing",
  "reversed",
  "partly_reversed",
] as const;

export type SecondLabelCode = (typeof SECOND_LABEL_CODES)[number];

export const secondLabelAnswer = z.object({
  code: z.enum(SECOND_LABEL_CODES),
  label: z.string(),
});

export type SecondLabel = z.output<typeof secondLabelAnswer>;

const REVERSAL_RESULTS = [
  "restored",
  "removed",
  "person_archived",
  "household_archived",
  "trashed",
  "revised",
  "skipped",
  "owner",
  "stays",
] as const;

export type ReversalResultCode = (typeof REVERSAL_RESULTS)[number];

export const reversalAnswer = z.object({
  valuesHidden: z.literal(true).optional(),
  state: z.enum([
    "none",
    "preparing",
    "prepared",
    "closed",
    "running",
    "stopping",
    "stopped",
    "failed",
    "finished",
    "finished_left",
  ]),
  label: secondLabelAnswer.nullable(),
  problem: z.object({ happened: z.string(), nextStep: z.string() }).nullable(),
  waiting: nullableText,
  progress: z
    .object({ text: z.string(), checked: count, total: count })
    .nullable(),
  results: z.array(
    z.object({ code: z.enum(REVERSAL_RESULTS), label: z.string(), count }),
  ),
  confirm: z.object({ label: z.string(), counts: reversalCounts }).nullable(),
  reversalId: z.guid().nullable(),
  version: z.int().positive().nullable(),
  stopVersion: z.int().positive().nullable(),
  revision: z.int().positive(),
  expires: nullableText,
  deadline: nullableText,
  hint: nullableText,
  changesAt: nullableText,
  counts: z
    .object({
      total: count,
      empties: count,
      groups: z.array(
        z.object({
          bucket: z.enum(REVERSAL_BUCKETS),
          label: z.string(),
          count,
          families: z.array(
            z.object({
              family: z.enum(RECORD_FAMILIES),
              label: z.string(),
              count: count.nullable(),
              reasons: z.array(
                z.object({ reason: z.string(), label: z.string() }),
              ),
            }),
          ),
        }),
      ),
    })
    .nullable(),
  steps: z.array(
    z.object({
      label: z.string(),
      when: z.string(),
      at: z.string(),
      by: nullableText,
    }),
  ),
  offers: z.object({
    prepare: z.boolean(),
    items: z.boolean(),
    confirm: z.boolean(),
    stop: z.boolean(),
    resume: z.boolean(),
  }),
});

export type ReversalAnswer = z.output<typeof reversalAnswer>;

export const reversalItemsAnswer = z.object({
  valuesHidden: z.literal(true).optional(),
  rows: z.array(
    z.object({
      bucket: z.enum(REVERSAL_BUCKETS),
      group: z.string(),
      record: nullableText,
      change: z.string(),
      happens: z.string(),
      reason: z.string(),
      link: z.object({ label: z.string(), path: z.string() }).nullable(),
      tryAgain: z.boolean(),
    }),
  ),
  nextAfterRow: nullableText,
});

export type ReversalItemsAnswer = z.output<typeof reversalItemsAnswer>;

export type ReversalItem = ReversalItemsAnswer["rows"][number];
