import { CRM_GIFT_HISTORY_PAYMENT_FILTERS } from "@asym/database/types";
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
        sortField: z
          .enum(["giftDate", "amountCents"])
          .optional()
          .catch(undefined),
        sortDirection: z.enum(["asc", "desc"]).optional().catch(undefined),
        paymentStatus: z
          .enum(CRM_GIFT_HISTORY_PAYMENT_FILTERS)
          .optional()
          .catch(undefined),
        issue: z
          .enum([
            "all",
            "needs_attention",
            "receipt_affected",
            "pending_correction",
          ])
          .optional()
          .catch(undefined),
      })
      .nullable()
      .optional(),
    delegatedManagerProfileIds: z.array(z.string()).nullable().optional(),
    activeViewId: z.string().nullable().optional(),
  });
