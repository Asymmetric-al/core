import { CRM_GIFT_HISTORY_PAYMENT_FILTERS } from "@asym/database/types";
import { z } from "zod";
import { CRM_GIFT_HISTORY_TABLE_ID } from "./row-action";

import type {
  CrmGiftHistoryColumnSettings,
  CrmGiftHistoryFiltersSortSettings,
  CrmGiftHistoryViewSettings,
  CrmTableRowActionPreference,
  CrmViewSettingsLayer,
  CrmViewSettingsScope,
  CrmViewSettingsSource,
} from "@asym/database/types";

/**
 * CRM gift-history view settings (issue #272, ADR-CD-021).
 *
 * One settings surface groups columns, filters/sort, and the pinned row
 * action. The server record is the source of truth; every scope falls back
 * from user preference to tenant default to system default, and granular
 * resets clear only the selected scope with a preview of what changes.
 */

export const CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS: CrmGiftHistoryViewSettings =
  {
    columns: {
      designation: true,
      statusLine: true,
    },
    filtersSort: {
      sortField: "giftDate",
      sortDirection: "desc",
      paymentStatus: "all",
      issue: "all",
    },
  };

const sortFieldSchema = z.enum(["giftDate", "amountCents"]);
const sortDirectionSchema = z.enum(["asc", "desc"]);
const paymentStatusSchema = z.enum(CRM_GIFT_HISTORY_PAYMENT_FILTERS);

const issueFilterSchema = z.enum([
  "all",
  "needs_attention",
  "receipt_affected",
  "pending_correction",
]);

function mergeColumns(
  layer: Partial<CrmGiftHistoryColumnSettings> | null | undefined,
  base: CrmGiftHistoryColumnSettings,
): CrmGiftHistoryColumnSettings {
  const designation = z.boolean().safeParse(layer?.designation);
  const statusLine = z.boolean().safeParse(layer?.statusLine);

  return {
    designation: designation.success ? designation.data : base.designation,
    statusLine: statusLine.success ? statusLine.data : base.statusLine,
  };
}

function mergeFiltersSort(
  layer: Partial<CrmGiftHistoryFiltersSortSettings> | null | undefined,
  base: CrmGiftHistoryFiltersSortSettings,
): CrmGiftHistoryFiltersSortSettings {
  const sortField = sortFieldSchema.safeParse(layer?.sortField);
  const sortDirection = sortDirectionSchema.safeParse(layer?.sortDirection);
  const paymentStatus = paymentStatusSchema.safeParse(layer?.paymentStatus);
  const issue = issueFilterSchema.safeParse(layer?.issue);

  return {
    sortField: sortField.success ? sortField.data : base.sortField,
    sortDirection: sortDirection.success
      ? sortDirection.data
      : base.sortDirection,
    paymentStatus: paymentStatus.success
      ? paymentStatus.data
      : base.paymentStatus,
    issue: issue.success ? issue.data : base.issue,
  };
}

function resolveLayerSource(
  hasUser: boolean,
  hasTenantDefault: boolean,
): CrmViewSettingsSource {
  if (hasUser) {
    return "user";
  }

  if (hasTenantDefault) {
    return "tenant_default";
  }

  return "system";
}

function pickLayerValue<T>(
  source: CrmViewSettingsSource,
  userValue: T | null | undefined,
  tenantValue: T | null | undefined,
): T | null | undefined {
  if (source === "user") {
    return userValue;
  }

  if (source === "tenant_default") {
    return tenantValue;
  }

  return null;
}

export interface ResolvedCrmViewSettings {
  settings: CrmGiftHistoryViewSettings;
  sources: {
    columns: CrmViewSettingsSource;
    filtersSort: CrmViewSettingsSource;
  };
}

/**
 * Per-scope fallback: a scope comes wholesale from the highest layer that
 * sets it (user, then tenant default), merged over system defaults so keys
 * added in newer schema versions stay safe.
 */
export function resolveCrmGiftHistoryViewSettings(input: {
  user: CrmViewSettingsLayer | null;
  tenantDefault: CrmViewSettingsLayer | null;
}): ResolvedCrmViewSettings {
  const system = CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS;

  const columnsSource = resolveLayerSource(
    Boolean(input.user?.columns),
    Boolean(input.tenantDefault?.columns),
  );

  const filtersSortSource = resolveLayerSource(
    Boolean(input.user?.filtersSort),
    Boolean(input.tenantDefault?.filtersSort),
  );

  const columnsLayer = pickLayerValue(
    columnsSource,
    input.user?.columns,
    input.tenantDefault?.columns,
  );

  const filtersSortLayer = pickLayerValue(
    filtersSortSource,
    input.user?.filtersSort,
    input.tenantDefault?.filtersSort,
  );

  return {
    settings: {
      columns: mergeColumns(columnsLayer, system.columns),
      filtersSort: mergeFiltersSort(filtersSortLayer, system.filtersSort),
    },
    sources: {
      columns: columnsSource,
      filtersSort: filtersSortSource,
    },
  };
}

