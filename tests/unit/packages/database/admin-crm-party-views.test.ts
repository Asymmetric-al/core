import { describe, expect, it } from "vitest";
import type { PartyView, PartyViewsResponse } from "@asym/database/types";
import {
  applyPartyViewWrite,
  partyViewErrorMessage,
} from "../../../../packages/database/hooks/admin-crm-party-views";

const activeView: PartyView = {
  id: "90d39da8-cd85-43cd-97af-751f84d77ab5",
  name: "Active churches",
  isSystem: true,
  position: 1,
  systemKey: "active",
  updatedAt: "2026-01-05T10:00:00.000123Z",
  visibility: "private",
  viewType: "table",
  definition: {
    version: 1,
    viewType: "table",
    filters: {
      and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
    },
    sort: [{ field: "name", dir: "asc" }],
    columns: ["name", "lifecycleStatus"],
  },
};

const recentView: PartyView = {
  ...activeView,
  id: "4d7fd1e9-e731-42fa-b85f-41bf3ef5db20",
  name: "Recently changed",
  position: 2,
  systemKey: "recent",
  definition: {
    ...activeView.definition,
    filters: { and: [] },
    sort: [{ field: "lastTouchAt", dir: "desc" }],
  },
};

const ownView: PartyView = {
  ...activeView,
  id: "2132683b-713b-4453-bd0c-c38258f6085d",
  name: "My district",
  isSystem: false,
  position: null,
  systemKey: null,
  definition: {
    ...activeView.definition,
    filters: { and: [] },
    sort: [{ field: "lastTouchAt", dir: "desc" }],
    columns: ["name", "phone", "lastTouchAt"],
  },
};

const baseResponse: PartyViewsResponse = {
  tableId: "crm.churches",
  views: [activeView, recentView, ownView],
  defaultViewId: ownView.id,
  userDefaultViewId: ownView.id,
  tenantDefaultViewId: recentView.id,
  canManageTenantDefaults: true,
};

describe("applyPartyViewWrite", () => {
  it("adds a created view and keeps built-ins before sorted personal views", () => {
    const created: PartyView = {
      ...ownView,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "Alpha district",
    };

    const next = applyPartyViewWrite(
      baseResponse,
      { action: "create", name: created.name, definition: created.definition },
      created,
    );

    expect(next.views.map((view) => view.name)).toEqual([
      "Active churches",
      "Recently changed",
      "Alpha district",
      "My district",
    ]);
    expect(next.defaultViewId).toBe(ownView.id);
  });

  it("replaces an updated view with its new revision and re-sorts on rename", () => {
    const renamed: PartyView = {
      ...ownView,
      name: "Renamed district",
      updatedAt: "2026-01-06T12:00:00.000456Z",
    };

    const next = applyPartyViewWrite(
      baseResponse,
      {
        action: "update",
        id: ownView.id,
        expectedUpdatedAt: ownView.updatedAt,
        name: renamed.name,
      },
      renamed,
    );

    expect(next.views.find((view) => view.id === ownView.id)).toEqual(renamed);
  });

  it("removes a deleted personal default and falls back to the organization default", () => {
    const next = applyPartyViewWrite(
      baseResponse,
      { action: "delete", id: ownView.id.toUpperCase() },
      null,
    );

    expect(next.views.map((view) => view.id)).toEqual([
      activeView.id,
      recentView.id,
    ]);
    expect(next.userDefaultViewId).toBeNull();
    expect(next.tenantDefaultViewId).toBe(recentView.id);
    expect(next.defaultViewId).toBe(recentView.id);
  });

  it("falls back to the first built-in view when deleting the personal default with no org default", () => {
    const next = applyPartyViewWrite(
      { ...baseResponse, tenantDefaultViewId: null },
      { action: "delete", id: ownView.id },
      null,
    );

    expect(next.userDefaultViewId).toBeNull();
    expect(next.defaultViewId).toBe(activeView.id);
  });

  it("resolves personal and organization defaults in server priority order", () => {
    const clearedPersonal = applyPartyViewWrite(
      baseResponse,
      { action: "personal", activeViewId: null },
      null,
    );

    expect(clearedPersonal.userDefaultViewId).toBeNull();
    expect(clearedPersonal.defaultViewId).toBe(recentView.id);

    const clearedOrg = applyPartyViewWrite(
      clearedPersonal,
      { action: "organization", activeViewId: null },
      null,
    );

    expect(clearedOrg.tenantDefaultViewId).toBeNull();
    expect(clearedOrg.defaultViewId).toBe(activeView.id);

    const setOrg = applyPartyViewWrite(
      clearedOrg,
      { action: "organization", activeViewId: recentView.id },
      null,
    );

    expect(setOrg.tenantDefaultViewId).toBe(recentView.id);
    expect(setOrg.defaultViewId).toBe(recentView.id);

    const setPersonal = applyPartyViewWrite(
      setOrg,
      { action: "personal", activeViewId: ownView.id },
      null,
    );

    expect(setPersonal.userDefaultViewId).toBe(ownView.id);
    expect(setPersonal.defaultViewId).toBe(ownView.id);
  });
});

describe("partyViewErrorMessage", () => {
  it("never exposes capability names on 403 and distinguishes organization defaults", () => {
    expect(
      partyViewErrorMessage(
        { action: "organization", activeViewId: activeView.id },
        403,
        { error: "Forbidden: requires crm.gift_history.manage_view_defaults" },
      ),
    ).toEqual({
      message: "You can't choose the view for everyone.",
      conflict: false,
    });

    expect(
      partyViewErrorMessage(
        { action: "create", name: "Mine", definition: ownView.definition },
        403,
        { error: "Forbidden: requires admin.crm.manage" },
      ),
    ).toEqual({
      message: "You can't change views here any more.",
      conflict: false,
    });
  });

  it("returns actionable conflict copy for view_changed and 404", () => {
    expect(
      partyViewErrorMessage(
        {
          action: "update",
          id: ownView.id,
          expectedUpdatedAt: ownView.updatedAt,
          name: "New",
        },
        409,
        { code: "view_changed", error: "old" },
      ),
    ).toEqual({
      message:
        "This view was changed in another tab. Try again to replace it, or save yours as a new view.",
      conflict: true,
    });
  });

  it("passes through 400 validation messages and hides raw 500 messages", () => {
    expect(
      partyViewErrorMessage(
        { action: "create", name: "Big", definition: ownView.definition },
        400,
        {
          code: "filter_too_long",
          error: "This filter is too long to fit in a link.",
        },
      ),
    ).toEqual({
      message: "This filter is too long to fit in a link.",
      conflict: false,
    });

    expect(
      partyViewErrorMessage(
        { action: "create", name: "Big", definition: ownView.definition },
        500,
        { error: "relation x does not exist" },
      ),
    ).toEqual({
      message: "Couldn't save your changes. Try again.",
      conflict: false,
    });
  });
});
