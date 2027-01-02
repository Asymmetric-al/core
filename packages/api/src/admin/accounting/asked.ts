import { z } from "zod";

import { PERIOD_ACTIONS } from "./periods-answer";
import { scopeSchema } from "./service-answers";

export const daySchema = z.iso.date().refine((day) => !day.startsWith("0000"), {
  error: "There is no year 0",
});

export const reportScopeSchema = scopeSchema.extend({
  firstMonth: daySchema
    .optional()
    .describe(
      "The first month to show, written as its first day: 2026-01-01. The first month of the fiscal year when you leave it out.",
    ),
  lastMonth: daySchema
    .optional()
    .describe(
      "The last month to show, written as its first day: 2026-03-01. The last month that is over when you leave it out, or the current month while none is over yet.",
    ),
});

export const reportGapsScopeSchema = scopeSchema.extend({
  lastMonth: daySchema.describe(
    "The last month to look at, written as its first day: 2026-03-01.",
  ),
});

export const periodCommandSchema = z.object({
  action: z.enum(PERIOD_ACTIONS),
  periodStart: daySchema,
  expectedRevision: z.number().int().nonnegative(),
  reason: z.string(),
  commandId: z.guid(),
});

export const periodChangeScopeSchema = scopeSchema.extend(
  periodCommandSchema.shape,
);
