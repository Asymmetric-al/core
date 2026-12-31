import { z } from "zod";

import { BLOCKED, BOOKS_STATES, policyBlockSchema } from "./answer";
import {
  ENTRY_CENTS_LIMIT,
  ENTRY_REFUSED,
  entryRefusalSchema,
} from "./entries-answer";
import { nativeChoicesSchema } from "./native-choices";
import { TERMS_ENDS, restrictionKeySchema } from "./terms-answer";

import type { PolicyBlock } from "./answer";

export const RELEASE_EVIDENCE_LIMIT = 100;

const askedEvidenceSchema = z.union([
  z.strictObject({
    entryId: z.guid(),
    ordinal: z.number().int().positive(),
    placedOn: z.iso.date().nullable(),
    amountCents: z.number().int().positive().max(ENTRY_CENTS_LIMIT),
  }),
  z.strictObject({
    passedOn: z.iso.date(),
    amountCents: z.number().int().positive().max(ENTRY_CENTS_LIMIT),
  }),
]);

export type AskedEvidence = z.infer<typeof askedEvidenceSchema>;

export const askedReleaseSchema = z.strictObject({
  entryDate: z.iso.date(),
  entryKind: z.enum(["ordinary", "adjusting"]),
  reason: z.string(),
  reference: z.string().nullable(),
  fundId: z.guid(),
  restrictionKey: restrictionKeySchema,
  otherOrder: z.boolean(),
  evidence: z.array(askedEvidenceSchema).min(1).max(RELEASE_EVIDENCE_LIMIT),
});

export type AskedRelease = z.infer<typeof askedReleaseSchema>;

export const REVIEW_FINDINGS = [
  "other_source",
  "not_released",
  "open_again",
] as const;

const reviewedLine = {
  entryId: z.guid(),
  ordinal: z.number().int().positive(),
};

export const askedReviewSchema = z.strictObject({
  finding: z.enum(REVIEW_FINDINGS),
  restriction: z
    .strictObject({ fundId: z.guid(), restrictionKey: restrictionKeySchema })
    .nullable(),
  line: z.strictObject(reviewedLine).nullable(),
  reason: z.string(),
});

export type AskedReview = z.infer<typeof askedReviewSchema>;

const cents = z.number().int().nonnegative();

const signedCents = z.number().int();

const accountWords = {
  accountNumber: z.string().nullable(),
  accountName: z.string().nullable(),
};

const dueReleaseSchema = z.object({
  ...accountWords,
  entryId: z.string().nullable(),
  ordinal: z.number().int().positive().nullable(),
  amountCents: cents,
  since: z.iso.date(),
  entryDate: z.iso.date().nullable(),
  reference: z.string().nullable(),
});

export type DueRelease = z.infer<typeof dueReleaseSchema>;

const restrictionSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  restrictionKey: restrictionKeySchema,
  purpose: z.string().nullable(),
  version: z.number().int().positive().nullable(),
  restricted: z.boolean(),
  endsBy: z.enum(TERMS_ENDS).nullable(),
  endsOn: z.iso.date().nullable(),
  heldCents: signedCents,
  lowestCents: signedCents,
  firstOn: z.iso.date(),
  dueCount: z.number().int().nonnegative(),
  dueCents: cents,
  dueSince: z.iso.date().nullable(),
  waitsForRuleCents: cents,
  due: z.array(dueReleaseSchema),
});

export type Restriction = z.infer<typeof restrictionSchema>;

const beyondEvidenceSchema = z.object({
  ...accountWords,
  entryId: z.string(),
  ordinal: z.number().int().positive(),
  entryDate: z.iso.date(),
  fundName: z.string().nullable(),
  releasedCents: cents,
  excessCents: cents,
  releaseEntryIds: z.array(z.string()),
  inMissionaryFund: z.boolean(),
});

export type BeyondEvidence = z.infer<typeof beyondEvidenceSchema>;

const setAsideSchema = z.object({
  ...accountWords,
  finding: z.enum(["other_source", "not_released"]),
  fundId: z.string().nullable(),
  fundName: z.string().nullable(),
  restrictionKey: restrictionKeySchema.nullable(),
  entryId: z.string().nullable(),
  ordinal: z.number().int().positive().nullable(),
  entryDate: z.iso.date().nullable(),
  evidenceCents: cents.nullable(),
  reason: z.string().nullable(),
  reviewedAt: z.string(),
  reviewedByName: z.string().nullable(),
});

export type SetAside = z.infer<typeof setAsideSchema>;

export const donorRestrictionsSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  today: z.iso.date(),
  earlierExpense: nativeChoicesSchema.shape.earlier_expense,
  dueCount: z.number().int().nonnegative(),
  dueCents: cents,
  restrictions: z.array(restrictionSchema),
  more: z.boolean(),
  beyondEvidenceCount: z.number().int().nonnegative(),
  beyondEvidence: z.array(beyondEvidenceSchema),
  setAsideCount: z.number().int().nonnegative(),
  setAside: z.array(setAsideSchema),
});

export type DonorRestrictions = z.infer<typeof donorRestrictionsSchema>;

const blockedSchema = z.object({
  state: z.literal("blocked"),
  reason: policyBlockSchema,
});

export const donorRestrictionsAnswerSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("found"),
    restrictions: donorRestrictionsSchema,
  }),
  blockedSchema,
]);

export type DonorRestrictionsAnswer = z.infer<
  typeof donorRestrictionsAnswerSchema
>;

const evidenceLineSchema = z.object({
  ...accountWords,
  entryId: z.string(),
  ordinal: z.number().int().positive(),
  kind: z.enum(["expense", "asset"]),
  entryDate: z.iso.date(),
  reason: z.string().nullable(),
  reference: z.string().nullable(),
  amountCents: cents,
  releasedCents: signedCents,
  remainingCents: cents,
  leftTogetherCents: cents.nullable(),
  otherSource: z.boolean(),
});

export type EvidenceLine = z.infer<typeof evidenceLineSchema>;

export const releaseEvidenceSchema = z.object({
  fundId: z.string(),
  lines: z.array(evidenceLineSchema),
  more: z.boolean(),
});

export type ReleaseEvidence = z.infer<typeof releaseEvidenceSchema>;

export const releaseEvidenceAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), evidence: releaseEvidenceSchema }),
  blockedSchema,
]);

export type ReleaseEvidenceAnswer = z.infer<typeof releaseEvidenceAnswerSchema>;

export const reviewRefusalSchema = z.enum([
  "nothing_changed",
  "nothing_due",
  "books_not_started",
  "restriction_unknown",
  "evidence_unknown",
  "reason_missing",
  "reason_too_long",
  "reason_malformed",
]);

export type ReviewRefusal = z.infer<typeof reviewRefusalSchema>;

export const REVIEW_REFUSED: Record<ReviewRefusal, string> = {
  ...ENTRY_REFUSED,
  nothing_changed:
    "This is already how it stands. Check what the page shows now.",
  nothing_due:
    "Nothing can be released from this restriction now, so there’s nothing to set aside.",
};

export const RELEASE_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you release anything.",
};

export const reviewSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  sequence: z.number().int().positive(),
});

export type ReviewSaved = z.infer<typeof reviewSavedSchema>;

export const evidenceRefusalSchema = entryRefusalSchema.extract([
  "fund_unknown",
  "entry_unknown",
]);
