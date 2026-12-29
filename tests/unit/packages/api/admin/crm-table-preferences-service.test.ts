import { applyCrmViewSettingsPatch } from "@asym/database/types";
import { assert, describe, expect, it } from "vitest";

import {
  getCrmTablePreferences,
  saveCrmTenantTableDefault,
  saveCrmUserTablePreference,
} from "../../../../../packages/api/src/admin/crm/table-preferences/service";

import { z } from "zod";
import type { CrmViewSettingsLayer } from "@asym/database/types";
import { crmViewSettingsLayerSchema } from "../../../../../packages/api/src/admin/crm/table-preferences/settings-schema";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

interface PreferenceRow {
  pinned_action_id: string | null;
  schema_version: number;
  settings?: CrmViewSettingsLayer | null;
}

interface PreferenceTables {
  crm_table_user_preferences?: PreferenceRow | null;
  crm_table_tenant_defaults?: PreferenceRow | null;
}

interface StubState {
  dropActiveViewBeforeUserPreferenceRpc?: boolean;
  /** Who the session client is signed in as; the RPCs derive the actor from it (#2402). */
  session?: { profileId: string; isSuperAdmin?: boolean };
  namedViews?: {
    id: string;
    tenant_id: string;
    profile_id: string;
    table_id: string;
  }[];
  rowsByTable?: PreferenceTables;
}

const saveParams = z.strictObject({
  p_tenant_id: z.string(),
  p_table_id: z.string(),
  p_pinned_action_id: z.string().nullable(),
  p_pinned_action_id_is_set: z.boolean(),
  p_schema_version: z.number(),
  p_settings_patch: crmViewSettingsLayerSchema,
});

function delegatedManagerProfileIds(settings: unknown) {
  const parsed = z
    .object({ delegatedManagerProfileIds: z.array(z.unknown()) })
    .safeParse(settings);

  return parsed.success
    ? parsed.data.delegatedManagerProfileIds.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createSupabaseStub(state: StubState = {}) {
  const namedViews = [...(state.namedViews ?? [])];
  const rowsByTable = { ...state.rowsByTable };

  const rpcCalls: { name: string; params: object }[] = [];

  const auditEvents: {
    tenant_id: string;
    actor_profile_id: string;
    table_id: string;
    before_snapshot: {
      pinnedActionId: string | null;
      settings: CrmViewSettingsLayer | null;
    };
    after_snapshot: {
      pinnedActionId: string | null;
      settings: CrmViewSettingsLayer;
    };
  }[] = [];

  const session = {
    profileId: "profile-1",
    isSuperAdmin: false,
    isTenantAdministrator: false,
    ...state.session,
  };

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (init?.method === "GET") {
      const table = pathname.slice("/rest/v1/".length);

      if (
        table !== "crm_table_user_preferences" &&
        table !== "crm_table_tenant_defaults"
      ) {
        throw new Error(`Unexpected table: ${table}`);
      }

      const row = rowsByTable[table];

      return Response.json(row ? [row] : []);
    }

    if (!pathname.startsWith("/rest/v1/rpc/") || init?.method !== "POST") {
      throw new Error(`Unexpected preference request: ${pathname}`);
    }

    const name = pathname.slice("/rest/v1/rpc/".length);
    const body = await parsePostgrestJsonBody(init, z.looseObject({}));
    rpcCalls.push({ name, params: body });
    const params = saveParams.parse(body);
    const settingsPatch = params.p_settings_patch;

    if (name === "save_crm_user_table_preference") {
      const existing = rowsByTable.crm_table_user_preferences ?? null;

      const activeViewId = settingsPatch.activeViewId;

      if (activeViewId !== null && activeViewId !== undefined) {
        if (!uuidPattern.test(activeViewId)) {
          return Response.json(
            { code: "22023", message: "Active named view id must be a UUID." },
            { status: 400 },
          );
        }

        if (state.dropActiveViewBeforeUserPreferenceRpc) {
          namedViews.length = 0;
        }

        const activeViewExists = namedViews.some(
          (row) =>
            row.id === activeViewId &&
            row.tenant_id === params.p_tenant_id &&
            row.profile_id === session.profileId &&
            row.table_id === params.p_table_id,
        );

        if (!activeViewExists) {
          return Response.json(
            { code: "P0002", message: "Active named view not found." },
            { status: 404 },
          );
        }
      }

      const settings = applyCrmViewSettingsPatch(
        existing?.settings ?? null,
        settingsPatch,
      );

      const row = {
        pinned_action_id: params.p_pinned_action_id_is_set
          ? params.p_pinned_action_id
          : (existing?.pinned_action_id ?? null),
        schema_version: params.p_schema_version,
        settings,
      };

      rowsByTable.crm_table_user_preferences = row;

      return Response.json(row);
    }

    if (name === "save_crm_tenant_table_default") {
      const existing = rowsByTable.crm_table_tenant_defaults ?? null;

      const actorCanManageDefaults = session.isSuperAdmin;
      const actorProfileId = session.profileId;

      if (!actorCanManageDefaults) {
        if (Object.hasOwn(settingsPatch, "delegatedManagerProfileIds")) {
          return Response.json(
            {
              code: "42501",
              message:
                "Forbidden: only super admins can change delegated default managers.",
            },
            { status: 403 },
          );
        }

        const delegatedIds = delegatedManagerProfileIds(existing?.settings);

        if (!delegatedIds.includes(actorProfileId)) {
          return Response.json(
            {
              code: "42501",
              message:
                "Forbidden: requires crm.gift_history.manage_view_defaults",
            },
            { status: 403 },
          );
        }
      }

      const settings = applyCrmViewSettingsPatch(
        existing?.settings ?? null,
        settingsPatch,
      );

      const row = {
        pinned_action_id: params.p_pinned_action_id_is_set
          ? params.p_pinned_action_id
          : (existing?.pinned_action_id ?? null),
        schema_version: params.p_schema_version,
        settings,
      };

      rowsByTable.crm_table_tenant_defaults = row;
      auditEvents.push({
        tenant_id: params.p_tenant_id,
        actor_profile_id: actorProfileId,
        table_id: params.p_table_id,
        before_snapshot: {
          pinnedActionId: existing?.pinned_action_id ?? null,
          settings: existing?.settings ?? null,
        },
        after_snapshot: {
          pinnedActionId: row.pinned_action_id,
          settings,
        },
      });

      return Response.json(row);
    }

    throw new Error(`Unexpected RPC: ${name}`);
  });

  return { sessionClient, auditEvents, namedViews, rpcCalls, rowsByTable };
}

