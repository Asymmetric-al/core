import { z } from "zod";

import { PERIOD_ACTIONS } from "./periods-answer";
import { scopeSchema } from "./service-answers";

const daySchema = z.iso.date().refine((day) => !day.startsWith("0000"), {
  error: "There is no year 0",
});

export const reportScopeSchema = scopeSchema.extend({
  firstMonth: daySchema.optional(),
  lastMonth: daySchema.optional(),
});

export const reportGapsScopeSchema = scopeSchema.extend({
  lastMonth: daySchema,
});

export const periodCommandSchema = z.object({
  action: z.enum(PERIOD_ACTIONS),
  periodStart: daySchema,
  expectedRevision: z.number().int().nonnegative(),
  reason: z.string(),
  commandId: z.uuid(),
});

export const periodChangeScopeSchema = scopeSchema.extend(
  periodCommandSchema.shape,
);
