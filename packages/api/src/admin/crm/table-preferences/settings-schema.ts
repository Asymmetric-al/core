import { z } from "zod";

import type { CrmViewSettingsLayer } from "@asym/database/types";

export const crmViewSettingsLayerSchema: z.ZodType<CrmViewSettingsLayer> =
  z.object({
    columns: z
      .object({
        designation: z.boolean().optional(),
        statusLine: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    filtersSort: z
      .object({
        sortField: z.enum(["giftDate", "amountCents"]).optional(),
        sortDirection: z.enum(["asc", "desc"]).optional(),
        paymentStatus: z.enum(["all", "completed", "refunded"]).optional(),
        issue: z
          .enum([
            "all",
            "needs_attention",
            "receipt_affected",
            "pending_correction",
          ])
          .optional(),
      })
      .nullable()
      .optional(),
    delegatedManagerProfileIds: z.array(z.string()).nullable().optional(),
    activeViewId: z.string().nullable().optional(),
  });
