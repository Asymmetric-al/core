import { applyCrmViewSettingsPatch } from "@asym/database/types";
import { describe, expect, it } from "vitest";

import {
  getCrmTablePreferences,
  saveCrmTenantRowActionDefault,
  saveCrmTenantTableDefault,
  saveCrmUserRowActionPin,
  saveCrmUserTablePreference,
} from "../../../../../packages/api/src/admin/crm/table-preferences/service";

import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";

interface StubState {
  dropActiveViewBeforeUserPreferenceRpc?: boolean;
  /** Who the session client is signed in as; the RPCs derive the actor from it (#2402). */
  session?: { profileId: string; isSuperAdmin?: boolean };
  namedViews?: Array<Record<string, unknown>>;
  rowsByTable?: Record<string, Record<string, unknown> | null>;
}

function delegatedManagerProfileIds(
  row: Record<string, unknown> | null,
): string[] {
  const settings = row?.settings;

  if (typeof settings !== "object" || settings === null) {
    return [];
  }

  const value = (settings as Record<string, unknown>)
    .delegatedManagerProfileIds;

  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createSupabaseStub(state: StubState = {}) {
  const namedViews = [...(state.namedViews ?? [])];
  const rowsByTable = { ...(state.rowsByTable ?? {}) };

  const upserts: Array<{ table: string; payload: Record<string, unknown> }> =
    [];

  const inserts: Array<{ table: string; payload: Record<string, unknown> }> =
    [];

  const rpcCalls: Array<{
    name: string;
    params: Record<string, unknown>;
  }> = [];

  const auditEvents: Array<Record<string, unknown>> = [];

  const session = {
    profileId: "profile-1",
    isSuperAdmin: false,
    isTenantAdministrator: false,
    ...state.session,
  };

  const stub = {
    async rpc(name: string, params: Record<string, unknown>) {
      rpcCalls.push({ name, params });

      if (name === "save_crm_user_table_preference") {
        const existing = rowsByTable.crm_table_user_preferences ?? null;

        const settingsPatch =
          (params.p_settings_patch as Record<string, unknown>) ?? {};

        const activeViewId = settingsPatch.activeViewId;

        if (typeof activeViewId === "string") {
          if (!uuidPattern.test(activeViewId)) {
            return {
              data: null,
              error: {
                code: "22023",
                message: "Active named view id must be a UUID.",
              },
            };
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
            return {
              data: null,
              error: {
                code: "P0002",
                message: "Active named view not found.",
              },
            };
          }
        }

        const settings = applyCrmViewSettingsPatch(
          (existing?.settings as Record<string, unknown> | null) ?? null,
          settingsPatch,
        );

        const row = {
          pinned_action_id:
            params.p_pinned_action_id_is_set === true
              ? params.p_pinned_action_id
              : (existing?.pinned_action_id ?? null),
          schema_version: params.p_schema_version,
          settings,
        };

        rowsByTable.crm_table_user_preferences = row;

        return { data: row, error: null };
      }

      if (name === "save_crm_tenant_table_default") {
        const existing = rowsByTable.crm_table_tenant_defaults ?? null;

        const settingsPatch =
          (params.p_settings_patch as Record<string, unknown>) ?? {};

        const actorCanManageDefaults = session.isSuperAdmin;
        const actorProfileId = session.profileId;

        if (!actorCanManageDefaults) {
          if (
            Object.prototype.hasOwnProperty.call(
              settingsPatch,
              "delegatedManagerProfileIds",
            )
          ) {
            return {
              data: null,
              error: {
                code: "42501",
                message:
                  "Forbidden: only super admins can change delegated default managers.",
              },
            };
          }

          const delegatedIds = delegatedManagerProfileIds(existing);

          if (!delegatedIds.includes(actorProfileId)) {
            return {
              data: null,
              error: {
                code: "42501",
                message:
                  "Forbidden: requires crm.gift_history.manage_view_defaults",
              },
            };
          }
        }

        const settings = applyCrmViewSettingsPatch(
          (existing?.settings as Record<string, unknown> | null) ?? null,
          settingsPatch,
        );

        const row = {
          pinned_action_id:
            params.p_pinned_action_id_is_set === true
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

        return { data: row, error: null };
      }

      throw new Error(`Unexpected RPC: ${name}`);
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};

      const builder = {
        select() {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters[column] = value;

          return builder;
        },
        async maybeSingle() {
          if (table === "crm_table_named_views") {
            const match =
              namedViews.find((row) =>
                Object.entries(filters).every(
                  ([column, value]) => row[column] === value,
                ),
              ) ?? null;

            return { data: match, error: null };
          }

          return { data: rowsByTable[table] ?? null, error: null };
        },
        upsert(payload: Record<string, unknown>) {
          upserts.push({ table, payload });

          return {
            select() {
              return {
                async single() {
                  return {
                    data: {
                      pinned_action_id: payload.pinned_action_id,
                      schema_version: payload.schema_version,
                    },
                    error: null,
                  };
                },
              };
            },
          };
        },
        insert(payload: Record<string, unknown>) {
          inserts.push({ table, payload });

          return Promise.resolve({ error: null });
        },
      };

      return builder;
    },
  };

  return {
    sessionClient: stub as unknown as RequestSessionClient,
    auditEvents,
    namedViews,
    upserts,
    inserts,
    rpcCalls,
    rowsByTable,
  };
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

    const saved = await saveCrmUserRowActionPin({
      sessionClient,
      tenantId: "tenant-1",
      tableId: "crm.giftHistory",
      pinnedActionId: "send_receipt",
    });

    expect(saved.actionId).toBe("resend_receipt");
    expect(Object.keys(rpcCalls[0]!.params)).toEqual([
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
      saveCrmUserRowActionPin({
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
    expect(Object.keys(rpcCalls[0]!.params)).toEqual([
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

    await saveCrmTenantRowActionDefault({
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
      saveCrmTenantRowActionDefault({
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
    const makeTableBuilder = (data: unknown) => {
      const builder: Record<string, unknown> = {};

      for (const m of ["select", "eq"]) {
        builder[m] = () => builder;
      }

      builder.maybeSingle = async () => ({ data, error: null });

      return builder;
    };

    await expect(
      getCrmTablePreferences({
        sessionClient: {
          from: (table: string) =>
            makeTableBuilder(
              table === "crm_table_user_preferences"
                ? {
                    pinned_action_id: 123,
                    schema_version: "bad",
                    settings: "x",
                  }
                : null,
            ),
        } as never,
        tenantId: "tenant-1",
        profileId: "profile-1",
        tableId: "crm.giftHistory",
      }),
    ).rejects.toMatchObject({ status: 500 });

    await expect(
      saveCrmUserTablePreference({
        sessionClient: {
          rpc: async () => ({
            data: [
              { pinned_action_id: 123, schema_version: 1, settings: null },
            ],
            error: null,
          }),
        } as never,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "resend_receipt",
      }),
    ).rejects.toMatchObject({ status: 500 });

    await expect(
      saveCrmTenantTableDefault({
        sessionClient: {
          rpc: async () => ({
            data: [
              { pinned_action_id: null, schema_version: "bad", settings: null },
            ],
            error: null,
          }),
        } as never,
        tenantId: "tenant-1",
        tableId: "crm.giftHistory",
        pinnedActionId: "resend_receipt",
      }),
    ).rejects.toMatchObject({ status: 500 });
  });
});

function savedSettings(
  rowsByTable: Record<string, Record<string, unknown> | null>,
  table: string,
): Record<string, unknown> | null {
  const row = rowsByTable[table];

  return (row?.settings as Record<string, unknown> | null | undefined) ?? null;
}
