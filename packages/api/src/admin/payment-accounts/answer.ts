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

const currentBinding = binding.extend({
  payments_compared_at: z.string().nullable().optional(),
  comparable: z.boolean().optional(),
});

const legalEntity = z.object({
  id: z.string(),
  name: z.string(),
  legal_name: z.string(),
  country_code: z.string(),
  currency: z.string(),
  tax_id: z.string().nullable(),
  tax_time_zone: z.string().nullable(),
  currentBinding: currentBinding.nullable(),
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

export const paymentOnboardingIntentSchema = z.object({
  intent_id: z.string(),
  tenant_id: z.string(),
  legal_entity_id: z.string(),
  livemode: z.boolean(),
  version: z.number(),
  status: z.enum(["open", "confirmed"]),
  provider_account_id: z.string().nullable(),
  binding_id: z.string().nullable(),
  binding_status: z.enum(PAYMENT_BINDING_STATUSES).nullable(),
  created_at: z.string().nullable(),
  replayed: z.boolean(),
});

export const paymentOnboardingAnswerSchema = z.object({
  intent: paymentOnboardingIntentSchema,
  providerAccountId: z.string(),
  onboardingUrl: z
    .url({
      protocol: /^https$/,
      hostname: /^(?:accounts|connect)\.stripe\.com$/,
    })
    .refine((address) => URL.canParse(address) && new URL(address).port === ""),
  expiresAt: z.string(),
  requestId: z.string(),
});

export function paymentOnboardingReceiptSchema(legalEntityId: string) {
  return paymentOnboardingAnswerSchema.extend({
    intent: paymentOnboardingIntentSchema.extend({
      legal_entity_id: z.literal(legalEntityId),
    }),
  });
}

export const paymentTaxIdAnswerSchema = z.object({
  result: z.object({
    tenant_id: z.string(),
    legal_entity_id: z.string(),
    country_code: z.string(),
    has_tax_id: z.literal(true),
    changed: z.boolean(),
  }),
  requestId: z.string(),
});

export const paymentTaxTimeZoneAnswerSchema = z.object({
  result: z.object({
    tenant_id: z.string(),
    legal_entity_id: z.string(),
    tax_time_zone: z.string(),
    changed: z.boolean(),
  }),
  requestId: z.string(),
});

export type PaymentAccountsAnswer = z.infer<typeof paymentAccountsAnswerSchema>;

export type PaymentOnboardingAnswer = z.infer<
  typeof paymentOnboardingAnswerSchema
>;

export type PaymentOnboardingIntent = z.infer<
  typeof paymentOnboardingIntentSchema
>;

export type PaymentTaxIdAnswer = z.infer<typeof paymentTaxIdAnswerSchema>;

export type PaymentTaxTimeZoneAnswer = z.infer<
  typeof paymentTaxTimeZoneAnswerSchema
>;

export type PaymentLegalEntity = z.infer<typeof legalEntity>;

export type PaymentBindingStatus = (typeof PAYMENT_BINDING_STATUSES)[number];
