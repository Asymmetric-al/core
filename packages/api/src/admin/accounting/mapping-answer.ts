import { z } from "zod";

import { policyBlockSchema } from "./answer";

export const MAPPING_REASON_LIMIT = 500;

export const mappingRefusalSchema = z.enum([
  "books_not_in_core",
  "changes_malformed",
  "fund_closed",
  "fund_not_allowed",
  "missionary_unknown",
  "nothing_changed",
  "policy_not_confirmed",
  "reason_missing",
  "reason_not_expected",
  "reason_too_long",
]);

export type MappingRefusal = z.infer<typeof mappingRefusalSchema>;

export const MAPPING_REFUSED: Record<MappingRefusal, string> = {
  books_not_in_core:
    "These books aren’t kept in Asym, so there’s nothing to choose here.",
  changes_malformed:
    "These choices can’t be used. Reload the page and try again.",
  fund_closed:
    "One of these funds was closed in Giving. Choose another fund for that missionary.",
  fund_not_allowed:
    "One of these funds can’t take a missionary’s gifts. Choose another one.",
  missionary_unknown:
    "One of these missionaries isn’t part of this legal entity. Reload the page and try again.",
  nothing_changed: "Nothing has changed, so there’s nothing to save.",
  policy_not_confirmed:
    "First confirm how your gifts are recorded. Then you can use this mapping.",
  reason_missing: "Give a reason.",
  reason_not_expected:
    "The first mapping needs no reason. Reload the page and try again.",
  reason_too_long: `Keep the reason to ${MAPPING_REASON_LIMIT} characters or fewer.`,
};

export const MAPPING_CHANGED =
  "Somebody else changed this mapping first, so yours wasn’t used. Check what it says now.";

const mappingMissionarySchema = z.object({
  id: z.string(),
  name: z.string(),
  fundId: z.string().nullable(),
  needs: z.enum(["not_assigned", "fund_closed"]).nullable(),
  waiting: z.array(
    z.object({
      currency: z.string().length(3),
      gifts: z.number().int().positive(),
      amount: z.number().int().positive(),
    }),
  ),
});

export type MappingMissionary = z.infer<typeof mappingMissionarySchema>;

const mappingFundSchema = z.object({
  id: z.string(),
  name: z.string(),
  restrictionClass: z.enum(["unrestricted", "purpose_restricted"]),
  isActive: z.boolean(),
});

export type MappingFund = z.infer<typeof mappingFundSchema>;

const mappingVersionSchema = z.object({
  version: z.number().int().positive(),
  reason: z.string().nullable(),
  effectiveFrom: z.string(),
  activatedByName: z.string().nullable(),
});

export type MappingVersion = z.infer<typeof mappingVersionSchema>;

export const fundMappingSchema = z.object({
  legalEntityId: z.string(),
  books: z.enum(["being_prepared", "started"]),
  openingDate: z.iso.date(),
  policyConfirmed: z.boolean(),
  version: z.number().int().nonnegative(),
  missionaries: z.array(mappingMissionarySchema),
  funds: z.array(mappingFundSchema),
  versions: z.array(mappingVersionSchema),
});

export type FundMapping = z.infer<typeof fundMappingSchema>;

export const fundMappingAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), mapping: fundMappingSchema }),
  z.object({ state: z.literal("not_needed") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type FundMappingAnswer = z.infer<typeof fundMappingAnswerSchema>;

export const mappingChangeSchema = z.strictObject({
  missionaryId: z.guid(),
  fundId: z.guid().nullable(),
});

export type MappingChange = z.infer<typeof mappingChangeSchema>;

export const mappingActivatedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  version: z.number().int().positive(),
  effectiveFrom: z.string(),
});

export type MappingActivated = z.infer<typeof mappingActivatedSchema>;
