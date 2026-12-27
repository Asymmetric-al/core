import { z } from "zod";

export const GUIDE_LIMITS = {
  title: 120,
  introduction: 1000,
  suggestions: 20,
  heading: 120,
  advice: 2000,
} as const;

export const characterCount = (text: string) => text.match(/./gsu)?.length ?? 0;

export const readableText = (limit: number) =>
  z
    .string()
    .refine(
      (text) =>
        !text.includes("\0") &&
        !/\p{Surrogate}/u.test(text) &&
        characterCount(text) <= limit,
    );

export const guideContentSchema = z.strictObject({
  title: readableText(GUIDE_LIMITS.title),
  introduction: readableText(GUIDE_LIMITS.introduction),
  suggestions: z
    .array(
      z.strictObject({
        heading: readableText(GUIDE_LIMITS.heading),
        advice: readableText(GUIDE_LIMITS.advice),
      }),
    )
    .max(GUIDE_LIMITS.suggestions),
});

export type GuideContent = z.infer<typeof guideContentSchema>;

export const guideStandingSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: z.enum(["not_offered", "available", "disabled"]),
  releaseNumber: z.number().int().positive().nullable(),
  publishedAt: z.string().nullable(),
  disabledAt: z.string().nullable(),
  draftSavedAt: z.string().nullable(),
  unpublishedChanges: z.boolean(),
});

export type GuideStanding = z.infer<typeof guideStandingSchema>;

export const staffGuideAnswerSchema = z.object({
  standing: guideStandingSchema,
  draft: guideContentSchema.nullable(),
});

export type StaffGuideAnswer = z.infer<typeof staffGuideAnswerSchema>;

export const guideChangedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  standing: guideStandingSchema,
});

export type GuideChanged = z.infer<typeof guideChangedSchema>;

export const offeredGuideAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("offered"), guide: guideContentSchema }),
  z.object({ state: z.literal("not_offered") }),
]);

export type OfferedGuideAnswer = z.infer<typeof offeredGuideAnswerSchema>;

export const guideEntryAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("offered"), title: z.string() }),
  z.object({ state: z.literal("not_offered") }),
]);

export type GuideEntryAnswer = z.infer<typeof guideEntryAnswerSchema>;

export const guideInvitationSchema = z.strictObject({ hidden: z.boolean() });

export type GuideInvitation = z.infer<typeof guideInvitationSchema>;
