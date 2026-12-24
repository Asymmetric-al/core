import { describe, expect, it } from "vitest";

import {
  crmNamedViewsResponseSchema,
  crmTablePreferencesResponseSchema,
} from "../../../../../packages/database/hooks/crm-table-preference-schemas";
import { crmViewSettingsLayerSchema } from "../../../../../packages/api/src/admin/crm/table-preferences/settings-schema";
import {
  canManageCrmTenantDefaults,
  CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS,
  previewCrmViewSettingsReset,
  resolveCanManageCrmTenantDefaults,
  resolveCrmGiftHistoryViewSettings,
} from "../../../../../packages/api/src/admin/crm/table-preferences/view-settings";

describe("admin/crm/table-preferences/view-settings", () => {
  it("resolves system defaults when no preference layers exist", () => {
    const resolved = resolveCrmGiftHistoryViewSettings({
      user: null,
      tenantDefault: null,
    });

    expect(resolved.settings).toEqual(CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS);
    expect(resolved.sources).toEqual({
      columns: "system",
      filtersSort: "system",
    });
  });

  it("prefers user scopes, then tenant default scopes, then system", () => {
    const resolved = resolveCrmGiftHistoryViewSettings({
      user: { columns: { designation: false } },
      tenantDefault: {
        columns: { designation: true, statusLine: false },
        filtersSort: { sortDirection: "asc" },
      },
    });

    // User columns win and merge over system defaults for missing keys.
    expect(resolved.settings.columns).toEqual({
      designation: false,
      statusLine: true,
    });
    expect(resolved.sources.columns).toBe("user");

    // Filters/sort fall through to the tenant default scope.
    expect(resolved.settings.filtersSort.sortDirection).toBe("asc");
    expect(resolved.settings.filtersSort.sortField).toBe("giftDate");
    expect(resolved.sources.filtersSort).toBe("tenant_default");
  });

  it.each(["all", "completed", "pending", "failed", "refunded", "reversed"])(
    "a saved payment filter of %s is read back and applied",
    (paymentStatus) => {
      const settings = { filtersSort: { paymentStatus } };
      const user = { actionId: null, schemaVersion: 1, settings };

      expect(
        crmTablePreferencesResponseSchema.parse({
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user,
          tenantDefault: null,
        }).user,
      ).toEqual(user);
      expect(
        resolveCrmGiftHistoryViewSettings({
          user: crmViewSettingsLayerSchema.parse(settings),
          tenantDefault: null,
        }).settings.filtersSort.paymentStatus,
      ).toBe(paymentStatus);
    },
  );

  describe("a choice that only a later release knows", () => {
    const known = {
      sortField: "amountCents",
      sortDirection: "asc",
      paymentStatus: "refunded",
      issue: "needs_attention",
    } as const;

    const laterRow = (field: string) => ({
      actionId: "amount_correction",
      schemaVersion: 1,
      settings: {
        columns: { designation: false },
        filtersSort: { ...known, [field]: "from-a-later-release" },
      },
    });

    it.each(["sortField", "sortDirection", "paymentStatus", "issue"] as const)(
      "an unknown %s falls back alone, for the person, the organization default and the server's own read",
      (field) => {
        const row = laterRow(field);

        const answer = crmTablePreferencesResponseSchema.parse({
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: row,
          tenantDefault: row,
        });

        const layers = [
          answer.user?.settings,
          answer.tenantDefault?.settings,
          crmViewSettingsLayerSchema.parse(row.settings),
        ];

        expect(answer.user?.actionId).toBe("amount_correction");
        expect(
          layers.map(
            (layer) =>
              resolveCrmGiftHistoryViewSettings({
                user: layer ?? null,
                tenantDefault: null,
              }).settings,
          ),
        ).toEqual(
          layers.map(() => ({
            columns: { designation: false, statusLine: true },
            filtersSort: {
              ...known,
              [field]: CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS.filtersSort[field],
            },
          })),
        );
      },
    );

    it("a saved view that holds one stays in the list with the others", () => {
      const view = (id: string, settings: unknown) => ({
        id,
        name: id,
        isDefault: false,
        schemaVersion: 1,
        pinnedActionId: null,
        settings,
      });

      expect(
        crmNamedViewsResponseSchema
          .parse({
            tableId: "crm.giftHistory",
            views: [
              view("later", laterRow("paymentStatus").settings),
              view("plain", { filtersSort: known }),
            ],
          })
          .views.map(({ id }) => id),
      ).toEqual(["later", "plain"]);
    });
  });

  it("ignores unknown keys from older/newer schema versions", () => {
    const storedColumns = {
      designation: false,
      legacyColumn: true,
    };

    const resolved = resolveCrmGiftHistoryViewSettings({
      user: {
        columns: storedColumns,
      },
      tenantDefault: null,
    });

    expect(resolved.settings.columns).toEqual({
      designation: false,
      statusLine: true,
    });
  });

  it("previews a scoped columns reset falling back to the organization default", () => {
    const preview = previewCrmViewSettingsReset({
      scope: "columns",
      user: {
        settings: { columns: { designation: false, statusLine: false } },
        pinnedActionId: "amount_correction",
      },
      tenantDefault: {
        settings: { columns: { designation: true, statusLine: false } },
        pinnedActionId: null,
      },
    });

    expect(preview.after.settings.columns).toEqual({
      designation: true,
      statusLine: false,
    });
    // Only the selected scope resets; the pin stays.
    expect(preview.after.pinnedActionId).toBe("amount_correction");
    expect(preview.sources.columns).toBe("tenant_default");
    expect(preview.description).toMatch(/columns/i);
    expect(preview.description).toMatch(/organization default/i);
    expect(preview.description).not.toMatch(/tenant/i);
  });

  it("previews a pinned action reset falling back to system next-best", () => {
    const preview = previewCrmViewSettingsReset({
      scope: "pinnedAction",
      user: {
        settings: null,
        pinnedActionId: "amount_correction",
      },
      tenantDefault: null,
    });

    expect(preview.after.pinnedActionId).toBeNull();
    expect(preview.sources.pinnedAction).toBe("system");
    expect(preview.description).toMatch(/pinned row action/i);
    expect(preview.description).toMatch(/system/i);
  });

  it("previews reset-all across every scope", () => {
    const preview = previewCrmViewSettingsReset({
      scope: "all",
      user: {
        settings: {
          columns: { designation: false },
          filtersSort: { sortDirection: "asc" },
        },
        pinnedActionId: "refund",
      },
      tenantDefault: {
        settings: { filtersSort: { sortDirection: "desc" } },
        pinnedActionId: "resend_receipt",
      },
    });

    expect(preview.after.settings.columns).toEqual(
      CRM_GIFT_HISTORY_SYSTEM_VIEW_SETTINGS.columns,
    );
    expect(preview.after.settings.filtersSort.sortDirection).toBe("desc");
    expect(preview.after.pinnedActionId).toBe("resend_receipt");
    expect(preview.sources).toEqual({
      columns: "system",
      filtersSort: "tenant_default",
      pinnedAction: "tenant_default",
    });
  });

  it("gates tenant default management to capability holders or delegates", () => {
    expect(
      canManageCrmTenantDefaults({
        capabilities: ["crm.gift_history.manage_view_defaults"],
        profileId: "profile-1",
        delegatedManagerProfileIds: [],
      }),
    ).toBe(true);

    expect(
      canManageCrmTenantDefaults({
        capabilities: [],
        profileId: "profile-2",
        delegatedManagerProfileIds: ["profile-2"],
      }),
    ).toBe(true);

    expect(
      canManageCrmTenantDefaults({
        capabilities: ["contributions.run_refunds"],
        profileId: "profile-3",
        delegatedManagerProfileIds: ["profile-2"],
      }),
    ).toBe(false);
  });

  it("computes the GET manageability flag from the loaded tenant default record", () => {
    // No capability, no delegation: the UI never shows the management surface.
    expect(
      resolveCanManageCrmTenantDefaults({
        capabilities: ["contributions.manage_table_preferences"],
        profileId: "profile-1",
        tenantDefault: null,
      }),
    ).toBe(false);

    // Capability holders manage defaults even before any tenant default exists.
    expect(
      resolveCanManageCrmTenantDefaults({
        capabilities: ["crm.gift_history.manage_view_defaults"],
        profileId: "profile-1",
        tenantDefault: null,
      }),
    ).toBe(true);

    // Delegates listed on the tenant default record manage it too.
    expect(
      resolveCanManageCrmTenantDefaults({
        capabilities: [],
        profileId: "profile-2",
        tenantDefault: {
          settings: { delegatedManagerProfileIds: ["profile-2"] },
        },
      }),
    ).toBe(true);

    // A tenant default with other delegates grants nothing to this profile.
    expect(
      resolveCanManageCrmTenantDefaults({
        capabilities: [],
        profileId: "profile-3",
        tenantDefault: {
          settings: { delegatedManagerProfileIds: ["profile-2"] },
        },
      }),
    ).toBe(false);
  });
});
