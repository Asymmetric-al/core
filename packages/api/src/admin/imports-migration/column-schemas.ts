import {
  DATE_FORMATS,
  holdsIdentifier,
  isCountry,
} from "@asym/lib/import/cells";
import type { ColumnFindings, ColumnRules } from "@asym/lib/import/cells";
import { z } from "zod";

const LONGEST_REASON = 500;
const LONGEST_TOKEN = 100;
const MOST_TOKENS = 20;

const count = z.int().nonnegative();
const rows = z.array(z.int().positive());

const declared = {
  dateFormat: z.enum(DATE_FORMATS).optional(),
  country: z.string().refine(isCountry).optional(),
};

export const rulesSchema: z.ZodType<ColumnRules> = z.object({
  ...declared,
  blankTokens: z.array(z.string()).optional(),
  override: z
    .object({ reason: z.string(), by: z.string(), at: z.string() })
    .optional(),
});

export const givenRulesSchema = z.strictObject({
  ...declared,
  blankTokens: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(LONGEST_TOKEN)
        .refine((token) => holdsIdentifier(token) === undefined),
    )
    .max(MOST_TOKENS)
    .optional(),
  override: z
    .union([
      z.strictObject({ reason: z.string().trim().min(1).max(LONGEST_REASON) }),
      z.strictObject({ kept: z.literal(true) }),
    ])
    .optional(),
});

export type GivenRules = z.output<typeof givenRulesSchema>;

export interface SentRules extends Omit<GivenRules, "override"> {
  readonly override?: { readonly reason: string } | undefined;
}

const example = z.object({ cell: z.string(), reads: z.string() }).nullable();

const foundRows = z.object({ count, rows });

export const findingsSchema: z.ZodType<ColumnFindings> = z.object({
  dates: z.object({
    readable: count,
    fits: z.partialRecord(z.enum(DATE_FORMATS), z.object({ count, example })),
    differs: z.boolean(),
    differing: z.string().nullable(),
  }),
  ids: z.object({
    scientific: foundRows.nullable(),
    lostZeros: foundRows.extend({ length: count }).nullable(),
  }),
  doubt: foundRows
    .extend({
      kinds: z.array(z.enum(["card_number", "ssn"])),
      named: z
        .object({
          identifier: z.enum([
            "bank_account",
            "card_number",
            "card_security_code",
            "passport",
            "sin",
            "ssn",
          ]),
          name: z.string().nullable(),
          from: z.enum(["above", "below"]),
        })
        .optional(),
    })
    .nullable(),
});
