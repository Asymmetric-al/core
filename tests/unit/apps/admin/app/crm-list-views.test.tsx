// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { MCProvider } from "@asym/lib/mission-control/context";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { partyDefinitionSchema } from "@asym/database/types";
import type {
  PartyDefinition,
  PartyScope,
  PartyView,
  PartyViewsResponse,
} from "@asym/database/types";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { OnUrlUpdateFunction } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import {
  PartyGrid,
  usePartyList,
} from "../../../../../apps/admin/app/(app)/crm/party-grid";
import { partyRow } from "../../../packages/database/party-list-fixtures";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "crm",
};

const activeChurches: PartyView = {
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

const wideChurches: PartyDefinition = {
  ...activeChurches.definition,
  columns: [
    "name",
    "contactCount",
    "location",
    "lifecycleStatus",
    "lastTouchAt",
    "email",
    "tags",
  ],
};

const recentChurches: PartyView = {
  ...activeChurches,
  id: "4d7fd1e9-e731-42fa-b85f-41bf3ef5db20",
  name: "Recently changed",
  position: 2,
  systemKey: "recent",
  definition: {
    ...activeChurches.definition,
    filters: { and: [] },
    sort: [{ field: "lastTouchAt", dir: "desc" }],
    columns: ["name", "lastTouchAt"],
  },
};

const ownChurches: PartyView = {
  ...activeChurches,
  id: "2132683b-713b-4453-bd0c-c38258f6085d",
  name: "My district",
  isSystem: false,
  position: null,
  systemKey: null,
  definition: {
    ...activeChurches.definition,
    filters: {
      and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
    },
    sort: [{ field: "lastTouchAt", dir: "desc" }],
    columns: ["name", "phone", "lastTouchAt"],
  },
};

const brokenChurches: PartyView = {
  id: "bbe194f6-aa0c-4719-96bf-bd7fb97698f5",
  name: "Retired filter view",
  isSystem: false,
  position: null,
  systemKey: null,
  updatedAt: "2026-01-05T10:00:00.000123Z",
  definition: null,
  code: "view_unusable",
  error: "This view can't be used any more",
};

const baseChoices: PartyViewsResponse = {
  tableId: "crm.churches",
  views: [activeChurches, recentChurches, ownChurches],
  defaultViewId: ownChurches.id,
  userDefaultViewId: ownChurches.id,
  tenantDefaultViewId: recentChurches.id,
  canManageTenantDefaults: true,
};

const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();

function List({ scope }: { scope: PartyScope }) {
  const list = usePartyList(scope);

  return <PartyGrid list={list} onOpen={vi.fn<(donorId: string) => void>()} />;
}

let resizeListeners: ((entries: ResizeObserverEntry[]) => void)[] = [];
let panelWidth = 1440;

function mountList({
  scope = "churches",
  searchParams = "",
  preferences,
}: {
  scope?: PartyScope;
  searchParams?: string;
  preferences: (path: string, init?: RequestInit) => Promise<Response>;
}) {
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes("/table-preferences")) {
      return await preferences(path, init);
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: ["Across pages"],
        lifecycleStatuses: ["active", "archived"],
        kinds: ["person", null],
        orgTypes: ["church", null],
      });
    }

    return Response.json({
      rows: [partyRow],
      hasMore: false,
      nextCursor: null,
      limit: 50,
    });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : fetchMock(path, init),
  );

  window.history.replaceState({ __NA: true }, "", `/crm${searchParams}`);

  const tree = (address: string, mode: "visible" | "hidden" = "visible") => (
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={address}
          onUrlUpdate={onUrlUpdate}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <Activity mode={mode}>
              <List scope={scope} />
            </Activity>
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>
  );

  const rendered = render(tree(new URLSearchParams(searchParams).toString()));

  async function travel(direction: "back" | "forward") {
    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history[direction]();
      });
      rendered.rerender(tree(location.search || "?"));
    });
  }

  function setMode(mode: "visible" | "hidden") {
    rendered.rerender(tree(location.search, mode));
  }

  return { fetchMock, travel, setMode, ...rendered };
}

function writableView(definition: PartyDefinition) {
  const view = { ...ownChurches, definition };

  const preferences = async (_path: string, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "PUT") {
      view.definition = z
        .object({ definition: partyDefinitionSchema })
        .parse(JSON.parse(z.string().parse(init.body))).definition;

      return Response.json({ view });
    }

    return Response.json({ ...baseChoices, views: [activeChurches, view] });
  };

  return { view, preferences };
}

async function saveAsNew(name = ownChurches.name) {
  fireEvent.click(trigger());
  fireEvent.click(await screen.findByRole("menuitem", { name: "Save as new" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "View name" }), {
    target: { value: name },
  });
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
  );
}

async function saveAndReload(
  preferences: ReturnType<typeof writableView>["preferences"],
) {
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await screen.findByText("View saved.");
  cleanup();
  getQueryClient().clear();
  mountList({ searchParams: `?view=${ownChurches.id}`, preferences });
  await screen.findByRole("button", { name: /List views.*My district/ });
  expect(screen.queryByText("Changed")).toBeNull();
}

async function toggleColumn(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: label }));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
}

async function waitForParameter(key: string, value: string) {
  await waitFor(() =>
    expect(new URLSearchParams(location.search).get(key)).toBe(value),
  );
}

async function hideColumn(label: string) {
  await toggleColumn(label);
  await screen.findByText("Changed");
  expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("edited")).toBe("1");
}

const trigger = () => screen.getByRole("button", { name: /List views/ });