export interface CrmViewSettingsResetPreview {
  scope: CrmViewSettingsScope;
  description: string;
  after: {
    settings: CrmGiftHistoryViewSettings;
    pinnedActionId: string | null;
  };
  sources: {
    columns: CrmViewSettingsSource;
    filtersSort: CrmViewSettingsSource;
    pinnedAction: CrmViewSettingsSource;
  };
}

interface PreferenceLayerWithPin {
  settings: CrmViewSettingsLayer | null;
  pinnedActionId: string | null;
}

function describeFallback(source: CrmViewSettingsSource): string {
  return source === "tenant_default"
    ? "the organization default"
    : "the system default";
}

/**
 * Computes the effective state after resetting the selected scope, without
 * applying anything — resets always preview before they run (ADR-CD-021).
 */
export function previewCrmViewSettingsReset(input: {
  scope: CrmViewSettingsScope;
  user: PreferenceLayerWithPin | null;
  tenantDefault: PreferenceLayerWithPin | null;
}): CrmViewSettingsResetPreview {
  const resetColumns = input.scope === "columns" || input.scope === "all";

  const resetFiltersSort =
    input.scope === "filtersSort" || input.scope === "all";

  const resetPin = input.scope === "pinnedAction" || input.scope === "all";

  const userAfter: CrmViewSettingsLayer = {
    columns: resetColumns ? null : (input.user?.settings?.columns ?? null),
    filtersSort: resetFiltersSort
      ? null
      : (input.user?.settings?.filtersSort ?? null),
  };

  const resolved = resolveCrmGiftHistoryViewSettings({
    user: userAfter,
    tenantDefault: input.tenantDefault?.settings ?? null,
  });

  const userPinAfter = resetPin ? null : (input.user?.pinnedActionId ?? null);
  const tenantPin = input.tenantDefault?.pinnedActionId ?? null;
  const pinnedActionId = userPinAfter ?? tenantPin;

  const pinnedActionSource = resolveLayerSource(
    Boolean(userPinAfter),
    Boolean(tenantPin),
  );

  const changes: string[] = [];

  if (resetColumns) {
    changes.push(
      `Columns return to ${describeFallback(resolved.sources.columns)}.`,
    );
  }

  if (resetFiltersSort) {
    changes.push(
      `Filters and sort return to ${describeFallback(resolved.sources.filtersSort)}.`,
    );
  }

  if (resetPin) {
    changes.push(
      tenantPin
        ? "The pinned row action returns to the organization default."
        : "The pinned row action returns to the system next-best action.",
    );
  }

  return {
    scope: input.scope,
    description: changes.join(" "),
    after: {
      settings: resolved.settings,
      pinnedActionId,
    },
    sources: {
      columns: resolved.sources.columns,
      filtersSort: resolved.sources.filtersSort,
      pinnedAction: pinnedActionSource,
    },
  };
}

/**
 * Tenant defaults are managed by capability holders (super admins, or staff
 * the capability was delegated to via the tenant default record). The
 * delegation never grants contribution operation permissions (ADR-CD-021).
 */
export function canManageCrmTenantDefaults(input: {
  capabilities: string[];
  profileId: string | null;
  delegatedManagerProfileIds: string[];
}): boolean {
  if (input.capabilities.includes("crm.gift_history.manage_view_defaults")) {
    return true;
  }

  return Boolean(
    input.profileId &&
    input.delegatedManagerProfileIds.includes(input.profileId),
  );
}

/**
 * Tenant-default manageability against the loaded tenant default record.
 * Both the tenant-default write gate and the GET response flag that drives
 * UI visibility (issue #272) call this one function, so what the client is
 * shown can never be broader than what the write endpoint enforces.
 */
export function resolveCanManageCrmTenantDefaults(input: {
  tableId?: string;
  capabilities: string[];
  profileId: string | null;
  tenantDefault: Pick<CrmTableRowActionPreference, "settings"> | null;
}): boolean {
  const delegatedManagerProfileIds =
    input.tableId === undefined || input.tableId === CRM_GIFT_HISTORY_TABLE_ID
      ? (input.tenantDefault?.settings?.delegatedManagerProfileIds ?? [])
      : [];

  return canManageCrmTenantDefaults({
    capabilities: input.capabilities,
    profileId: input.profileId,
    delegatedManagerProfileIds,
  });
}
