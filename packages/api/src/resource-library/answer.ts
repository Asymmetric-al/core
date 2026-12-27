import { z } from "zod";

import { readableText } from "../starting-guide/answer";

export const RESOURCE_LIMITS = {
  title: 120,
  description: 1000,
  link: 2000,
  category: 60,
  language: 60,
  format: 60,
  size: 40,
} as const;

const resourceWords = {
  title: readableText(RESOURCE_LIMITS.title),
  description: readableText(RESOURCE_LIMITS.description),
  link: readableText(RESOURCE_LIMITS.link),
  category: readableText(RESOURCE_LIMITS.category),
  language: readableText(RESOURCE_LIMITS.language),
  format: readableText(RESOURCE_LIMITS.format),
  size: readableText(RESOURCE_LIMITS.size),
};

export const resourceDraftSchema = z.strictObject({
  ...resourceWords,
  audience: z.array(z.literal("missionaries")).max(1),
});

export type ResourceDraft = z.infer<typeof resourceDraftSchema>;

export const storedDraftSchema = z.strictObject({
  ...resourceWords,
  audience: z
    .array(z.enum(["staff", "missionaries"]))
    .transform((audience) =>
      audience.filter((reader) => reader === "missionaries"),
    ),
});

export const resourceStandingSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: z.enum(["unpublished", "published", "withdrawn"]),
  publishedAt: z.string().nullable(),
  withdrawnAt: z.string().nullable(),
  draftSavedAt: z.string().nullable(),
  unpublishedChanges: z.boolean(),
});

export type ResourceStanding = z.infer<typeof resourceStandingSchema>;

export const staffResourceAnswerSchema = z.object({
  standing: resourceStandingSchema,
  draft: resourceDraftSchema.nullable(),
});

export type StaffResourceAnswer = z.infer<typeof staffResourceAnswerSchema>;

export const staffResourcesAnswerSchema = z.object({
  resources: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      standing: resourceStandingSchema,
    }),
  ),
  total: z.number().int().nonnegative(),
  next: z.string().nullable(),
});

export type StaffResourcesAnswer = z.infer<typeof staffResourcesAnswerSchema>;

export const resourceChangedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  standing: resourceStandingSchema,
});

export type ResourceChanged = z.infer<typeof resourceChangedSchema>;

export const resourceSavedSchema = resourceChangedSchema.extend({
  draft: resourceDraftSchema,
});

export type ResourceSaved = z.infer<typeof resourceSavedSchema>;

export const offeredResourceSchema = z.object({
  id: z.uuid(),
  ...resourceWords,
  link: z.string().startsWith("https://"),
});

export type OfferedResource = z.infer<typeof offeredResourceSchema>;

export const offeredResourcesAnswerSchema = z.object({
  offered: z.boolean(),
  resources: z.array(offeredResourceSchema),
  categories: z.array(z.string()),
  total: z.number().int().nonnegative(),
  next: z.string().nullable(),
});

export type OfferedResourcesAnswer = z.infer<
  typeof offeredResourcesAnswerSchema
>;

export const offeredResourceAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("offered"), resource: offeredResourceSchema }),
  z.object({ state: z.literal("not_available") }),
]);

export type OfferedResourceAnswer = z.infer<typeof offeredResourceAnswerSchema>;

export const resourcesEntryAnswerSchema = z.object({
  state: z.enum(["offered", "not_offered"]),
});

export type ResourcesEntryAnswer = z.infer<typeof resourcesEntryAnswerSchema>;
