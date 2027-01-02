import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

const pictureId = z.guid();
const source = z.enum(["own", "licensed", "given", "unsure"]);
const safety = z.enum(["no", "yes", "unsure"]);
const revision = z.number().int().nonnegative();

export const pictureReason = z.enum([
  "unanswered",
  "confirmation",
  "consent",
  "expired",
  "withdrawn",
  "source",
  "safety",
  "not_ready",
  "confirmed",
]);

export const pictureUse = z.object({
  siteId: pictureId,
  website: z.string(),
  assetId: pictureId,
  revision,
  source: source.nullable(),
  safety: safety.nullable(),
  safetyWithdrawal: z.boolean().optional(),
  lastDay: z.iso.date().nullable(),
  state: z.enum(["allowed", "needs_review", "blocked"]),
  reason: pictureReason,
});

export type PictureUse = z.infer<typeof pictureUse>;

const target = { siteId: pictureId, assetId: pictureId, revision };

export const pictureAnswer = z.union([
  z.strictObject({
    ...target,
    action: z.enum(["save", "confirm"]),
    source,
    safety,
    lastDay: z.iso.date().nullable(),
  }),
  z.strictObject({
    ...target,
    action: z.literal("withdraw"),
    reason: z.enum(["rights", "safety", "other"]),
  }),
]);

export type PictureAnswer = z.infer<typeof pictureAnswer>;

export const pictureLookup = z
  .strictObject({
    siteId: pictureId.nullable(),
    assetIds: z.array(pictureId).min(1).max(budgetLimit("picture.lookupRows")),
  })
  .refine((query) => query.siteId !== null || query.assetIds.length === 1);

export const pictureAdvice = {
  unanswered: "Answer the questions in the media library.",
  confirmation: "Somebody who may publish has to confirm this.",
  consent: "We can’t check consent yet. Choose another picture.",
  expired: "The last day of use has passed. Choose another picture.",
  withdrawn: "Permission was withdrawn. Choose another picture.",
  source: "Check where this picture comes from before using it.",
  safety: "Check who or what could be recognised before using it.",
  not_ready: "This picture isn’t ready. Choose another picture.",
  confirmed:
    "This picture may be shown. Publish each page where you add it. If a page stopped showing it, publish that page again.",
} satisfies Record<PictureUse["reason"], string>;

export function pictureRefusal(
  label: string | undefined,
  reason: PictureUse["reason"] | undefined,
) {
  const title = label?.trim() ? `“${label.trim()}”` : "This picture";

  return reason && reason !== "confirmed"
    ? `${title} can’t be used here. ${pictureAdvice[reason]}`
    : `We couldn’t check ${label?.trim() ? title : "this picture"}. Try again.`;
}
