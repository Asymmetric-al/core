import {
  partyDefinitionSchema,
  partyFilterFitsInUrl,
  partyViewTableSchema,
  rpcArgs,
  toJson,
} from "@asym/database/types";
import { z } from "zod";
import { assertPreferenceWriteAllowed } from "./errors";
import { getCrmTablePreferences } from "./service";
import { normalizeFundText } from "../../funds/contract";
import { ApiHttpError } from "../../../shared/http-errors";

import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  PartyView,
  PartyViewsResponse,
  PartyViewTableId,
  Tables,
} from "@asym/database/types";

export const partyPreferenceSchema = z.strictObject({
  tableId: partyViewTableSchema,
  activeViewId: z.guid().nullable(),
});

export const partyViewCreateSchema = z.strictObject({
  tableId: partyViewTableSchema,
  name: z
    .string()
    .transform((name) => {
      const normalized = normalizeFundText(name);

      return normalized.ok ? normalized.value : null;
    })
    .pipe(z.string().min(1).max(80)),
  definition: partyDefinitionSchema,
  position: z.int().positive().max(2_147_483_647).nullable().optional(),
  visibility: z.enum(["private", "team", "everyone"]).optional(),
  viewType: partyDefinitionSchema.shape.viewType.optional(),
  isDefault: z.boolean().optional(),
});

export const partyViewUpdateSchema = partyViewCreateSchema
  .partial({
    name: true,
    definition: true,
  })
  .extend({
    expectedUpdatedAt: z.iso.datetime({ offset: true }),
  });

interface Scope {
  sessionClient: RequestSessionClient;
  tenantId: string;
  tableId: PartyViewTableId;
}

type ViewRow = Pick<
  Tables<"crm_table_named_views">,
  | "id"
  | "name"
  | "is_system"
  | "system_key"
  | "position"
  | "settings"
  | "schema_version"
  | "updated_at"
  | "visibility"
  | "view_type"
>;

function readView(row: ViewRow): PartyView {
  const view = {
    id: row.id,
    name: row.name,
    isSystem: row.is_system,
    systemKey: row.system_key,
    position: row.position,
    updatedAt: row.updated_at,
  };

  const parsed = partyDefinitionSchema.safeParse(row.settings);

  if (
    !parsed.success ||
    parsed.data.version !== row.schema_version ||
    parsed.data.viewType !== "table" ||
    row.view_type !== "table" ||
    row.visibility !== "private"
  ) {
    return {
      ...view,
      definition: null,
      code: "view_unusable",
      error: "This view can't be used any more",
    };
  }

  return {
    ...view,
    definition: parsed.data,
    visibility: row.visibility,
    viewType: row.view_type,
  };
}

export async function listPartyViews(
  input: Scope & { profileId: string; canManageTenantDefaults: boolean },
): Promise<PartyViewsResponse> {
  const { tenantId, tableId, sessionClient, profileId } = input;

  const [result, preferences] = await Promise.all([
    sessionClient
      .from("crm_table_named_views")
      .select(
        "id,name,is_system,system_key,position,settings,schema_version,updated_at,visibility,view_type",
      )
      .eq("tenant_id", tenantId)
      .eq("table_id", tableId)
      .or(`is_system.eq.true,profile_id.eq.${z.guid().parse(profileId)}`)
      .order("is_system", { ascending: false })
      .order("position", { ascending: true, nullsFirst: false })
      .order("name")
      .order("id"),
    getCrmTablePreferences(input),
  ]);

  if (result.error) {
    throw new ApiHttpError(500, "Failed to load saved views.");
  }

  const views = result.data.map(readView);
  const choice = preferences.user?.settings?.activeViewId;
  const shared = preferences.tenantDefault?.settings?.activeViewId;

  const personal = views.find((view) => view.id === choice);

  const organization = views.find(
    (view) => view.isSystem && view.id === shared,
  );

  const selected =
    personal ?? organization ?? views.find((view) => view.isSystem);

  if (!selected) {
    throw new ApiHttpError(500, "Missing default list view.");
  }

  return {
    tableId,
    views,
    defaultViewId: selected.id,
    userDefaultViewId: personal?.id ?? null,
    tenantDefaultViewId: organization?.id ?? null,
    canManageTenantDefaults: input.canManageTenantDefaults,
  };
}