function savedSettings(
  rowsByTable: PreferenceTables,
  table: keyof PreferenceTables,
) {
  return rowsByTable[table]?.settings ?? null;
}

describe("admin/crm/table-preferences/service", () => {
  it("uses the system fallback when row security returns no visible preference layer", async () => {
    const { sessionClient } = createSupabaseStub({ rowsByTable: {} });

    const result = await getCrmTablePreferences({
      sessionClient,
      tenantId: "tenant-empty",
      profileId: "profile-empty",
      tableId: "crm.giftHistory",
    });

    expect(result).toMatchObject({ user: null, tenantDefault: null });
  });

  it("loads user and tenant preference records as the server source of truth", async () => {
    const { sessionClient } = createSupabaseStub({
      rowsByTable: {
        crm_table_user_preferences: {
          pinned_action_id: "amount_correction",
          schema_version: 1,
        },
        crm_table_tenant_defaults: {
          pinned_action_id: "resend_receipt",
          schema_version: 1,
        },
      },
    });

    const preferences = await getCrmTablePreferences({
      sessionClient,
      tenantId: "tenant-1",
      profileId: "profile-1",
      tableId: "crm.giftHistory",
    });

    expect(preferences).toEqual({
      tableId: "crm.giftHistory",
      schemaVersion: 1,
      user: { actionId: "amount_correction", schemaVersion: 1, settings: null },
      tenantDefault: {
        actionId: "resend_receipt",
        schemaVersion: 1,
        settings: null,
      },
    });
  });

  it("migrates renamed operation ids forward before persisting a pin", async () => {
    const { rpcCalls, sessionClient } = createSupabaseStub();

    const saved = await saveCrmUserTablePreference({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      pinnedActionId: "send_receipt",
    });

    expect(saved.actionId).toBe("resend_receipt");
    const rpcCall = rpcCalls[0];
    assert.isDefined(rpcCall);
    expect(Object.keys(rpcCall.params)).toEqual([
      "p_tenant_id",
      "p_table_id",
      "p_pinned_action_id",
      "p_pinned_action_id_is_set",
      "p_schema_version",
      "p_settings_patch",
    ]);
    expect(rpcCalls[0]).toMatchObject({
      name: "save_crm_user_table_preference",
      params: {
        p_tenant_id: "tenant-1",
        p_table_id: "crm.giftHistory",
        p_pinned_action_id: "resend_receipt",
        p_pinned_action_id_is_set: true,
        p_schema_version: 1,
      },
    });
  });

  it("rejects unknown operation ids instead of storing garbage", async () => {
    const { sessionClient } = createSupabaseStub();

    await expect(
      saveCrmUserTablePreference({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "made_up_operation",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("persists view-settings scopes and clears them on scoped reset", async () => {
    const { rowsByTable, rpcCalls, sessionClient } = createSupabaseStub({
      rowsByTable: {
        crm_table_user_preferences: {
          pinned_action_id: "amount_correction",
          schema_version: 1,
          settings: {
            columns: { designation: false },
            filtersSort: { sortDirection: "asc" },
          },
        },
      },
    });

    // Update one scope; the other scope and the pin stay untouched.
    await saveCrmUserTablePreference({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      settingsPatch: { columns: { designation: true, statusLine: false } },
    });
    expect(rpcCalls[0]).toMatchObject({
      name: "save_crm_user_table_preference",
      params: {
        p_pinned_action_id: null,
        p_pinned_action_id_is_set: false,
        p_settings_patch: {
          columns: { designation: true, statusLine: false },
        },
      },
    });
    expect(savedSettings(rowsByTable, "crm_table_user_preferences")).toEqual({
      columns: { designation: true, statusLine: false },
      filtersSort: { sortDirection: "asc" },
    });

    // Scoped reset (null) removes only the selected scope.
    await saveCrmUserTablePreference({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      settingsPatch: { filtersSort: null },
    });
    expect(savedSettings(rowsByTable, "crm_table_user_preferences")).toEqual({
      columns: { designation: true, statusLine: false },
    });
  });

  it("lets the save RPC validate active named views atomically", async () => {
    const activeViewId = "9f4d1a80-a772-4df3-b3d0-9f8a89301bb8";

    const { rowsByTable, rpcCalls, sessionClient } = createSupabaseStub({
      namedViews: [
        {
          id: activeViewId,
          tenant_id: "tenant-1",
          profile_id: "profile-1",
          table_id: "crm.giftHistory",
        },
      ],
    });

    await saveCrmUserTablePreference({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      settingsPatch: { activeViewId },
    });

    expect(rpcCalls[0]).toMatchObject({
      name: "save_crm_user_table_preference",
      params: {
        p_settings_patch: { activeViewId },
      },
    });
    expect(savedSettings(rowsByTable, "crm_table_user_preferences")).toEqual({
      activeViewId,
    });
  });

  it("rejects orphan active named views returned by the save RPC", async () => {
    const { rpcCalls, sessionClient } = createSupabaseStub();

    await expect(
      saveCrmUserTablePreference({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        settingsPatch: {
          activeViewId: "bcb23c24-76a1-49be-96fa-a75db164e3d5",
        },
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: "Active named view not found.",
    });
    expect(rpcCalls).toHaveLength(1);
  });

  it("rejects active named views deleted before the save RPC validates them", async () => {
    const activeViewId = "9f4d1a80-a772-4df3-b3d0-9f8a89301bb8";

    const { rpcCalls, sessionClient } = createSupabaseStub({
      dropActiveViewBeforeUserPreferenceRpc: true,
      namedViews: [
        {
          id: activeViewId,
          tenant_id: "tenant-1",
          profile_id: "profile-1",
          table_id: "crm.giftHistory",
        },
      ],
    });

    await expect(
      saveCrmUserTablePreference({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        settingsPatch: { activeViewId },
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: "Active named view not found.",
    });
    expect(rpcCalls).toHaveLength(1);
  });

  it("rejects malformed active named view ids returned by the save RPC", async () => {
    const { rpcCalls, sessionClient } = createSupabaseStub();

    await expect(
      saveCrmUserTablePreference({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        settingsPatch: { activeViewId: "not-a-uuid" },
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Active named view id must be a UUID.",
    });
    expect(rpcCalls).toHaveLength(1);
  });

  it("answers a refused preference save with 403 and no database text (#2421)", async () => {
    const sessionClient = createFakeSupabaseClient(async () =>
      Response.json(
        {
          code: "42501",
          message: "Forbidden: CRM table preferences require a profile.",
        },
        { status: 403 },
      ),
    );

    await expect(
      saveCrmUserTablePreference({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        settingsPatch: { columns: { designation: false } },
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: "You do not have permission to change CRM table preferences.",
    });
  });

  it("stores delegated default managers on the tenant default record", async () => {
    const { rowsByTable, rpcCalls, sessionClient } = createSupabaseStub({
      session: { profileId: "super-admin-1", isSuperAdmin: true },
    });

    await saveCrmTenantTableDefault({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      settingsPatch: { delegatedManagerProfileIds: ["lead-1", "lead-2"] },
    });

    // The actor and its authority come from the session, not arguments.
    const rpcCall1 = rpcCalls[0];
    assert.isDefined(rpcCall1);
    expect(Object.keys(rpcCall1.params)).toEqual([
      "p_tenant_id",
      "p_table_id",
      "p_pinned_action_id",
      "p_pinned_action_id_is_set",
      "p_schema_version",
      "p_settings_patch",
    ]);
    expect(rpcCalls[0]).toMatchObject({
      name: "save_crm_tenant_table_default",
      params: {
        p_settings_patch: {
          delegatedManagerProfileIds: ["lead-1", "lead-2"],
        },
      },
    });
    expect(savedSettings(rowsByTable, "crm_table_tenant_defaults")).toEqual({
      delegatedManagerProfileIds: ["lead-1", "lead-2"],
    });
  });

  it("delegates tenant default changes and audit to one atomic RPC", async () => {
    const { auditEvents, rpcCalls, sessionClient } = createSupabaseStub({
      session: { profileId: "admin-1" },
      rowsByTable: {
        crm_table_tenant_defaults: {
          pinned_action_id: "resend_receipt",
          schema_version: 1,
          settings: {
            delegatedManagerProfileIds: ["admin-1"],
          },
        },
      },
    });

    await saveCrmTenantTableDefault({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      pinnedActionId: "fund_correction",
    });

    expect(rpcCalls[0]).toMatchObject({
      name: "save_crm_tenant_table_default",
      params: {
        p_pinned_action_id: "fund_correction",
        p_pinned_action_id_is_set: true,
      },
    });
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      tenant_id: "tenant-1",
      actor_profile_id: "admin-1",
      table_id: "crm.giftHistory",
      before_snapshot: { pinnedActionId: "resend_receipt" },
      after_snapshot: { pinnedActionId: "fund_correction" },
    });
  });

  it("rejects stale delegated tenant default writes inside the RPC", async () => {
    const { auditEvents, sessionClient } = createSupabaseStub({
      session: { profileId: "admin-1" },
      rowsByTable: {
        crm_table_tenant_defaults: {
          pinned_action_id: "resend_receipt",
          schema_version: 1,
          settings: {
            delegatedManagerProfileIds: ["other-manager"],
          },
        },
      },
    });

    await expect(
      saveCrmTenantTableDefault({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "fund_correction",
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: "Forbidden: requires crm.gift_history.manage_view_defaults",
    });
    expect(auditEvents).toHaveLength(0);
  });

  it("keeps delegate-list edits restricted to global tenant-default managers", async () => {
    const { auditEvents, sessionClient } = createSupabaseStub({
      session: { profileId: "admin-1" },
      rowsByTable: {
        crm_table_tenant_defaults: {
          pinned_action_id: "resend_receipt",
          schema_version: 1,
          settings: {
            delegatedManagerProfileIds: ["admin-1"],
          },
        },
      },
    });

    await expect(
      saveCrmTenantTableDefault({
        sessionClient,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        settingsPatch: { delegatedManagerProfileIds: ["admin-2"] },
      }),
    ).rejects.toMatchObject({
      status: 403,
      message:
        "Forbidden: only super admins can change delegated default managers.",
    });
    expect(auditEvents).toHaveLength(0);
  });

  it("throws 500 when preference reads or writes receive a malformed row (#2763)", async () => {
    await expect(
      getCrmTablePreferences({
        sessionClient: createFakeSupabaseClient(async (input) =>
          Response.json(
            postgrestRequestUrl(input).pathname ===
              "/rest/v1/crm_table_user_preferences"
              ? [
                  {
                    pinned_action_id: 123,
                    schema_version: "bad",
                    settings: "x",
                  },
                ]
              : [],
          ),
        ),
        tenantId: "tenant-1",
        profileId: "profile-1",
        tableId: "crm.giftHistory",
      }),
    ).rejects.toMatchObject({
      status: 500,
      message: "Invalid CRM table preference row.",
    });

    await expect(
      saveCrmUserTablePreference({
        sessionClient: createFakeSupabaseClient(async () =>
          Response.json([
            { pinned_action_id: 123, schema_version: 1, settings: null },
          ]),
        ),
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "resend_receipt",
      }),
    ).rejects.toMatchObject({
      status: 500,
      message: "Failed to save table preferences.",
    });

    await expect(
      saveCrmTenantTableDefault({
        sessionClient: createFakeSupabaseClient(async () =>
          Response.json([
            { pinned_action_id: null, schema_version: "bad", settings: null },
          ]),
        ),
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "resend_receipt",
      }),
    ).rejects.toMatchObject({
      status: 500,
      message: "Failed to save the organization default.",
    });
  });
});
