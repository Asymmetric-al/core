import { z } from "zod";

const fieldAccountsDoorwaySchema = z.object({
  status: z.literal("not_started"),
  legalEntity: z.object({ id: z.string(), name: z.string() }),
  observedAt: z.string(),
});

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
