import { z } from "zod";

import { workerRowSchema } from "./workers/envelopes";

const count = z.number().int().nonnegative();

export const REVIEW_STATES = [
  "submitted",
  "approved",
  "rejected",
  "withdrawn",
] as const;

export const PUBLICATION_PATHS = ["update", "profile"] as const;

export const PUBLICATION_MODES = ["review", "automatic"] as const;

export const moderationAuthorSchema = z.object({
  full_name: z.string().nullable().optional(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
});

export const moderationPostSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  content: z.string().nullable(),
  post_type: z.string().nullable(),
  status: z.string().nullable(),
  review_state: z.enum(REVIEW_STATES).nullable().optional(),
  review_reason: z.string().nullable().optional(),
  content_version: z.number().int().nullable().optional(),
  worker_withheld: z.boolean().nullable().optional(),
  ministry_assignment_id: z.string().nullable().optional(),
  visibility: z.string().nullable(),
  created_at: z.string().nullable(),
  like_count: count.nullable().optional(),
  prayer_count: count.nullable().optional(),
  fires_count: count.nullable().optional(),
  comment_count: count.nullable().optional(),
  author: moderationAuthorSchema.nullable(),
});

export const moderationPostsAnswerSchema = z.object({
  posts: z.array(moderationPostSchema),
  total: count,
  stats: z.object({
    total: count,
    flagged: count,
    hidden: count,
    waiting: count.optional(),
  }),
});

export const moderationCommentSchema = z.object({
  id: z.string(),
  content: z.string(),
  created_at: z.string().nullable(),
  author: moderationAuthorSchema.nullable(),
});

export const moderationCommentsAnswerSchema = z.object({
  comments: z.array(moderationCommentSchema),
  total: count.nullable(),
  nextCursor: z.string().nullable().optional(),
});

export const publicationPolicySchema = z.object({
  ministry_assignment_id: z.string(),
  path: z.enum(PUBLICATION_PATHS),
  mode: z.enum(PUBLICATION_MODES),
  reason: z.string(),
});

export const publicationPoliciesAnswerSchema = z.object({
  policies: z.array(publicationPolicySchema),
});

export const moderationProfileSchema = z.object({
  id: z.string(),
  ministry_assignment_id: z.string(),
  display_name: z.string().nullable(),
  story: z.string().nullable(),
  tagline: z.string().nullable(),
  photo_asset_id: z.string().nullable(),
  review_state: z.enum(REVIEW_STATES),
  worker: workerRowSchema
    .pick({
      display_name: true,
      public_alias: true,
      security_level: true,
      security_level_source: true,
      do_not_publish: true,
    })
    .nullable()
    .optional(),
});

export const profileRevisionsAnswerSchema = z.object({
  revisions: z.array(moderationProfileSchema),
  hasMore: z.boolean(),
});

export const moderationReceiptSchema = z.object({ success: z.literal(true) });

export const moderationUnconfirmedSchema = z.object({
  code: z.literal("UNCONFIRMED"),
});

export type ModerationPostsAnswer = z.infer<typeof moderationPostsAnswerSchema>;

export type ModerationCommentsAnswer = z.infer<
  typeof moderationCommentsAnswerSchema
>;

export type PublicationPoliciesAnswer = z.infer<
  typeof publicationPoliciesAnswerSchema
>;

export type ProfileRevisionsAnswer = z.infer<
  typeof profileRevisionsAnswerSchema
>;

export type ModerationReceipt = z.infer<typeof moderationReceiptSchema>;
