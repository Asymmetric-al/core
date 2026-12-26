import { z } from "zod";

export const SUPPORT_SOURCES_PER_SAVE = 200;

const countsForSchema = z
  .object({ supportAssignmentId: z.string(), label: z.string() })
  .nullable();

const supportSourceFundSchema = z.object({
  id: z.string(),
  name: z.string(),
  isOpen: z.boolean(),
  version: z.number().int().nonnegative(),
  countsFor: countsForSchema,
});

export type SupportSourceFund = z.infer<typeof supportSourceFundSchema>;

export const supportSourceKindSchema = z.enum(["missionary", "fund"]);

const supportSourceSchema = supportSourceFundSchema.extend({
  kind: supportSourceKindSchema,
  missionaryName: z.string().nullable(),
  funds: z.array(supportSourceFundSchema),
});

export type SupportSource = z.infer<typeof supportSourceSchema>;

export const supportSourcesAnswerSchema = z.object({
  sources: z.array(supportSourceSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export type SupportSourcesAnswer = z.infer<typeof supportSourcesAnswerSchema>;

export const supportSourceConflictSchema = z.enum([
  "nothing_changed",
  "command_reused",
]);

export type SupportSourceConflict = z.infer<typeof supportSourceConflictSchema>;

export const supportSourcesSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  supportAssignmentId: z.string().nullable(),
  changed: z.number().int().positive(),
});

export type SupportSourcesSaved = z.infer<typeof supportSourcesSavedSchema>;
