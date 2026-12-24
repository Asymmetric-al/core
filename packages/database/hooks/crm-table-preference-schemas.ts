import { z } from "zod";

import { CRM_GIFT_HISTORY_PAYMENT_FILTERS } from "../types/crm-table-preferences";

import type {
  CrmNamedView,
  CrmNamedViewsResponse,
  CrmTablePreferencesResponse,
  CrmTableRowActionPreference,
  CrmViewSettingsLayer,
} from "@asym/database/types";

const crmViewSettingsLayerSchema = z.looseObject({
  columns: z
    .looseObject({
      designation: z.boolean().optional(),
      statusLine: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  filtersSort: z
    .looseObject({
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
}) satisfies z.ZodType<CrmViewSettingsLayer>;

const crmTableRowActionPreferenceSchema = z.looseObject({
  actionId: z.string().nullable(),
  schemaVersion: z.number(),
  settings: crmViewSettingsLayerSchema.nullable().optional(),
}) satisfies z.ZodType<CrmTableRowActionPreference>;

export const crmTablePreferencesResponseSchema = z.looseObject({
  tableId: z.string(),
  schemaVersion: z.number(),
  user: crmTableRowActionPreferenceSchema.nullable(),
  tenantDefault: crmTableRowActionPreferenceSchema.nullable(),
  canManageTenantDefaults: z.boolean().optional(),
}) satisfies z.ZodType<CrmTablePreferencesResponse>;

export const crmRowActionPinResultSchema = z.looseObject({
  user: z.looseObject({
    actionId: z.string().nullable(),
    schemaVersion: z.number(),
  }),
});

export const crmUserPreferenceResultSchema = z.looseObject({
  user: crmTableRowActionPreferenceSchema.nullable(),
});

export const crmTenantDefaultResultSchema = z.looseObject({
  tenantDefault: crmTableRowActionPreferenceSchema.nullable(),
});

const crmNamedViewSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  isDefault: z.boolean(),
  schemaVersion: z.number(),
  pinnedActionId: z.string().nullable(),
  settings: crmViewSettingsLayerSchema.nullable(),
}) satisfies z.ZodType<CrmNamedView>;

export const crmNamedViewsResponseSchema = z.looseObject({
  tableId: z.string(),
  views: z.array(crmNamedViewSchema),
}) satisfies z.ZodType<CrmNamedViewsResponse>;

export const crmNamedViewResultSchema = z.looseObject({
  view: crmNamedViewSchema,
});

export const crmNamedViewWriteResultSchema = z.looseObject({
  ok: z.boolean(),
});
