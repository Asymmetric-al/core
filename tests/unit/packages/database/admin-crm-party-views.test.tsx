// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  PARTY_FILTER_URL_LIMIT,
  partyFilterFitsInUrl,
  partyViewSchema,
  partyViewsResponseSchema,
} from "../../../../packages/database/types/crm-parties";
import type { PartyView, PartyViewsResponse } from "@asym/database/types";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  PartyViewError,
  applyPartyViewWrite,
  partyViewErrorMessage,
  useCrmPartyViews,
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

function wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("party view schemas and URL filter budget", () => {
  it("accepts valid table and unusable views and rejects board views", () => {
    expect(partyViewSchema.safeParse(activeView).success).toBe(true);
    expect(
      partyViewSchema.safeParse({
        id: ownView.id,
        name: "Broken",
        updatedAt: ownView.updatedAt,
        isSystem: false,
        systemKey: null,
        position: null,
        definition: null,
        code: "view_unusable",
        error: "This view can't be used any more",
      }).success,
    ).toBe(true);
    expect(
      partyViewSchema.safeParse({
        ...ownView,
        viewType: "board",
        definition: { ...ownView.definition, viewType: "board" },
      }).success,
    ).toBe(false);
    expect(partyViewsResponseSchema.safeParse(baseResponse).success).toBe(true);
  });

  it("enforces the 8,000-character URL-encoded filter limit", () => {
    expect(PARTY_FILTER_URL_LIMIT).toBe(8000);
    expect(
      partyFilterFitsInUrl({
        and: [{ field: "tags", op: "any", value: ["short"] }],
      }),
    ).toBe(true);
    expect(
      partyFilterFitsInUrl({
        and: [{ field: "tags", op: "any", value: ["a".repeat(8001)] }],
      }),
    ).toBe(false);
  });
});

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
    for (const [status, details] of [
      [409, { code: "view_changed", error: "old" }],
      [404, { error: "Not found" }],
    ] as const) {
      expect(
        partyViewErrorMessage(
          {
            action: "update",
            id: ownView.id,
            expectedUpdatedAt: ownView.updatedAt,
            name: "New",
          },
          status,
          details,
        ),
      ).toEqual({
        message:
          "This view was changed in another tab. Try again to replace it, or save yours as a new view.",
        conflict: true,
      });
    }
  });

  it("passes through 400 validation messages and hides raw 500 messages", () => {
    expect(
      partyViewErrorMessage(
        { action: "create", name: "Big", definition: ownView.definition },
        400,
        {
          error:
            "This view has too many filter values to save. Remove some and try again.",
        },
      ),
    ).toEqual({
      message:
        "This view has too many filter values to save. Remove some and try again.",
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

describe("useCrmPartyViews hook", () => {
  it("refreshes the list after a successful view write without waiting for the response", async () => {
    const pending = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        return Response.json({ ok: true });
      }

      reads += 1;

      return reads === 1 ? Response.json(baseResponse) : await pending.promise;
    });

    const { result } = renderHook(() => useCrmPartyViews("crm.churches"), {
      wrapper,
    });

    await waitFor(() => expect(result.current.query.isSuccess).toBe(true));
    act(() =>
      result.current.mutation.mutate({
        action: "personal",
        activeViewId: null,
      }),
    );
    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
    expect(reads).toBe(2);
    expect(result.current.query.isFetching).toBe(true);
    pending.resolve(
      Response.json({
        ...baseResponse,
        userDefaultViewId: null,
        defaultViewId: recentView.id,
      }),
    );
    await waitFor(() => expect(result.current.query.isFetching).toBe(false));
  });

  it("rejects a response belonging to another list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ...baseResponse, tableId: "crm.people" }),
      ),
    );

    const { result } = renderHook(() => useCrmPartyViews("crm.churches"), {
      wrapper,
    });

    await waitFor(() => expect(result.current.query.isError).toBe(true));
    expect(result.current.query.data).toBeUndefined();
  });

  it("sends tableId on delete, sends null when clearing a default and marks 404 as conflict with a refetch", async () => {
    let reads = 0;

    const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return Response.json({ ok: true });
      }

      if (init?.method === "PUT" && path.includes("/views/")) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }

      if (init?.method === "PUT") {
        return Response.json({ ok: true });
      }

      reads += 1;

      return Response.json(baseResponse);
    });

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useCrmPartyViews("crm.churches"), {
      wrapper,
    });

    await waitFor(() =>
      expect(result.current.query.data?.tableId).toBe("crm.churches"),
    );

    await act(async () => {
      await result.current.mutation.mutateAsync({
        action: "personal",
        activeViewId: null,
      });
    });

    const clearCall = fetchMock.mock.calls.find(
      ([path, init]) =>
        path === "/api/admin/crm/table-preferences" && init?.method === "PUT",
    );

    expect(JSON.parse(z.string().parse(clearCall?.[1]?.body))).toEqual({
      tableId: "crm.churches",
      activeViewId: null,
    });

    const readsBeforeConflict = reads;
    let caught: unknown;

    await act(async () => {
      try {
        await result.current.mutation.mutateAsync({
          action: "update",
          id: ownView.id,
          expectedUpdatedAt: ownView.updatedAt,
          name: "Missing",
        });
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(PartyViewError);

    if (!(caught instanceof PartyViewError)) {
      throw new TypeError("Expected PartyViewError");
    }

    expect(caught.conflict).toBe(true);
    expect(reads).toBeGreaterThan(readsBeforeConflict);

    await act(async () => {
      await result.current.mutation.mutateAsync({
        action: "delete",
        id: ownView.id,
      });
    });

    const deleteCall = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "DELETE",
    );

    expect(deleteCall?.[0]).toBe(
      `/api/admin/crm/table-preferences/views/${ownView.id}?tableId=crm.churches`,
    );
  });
});
