import { z } from "zod";
import { partyOrgTypeSchema } from "./crm-parties";
import type { Json } from "./supabase.generated";

export const PARTY_KIND_LIMIT = 100;

const partyIds = z
  .array(z.guid().toLowerCase())
  .min(1)
  .max(PARTY_KIND_LIMIT)
  .refine((ids) => new Set(ids).size === ids.length);

export const partyKindRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    partyIds,
    kind: z.literal("person"),
    orgType: z.null().optional(),
  }),
  z.strictObject({
    partyIds,
    kind: z.literal("org"),
    orgType: partyOrgTypeSchema.nullish(),
  }),
]);

export type PartyKindRequest = z.infer<typeof partyKindRequestSchema>;

const result = z.discriminatedUnion("outcome", [
  z.strictObject({
    partyId: z.guid(),
    outcome: z.enum(["changed", "unchanged"]),
  }),
  z.strictObject({
    partyId: z.guid(),
    outcome: z.literal("refused"),
    code: z.enum(["not_found", "record_closed", "kind_is_set"]),
  }),
]);

export type PartyKindResult = z.infer<typeof result>;

const answer = z.strictObject({
  outcome: z.literal("done"),
  records: z.array(result),
});

export function readPartyKindAnswer(data: Json, ids: string[]) {
  const parsed = answer.safeParse(data);

  if (
    !parsed.success ||
    parsed.data.records.length !== ids.length ||
    parsed.data.records.some(({ partyId }, index) => partyId !== ids[index])
  ) {
    throw new Error("Could not confirm the result for each record.");
  }

  return parsed.data;
}
