import { codePointCount } from "@asym/lib/cms/public-menu";
import { z } from "zod";

import {
  CARD_FEE_CHOICES,
  CARD_RATE_BOUNDS_BPS,
} from "../../donate/fee-policy";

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

const openIntent = z.object({
  id: z.string(),
  livemode: z.boolean(),
  version: z.number(),
  created_at: z.string(),
});

const legalEntity = z.object({
  id: z.string(),
  name: z.string(),
  legal_name: z.string(),
  country_code: z.string(),
  currency: z.string(),
  tax_id: z.string().nullable(),
  tax_time_zone: z.string().nullable(),
  missionary_statement: z.string().nullable().optional(),
  missionary_statement_version: z.int().min(0).optional(),
  missionary_statement_withheld: z.boolean().optional(),
  currentBinding: currentBinding.nullable(),
  bindings: z.array(binding),
  openIntent: openIntent.nullable(),
});

export const cardFeeSettingSchema = z.object({
  choice: z.enum(CARD_FEE_CHOICES),
  rateBps: z.int().min(CARD_RATE_BOUNDS_BPS.min).max(CARD_RATE_BOUNDS_BPS.max),
  revision: z.int().min(0),
});

export const paymentAccountsAnswerSchema = z.object({
  tenantId: z.string(),
  livemode: z.boolean(),
  configured: z.boolean(),
  liveModeRefused: z.boolean(),
  cardFee: cardFeeSettingSchema,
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

export function paymentOnboardingReceiptSchema(
  legalEntityId: string,
  expected?: PaymentLegalEntity["currentBinding" | "openIntent"],
) {
  return paymentOnboardingAnswerSchema
    .extend({
      intent: paymentOnboardingIntentSchema.extend({
        legal_entity_id: z.literal(legalEntityId),
      }),
    })
    .refine(({ intent, providerAccountId }) => {
      if (!expected) {
        return true;
      }

      if (
        !intent.replayed ||
        intent.version !== expected.version ||
        intent.livemode !== expected.livemode
      ) {
        return false;
      }

      if (!("provider_account_ref" in expected)) {
        return intent.status === "open" && intent.intent_id === expected.id;
      }

      return (
        intent.status === "confirmed" &&
        intent.binding_status === expected.status &&
        intent.binding_id === expected.id &&
        intent.provider_account_id === expected.provider_account_ref &&
        providerAccountId === expected.provider_account_ref
      );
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

export const MISSIONARY_STATEMENT_LIMIT = 500;

const VISIBLE =
  /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\u{13441}\u{13442}\u{1D159}]/u;

export const missionaryStatementOf = (typed: string) =>
  VISIBLE.test(typed) ? typed.replaceAll(/\r\n?/gu, "\n").trim() : "";

export const statementLength = (typed: string) =>
  codePointCount(missionaryStatementOf(typed));

export const paymentMissionaryStatementAnswerSchema = z.object({
  result: z.object({
    tenant_id: z.string(),
    legal_entity_id: z.string(),
    missionary_statement: z.string().nullable(),
    missionary_statement_version: z.int().min(0),
    changed: z.boolean(),
  }),
  requestId: z.string(),
});

export const paymentCardFeeAnswerSchema = z.object({
  result: cardFeeSettingSchema.extend({ changed: z.boolean() }),
  requestId: z.string(),
});

export type CardFeeSetting = z.infer<typeof cardFeeSettingSchema>;

export type PaymentCardFeeAnswer = z.infer<typeof paymentCardFeeAnswerSchema>;

export type PaymentAccountsAnswer = z.infer<typeof paymentAccountsAnswerSchema>;

export type PaymentOnboardingAnswer = z.infer<
  typeof paymentOnboardingAnswerSchema
>;

export type PaymentOnboardingIntent = z.infer<
  typeof paymentOnboardingIntentSchema
>;

export type PaymentMissionaryStatementAnswer = z.infer<
  typeof paymentMissionaryStatementAnswerSchema
>;

export type PaymentTaxIdAnswer = z.infer<typeof paymentTaxIdAnswerSchema>;

export type PaymentTaxTimeZoneAnswer = z.infer<
  typeof paymentTaxTimeZoneAnswerSchema
>;

export type PaymentLegalEntity = z.infer<typeof legalEntity>;

export type SavedMissionaryStatement = {
  text: string | null;
  version: number;
  withheld: boolean;
};

export function savedMissionaryStatement(
  entity: PaymentLegalEntity,
): SavedMissionaryStatement | null {
  const {
    missionary_statement: text,
    missionary_statement_version: version,
    missionary_statement_withheld: withheld = false,
  } = entity;

  return text === undefined || version === undefined
    ? null
    : { text, version, withheld };
}

export type PaymentBindingStatus = (typeof PAYMENT_BINDING_STATUSES)[number];