beforeEach(() => {
  onUrlUpdate.mockImplementation(({ options, queryString }) => {
    const action = options.history === "replace" ? "replaceState" : "pushState";
    window.history[action]({ __NA: true }, "", `/crm${queryString}`);
  });
  resizeListeners = [];
  panelWidth = 1440;
  sessionStorage.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(listener: (entries: ResizeObserverEntry[]) => void) {
        resizeListeners.push(listener);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        width: panelWidth,
        height: 600,
        top: 0,
        left: 0,
        bottom: 600,
        right: panelWidth,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) satisfies DOMRect,
  );
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("CRM saved view repairs", () => {
  it("keeps typing when just the search changes during Save", async () => {
    const pending = Promise.withResolvers<Response>();

    const saved: PartyView = {
      ...ownChurches,
      definition: { ...ownChurches.definition, filters: { and: [] } },
    };

    let current = ownChurches;
    mountList({
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          return await pending.promise;
        }

        return Response.json({
          ...baseChoices,
          views: [activeChurches, current],
        });
      },
    });

    await screen.findByRole("button", { name: /List views/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "smith" } });
    await waitFor(() =>
      expect(new URLSearchParams(location.search).get("q")).toBe("smith"),
    );
    onUrlUpdate.mockClear();
    current = saved;
    pending.resolve(Response.json({ view: saved }));
    await screen.findByText("View saved.");
    expect(input).toHaveProperty("value", "smith");
    expect(new URLSearchParams(location.search).get("q")).toBe("smith");
    expect(onUrlUpdate).not.toHaveBeenCalled();
  });

  it("clears a failed Save on the next edit or Back and keeps a pending save locked", async () => {
    const pending = Promise.withResolvers<Response>();

    const { travel } = mountList({
      preferences: async (_path, init) =>
        init?.method === "PUT"
          ? (await pending.promise).clone()
          : Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    const save = await screen.findByRole("button", { name: "Save" });
    fireEvent.click(save);

    const sort = () =>
      fireEvent.click(
        within(screen.getByRole("columnheader", { name: /Updated/ })).getByRole(
          "button",
        ),
      );

    sort();
    await waitFor(() =>
      expect(save.getAttribute("aria-disabled")).toBe("true"),
    );
    pending.resolve(Response.json({}, { status: 500 }));
    await screen.findByRole("alert");
    sort();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fireEvent.click(save);
    await screen.findByRole("alert");
    await travel("back");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("closes Rename when Back changes the selected view", async () => {
    const second = {
      ...ownChurches,
      id: "7a9596c8-fc0a-459b-9f92-25fa6e440931",
      name: "Second",
    };

    const { travel, fetchMock } = mountList({
      preferences: async () =>
        Response.json({
          ...baseChoices,
          views: [...baseChoices.views, second],
        }),
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /List views.*My district/ }),
    );
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /Second/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /List views.*Second/ }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "New district" } },
    );
    await travel("back");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger().textContent).toContain("My district");
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "PUT"),
    ).toBe(false);
  });

  it("reports an offline save, allows Cancel and sends nothing on reconnect", async () => {
    let attempts = 0;
    mountList({
      preferences: async (_path, init) => {
        if (init?.method === "POST") {
          attempts += 1;
          throw new TypeError("offline");
        }

        return Response.json(baseChoices);
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: /List views/ }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save as new" }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "Offline" } },
    );
    const dialog = screen.getByRole("dialog");

    try {
      fireEvent(window, new Event("offline"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await within(dialog).findByText("Couldn't save your changes. Try again.");
      expect(attempts).toBe(1);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      await act(async () => {
        fireEvent(window, new Event("online"));
        await getQueryClient().resumePausedMutations();
      });
    }

    expect(attempts).toBe(1);
  });

  it.each([false, true])(
    "keeps focus through Retry views while typing is %s",
    async (typing) => {
      const pending = Promise.withResolvers<Response>();
      let attempts = 0;
      mountList({
        preferences: async () => {
          attempts += 1;

          return attempts === 1
            ? Response.json({}, { status: 503 })
            : await pending.promise;
        },
      });

      const retry = await screen.findByRole("button", { name: "Retry views" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByText("Loading views…");
      expect(document.activeElement).toBe(retry);
      const input = screen.getByRole("searchbox");

      if (typing) {
        input.focus();
        fireEvent.change(input, { target: { value: "ann" } });
      }

      pending.resolve(Response.json(baseChoices));
      await screen.findByRole("button", { name: /List views/ });
      expect(document.activeElement).toBe(typing ? input : trigger());

      if (typing) {
        fireEvent.change(document.activeElement ?? document.body, {
          target: { value: "anna smith" },
        });
      }

      expect(input).toHaveProperty("value", typing ? "anna smith" : "");
    },
  );

  it("can save again when a pending save finishes on a hidden list", async () => {
    const gate = Promise.withResolvers<boolean>();
    const { preferences } = writableView(ownChurches.definition);
    const puts = vi.fn();

    const { setMode } = mountList({
      preferences: async (path, init) => {
        if (init?.method === "PUT") {
          puts();
          await gate.promise;
        }

        return await preferences(path, init);
      },
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveBeenCalledOnce());
    setMode("hidden");
    gate.resolve(true);
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    setMode("visible");
    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Updated/ })).getByRole(
        "button",
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveBeenCalledTimes(2));
    await screen.findByText("View saved.");
  });

  it("sends one inline save for two clicks before the next render", async () => {
    const pending = Promise.withResolvers<Response>();

    const { fetchMock } = mountList({
      preferences: async (_path, init) =>
        init?.method === "PUT"
          ? await pending.promise
          : Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    const save = await screen.findByRole("button", { name: "Save" });
    await act(async () => {
      save.click();
      save.click();
    });
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT"),
    ).toHaveLength(1);
    pending.resolve(Response.json({}, { status: 500 }));
    await screen.findByRole("alert");
  });

  it("treats a conflict with the same fresh definition as saved", async () => {
    let current = ownChurches;
    mountList({
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          const { definition } = z
            .object({ definition: partyDefinitionSchema })
            .parse(JSON.parse(z.string().parse(init.body)));

          current = {
            ...current,
            definition,
            updatedAt: "2026-04-02T01:00:00.000000Z",
          };

          return Response.json({ code: "view_changed" }, { status: 409 });
        }

        return Response.json({
          ...baseChoices,
          views: [activeChurches, current],
        });
      },
    });

    await screen.findByRole("button", { name: /List views/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    const save = await screen.findByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await screen.findByText("View saved.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(new URLSearchParams(location.search).has("edited")).toBe(false);
  });

  it("focuses the menu when Back removes a focused Save while saving", async () => {
    const pending = Promise.withResolvers<Response>();

    const { travel } = mountList({
      preferences: async (_path, init) =>
        init?.method === "PUT"
          ? await pending.promise
          : Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    const save = await screen.findByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await travel("back");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull(),
    );
    expect(document.activeElement).toBe(trigger());
    pending.resolve(Response.json({}, { status: 500 }));
    await screen.findByRole("alert");
  });

  it.each([
    ["?sort=createdAt:desc", "Active churches"],
    ["?view=abc&columns=-email", "Active churches"],
    ["?filter=broken", "Active churches"],
    ["?email=ada@example.org", "My district"],
    ["?q=Ada", "My district"],
  ])(
    "opens %s on %s without offering to overwrite a default",
    async (searchParams, expected) => {
      mountList({
        searchParams,
        preferences: async () => Response.json(baseChoices),
      });
      await screen.findByRole("button", { name: `List views: ${expected}` });
      expect(onUrlUpdate).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      fireEvent.click(trigger());

      const chosen = await screen.findByRole("menuitemradio", {
        name: new RegExp(expected),
      });

      expect(chosen.getAttribute("aria-checked")).toBe("true");
    },
  );

  it.each([
    { personal: true, timing: "loaded" },
    { personal: false, timing: "loaded" },
    { personal: true, timing: "pending" },
    { personal: false, timing: "pending" },
    { personal: true, timing: "retry" },
    { personal: false, timing: "retry" },
  ])(
    "shares a search from a plain list with a different default (personal $personal, $timing)",
    async ({ personal, timing }) => {
      const pending = Promise.withResolvers<Response>();
      let fail = timing === "retry";

      const view = personal
        ? {
            ...ownChurches,
            definition: { ...ownChurches.definition, filters: { and: [] } },
          }
        : recentChurches;

      const choices = {
        ...baseChoices,
        views: [activeChurches, recentChurches, ...(personal ? [view] : [])],
        defaultViewId: view.id,
        userDefaultViewId: personal ? view.id : null,
      };

      const sender = mountList({
        preferences: async () =>
          fail ? Response.json({}, { status: 503 }) : await pending.promise,
      });

      if (timing === "loaded") {
        pending.resolve(Response.json(choices));
        await screen.findByRole("button", { name: `List views: ${view.name}` });
      } else {
        await screen.findByText(
          fail ? "Couldn't load views." : "Loading views…",
        );
      }

      expect(location.search).toBe("");
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "smith" },
      });
      await waitForParameter("q", "smith");

      const firstWrite = Object.fromEntries(
        new URLSearchParams(location.search),
      );

      if (fail) {
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Retry views" }));
      }

      if (timing !== "loaded") {
        pending.resolve(Response.json(choices));
      }

      await screen.findByRole("button", { name: `List views: ${view.name}` });
      await waitForParameter("view", view.id);
      const link = location.search;

      const expected = personal
        ? {
            q: "smith",
            view: view.id,
            filter: '{"and":[]}',
            sort: "lastTouchAt:desc",
          }
        : { q: "smith", view: view.id };

      expect(firstWrite).toEqual(
        timing === "loaded" ? expected : { q: "smith" },
      );
      expect(Object.fromEntries(new URLSearchParams(link))).toEqual(expected);
      expect(
        onUrlUpdate.mock.calls.map(([event]) => event.options.history),
      ).toEqual(timing === "loaded" ? ["replace"] : ["replace", "replace"]);
      expect(screen.queryByText("Changed")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      sender.unmount();
      getQueryClient().clear();

      mountList({
        searchParams: link,
        preferences: async () =>
          Response.json({
            ...baseChoices,
            views: [activeChurches, recentChurches],
            defaultViewId: activeChurches.id,
            userDefaultViewId: activeChurches.id,
          }),
      });

      await screen.findByRole("button", { name: /List views/ });
      expect(screen.getByRole("searchbox")).toHaveProperty("value", "smith");
      expect(
        screen.queryByRole("button", { name: /Remove Status: Active/ }),
      ).toBeNull();
      expect(
        screen
          .getByRole("columnheader", { name: /Updated/ })
          .getAttribute("aria-sort"),
      ).toBe("descending");
      expect(screen.queryByText(/This view is private/) !== null).toBe(
        personal,
      );
    },
  );

  it("shares the personal default after Back to a search made before views loaded", async () => {
    const pending = Promise.withResolvers<Response>();
    const active = { ...activeChurches, name: "Active people" };
    const personal = { ...ownChurches, definition: recentChurches.definition };

    const choices = {
      ...baseChoices,
      tableId: "crm.people",
      views: [active, personal],
      tenantDefaultViewId: active.id,
    };

    const direct = "?q=smith&sort=name:asc";
    window.history.replaceState({ __NA: true }, "", `/crm${direct}`);
    window.history.pushState({ __NA: true }, "", "/crm");

    const sender = mountList({
      scope: "people",
      preferences: async () => await pending.promise,
    });

    await screen.findByText("Loading views…");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "smith" },
    });
    await waitForParameter("q", "smith");
    expect(location.search).toBe("?q=smith");
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
        "button",
      ),
    );
    await waitForParameter("sort", "name:desc");
    pending.resolve(Response.json(choices));
    await waitForParameter("view", active.id);
    const sorted = location.search;
    await sender.travel("back");
    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(screen.queryByText("Changed")).toBeNull();
    await waitForParameter("view", personal.id);
    const link = location.search;
    expect(Object.fromEntries(new URLSearchParams(link))).toEqual({
      q: "smith",
      view: personal.id,
      filter: '{"and":[]}',
      sort: "lastTouchAt:desc",
    });
    await sender.travel("back");
    await screen.findByRole("button", { name: /List views.*Active people/ });
    expect(location.search).toBe(direct);
    await sender.travel("forward");
    expect(location.search).toBe(link);
    await sender.travel("forward");
    expect(location.search).toBe(sorted);
    sender.unmount();
    getQueryClient().clear();

    mountList({
      scope: "people",
      searchParams: link,
      preferences: async () =>
        Response.json({
          ...choices,
          views: [active],
          defaultViewId: active.id,
          userDefaultViewId: null,
        }),
    });

    await screen.findByRole("button", { name: "List views: Active people" });
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "smith");
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();
    expect(
      screen
        .getByRole("columnheader", { name: /Updated/ })
        .getAttribute("aria-sort"),
    ).toBe("descending");
    expect(screen.getByText(/This view is private/)).toBeTruthy();
    expect(screen.queryByText(/My district/)).toBeNull();
  });

  it("leaves the next address alone when a plain search is waiting for its default", async () => {
    const pending = Promise.withResolvers<Response>();
    mountList({ preferences: async () => await pending.promise });
    await screen.findByText("Loading views…");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "smith" },
    });
    await waitForParameter("q", "smith");
    window.history.pushState({ __NA: true }, "", "/crm?q=an");
    pending.resolve(Response.json(baseChoices));
    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(location.search).toBe("?q=an");
    expect(onUrlUpdate).toHaveBeenCalledOnce();
  });

  it.each([
    { view: recentChurches, retry: false },
    { view: recentChurches, retry: true },
    { view: ownChurches, retry: false },
    { view: ownChurches, retry: true },
  ])(
    "keeps the linked definition when only searching in $view.name (retry $retry)",
    async ({ view, retry }) => {
      const pending = Promise.withResolvers<Response>();
      let fail = retry;

      const stale = view.isSystem
        ? ""
        : "&filter=%7B%22and%22%3A%5B%5D%7D&sort=name:asc";

      const address = `?view=${view.id}${stale}`;

      mountList({
        searchParams: address,
        preferences: async () =>
          fail ? Response.json({}, { status: 503 }) : await pending.promise,
      });

      await screen.findByText(retry ? /Couldn't load/ : "Loading views…");
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "smith" },
      });
      await waitFor(() =>
        expect(new URLSearchParams(location.search).get("q")).toBe("smith"),
      );
      const loading = new URLSearchParams(location.search);

      if (retry) {
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Retry views" }));
      }

      pending.resolve(Response.json(baseChoices));
      await screen.findByRole("button", { name: `List views: ${view.name}` });
      expect(screen.queryByText("Changed")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(screen.getByRole("searchbox")).toHaveProperty("value", "smith");
      expect(
        screen
          .getByRole("columnheader", { name: /Updated/ })
          .getAttribute("aria-sort"),
      ).toBe("descending");
      expect(
        screen.queryAllByRole("button", { name: /Remove Status: Active/ }),
      ).toHaveLength(view.isSystem ? 0 : 1);
      expect(Object.fromEntries(loading)).toEqual({
        ...Object.fromEntries(new URLSearchParams(address)),
        q: "smith",
      });
    },
  );

  it("warns before overwriting a saved view from a link until the first edit", async () => {
    const warning =
      "Showing unsaved changes from the link. Save replaces what's in My district now.";

    const { travel } = mountList({
      searchParams: `?view=${ownChurches.id}&edited=1&sort=name:asc`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByText("Changed");
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "smith" },
    });
    await waitFor(() =>
      expect(new URLSearchParams(location.search).get("q")).toBe("smith"),
    );
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    expect(screen.getByText("Changed")).toBeTruthy();
    await travel("back");
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("writes one complete address on Save as new and preserves Back and Forward", async () => {
    const { preferences } = writableView(activeChurches.definition);

    const { travel } = mountList({
      searchParams: `?view=${activeChurches.id}&q=an&columns=phone`,
      preferences,
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    const before = location.search;
    await saveAsNew();
    await screen.findByText("View saved.");
    const saved = onUrlUpdate.mock.lastCall?.[0].searchParams;
    expect(onUrlUpdate).toHaveBeenCalledOnce();
    expect(Object.fromEntries(saved ?? [])).toEqual({
      view: ownChurches.id,
      q: "an",
      filter: JSON.stringify(activeChurches.definition.filters),
      sort: "name:asc",
    });
    await travel("back");
    expect(location.search).toBe(before);
    await screen.findByRole("columnheader", { name: /Phone/ });
    await travel("forward");
    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(screen.queryByText("Changed")).toBeNull();
  });

  it.each([false, true])(
    "opens a copy after a late drawer restores the saved edit marker unless the address changes (moved %s)",
    async (moved) => {
      const gate = Promise.withResolvers<boolean>();
      const { view, preferences } = writableView(ownChurches.definition);
      const copyId = "4c00215a-ba2a-4666-b8f7-d2563fed312a";
      const copyName = "District copy";
      let created = false;

      const original = `?view=${view.id}&edited=1&sort=name:desc&filter=${encodeURIComponent(JSON.stringify(view.definition.filters))}`;

      mountList({
        searchParams: original,
        preferences: async (path, init) => {
          const copy = { ...view, id: copyId, name: copyName };

          if (init?.method === "POST") {
            await gate.promise;
            created = true;

            return Response.json({ view: copy });
          }

          if (created) {
            return Response.json({
              ...baseChoices,
              views: [activeChurches, view, copy],
            });
          }

          return await preferences(path, init);
        },
      });

      fireEvent.click(await screen.findByRole("button", { name: "Save" }));
      await screen.findByText("View saved.");
      expect(new URLSearchParams(location.search).has("edited")).toBe(false);
      window.history.replaceState(window.history.state, "", `/crm${original}`);
      await saveAsNew(copyName);

      if (moved) {
        window.history.pushState({ __NA: true }, "", "/crm?q=an");
      }

      gate.resolve(true);
      await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      const address = Object.fromEntries(new URLSearchParams(location.search));

      expect(address).toEqual(
        moved
          ? { q: "an" }
          : {
              view: copyId,
              filter: JSON.stringify(view.definition.filters),
              sort: "name:desc",
            },
      );
      expect(trigger().textContent).toBe(moved ? view.name : copyName);
    },
  );

  it("does not follow a late Save as new after Back", async () => {
    const gate = Promise.withResolvers<boolean>();
    const { preferences } = writableView(activeChurches.definition);

    const { travel } = mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async (path, init) => {
        if (init?.method === "POST") {
          await gate.promise;
        }

        return await preferences(path, init);
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    await screen.findByText("Changed");
    await saveAsNew();
    await travel("back");
    const before = location.href;
    gate.resolve(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    expect(location.href).toBe(before);
    expect(trigger().textContent).toBe("Active churches");
    await travel("forward");
    await screen.findByText("Changed");
  });

  it.each([
    "?q=an",
    "?donor=9adb1348-3d91-44bb-8d9e-c26d2149d319",
    `?view=${ownChurches.id}&edited=1&sort=name:asc&columns=tags`,
  ])(
    "never corrects a stale private copy into the next address %s",
    async (address) => {
      const pending = Promise.withResolvers<Response>();
      mountList({
        searchParams: `?view=${ownChurches.id}`,
        preferences: async () => await pending.promise,
      });
      await screen.findByText("Loading views…");
      window.history.pushState({ __NA: true }, "", `/crm${address}`);
      pending.resolve(Response.json(baseChoices));
      await screen.findByRole("button", { name: /List views.*My district/ });
      expect(location.search).toBe(address);
    },
  );

  it("leaves a subsequent edited link intact when a late inline Save finishes", async () => {
    const gate = Promise.withResolvers<boolean>();
    const { preferences } = writableView(ownChurches.definition);

    mountList({
      searchParams: `?view=${ownChurches.id}&edited=1&sort=name:asc`,
      preferences: async (path, init) => {
        if (init?.method === "PUT") {
          await gate.promise;
        }

        return await preferences(path, init);
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const next = `?view=${ownChurches.id}&edited=1&columns=tags&sort=name:desc`;
    window.history.pushState({ __NA: true }, "", `/crm${next}`);
    gate.resolve(true);
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    expect(location.search).toBe(next);
  });

  it("does not clear the same draft on a different view while Save is pending", async () => {
    const gate = Promise.withResolvers<boolean>();

    const other = {
      ...ownChurches,
      id: "53c12ec1-ade0-452e-aa76-0068aca03291",
      name: "North",
    };

    const { view, preferences } = writableView(ownChurches.definition);

    const { travel } = mountList({
      searchParams: `?view=${view.id}&edited=1&sort=name:asc`,
      preferences: async (path, init) => {
        if (init?.method === "PUT") {
          await gate.promise;

          return await preferences(path, init);
        }

        return Response.json({
          ...baseChoices,
          views: [activeChurches, view, other],
        });
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const next = `?view=${other.id}&edited=1&sort=name:asc`;
    window.history.pushState({ __NA: true }, "", `/crm${next}`);
    window.history.pushState({ __NA: true }, "", "/crm");
    await travel("back");
    await screen.findByRole("button", { name: /List views.*North/ });
    gate.resolve(true);
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    expect(location.search).toBe(next);
    expect(screen.getByText("Changed")).toBeTruthy();
  });

  it("clears the saved address and follows a newer version through edits, Back and Forward", async () => {
    const later = Promise.withResolvers<Response>();
    let wrote = false;

    const { travel } = mountList({
      searchParams: `?view=${ownChurches.id}&edited=1&columns=tags&filter=%7B%22and%22%3A%5B%5D%7D`,
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          wrote = true;

          const { definition } = z
            .object({ definition: partyDefinitionSchema })
            .parse(JSON.parse(z.string().parse(init.body)));

          return Response.json({ view: { ...ownChurches, definition } });
        }

        return wrote ? await later.promise : Response.json(baseChoices);
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await screen.findByText("View saved.");
    const saved = new URLSearchParams(location.search);
    expect(saved.has("edited")).toBe(false);
    expect(saved.has("columns")).toBe(false);
    expect(window.history.state).toEqual({ __NA: true });
    expect(onUrlUpdate).not.toHaveBeenCalled();

    later.resolve(
      Response.json({
        ...baseChoices,
        views: [
          activeChurches,
          { ...ownChurches, updatedAt: "2026-04-01T01:02:00.000000Z" },
        ],
      }),
    );

    const active = await screen.findByRole("button", {
      name: /Remove Status: Active/,
    });

    expect(screen.getByRole("columnheader", { name: /Phone/ })).toBeTruthy();
    expect(screen.queryByText("Changed")).toBeNull();
    expect(new URLSearchParams(location.search).get("filter")).toBe(
      JSON.stringify(ownChurches.definition.filters),
    );
    fireEvent.click(active);
    await screen.findByText("Changed");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "smith" },
    });
    await waitFor(() =>
      expect(new URLSearchParams(location.search).get("q")).toBe("smith"),
    );
    expect(new URLSearchParams(location.search).has("columns")).toBe(false);
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /Active churches/ }),
    );
    await screen.findByRole("button", { name: /List views.*Active churches/ });
    await travel("back");
    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "smith");
    expect(screen.getByText("Changed")).toBeTruthy();
    await travel("forward");
    await screen.findByRole("button", { name: /List views.*Active churches/ });
    expect(screen.queryByText("Changed")).toBeNull();
  });

  it.each([
    [ownChurches.id, false],
    [ownChurches.id, true],
    [activeChurches.id, false],
    ["11111111-2222-4333-8444-555555555555", true],
  ] as const)(
    "keeps edits while loading view %s (retry %s)",
    async (id, retry) => {
      const pending = Promise.withResolvers<Response>();
      let fail = retry;

      mountList({
        searchParams: `?view=${id}`,
        preferences: async () =>
          fail ? Response.json({}, { status: 503 }) : await pending.promise,
      });

      await screen.findByText(
        retry
          ? "Couldn't load the view in this link. Showing active records."
          : "Loading views…",
      );
      fireEvent.click(
        screen.getByRole("button", { name: /Remove Status: Active/ }),
      );
      await waitFor(() =>
        expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("edited")).toBe(
          "1",
        ),
      );
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("sort")).toBe(
        "name:asc",
      );
      fireEvent.click(
        within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
          "button",
        ),
      );
      await waitFor(() =>
        expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("sort")).toBe(
          "name:desc",
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Columns" }));
      fireEvent.click(
        await screen.findByRole("menuitemcheckbox", { name: "Phone" }),
      );
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });

      await waitFor(() =>
        expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("columns")).toBe(
          "phone",
        ),
      );
      const address = onUrlUpdate.mock.lastCall?.[0].searchParams;
      expect(address?.get("edited")).toBe("1");
      expect(address?.get("view")).toBe(id);
      expect(address?.get("filter")).toBe('{"and":[]}');
      expect(address?.get("sort")).toBe("name:desc");

      if (retry) {
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Retry views" }));
      }

      pending.resolve(Response.json(baseChoices));
      await screen.findByText("Changed");
      expect(
        screen.queryByRole("button", { name: /Remove Status: Active/ }),
      ).toBeNull();
      expect(screen.getByRole("columnheader", { name: /Phone/ })).toBeTruthy();
      expect(
        screen
          .getByRole("columnheader", { name: /Name/ })
          .getAttribute("aria-sort"),
      ).toBe("descending");
    },
  );

  it("keeps a resolved column choice when the router finishes the pending navigation", async () => {
    const pending = Promise.withResolvers<Response>();

    const { setMode } = mountList({
      searchParams: `?view=${recentChurches.id}`,
      preferences: async () => await pending.promise,
    });

    await screen.findByText("Loading views…");
    await toggleColumn("Phone");
    await waitForParameter("columns", "phone");
    pending.resolve(Response.json(baseChoices));
    await screen.findByRole("button", { name: /List views.*Recently changed/ });
    await waitFor(() =>
      expect(new URLSearchParams(location.search).has("edited")).toBe(false),
    );
    const resolved = location.search;
    const latest = onUrlUpdate.mock.lastCall?.[0].queryString;
    window.history.replaceState(window.history.state, "", `/crm${latest}`);
    setMode("visible");
    expect(location.search).toBe(resolved);
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();
    expect(
      screen
        .getByRole("columnheader", { name: /Updated/ })
        .getAttribute("aria-sort"),
    ).toBe("descending");
    expect(screen.getByRole("columnheader", { name: /Phone/ })).toBeTruthy();
  });

  it("keeps a built-in link's filter and order when picking a column during load", async () => {
    const pending = Promise.withResolvers<Response>();
    const filter = JSON.stringify(activeChurches.definition.filters);

    mountList({
      searchParams: `?view=${recentChurches.id}&filter=${encodeURIComponent(filter)}&sort=name:desc`,
      preferences: async () => await pending.promise,
    });

    await screen.findByText("Loading views…");
    await toggleColumn("Phone");
    await waitForParameter("columns", "phone");
    pending.resolve(Response.json(baseChoices));
    await screen.findByRole("button", { name: /List views.*Recently changed/ });
    expect(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("columnheader", { name: /Name/ })
        .getAttribute("aria-sort"),
    ).toBe("descending");
    expect(screen.getByRole("columnheader", { name: /Phone/ })).toBeTruthy();
    await waitForParameter("sort", "name:desc");
    await waitForParameter("filter", filter);
  });

  it.each([false, true])(
    "keeps hidden columns when picking Phone before a private view arrives (retry %s)",
    async (retry) => {
      const pending = Promise.withResolvers<Response>();
      let fail = retry;

      const { view, preferences } = writableView({
        ...activeChurches.definition,
        sort: [{ field: "lastTouchAt", dir: "desc" }],
        columns: ["name", "contactCount", "location"],
      });

      const first = mountList({
        searchParams: `?view=${view.id}`,
        preferences: async () =>
          fail ? Response.json({}, { status: 503 }) : await pending.promise,
      });

      await screen.findByText(retry ? /Couldn't load/ : "Loading views…");
      await toggleColumn("Phone");
      await screen.findByRole("columnheader", { name: /Phone/ });

      if (retry) {
        fireEvent.click(
          screen.getByRole("button", { name: /Remove Status: Active/ }),
        );
        await waitForParameter("filter", '{"and":[]}');
        fireEvent.click(
          within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
            "button",
          ),
        );
        await waitForParameter("sort", "name:desc");
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Retry views" }));
      }

      pending.resolve(await preferences("/table-preferences/views"));
      await screen.findByRole("button", { name: /List views.*My district/ });
      const address = location.search;
      expect(screen.queryByRole("columnheader", { name: /Email/ })).toBeNull();
      expect(new URLSearchParams(address).get("sort")).toBe(
        retry ? "name:desc" : "lastTouchAt:desc",
      );
      first.unmount();
      getQueryClient().clear();
      mountList({ searchParams: address, preferences });
      await screen.findByText("Changed");
      expect(screen.getByRole("columnheader", { name: /Phone/ })).toBeTruthy();
      expect(
        screen.queryByRole("columnheader", {
          name: /Status|Updated|Email|Tags/,
        }),
      ).toBeNull();
      expect(
        screen.queryAllByRole("button", { name: /Remove Status: Active/ }),
      ).toHaveLength(retry ? 0 : 1);
      await saveAndReload(preferences);
      expect(view.definition.columns.toSorted()).toEqual([
        "contactCount",
        "location",
        "name",
        "phone",
      ]);
    },
  );

  it("keeps a manual Created choice after saving an order by Created", async () => {
    const { preferences } = writableView({
      ...activeChurches.definition,
      columns: ["name", "lifecycleStatus", "createdAt"],
    });

    mountList({ preferences });

    const created = await screen.findByRole("columnheader", {
      name: /Created/,
    });

    fireEvent.click(within(created).getByRole("button"));
    await saveAndReload(preferences);
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
        "button",
      ),
    );
    await screen.findByText("Changed");
    expect(screen.getByRole("columnheader", { name: /Created/ })).toBeTruthy();
  });

  it("keeps a manual Portal choice after saving a filter on Portal access", async () => {
    const { preferences, view } = writableView({
      ...activeChurches.definition,
      columns: ["name", "lifecycleStatus", "portal"],
    });

    const filter = JSON.stringify({
      and: [{ field: "portal", op: "is", value: true }],
    });

    mountList({
      preferences,
      searchParams: `?view=${view.id}&edited=1&filter=${encodeURIComponent(filter)}`,
    });
    await screen.findByRole("columnheader", { name: /Portal access/ });
    await saveAndReload(preferences);
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Portal access/ }),
    );
    await screen.findByText("Changed");
    expect(
      screen.getByRole("columnheader", { name: /Portal access/ }),
    ).toBeTruthy();
  });

  it("restores a kept Tags choice after two toggles on a wide screen", async () => {
    panelWidth = 1600;

    const { preferences } = writableView({
      ...wideChurches,
      keepVisible: ["tags"],
    });

    mountList({ preferences });
    await screen.findByRole("button", { name: /List views.*My district/ });
    await hideColumn("Tags");
    await toggleColumn("Tags");
    await waitFor(() => expect(screen.queryByText("Changed")).toBeNull());
    expect(new URLSearchParams(location.search).has("edited")).toBe(false);
    expect(new URLSearchParams(location.search).has("columns")).toBe(false);
    panelWidth = 820;
    act(() => {
      for (const notify of resizeListeners) {
        notify([]);
      }
    });
    expect(screen.getByRole("columnheader", { name: /Tags/ })).toBeTruthy();
  });

  it("keeps a Tags tick made while Save is pending when only keepVisible changes", async () => {
    panelWidth = 1120;
    const gate = Promise.withResolvers<boolean>();
    const { preferences, view } = writableView(wideChurches);

    mountList({
      preferences: async (path, init) => {
        if (init?.method === "PUT") {
          await gate.promise;
        }

        return await preferences(path, init);
      },
    });
    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await toggleColumn("Tags");
    await screen.findByRole("columnheader", { name: /Tags/ });
    gate.resolve(true);
    await waitFor(() => expect(getQueryClient().isMutating()).toBe(0));
    expect(view.definition.keepVisible).toBeUndefined();
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(screen.queryByText("View saved.")).toBeNull();
    await saveAndReload(preferences);
    expect(view.definition.keepVisible).toEqual(["tags"]);
    expect(screen.getByRole("columnheader", { name: /Tags/ })).toBeTruthy();
  });

  it.each(["new", "own"])(
    "keeps a Tags tick through save and reload for %s views",
    async (kind) => {
      panelWidth = 1440 - 320;

      const { preferences, view } = writableView(wideChurches);

      const first = mountList({
        searchParams: `?view=${kind === "own" ? view.id : activeChurches.id}`,
        preferences,
      });

      await screen.findByRole("button", { name: /List views/ });
      expect(screen.queryByRole("columnheader", { name: /Tags/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Columns" }));
      fireEvent.click(
        await screen.findByRole("menuitemcheckbox", { name: "Tags" }),
      );
      await screen.findByText("Changed");
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await screen.findByRole("columnheader", { name: /Tags/ });

      if (kind === "new") {
        fireEvent.click(screen.getByRole("button", { name: "Save as new" }));
        fireEvent.change(
          await screen.findByRole("textbox", { name: "View name" }),
          { target: { value: view.name } },
        );
      }

      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("edited")).toBe(
        kind === "own" ? "1" : null,
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await screen.findByText("View saved.");
      expect(view.definition.keepVisible).toEqual(["tags"]);
      expect(screen.queryByText("Changed")).toBeNull();
      first.unmount();
      getQueryClient().clear();
      mountList({ searchParams: `?view=${view.id}`, preferences });
      await screen.findByRole("button", { name: /List views.*My district/ });

      const resize = () => {
        for (const notify of resizeListeners) {
          notify([]);
        }
      };

      for (const width of [1440, 1920, 1280]) {
        panelWidth = width - 320;
        act(resize);
        await screen.findByRole("columnheader", { name: /Tags/ });
      }

      fireEvent.click(screen.getByRole("button", { name: "Columns" }));
      fireEvent.click(
        await screen.findByRole("menuitemcheckbox", { name: "Tags" }),
      );
      await screen.findByText("Changed");
      expect(screen.queryByRole("columnheader", { name: /Tags/ })).toBeNull();
    },
  );

  it.each([
    {
      label: "Created",
      header: /Created/,
      definition: {
        ...activeChurches.definition,
        sort: [{ field: "createdAt", dir: "asc" }],
        columns: ["name", "lifecycleStatus", "createdAt"],
      },
    },
    {
      label: "Portal access",
      header: /Portal access/,
      definition: {
        ...activeChurches.definition,
        filters: { and: [{ field: "portal", op: "is", value: true }] },
        columns: ["name", "portal"],
      },
    },
  ] satisfies { label: string; header: RegExp; definition: PartyDefinition }[])(
    "keeps $label hidden through Save and reload when ordered or filtered by it",
    async ({ label, header, definition }) => {
      const { preferences } = writableView(definition);
      mountList({ preferences });
      await screen.findByRole("columnheader", { name: header });
      await hideColumn(label);
      expect(screen.queryByRole("columnheader", { name: header })).toBeNull();
      await saveAndReload(preferences);
      expect(screen.queryByRole("columnheader", { name: header })).toBeNull();
    },
  );

  it("shows Created for an unsaved order and remembers it until the owner hides it", async () => {
    const { preferences, view } = writableView(activeChurches.definition);

    mountList({
      searchParams: `?view=${view.id}&edited=1&sort=createdAt:asc`,
      preferences,
    });
    await screen.findByText("Changed");
    await screen.findByRole("columnheader", { name: /Created/ });
    await saveAndReload(preferences);
    expect(view.definition.columns).toContain("createdAt");
    await screen.findByRole("columnheader", { name: /Created/ });
    await hideColumn("Created");
    await saveAndReload(preferences);
    expect(view.definition.columns).not.toContain("createdAt");
    expect(screen.queryByRole("columnheader", { name: /Created/ })).toBeNull();
  });

  it("inline save keeps typing and filter edits made while the request is in flight and never writes the address", async () => {
    const pendingPut = Promise.withResolvers<Response>();
    let current = ownChurches;

    mountList({
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          return await pendingPut.promise;
        }

        return Response.json({
          ...baseChoices,
          views: [activeChurches, recentChurches, current],
        });
      },
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Updated/ })).getByRole(
        "button",
      ),
    );
    await screen.findByText("Changed");
    onUrlUpdate.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "smith" } });
    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("q")).toBe(
        "smith",
      ),
    );

    const updatesBefore = onUrlUpdate.mock.calls.length;

    const saved: PartyView = {
      ...ownChurches,
      updatedAt: "2026-01-06T00:00:00.000123Z",
      definition: {
        ...ownChurches.definition,
        sort: [{ field: "lastTouchAt", dir: "asc" }],
      },
    };

    current = saved;
    await act(async () => {
      pendingPut.resolve(Response.json({ ok: true, view: saved }));
    });

    await waitFor(() => expect(screen.getByText("Changed")).toBeTruthy());
    expect(screen.queryByText("View saved.")).toBeNull();
    expect(search).toHaveProperty("value", "smith");
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();
    expect(onUrlUpdate).toHaveBeenCalledTimes(updatesBefore);
  });

  it("leaving the list while a save is running never writes the address after unmount", async () => {
    const pendingPost = Promise.withResolvers<Response>();

    const { unmount } = mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async (_path, init) => {
        if (init?.method === "POST") {
          return await pendingPost.promise;
        }

        return Response.json(baseChoices);
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save as new" }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      {
        target: { value: "Leaving soon" },
      },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );
    onUrlUpdate.mockClear();
    unmount();

    await act(async () => {
      pendingPost.resolve(
        Response.json({
          view: {
            ...ownChurches,
            id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            name: "Leaving soon",
          },
        }),
      );
    });

    expect(onUrlUpdate).not.toHaveBeenCalled();
  });

  it("a failed background read after create, update and delete keeps the written view, new revision and org default", async () => {
    let failReads = false;
    let savedRevision = ownChurches;

    const created: PartyView = {
      ...ownChurches,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "Created view",
      updatedAt: "2026-01-06T01:00:00.000000Z",
    };

    const { fetchMock } = mountList({
      searchParams: `?view=${activeChurches.id}&q=grace`,
      preferences: async (_path, init) => {
        if (init?.method === "POST") {
          failReads = true;

          return Response.json({ view: created });
        }

        if (init?.method === "PUT") {
          const parsed = z
            .object({
              expectedUpdatedAt: z.string(),
              definition: partyDefinitionSchema,
            })
            .parse(JSON.parse(z.string().parse(init.body)));

          savedRevision = {
            ...created,
            updatedAt:
              parsed.expectedUpdatedAt === created.updatedAt
                ? "2026-01-06T02:00:00.000000Z"
                : "2026-01-06T03:00:00.000000Z",
            definition: parsed.definition,
          };

          return Response.json({ ok: true, view: savedRevision });
        }

        if (init?.method === "DELETE") {
          return Response.json({ ok: true });
        }

        if (failReads) {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          ...baseChoices,
          userDefaultViewId: null,
          defaultViewId: recentChurches.id,
        });
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save as new" }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "Created view" } },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );

    await screen.findByRole("button", { name: /List views.*Created view/ });
    await screen.findByText("View saved.");
    expect(screen.queryByText(/private or was deleted/i)).toBeNull();
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "grace");

    fireEvent.click(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    );
    await screen.findByText("Changed");
    expect(screen.queryByText("View saved.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("View saved.");
    expect(screen.queryByText("Changed")).toBeNull();

    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Updated/ })).getByRole(
        "button",
      ),
    );
    await screen.findByText("Changed");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("View saved.");

    const puts = fetchMock.mock.calls.filter(
      ([path, init]) =>
        path.includes("/table-preferences/views/") && init?.method === "PUT",
    );

    expect(puts).toHaveLength(2);
    expect(JSON.parse(z.string().parse(puts[1]?.[1]?.body))).toMatchObject({
      expectedUpdatedAt: "2026-01-06T02:00:00.000000Z",
    });

    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await screen.findByRole("button", { name: /List views.*Recently changed/ });
    await screen.findByText("View deleted.");
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "grace");
    fireEvent.click(trigger());
    expect(
      screen.queryByRole("menuitemradio", { name: /Created view/ }),
    ).toBeNull();
  });

  it("keeps an unusable view chosen so it can be deleted without Save, Rename or default", async () => {
    mountList({
      searchParams: `?view=${brokenChurches.id}`,
      preferences: async (_path, init) => {
        if (init?.method === "DELETE") {
          return Response.json({ ok: true });
        }

        return Response.json({
          ...baseChoices,
          views: [activeChurches, recentChurches, brokenChurches],
          userDefaultViewId: brokenChurches.id,
          defaultViewId: brokenChurches.id,
        });
      },
    });

    await screen.findByText(
      "This view can't be used any more. Showing Active churches.",
    );
    expect(trigger().textContent).toContain("Active churches");

    fireEvent.click(trigger());
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", {
        name: /Make my default|Clear my default/,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", {
        name: /Use for everyone|Clear organization default/,
      }),
    ).toBeNull();

    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "Retired filter view",
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await screen.findByRole("button", { name: /List views.*Recently changed/ });
    await screen.findByText("View deleted.");
  });

  it("reports unreadable filters on missing and own links, drops fallback sort/columns/cursor, matches uppercase IDs and writes nothing to sessionStorage", async () => {
    const missing = "11111111-2222-4333-8444-555555555555";

    const fallbackCursor = Buffer.from(
      JSON.stringify({
        scope: "churches",
        field: "name",
        direction: "asc",
        value: "Row 20",
        id: "b35aee0b-525b-4b31-b3fa-38bf11daa913",
      }),
    ).toString("base64url");

    const firstMount = mountList({
      searchParams: `?view=${missing}&filter=NOT_JSON&sort=createdAt:desc&columns=phone&after=${fallbackCursor}`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByText(
      "This view is private or was deleted. Showing Active churches.",
    );
    expect(screen.queryByText(/filters from the link/i)).toBeNull();
    expect(screen.queryByRole("columnheader", { name: /Phone/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show earlier records" }),
    ).toBeNull();

    const lastPartyCall = firstMount.fetchMock.mock.calls.findLast(([path]) =>
      path.includes("/parties?"),
    );

    const sent = new URL(lastPartyCall?.[0] ?? "", location.origin)
      .searchParams;

    expect(sent.get("filter")).toBe(
      JSON.stringify(activeChurches.definition.filters),
    );
    expect(sent.get("sort")).toBe("name");
    expect(sent.get("dir")).toBe("asc");
    expect(sent.has("after")).toBe(false);
    firstMount.unmount();
    getQueryClient().clear();

    const secondMount = mountList({
      searchParams: `?view=${ownChurches.id.toUpperCase()}&filter=NOT_JSON`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    await screen.findByText(
      "The filters in this link can't be read. Showing My district.",
    );
    expect(sessionStorage).toHaveLength(0);
    secondMount.unmount();
  });

  it("keeps columns as differences across 820px and 1440px, lets the sorted column be hidden and removes Table columns on phone", async () => {
    panelWidth = 820;

    const firstMount = mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    expect(screen.queryByRole("columnheader", { name: /Email/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Phone" }),
    );
    await screen.findByText("Changed");
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("columns")).toBe(
      "phone",
    );

    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Phone" }),
    );
    await waitFor(() => expect(screen.queryByText("Changed")).toBeNull());
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.has("columns")).toBe(
      false,
    );

    panelWidth = 1440;
    act(() => {
      for (const notify of resizeListeners) {
        notify([]);
      }
    });
    await screen.findByRole("columnheader", { name: /Email/ });
    firstMount.unmount();
    getQueryClient().clear();

    const secondMount = mountList({
      searchParams: `?view=${recentChurches.id}`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*Recently changed/ });
    await screen.findByRole("columnheader", { name: /Updated/ });
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Updated" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("columnheader", { name: /Updated/ }),
      ).toBeNull(),
    );
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("columns")).toBe(
      "-lastTouchAt",
    );
    secondMount.unmount();
    getQueryClient().clear();

    vi.stubGlobal("innerWidth", 390);
    mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async () => Response.json(baseChoices),
    });
    await screen.findByRole("button", { name: /List views.*Active churches/ });
    expect(screen.queryByRole("button", { name: "Table columns" })).toBeNull();
  });

  it("shows outcomes beside link notices, clears them on change, scopes dialog errors and keeps focus off body", async () => {
    const missing = "11111111-2222-4333-8444-555555555555";

    const firstMount = mountList({
      searchParams: `?view=${missing}&filter=${encodeURIComponent('{"and":[]}')}`,
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          return Response.json({ ok: true });
        }

        return Response.json({
          ...baseChoices,
          userDefaultViewId: null,
          tenantDefaultViewId: null,
          defaultViewId: activeChurches.id,
        });
      },
    });

    await screen.findByText(
      "This view is private or was deleted. Showing the filters from the link.",
    );
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Make my default" }),
    );
    await screen.findByText("Your default was saved.");
    expect(
      screen.getByText(
        "This view is private or was deleted. Showing the filters from the link.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() =>
      expect(screen.queryByText("Your default was saved.")).toBeNull(),
    );
    expect(document.activeElement).toBe(trigger());
    firstMount.unmount();
    getQueryClient().clear();

    let outsideAlertCount = 0;

    const observer = new MutationObserver(() => {
      for (const alert of document.querySelectorAll('[role="alert"]')) {
        if (!alert.closest('[role="dialog"]')) {
          outsideAlertCount += 1;
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });

    try {
      let currentOwn = ownChurches;

      const secondMount = mountList({
        searchParams: `?view=${ownChurches.id}`,
        preferences: async (_path, init) => {
          if (init?.method === "POST") {
            return Response.json(
              {
                code: "view_name_taken",
                error: "You already have a view with this name.",
              },
              { status: 409 },
            );
          }

          if (init?.method === "PUT") {
            currentOwn = {
              ...ownChurches,
              updatedAt: "2026-01-06T04:00:00.000000Z",
              definition: { ...ownChurches.definition, filters: { and: [] } },
            };

            return Response.json({ ok: true, view: currentOwn });
          }

          return Response.json({
            ...baseChoices,
            views: [activeChurches, recentChurches, currentOwn],
          });
        },
      });

      await screen.findByRole("button", { name: /List views.*My district/ });

      fireEvent.click(
        screen.getByRole("button", { name: /Remove Status: Active/ }),
      );
      const saveBtn = await screen.findByRole("button", { name: "Save" });
      saveBtn.focus();
      fireEvent.click(saveBtn);
      await screen.findByText("View saved.");
      expect(document.activeElement).toBe(trigger());

      fireEvent.click(trigger());
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Save as new" }),
      );
      const input = await screen.findByRole("textbox", { name: "View name" });
      fireEvent.change(input, { target: { value: "My district" } });

      const submitBtn = within(screen.getByRole("dialog")).getByRole("button", {
        name: "Save",
      });

      submitBtn.focus();
      fireEvent.click(submitBtn);
      await within(screen.getByRole("dialog")).findByText(
        "You already have a view with this name.",
      );
      expect(document.activeElement).not.toBe(document.body);

      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(outsideAlertCount).toBe(0);
      secondMount.unmount();
    } finally {
      observer.disconnect();
    }
  });

  it("closes Rename and shows link notice when another tab deleted the view, treats already-deleted Delete as success, and hides 403 capability names", async () => {
    let deletedInOtherTab = false;

    const firstMount = mountList({
      searchParams: `?view=${ownChurches.id}&filter=${encodeURIComponent(JSON.stringify(ownChurches.definition.filters))}&sort=lastTouchAt:desc`,
      preferences: async (_path, init) => {
        if (init?.method === "PUT") {
          deletedInOtherTab = true;

          return Response.json({ code: "view_changed" }, { status: 409 });
        }

        return Response.json({
          ...baseChoices,
          views: deletedInOtherTab
            ? [activeChurches, recentChurches]
            : [activeChurches, recentChurches, ownChurches],
          userDefaultViewId: deletedInOtherTab ? null : ownChurches.id,
          defaultViewId: deletedInOtherTab ? recentChurches.id : ownChurches.id,
        });
      },
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "Renamed" } },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Rename",
      }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByText(
      "This view is private or was deleted. Showing the filters from the link.",
    );
    expect(screen.getByRole("button", { name: "Save as new" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    firstMount.unmount();
    getQueryClient().clear();

    const secondMount = mountList({
      searchParams: `?view=${ownChurches.id}`,
      preferences: async (_path, init) => {
        if (init?.method === "DELETE") {
          return Response.json({ code: "view_changed" }, { status: 409 });
        }

        return Response.json(baseChoices);
      },
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    await screen.findByText("View deleted.");
    secondMount.unmount();
    getQueryClient().clear();

    let reads = 0;

    mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async (path, init) => {
        if (init?.method === "PUT" && path.includes("/tenant-default")) {
          return Response.json(
            {
              error:
                "Forbidden: requires crm.gift_history.manage_view_defaults",
            },
            { status: 403 },
          );
        }

        reads += 1;

        return Response.json({
          ...baseChoices,
          tenantDefaultViewId: null,
          canManageTenantDefaults: reads === 1,
        });
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Use for everyone/ }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("You can't choose the view for everyone.");
    expect(alert.textContent).not.toContain("manage_view_defaults");
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  it("requests active records once on /crm, uses Clear filters, sets dir=auto, scrolls 100 own views, shows 400 filter-too-long error and keeps list usable on 503", async () => {
    const pendingViews = Promise.withResolvers<Response>();

    const firstMount = mountList({
      scope: "all",
      preferences: async () => await pendingViews.promise,
    });

    await screen.findByRole("button", { name: "Ada" });

    const partyCalls = firstMount.fetchMock.mock.calls.filter(([path]) =>
      path.includes("/parties?"),
    );

    expect(partyCalls).toHaveLength(1);
    expect(
      new URL(partyCalls[0]?.[0] ?? "", location.origin).searchParams.get(
        "filter",
      ),
    ).toBe(
      JSON.stringify({
        and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
      }),
    );
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();

    await act(async () => {
      pendingViews.resolve(
        Response.json({
          ...baseChoices,
          tableId: "crm.records",
          defaultViewId: activeChurches.id,
          userDefaultViewId: null,
          tenantDefaultViewId: null,
          views: [
            { ...activeChurches, name: "Active records" },
            ...Array.from({ length: 100 }, (_, i) => ({
              ...ownChurches,
              id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
              name: `View ${String(i + 1).padStart(3, "0")}`,
            })),
          ],
        }),
      );
    });

    await screen.findByRole("button", { name: /List views.*Active records/ });
    expect(
      firstMount.fetchMock.mock.calls.filter(([path]) =>
        path.includes("/parties?"),
      ),
    ).toHaveLength(1);
    expect(trigger().querySelector('[dir="auto"]')?.textContent).toBe(
      "Active records",
    );

    fireEvent.click(trigger());

    const myViewItem = await screen.findByRole("menuitemradio", {
      name: "View 001",
    });

    expect(myViewItem.closest(".overflow-y-auto")).not.toBeNull();
    firstMount.unmount();
    getQueryClient().clear();

    const secondMount = mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async (_path, init) => {
        if (init?.method === "POST") {
          return Response.json(
            {
              error:
                "This view has too many filter values to save. Remove some and try again.",
            },
            { status: 400 },
          );
        }

        return Response.json(baseChoices);
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save as new" }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "Huge filter" } },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );
    await within(screen.getByRole("dialog")).findByText(
      "This view has too many filter values to save. Remove some and try again.",
    );
    secondMount.unmount();
    getQueryClient().clear();

    const thirdMount = mountList({
      searchParams: `?view=${recentChurches.id}`,
      preferences: async () => Response.json({}, { status: 503 }),
    });

    await screen.findByText(
      "Couldn't load the view in this link. Showing active records.",
    );
    expect(screen.getByRole("button", { name: "Retry views" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ada" })).toBeTruthy();
    thirdMount.unmount();
    getQueryClient().clear();

    mountList({
      searchParams: "",
      preferences: async () => Response.json({}, { status: 503 }),
    });
    await screen.findByText("Couldn't load views.");
    expect(screen.getByRole("button", { name: "Retry views" })).toBeTruthy();
  });

  it("opens an owner's stale private link with today's saved view, preserves edited=1 on reload, and shows the link copy to a colleague", async () => {
    const staleFilter = JSON.stringify({ and: [] });
    const savedFilter = JSON.stringify(ownChurches.definition.filters);

    const ownerStale = mountList({
      searchParams: `?view=${ownChurches.id}&filter=${encodeURIComponent(staleFilter)}&sort=name:asc`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(screen.queryByText("Changed")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Remove Status: Active/ }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(new URLSearchParams(location.search).get("filter")).toBe(
        savedFilter,
      ),
    );
    expect(window.history.state).toEqual({ __NA: true });
    expect(onUrlUpdate).not.toHaveBeenCalled();
    ownerStale.unmount();
    getQueryClient().clear();
    onUrlUpdate.mockClear();

    const ownerEdited = mountList({
      searchParams: `?view=${ownChurches.id}&filter=${encodeURIComponent(staleFilter)}&sort=name:asc&edited=1`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    await screen.findByText("Changed");
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();
    ownerEdited.unmount();
    getQueryClient().clear();

    const colleague = mountList({
      searchParams: `?view=${ownChurches.id}&filter=${encodeURIComponent(staleFilter)}&sort=name:asc&edited=1`,
      preferences: async () =>
        Response.json({
          ...baseChoices,
          views: [activeChurches, recentChurches],
          userDefaultViewId: null,
          defaultViewId: recentChurches.id,
        }),
    });

    await screen.findByText(
      "This view is private or was deleted. Showing the filters from the link.",
    );
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();

    const colleagueCall = colleague.fetchMock.mock.calls.findLast(([path]) =>
      path.includes("/parties?"),
    );

    expect(
      new URL(colleagueCall?.[0] ?? "", location.origin).searchParams.get(
        "filter",
      ),
    ).toBe(staleFilter);
    colleague.unmount();
    getQueryClient().clear();

    mountList({
      searchParams: `?filter=${encodeURIComponent(staleFilter)}`,
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    await screen.findByText("Changed");
    expect(
      screen.queryByRole("button", { name: /Remove Status: Active/ }),
    ).toBeNull();
  });

  it("never writes the address on plain load or when re-picking the current view, closes dialogs while views refetch slowly, and resets window history on view switch", async () => {
    const plain = mountList({
      searchParams: "",
      preferences: async () => Response.json(baseChoices),
    });

    await screen.findByRole("button", { name: /List views.*My district/ });
    expect(onUrlUpdate).not.toHaveBeenCalled();

    fireEvent.click(trigger());
    expect(
      screen.queryByRole("menuitem", { name: /Use for everyone/ }),
    ).toBeNull();
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /My district/ }),
    );
    expect(onUrlUpdate).not.toHaveBeenCalled();

    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Clear my default" }),
    );
    await screen.findByText("Your default was cleared.");
    expect(document.activeElement).not.toBe(document.body);

    const clearCall = plain.fetchMock.mock.calls.find(
      ([path, init]) =>
        path === "/api/admin/crm/table-preferences" && init?.method === "PUT",
    );

    expect(JSON.parse(z.string().parse(clearCall?.[1]?.body))).toEqual({
      tableId: "crm.churches",
      activeViewId: null,
    });
    plain.unmount();
    getQueryClient().clear();
    onUrlUpdate.mockClear();

    const stalledRefetch = Promise.withResolvers<Response>();
    let createdYet = false;

    const slowRead = mountList({
      searchParams: `?view=${activeChurches.id}`,
      preferences: async (_path, init) => {
        if (init?.method === "POST") {
          createdYet = true;

          return Response.json({
            view: {
              ...ownChurches,
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              name: "Fast close",
            },
          });
        }

        if (createdYet) {
          return await stalledRefetch.promise;
        }

        return Response.json(baseChoices);
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save as new" }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", { name: "View name" }),
      { target: { value: "Fast close" } },
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: /List views.*Fast close/ });
    slowRead.unmount();
    getQueryClient().clear();
    onUrlUpdate.mockClear();

    const secondWindowCursor = Buffer.from(
      JSON.stringify({
        scope: "churches",
        field: "name",
        direction: "asc",
        value: "Row 20",
        id: "b35aee0b-525b-4b31-b3fa-38bf11daa913",
      }),
    ).toString("base64url");

    const { fetchMock } = mountList({
      searchParams: `?view=${activeChurches.id}&q=grace&after=${secondWindowCursor}`,
      preferences: async (_path, init) => {
        if (init?.method === "DELETE") {
          return Response.json({ ok: true });
        }

        return Response.json(baseChoices);
      },
    });

    await screen.findByRole("button", { name: /List views.*Active churches/ });
    await screen.findByRole("button", { name: "Show earlier records" });
    onUrlUpdate.mockClear();
    fireEvent.click(trigger());
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /My district/ }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Show earlier records" }),
      ).toBeNull(),
    );
    expect(onUrlUpdate).toHaveBeenCalledOnce();
    expect(onUrlUpdate.mock.calls[0]?.[0].options.history).toBe("push");
    expect(onUrlUpdate.mock.calls[0]?.[0].searchParams.get("q")).toBe("grace");
    expect(onUrlUpdate.mock.calls[0]?.[0].searchParams.has("after")).toBe(
      false,
    );
    expect(onUrlUpdate.mock.calls[0]?.[0].searchParams.get("filter")).toBe(
      JSON.stringify(ownChurches.definition.filters),
    );

    fireEvent.click(trigger());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    ).toHaveLength(0);
    expect(screen.getByRole("dialog").textContent).toContain("Delete view?");
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE")?.[0],
      ).toBe(
        `/api/admin/crm/table-preferences/views/${ownChurches.id}?tableId=crm.churches`,
      ),
    );
  });
});
