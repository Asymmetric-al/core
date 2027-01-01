import { z } from "zod";

export const doorwayStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("not_started") }),
  z.object({
    status: z.literal("practice_started"),
    practice: z
      .array(
        z.object({
          currency: z.string().regex(/^[a-z]{3}$/u),
          throughDate: z.iso.date(),
        }),
      )
      .min(1),
  }),
]);

const fieldAccountsDoorwaySchema = z
  .object({
    legalEntity: z.object({ id: z.string(), name: z.string() }),
    observedAt: z.string(),
  })
  .and(doorwayStatusSchema);

export type FieldAccountsDoorway = z.infer<typeof fieldAccountsDoorwaySchema>;

export const fieldAccountsBlockSchema = z.enum([
  "legal_entity_missing",
  "multi_entity_not_ready",
]);

export type FieldAccountsBlock = z.infer<typeof fieldAccountsBlockSchema>;

export const fieldAccountsDoorwayAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), doorway: fieldAccountsDoorwaySchema }),
  z.object({ state: z.literal("blocked"), reason: fieldAccountsBlockSchema }),
]);

export type FieldAccountsDoorwayAnswer = z.infer<
  typeof fieldAccountsDoorwayAnswerSchema
>;

export const SUPPORT_ASSIGNMENT_LABEL_LIMIT = 120;

const legalEntityChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  currency: z.string(),
  confirmedCurrency: z
    .object({
      version: z.number().int().positive(),
      currency: z.string(),
      confirmedAt: z.string(),
    })
    .nullable(),
});

export type LegalEntityChoice = z.infer<typeof legalEntityChoiceSchema>;

const supportAssignmentSchema = z.object({
  supportAssignmentId: z.string(),
  label: z.string(),
  legalEntity: z.object({ id: z.string(), name: z.string() }),
  fieldAccounts: z.array(
    z.object({ fieldAccountId: z.string(), currency: z.string() }),
  ),
  createdAt: z.string(),
});

export type SupportAssignment = z.infer<typeof supportAssignmentSchema>;

export const supportAssignmentsAnswerSchema = z.object({
  legalEntities: z.array(legalEntityChoiceSchema),
  supportAssignments: z.array(supportAssignmentSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export type SupportAssignmentsAnswer = z.infer<
  typeof supportAssignmentsAnswerSchema
>;

export const supportAssignmentBlockSchema = z.enum([
  "currency_not_confirmed",
  "currency_not_supported",
]);

export type SupportAssignmentBlock = z.infer<
  typeof supportAssignmentBlockSchema
>;

export const supportAssignmentConflictSchema = z.enum([
  "label_taken",
  "command_reused",
]);

export type SupportAssignmentConflict = z.infer<
  typeof supportAssignmentConflictSchema
>;

export const supportAssignmentCreatedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  supportAssignmentId: z.string(),
  fieldAccountId: z.string(),
  currency: z.string(),
  currencyVersion: z.number().int().positive(),
  createdAt: z.string(),
});

export type SupportAssignmentCreated = z.infer<
  typeof supportAssignmentCreatedSchema
>;

export const supportAssociationEndReasonSchema = z.enum([
  "no_longer_takes_part",
  "recorded_in_error",
]);

export type SupportAssociationEndReason = z.infer<
  typeof supportAssociationEndReasonSchema
>;

const supportPersonSchema = z.object({
  personId: z.string(),
  workerId: z.string().nullable(),
  name: z.string(),
  associations: z.array(
    z.object({
      participantId: z.string(),
      startsAt: z.string(),
      endsAt: z.string().nullable(),
      reason: supportAssociationEndReasonSchema.nullable(),
    }),
  ),
  access: z.array(
    z.object({
      membershipId: z.string(),
      grantVersion: z.guid(),
      grantedAt: z.string(),
    }),
  ),
});

export type SupportPerson = z.infer<typeof supportPersonSchema>;

export const supportPeopleAnswerSchema = z.object({
  people: z.array(supportPersonSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export type SupportPeopleAnswer = z.infer<typeof supportPeopleAnswerSchema>;

export const supportAccessBlockSchema = z.enum([
  "no_login",
  "several_logins",
  "own_access",
]);

export type SupportAccessBlock = z.infer<typeof supportAccessBlockSchema>;

export const supportPersonConflictSchema = z.enum([
  "command_reused",
  "already_associated",
  "already_ended",
  "grant_changed",
]);

export type SupportPersonConflict = z.infer<typeof supportPersonConflictSchema>;

export const supportPersonSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  association: z.enum(["started", "ended", "unchanged"]),
  access: z.enum(["given", "withdrawn", "unchanged", "blocked"]),
  accessProblem: supportAccessBlockSchema.nullable(),
});

export type SupportPersonSaved = z.infer<typeof supportPersonSavedSchema>;
