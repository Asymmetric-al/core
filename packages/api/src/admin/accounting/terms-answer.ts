import { z } from "zod";

import { policyBlockSchema } from "./answer";

export const TERMS_REASON_LIMIT = 500;

export const DONOR_RESTRICTIONS = [
  "with_donor_restrictions",
  "without_donor_restrictions",
] as const;

export const SUPPORT_CONDITIONS = ["conditional", "unconditional"] as const;

export const HELD_AS = ["own", "agent"] as const;

export const TERMS_ENDS = [
  "purpose",
  "date",
  "purpose_and_date",
  "placed_in_service",
  "never",
] as const;

export type TermsEnd = (typeof TERMS_ENDS)[number];

export const endsOnADay = (endsBy: TermsEnd | null) =>
  endsBy === "date" || endsBy === "purpose_and_date";

export const endsAsRestricted = ({
  donorRestriction,
  endsBy,
  endsOn,
}: {
  donorRestriction: (typeof DONOR_RESTRICTIONS)[number];
  endsBy: TermsEnd | null;
  endsOn: string | null;
}) =>
  endsOnADay(endsBy) === (endsOn !== null) &&
  (endsBy === null || donorRestriction === "with_donor_restrictions");

export const termsKeySchema = z
  .string()
  .regex(/^(?:missionary:)?(?:no_words_saved|[0-9a-f]{64})$/u);

export const restrictionKeySchema = z
  .string()
  .regex(
    /^(?:(?:fund:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:)?(?:missionary:)?(?:no_words_saved|[0-9a-f]{64}|line:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|opening:[1-9]\d{0,8})$/u,
  );

export const termsChoicesWithEndSchema = z.object({
  donorRestriction: z.enum(DONOR_RESTRICTIONS),
  supportCondition: z.enum(SUPPORT_CONDITIONS),
  heldAs: z.enum(HELD_AS),
  endsBy: z.enum(TERMS_ENDS).nullable(),
  endsOn: z.iso.date().nullable(),
});

export const termsChoicesSchema = termsChoicesWithEndSchema
  .partial({ endsBy: true, endsOn: true })
  .refine(({ endsBy, endsOn, donorRestriction }) => {
    if (endsBy === undefined || endsOn === undefined) {
      return endsBy === undefined && endsOn === undefined;
    }

    return endsAsRestricted({ endsBy, endsOn, donorRestriction });
  });

export type TermsChoices = z.infer<typeof termsChoicesSchema>;

export const termsRefusalSchema = z.enum([
  "terms_not_found",
  "fund_is_a_missionarys",
  "words_not_shown",
  "nothing_changed",
  "reason_missing",
  "reason_not_plain",
  "reason_too_long",
]);

export type TermsRefusal = z.infer<typeof termsRefusalSchema>;

export const TERMS_REFUSED: Record<TermsRefusal, string> = {
  terms_not_found:
    "No gift waits under these terms for this fund any more. Check what the page shows now.",
  fund_is_a_missionarys:
    "This fund is a missionary’s now, so it can’t be decided here.",
  words_not_shown:
    "The words of these gifts were removed, so nobody can decide them here.",
  nothing_changed: "Nothing has changed, so there’s nothing to save.",
  reason_missing: "Say why you decided this.",
  reason_not_plain: "Write the reason as one line of plain text.",
  reason_too_long: `Keep the reason to ${TERMS_REASON_LIMIT} characters or fewer.`,
};

export const TERMS_CHANGED =
  "These terms were already decided, so this decision wasn’t saved. Check what it says now.";

export const waitingSchema = z.object({
  currency: z.string().length(3),
  gifts: z.number().int().positive(),
  amount: z.number().int().positive(),
});

export type WaitingGifts = z.infer<typeof waitingSchema>;

export const termsDecisionSchema = termsChoicesSchema.safeExtend({
  version: z.number().int().positive(),
  reason: z.string().nullable(),
  reasonKeptBack: z.boolean().catch(false),
  decidedAt: z.string(),
  decidedByName: z.string().nullable(),
});

export type TermsDecision = z.infer<typeof termsDecisionSchema>;

const donorTermsSetSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  fundState: z.enum(["open", "closed", "missionary"]),
  termsKey: termsKeySchema,
  towardMissionaries: z.boolean(),
  words: z.string().nullable(),
  wordsState: z.enum(["shown", "none_saved", "removed"]),
  wordsKeptBack: z.boolean().catch(false),
  waiting: z.array(waitingSchema),
  decisions: z.array(termsDecisionSchema),
});

export type DonorTermsSet = z.infer<typeof donorTermsSetSchema>;

export const donorTermsSchema = z.object({
  legalEntityId: z.string(),
  waitingSince: z.iso.date().nullable(),
  sets: z.array(donorTermsSetSchema),
  otherWaiting: z.array(waitingSchema),
});

export type DonorTerms = z.infer<typeof donorTermsSchema>;

export const donorTermsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), terms: donorTermsSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type DonorTermsAnswer = z.infer<typeof donorTermsAnswerSchema>;

export const termsDecidedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  fundId: z.string(),
  termsKey: termsKeySchema,
  version: z.number().int().positive(),
  decidedAt: z.string(),
});

export type TermsDecided = z.infer<typeof termsDecidedSchema>;
