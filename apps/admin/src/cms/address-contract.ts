import { z } from "zod";

export const addressTargets = z.object({
  pages: z
    .array(
      z.object({ releaseId: z.guid(), title: z.string(), path: z.string() }),
    )
    .max(5),
  more: z.boolean().optional(),
});

export const addressHistory = z.object({
  rows: z
    .array(z.object({ path: z.string(), revision: z.guid().nullable() }))
    .max(20),
  hidden: z.int().nonnegative(),
  more: z.boolean(),
});

export const repairReceipt = z.object({
  revision: z.guid(),
  current: z.boolean(),
});
