import { z } from "zod";

import { PERIOD_ACTIONS } from "./periods-answer";
import { scopeSchema } from "./service-answers";

export const reportScopeSchema = scopeSchema.extend({
  firstMonth: z.iso.date().optional(),
  lastMonth: z.iso.date().optional(),
});

export const reportGapsScopeSchema = scopeSchema.extend({
  lastMonth: z.iso.date(),
});

export const periodCommandSchema = z.object({
  action: z.enum(PERIOD_ACTIONS),
  periodStart: z.iso.date(),
  expectedRevision: z.number().int().nonnegative(),
  reason: z.string(),
  commandId: z.uuid(),
});

export const periodChangeScopeSchema = scopeSchema.extend(
  periodCommandSchema.shape,
);
