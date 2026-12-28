import { z } from "zod";
import {
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "./crm-parties";

const nullableText = z.string().nullable();

export const duplicateConfidenceSchema = z.enum(["high", "possible", "low"]);

export const duplicateKindFilterSchema = z.enum(["person", "org", "unknown"]);

export const duplicateOriginSchema = z
  .enum(["import", "gift", "staff"])
  .nullable();

export const duplicateAddressSchema = z
  .strictObject({
    street: nullableText,
    street2: nullableText,
    city: nullableText,
    state: nullableText,
    zip: nullableText,
    country: nullableText,
  })
  .nullable();

export const duplicatePairSideSummarySchema = z.strictObject({
  donorId: z.string(),
  partyId: z.string(),
  displayName: z.string(),
  kind: partyKindSchema,
  orgType: partyOrgTypeSchema.nullable(),
});

export const duplicatePairSummarySchema = z.strictObject({
  pairId: z.string(),
  confidence: duplicateConfidenceSchema,
  confidenceRank: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  reasons: z.array(z.string()),
  foundAt: z.string(),
  left: duplicatePairSideSummarySchema,
  right: duplicatePairSideSummarySchema,
});

export const duplicatePairsPageSchema = z.strictObject({
  rows: z.array(duplicatePairSummarySchema),
  hasMore: z.boolean(),
  nextCursor: nullableText,
  limit: z.number().int().positive(),
});

export const duplicateGivingTotalSchema = z.strictObject({
  currency: nullableText,
  lifetimeCents: z.number().int(),
});

export const duplicateSideGivingSchema = z.strictObject({
  giftCount: z.number().int().nonnegative(),
  giftCountMore: z.boolean(),
  totalsByCurrency: z.array(duplicateGivingTotalSchema),
  firstGiftOn: nullableText,
  lastGiftOn: nullableText,
});

export const duplicateHouseholdSchema = z.strictObject({
  partyId: z.string(),
  name: z.string(),
});

export const duplicatePairSideDetailSchema = z.strictObject({
  donorId: z.string(),
  partyId: z.string(),
  displayName: z.string(),
  kind: partyKindSchema,
  kindUnknown: z.boolean(),
  orgType: partyOrgTypeSchema.nullable(),
  lifecycleStatus: partyLifecycleSchema,
  email: nullableText,
  phone: nullableText,
  mobile: nullableText,
  workPhone: nullableText,
  address: duplicateAddressSchema,
  website: nullableText,
  household: duplicateHouseholdSchema.nullable(),
  currentRelationshipsCount: z.number().int().nonnegative(),
  currentRelationshipsMore: z.boolean(),
  hasLogin: z.boolean(),
  origin: duplicateOriginSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  giving: duplicateSideGivingSchema.nullable(),
});

export const duplicatePairDetailSchema = z.strictObject({
  pairId: z.string(),
  confidence: duplicateConfidenceSchema,
  reasons: z.array(z.string()),
  foundAt: z.string(),
  canReadGiving: z.boolean(),
  left: duplicatePairSideDetailSchema,
  right: duplicatePairSideDetailSchema,
});

export const duplicateScanResponseSchema = z.union([
  z.strictObject({ busy: z.literal(true) }),
  z.strictObject({
    filed: z.strictObject({
      high: z.number().int().nonnegative(),
      possible: z.number().int().nonnegative(),
      low: z.number().int().nonnegative(),
    }),
    more: z.boolean(),
    crowded: z.number().int().nonnegative(),
  }),
]);

export type DuplicateConfidence = z.infer<typeof duplicateConfidenceSchema>;

export type DuplicateKindFilter = z.infer<typeof duplicateKindFilterSchema>;

export type DuplicateOrigin = z.infer<typeof duplicateOriginSchema>;

export type DuplicateAddress = z.infer<typeof duplicateAddressSchema>;

export type DuplicatePairSideSummary = z.infer<
  typeof duplicatePairSideSummarySchema
>;

export type DuplicatePairSummary = z.infer<typeof duplicatePairSummarySchema>;

export type DuplicatePairsPage = z.infer<typeof duplicatePairsPageSchema>;

export type DuplicateGivingTotal = z.infer<typeof duplicateGivingTotalSchema>;

export type DuplicateSideGiving = z.infer<typeof duplicateSideGivingSchema>;

export type DuplicateHousehold = z.infer<typeof duplicateHouseholdSchema>;

export type DuplicatePairSideDetail = z.infer<
  typeof duplicatePairSideDetailSchema
>;

export type DuplicatePairDetail = z.infer<typeof duplicatePairDetailSchema>;

export type DuplicateScanResponse = z.infer<typeof duplicateScanResponseSchema>;
