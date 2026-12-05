import { z } from "zod";

export const PAYMENT_BINDING_STATUSES = [
  "pending",
  "active",
  "restricted",
  "disconnected",
] as const;

const binding = z.object({
  id: z.string(),
  version: z.number(),
  status: z.enum(PAYMENT_BINDING_STATUSES),
  provider_account_ref: z.string(),
  livemode: z.boolean(),
  activated_at: z.string().nullable(),
  restricted_at: z.string().nullable(),
  disconnected_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const legalEntity = z.object({
  id: z.string(),
  name: z.string(),
  legal_name: z.string(),
  country_code: z.string(),
  currency: z.string(),
  tax_id: z.string().nullable(),
  currentBinding: binding.nullable(),
  bindings: z.array(binding),
});

export const paymentAccountsAnswerSchema = z.object({
  tenantId: z.string(),
  livemode: z.boolean(),
  configured: z.boolean(),
  liveModeRefused: z.boolean(),
  legalEntities: z.array(legalEntity),
  requestId: z.string(),
});

export const paymentOnboardingAnswerSchema = z.object({
  intent: z.unknown(),
  providerAccountId: z.string(),
  onboardingUrl: z.string().min(1),
  expiresAt: z.unknown(),
  requestId: z.string(),
});

export type PaymentAccountsAnswer = z.infer<typeof paymentAccountsAnswerSchema>;
export type PaymentOnboardingAnswer = z.infer<
  typeof paymentOnboardingAnswerSchema
>;
export type PaymentLegalEntity = z.infer<typeof legalEntity>;
export type PaymentBindingStatus = (typeof PAYMENT_BINDING_STATUSES)[number];
