import {
  DATE_FORMATS,
  holdsIdentifier,
  isCountry,
} from "@asym/lib/import/cells";
import type {
  ColumnFindings,
  ColumnRules,
  RefusedColumn,
} from "@asym/lib/import/cells";
import { z } from "zod";

import type { HeaderRead } from "./header-reads";
import { outcomeCode } from "./outcome-codes";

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

export interface SentRules extends Omit<
  GivenRules,
  "blankTokens" | "override"
> {
  readonly blankTokens?: readonly string[] | undefined;
  readonly override?: { readonly reason: string } | undefined;
}

const example = z.object({ cell: z.string(), reads: z.string() }).nullable();

const foundRows = z.object({ count, rows });

export const refusedSchema: z.ZodType<RefusedColumn> = z.object({
  kind: z.enum([
    "bank_account",
    "card_number",
    "card_security_code",
    "passport",
    "sin",
    "ssn",
  ]),
  because: z.enum(["above", "around", "name"]),
});

export const findingsSchema: z.ZodType<ColumnFindings> = z.object({
  dates: z.object({
    readable: count,
    iso: count.default(0),
    fits: z.partialRecord(z.enum(DATE_FORMATS), z.object({ count, example })),
    differs: z.boolean(),
    differing: z.string().nullable(),
  }),
  ids: z.object({
    padded: foundRows.optional(),
    scientific: foundRows.nullable(),
    decimal: foundRows.nullable(),
    lostZeros: foundRows.extend({ length: count }).nullable(),
  }),
  doubt: foundRows
    .extend({
      kinds: z.array(z.enum(["card_number", "ssn"])),
    })
    .nullable(),
});

const shownCells = z.array(z.string()).optional();

export const headerReadSchema: z.ZodType<HeaderRead> = z.union([
  z.object({ row: count, cells: shownCells, code: outcomeCode }),
  z.object({
    row: count,
    cells: shownCells,
    rowCount: count,
    columns: z.array(
      z.object({
        column: z.int().positive(),
        header: z.string(),
        headingDigest: z.string().length(64).optional(),
        empty: z.boolean(),
        refused: refusedSchema.optional(),
        found: findingsSchema,
        examples: z.array(z.string()).optional(),
      }),
    ),
  }),
]);
