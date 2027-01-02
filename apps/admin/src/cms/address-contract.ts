import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

export const addressTargets = z.object({
  pages: z
    .array(
      z.object({ releaseId: z.guid(), title: z.string(), path: z.string() }),
    )
    .max(budgetLimit("address.targetRows")),
  more: z.boolean().optional(),
});

export const addressHistory = z.object({
  rows: z
    .array(z.object({ path: z.string(), revision: z.guid().nullable() }))
    .max(budgetLimit("address.historyRows")),
  hidden: z.int().nonnegative(),
  more: z.boolean(),
});

export const repairReceipt = z.object({
  revision: z.guid(),
  current: z.boolean(),
});
