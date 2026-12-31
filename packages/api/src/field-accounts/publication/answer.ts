import { z } from "zod";

export const profileSchema = z.enum([
  "activity_only",
  "balance_and_activity",
  "hidden",
]);

export type PublicationProfile = z.infer<typeof profileSchema>;

const entitySchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
  version: z.int().nonnegative(),
  profile: profileSchema.nullable(),
  effectiveAt: z.iso.datetime({ offset: true }).nullable(),
});

export type PublicationEntity = z.infer<typeof entitySchema>;

export const publicationSchema = z.strictObject({
  outcome: z.literal("found"),
  legalEntities: z.array(entitySchema).min(1),
});

export const publicationSavedSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
  superseded: z.boolean(),
});
