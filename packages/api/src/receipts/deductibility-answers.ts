import { z } from "zod";

import {
  deductibilityAnswerSchema,
  deductibilityDefaultSchema,
  deductibilityFactsSchema,
} from "./deductibility";

export const deductibilityDefaultsSchema = z.object({
  tenant_default: deductibilityDefaultSchema.nullable(),
  legal_entities: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      currency: z.string(),
      deductibility_policy: deductibilityDefaultSchema.nullable(),
    }),
  ),
});

export type DeductibilityDefaults = z.infer<typeof deductibilityDefaultsSchema>;

export const savedDeductibilityAnswerSchema = z.object({
  answer: deductibilityAnswerSchema.nullable(),
});

export const savedDeductibilityDefaultSchema = z.object({
  deductibility_policy: deductibilityDefaultSchema.nullable(),
});

const giftLineSchema = z.object({
  line_id: z.string(),
  line_number: z.number(),
  amount: z.number(),
  is_fee_cover: z.boolean(),
  designation_name: z.string().nullable(),
  override: deductibilityAnswerSchema.nullable(),
});

export const giftDeductibilityInputsSchema = z.object({
  currency: z.string(),
  legal_entity_default: deductibilityDefaultSchema.nullable(),
  tenant_default: deductibilityDefaultSchema.nullable(),
  lines: z.array(
    giftLineSchema.extend({
      fund: z
        .object({
          id: z.string(),
          answer: deductibilityAnswerSchema.nullable(),
        })
        .nullable(),
    }),
  ),
});

export const giftDeductibilitySchema = z.object({
  currency: z.string(),
  deductible_total: z.number(),
  is_confirmed: z.boolean(),
  lines: z.array(giftLineSchema.extend({ facts: deductibilityFactsSchema })),
});

export type GiftDeductibilityView = z.infer<typeof giftDeductibilitySchema>;
