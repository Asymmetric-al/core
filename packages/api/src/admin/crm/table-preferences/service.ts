import { z } from "zod";

import {
  CRM_ROW_ACTION_SCHEMA_VERSION,
  normalizeCrmPinnedActionId,
} from "./row-action";
import { crmViewSettingsLayerSchema } from "./settings-schema";
import { ApiHttpError } from "../../../shared/http-errors";

import type { RequestSessionClient } from "../../../shared/request-session-client";
import { rpcArgs, toJson } from "@asym/database/types";
import type {
  CrmTablePreferencesResponse,
  CrmTableRowActionPreference,
  CrmViewSettingsLayer,
  CrmViewSettingsPatch,
  Json,
} from "@asym/database/types";

// Re-exported so existing consumers (route handlers) keep importing the patch
// type from this module while the shared semantics live in @asym/database.
export type { CrmViewSettingsPatch } from "@asym/database/types";

interface PreferenceRow {
  pinned_action_id: string | null;
  schema_version: number | null;
  settings: CrmViewSettingsLayer | null;
}

const preferenceRowSchema = z.object({
  pinned_action_id: z.string().nullable(),
  schema_version: z.number().int().nullable(),
  settings: crmViewSettingsLayerSchema
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

const PREFERENCE_COLUMNS = "pinned_action_id, schema_version, settings";

interface RawPreferenceRow {
  pinned_action_id: string | null;
  schema_version: number | null;
  settings: Json;
}

function parseOptionalPreferenceRow(
  data: RawPreferenceRow | null,
  message: string,
): PreferenceRow | null {
  if (data === null) {
    return null;
  }

  const parsed = preferenceRowSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, message);
  }

  return parsed.data;
}

function parsePreferenceRpcRow(
  data: RawPreferenceRow | RawPreferenceRow[] | null,
  message: string,
): PreferenceRow {
  const candidate = Array.isArray(data) ? data[0] : data;
  const parsed = preferenceRowSchema.safeParse(candidate);

  if (!parsed.success) {
    throw new ApiHttpError(500, message);
  }

  return parsed.data;
}

function isInsufficientPrivilegeError(
  error: { code?: string } | null,
): boolean {
  return error?.code === "42501";
}

function isNoDataFoundError(error: { code?: string } | null): boolean {
  return error?.code === "P0002";
}

function isInvalidParameterValueError(
  error: { code?: string } | null,
): boolean {
  return error?.code === "22023";
}

function mapRequiredPreferenceRow(
  row: PreferenceRow,
): CrmTableRowActionPreference {
  return {
    actionId: row.pinned_action_id,
    schemaVersion: row.schema_version ?? CRM_ROW_ACTION_SCHEMA_VERSION,
    settings: row.settings ?? null,
  };
}

function mapPreferenceRow(
  row: PreferenceRow | null,
): CrmTableRowActionPreference | null {
  if (!row) {
    return null;
  }

  return mapRequiredPreferenceRow(row);
}

export async function getCrmTablePreferences(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  profileId: string;
  tableId: string;
}): Promise<CrmTablePreferencesResponse> {
  const [userResult, tenantResult] = await Promise.all([
    input.sessionClient
      .from("crm_table_user_preferences")
      .select(PREFERENCE_COLUMNS)
      .eq("tenant_id", input.tenantId)
      .eq("profile_id", input.profileId)
      .eq("table_id", input.tableId)
      .maybeSingle(),
    input.sessionClient
      .from("crm_table_tenant_defaults")
      .select(PREFERENCE_COLUMNS)
      .eq("tenant_id", input.tenantId)
      .eq("table_id", input.tableId)
      .maybeSingle(),
  ]);

  if (userResult.error) {
    throw new ApiHttpError(500, userResult.error.message);
  }

  if (tenantResult.error) {
    throw new ApiHttpError(500, tenantResult.error.message);
  }

  return {
    tableId: input.tableId,
    schemaVersion: CRM_ROW_ACTION_SCHEMA_VERSION,
    user: mapPreferenceRow(
      parseOptionalPreferenceRow(
        userResult.data,
        "Invalid CRM table preference row.",
      ),
    ),
    tenantDefault: mapPreferenceRow(
      parseOptionalPreferenceRow(
        tenantResult.data,
        "Invalid CRM table preference row.",
      ),
    ),
  };
}

/**
 * Writes go through the caller's session: the RPCs take the acting profile
 * from auth.uid() and check the tenant against it (#2402).
 */
export interface SaveCrmTablePreferenceInput {
  sessionClient: RequestSessionClient;
  tenantId: string;
  tableId: string;
  /** undefined = unchanged; null = unpin. */
  pinnedActionId?: string | null;
  settingsPatch?: CrmViewSettingsPatch;
}

export async function saveCrmUserTablePreference(
  input: SaveCrmTablePreferenceInput,
): Promise<CrmTableRowActionPreference> {
  const pinnedActionId =
    input.pinnedActionId === undefined
      ? null
      : normalizeCrmPinnedActionId(input.pinnedActionId);

  const { data, error } = await input.sessionClient.rpc(
    "save_crm_user_table_preference",
    rpcArgs("save_crm_user_table_preference", {
      p_tenant_id: input.tenantId,
      p_table_id: input.tableId,
      p_pinned_action_id: pinnedActionId,
      p_pinned_action_id_is_set: input.pinnedActionId !== undefined,
      p_schema_version: CRM_ROW_ACTION_SCHEMA_VERSION,
      p_settings_patch: toJson(input.settingsPatch ?? {}),
    }),
  );

  if (isNoDataFoundError(error)) {
    throw new ApiHttpError(
      404,
      error?.message ?? "Active named view not found.",
    );
  }

  if (isInvalidParameterValueError(error)) {
    throw new ApiHttpError(
      400,
      error?.message ?? "Active named view id is invalid.",
    );
  }

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  const row = parsePreferenceRpcRow(data, "Failed to save table preferences.");

  return mapRequiredPreferenceRow(row);
}

export async function saveCrmUserRowActionPin(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  tableId: string;
  pinnedActionId: string | null;
}): Promise<CrmTableRowActionPreference> {
  return await saveCrmUserTablePreference(input);
}

export async function saveCrmTenantTableDefault(
  input: SaveCrmTablePreferenceInput,
): Promise<CrmTableRowActionPreference> {
  const pinnedActionId =
    input.pinnedActionId === undefined
      ? null
      : normalizeCrmPinnedActionId(input.pinnedActionId);

  const { data, error } = await input.sessionClient.rpc(
    "save_crm_tenant_table_default",
    rpcArgs("save_crm_tenant_table_default", {
      p_tenant_id: input.tenantId,
      p_table_id: input.tableId,
      p_pinned_action_id: pinnedActionId,
      p_pinned_action_id_is_set: input.pinnedActionId !== undefined,
      p_schema_version: CRM_ROW_ACTION_SCHEMA_VERSION,
      p_settings_patch: toJson(input.settingsPatch ?? {}),
    }),
  );

  if (isInsufficientPrivilegeError(error)) {
    throw new ApiHttpError(
      403,
      error?.message ??
        "Forbidden: requires crm.gift_history.manage_view_defaults",
    );
  }

  if (error) {
    throw new ApiHttpError(500, error.message);
  }

  const row = parsePreferenceRpcRow(
    data,
    "Failed to save the organization default.",
  );

  return mapRequiredPreferenceRow(row);
}

export async function saveCrmTenantRowActionDefault(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  tableId: string;
  pinnedActionId: string | null;
}): Promise<CrmTableRowActionPreference> {
  return await saveCrmTenantTableDefault(input);
}
