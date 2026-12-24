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

const statedReceiptSchema = z.object({
  receipt_number: z.number(),
  version: z.number(),
  issued_at: z.string(),
  total_amount: z.number(),
  deductible_amount: z.number(),
  uses_answers: z.boolean(),
  is_before_current_answer: z.boolean(),
  leaves_out_an_answer: z.boolean(),
  is_waiting: z.boolean().optional(),
  states_answers: z.boolean().optional(),
});

export const giftDeductibilityInputsSchema = z.object({
  receipt: statedReceiptSchema.nullish(),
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
  receipt: statedReceiptSchema.nullish(),
  currency: z.string(),
  deductible_total: z.number(),
  is_confirmed: z.boolean(),
  lines: z.array(giftLineSchema.extend({ facts: deductibilityFactsSchema })),
});

export type GiftDeductibilityView = z.infer<typeof giftDeductibilitySchema>;