function checkWrite(error: { code: string; message: string } | null) {
  if (!error) {
    return;
  }

  if (error.code === "42501") {
    switch (error.message) {
      case "board_unavailable": {
        throw new ApiHttpError(
          403,
          "Board views aren't available.",
          undefined,
          error.message,
        );
      }

      case "system_view": {
        throw new ApiHttpError(
          403,
          "You can't change a built-in view.",
          undefined,
          error.message,
        );
      }

      default: {
        assertPreferenceWriteAllowed(error);
      }
    }
  }

  if (error.code === "PT409") {
    if (error.message === "view_limit") {
      throw new ApiHttpError(
        409,
        "You can save up to 100 views per list.",
        undefined,
        "view_limit",
      );
    }

    throw new ApiHttpError(
      409,
      "This view changed or was deleted. Reload your views.",
      undefined,
      "view_changed",
    );
  }

  if (error.code === "23505") {
    throw new ApiHttpError(
      409,
      "You already have a view with this name.",
      undefined,
      "view_name_taken",
    );
  }

  if (error.code === "22023") {
    throw new ApiHttpError(400, "Invalid view.", undefined, "invalid_view");
  }

  throw new ApiHttpError(500, "Failed to change saved views.");
}

function readSavedView(data: ViewRow | ViewRow[] | null): PartyView {
  const row = Array.isArray(data) ? data[0] : data;

  if (!row) {
    throw new ApiHttpError(500, "Failed to save the view.");
  }

  return readView(row);
}

type Create = z.infer<typeof partyViewCreateSchema>;

type Update = z.infer<typeof partyViewUpdateSchema> & { viewId: string };

export async function savePartyView(
  input: Omit<Scope, "tableId">,
  body: Create | Update,
): Promise<PartyView> {
  const { definition, position, visibility, viewType } = body;

  if (definition && !partyFilterFitsInUrl(definition.filters)) {
    throw new ApiHttpError(
      400,
      "This view has too many filter values to save. Remove some and try again.",
    );
  }

  const settings = toJson({
    definition,
    position,
    visibility,
    viewType: viewType === "board" ? viewType : undefined,
    expectedUpdatedAt:
      "expectedUpdatedAt" in body ? body.expectedUpdatedAt : undefined,
  });

  const args = {
    p_tenant_id: input.tenantId,
    p_table_id: body.tableId,
    p_name: body.name ?? null,
    p_is_default: body.isDefault ?? null,
    p_schema_version: 1,
    p_pinned_action_id: null,
    p_settings: settings,
  };

  const { data, error } =
    "viewId" in body
      ? await input.sessionClient.rpc(
          "update_crm_table_named_view",
          rpcArgs("update_crm_table_named_view", {
            ...args,
            p_view_id: z.guid().parse(body.viewId),
            p_name_is_set: body.name !== undefined,
            p_is_default_is_set: body.isDefault !== undefined,
            p_pinned_action_id_is_set: false,
            p_settings_is_set: true,
          }),
        )
      : await input.sessionClient.rpc(
          "create_crm_table_named_view",
          rpcArgs("create_crm_table_named_view", args),
        );

  checkWrite(error);

  return readSavedView(data);
}

export async function deletePartyView(
  input: Scope & { viewId: string; nextDefaultViewId: string | null },
) {
  const { data, error } = await input.sessionClient.rpc(
    "delete_crm_table_named_view",
    rpcArgs("delete_crm_table_named_view", {
      p_tenant_id: input.tenantId,
      p_table_id: input.tableId,
      p_view_id: z.guid().parse(input.viewId),
      p_next_default_view_id: input.nextDefaultViewId,
    }),
  );

  checkWrite(error);

  if (!z.object({ deleted: z.literal(true) }).safeParse(data).success) {
    throw new ApiHttpError(500, "Failed to delete the view.");
  }
}
