import { z } from "zod";

import { REFUND_EVENTS } from "./corrections-answer";
import { COST_EVENTS } from "./processor-costs";
import { RELEASE_ROLES } from "./releases-answer";

const PAYOUT_STEPS = [
  "payout_left",
  "payout_arrived",
  "payout_returned",
] as const;

const JOURNAL_ROLES = [...RELEASE_ROLES, "payout_in_transit", "bank"] as const;

export type JournalRole = (typeof JOURNAL_ROLES)[number];

export const STRIPE_BALANCE = "processor_clearing";

const NEVER_OUTSIDE = [
  "payout_in_transit",
  "processor_dispute_receivable",
] as const satisfies readonly JournalRole[];

export const INSIDE_STRIPE_BALANCE = [
  STRIPE_BALANCE,
  ...NEVER_OUTSIDE,
] as const satisfies readonly JournalRole[];

export type OutsideRole = Exclude<JournalRole, (typeof NEVER_OUTSIDE)[number]>;

export type BoundRole = Exclude<OutsideRole, "bank">;

const boundRoleSchema = z
  .enum(JOURNAL_ROLES)
  .exclude(["bank", ...NEVER_OUTSIDE]);

const id = z.string().min(1);

const cents = z.number().int().positive();

const lineSchema = z.object({
  side: z.enum(["debit", "credit"]),
  accountRole: z.enum(JOURNAL_ROLES),
  fundId: id.nullable(),
  donorRestriction: z
    .enum([
      "with_donor_restrictions",
      "without_donor_restrictions",
      "not_applicable",
    ])
    .nullable(),
  amount: cents,
});

export type JournalSourceLine = z.infer<typeof lineSchema>;

const effectFacts = {
  factId: id,
  accountingDate: z.iso.date(),
  happenedOn: z.iso.date().optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/u),
  amountScale: z.number().int().nonnegative(),
  lines: z.array(lineSchema).min(2),
};

const activityEffectSchema = z.object({
  ...effectFacts,
  event: z.enum(["gift_posted", ...REFUND_EVENTS, ...COST_EVENTS]),
});

export type ActivityEffect = z.infer<typeof activityEffectSchema>;

const payoutEffectSchema = z.object({
  ...effectFacts,
  event: z.enum(PAYOUT_STEPS),
  payoutId: id,
  destinationId: id.nullable(),
  payoutAmount: z.number().int(),
});

export type PayoutEffect = z.infer<typeof payoutEffectSchema>;

export const journalReleaseSchema = z.object({
  legalEntityId: id,
  sequence: z.number().int().positive(),
  link: z.url({ protocol: /^https$/u }).max(2000),
  onBankStatement: z.enum(["no", "yes"]).optional(),
  arrivalEntry: z.enum(["sent_by_core", "booked_by_other_owner"]).optional(),
  effects: z.array(z.union([activityEffectSchema, payoutEffectSchema])).min(1),
});

export const releasedEffectsSchema = journalReleaseSchema.pick({
  arrivalEntry: true,
  effects: true,
  onBankStatement: true,
});

export type ReleasedEffects = z.infer<typeof releasedEffectsSchema>;

export type JournalRelease = z.infer<typeof journalReleaseSchema>;

export type JournalEffect = JournalRelease["effects"][number];

const accountSchema = z.object({
  id,
  code: z.string().nullable(),
  type: z.string(),
  systemAccount: z.string().nullable(),
  currency: z.string().nullable(),
  active: z.boolean(),
});

export type ProviderAccount = z.infer<typeof accountSchema>;

const dimensionSchema = z.object({
  categoryId: id.nullable(),
  categoryName: z.string().nullable(),
  id,
  name: z.string().nullable(),
  active: z.boolean(),
});

const mappingFacts = {
  country: z.string().nullable(),
  currency: z.string().regex(/^[A-Za-z]{3}$/u),
  fundsAre: z.enum(["dimensions", "descriptions"]),
  accounts: z.array(
    z.object({
      role: boundRoleSchema,
      fundId: id.nullable(),
      account: accountSchema,
    }),
  ),
  funds: z.array(
    z.object({
      fundId: id,
      label: z.string().trim().min(1),
      dimensions: z.array(dimensionSchema),
    }),
  ),
};

export const quickBooksMappingSchema = z.object({
  ...mappingFacts,
  multicurrency: z.boolean(),
  banks: z.array(z.object({ destinationId: id, account: accountSchema })),
});

export type QuickBooksMapping = z.infer<typeof quickBooksMappingSchema>;

export const xeroMappingSchema = z.object({
  ...mappingFacts,
  trackingTransfersAccountId: id.nullable(),
});

export type XeroMapping = z.infer<typeof xeroMappingSchema>;

export type JournalMapping = QuickBooksMapping | XeroMapping;

export const isPayout = (effect: JournalEffect): effect is PayoutEffect =>
  "payoutId" in effect;
