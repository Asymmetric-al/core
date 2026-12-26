import { z } from "zod";

import { missingRow } from "./support-assignment-rows";
import {
  supportSourceConflictSchema,
  supportSourceKindSchema,
  supportSourcesAnswerSchema,
  supportSourcesSavedSchema,
} from "./support-source-answer";

const fundRow = z.object({
  id: z.string(),
  name: z.string(),
  is_open: z.boolean(),
  version: z.number(),
  counts_for: z
    .object({ support_assignment_id: z.string(), label: z.string() })
    .nullable(),
});

const fundOf = (row: z.infer<typeof fundRow>) => ({
  id: row.id,
  name: row.name,
  isOpen: row.is_open,
  version: row.version,
  countsFor: row.counts_for && {
    supportAssignmentId: row.counts_for.support_assignment_id,
    label: row.counts_for.label,
  },
});

export const supportSourcesRow = z
  .object({
    outcome: z.literal("found"),
    sources: z.array(
      fundRow.extend({
        kind: supportSourceKindSchema,
        missionary_name: z.string().nullable(),
        funds: z.array(fundRow),
      }),
    ),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    sources: row.sources.map((source) => ({
      ...fundOf(source),
      kind: source.kind,
      missionaryName: source.missionary_name,
      funds: source.funds.map(fundOf),
    })),
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(supportSourcesAnswerSchema);

const savedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    support_assignment_id: z.string().nullable(),
    changed: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    supportAssignmentId: row.support_assignment_id,
    changed: row.changed,
  }))
  .pipe(supportSourcesSavedSchema);

export const supportSourceSaveRow = z.union([
  savedRow,
  missingRow,
  z.object({ outcome: z.literal("invalid") }),
  z.object({ outcome: z.literal("stale") }),
  z.object({
    outcome: z.literal("semantic_conflict"),
    reason: supportSourceConflictSchema,
  }),
]);
