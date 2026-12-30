// @vitest-environment jsdom

import { StudioStarterFamilies } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-templates";
import { PAGE_FAMILIES } from "../../../../apps/admin/src/cms/page-family";

import { isDeepStrictEqual } from "node:util";
import NextLink from "next/link";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import {
  afterEach,
  assert,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  AuthProvider,
  ConfigProvider,
  PreferencesProvider,
  RouterAdapterContext,
  ServerFunctionsProvider,
  usePreferences,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { dashboardRequest } from "./web-studio-dashboard-payload";
import { TemplateGalleryView } from "../../../../apps/admin/src/cms-ui/web-studio/flows/TemplateGalleryView";

const fixture = { search: "" };

const { payload, i18n } = await dashboardRequest();

const config = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

const user = {
  id: 1,
  collection: config.admin.user,
  email: "editor@example.test",
};

const pathname = "/web-studio/templates";

function SeedNavigation() {
  const { syncPreference } = usePreferences();

  useEffect(() => {
    syncPreference("web-studio.navCollapsed", null);
  }, [syncPreference]);

  return null;
}

const navigate = vi.fn((): never => {
  throw new Error("Unexpected gallery navigation");
});

const fetchMock = vi.fn(async (): Promise<Response> => {
  throw new Error("Unexpected gallery fetch");
});

const recentQuery = {
  name: "get-activity-widget-docs",
  args: { type: "recents", limit: 5, page: 1, excludedCollections: [] },
};

const recentDocs = vi.fn(async (call: unknown) => {
  if (!isDeepStrictEqual(call, recentQuery)) {
    throw new Error("Unexpected gallery server function");
  }

  return { items: [], page: 1, totalDocs: 0 };
});

async function renderGallery(
  families: readonly (typeof PAGE_FAMILIES)[number][] = PAGE_FAMILIES,
) {
  const searchParams = new URLSearchParams(fixture.search);

  const session = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/users/me");
    expect(init?.method ?? "GET").toBe("GET");

    return Response.json({ user });
  });

  vi.stubGlobal("fetch", session);

  const { rerender } = await act(async () =>
    render(<SeedNavigation />, {
      wrapper: ({ children }) => (
        <RouterAdapterContext
          value={{
            Link: NextLink,
            pathname,
            params: {},
            searchParams,
            router: {
              back: navigate,
              push: navigate,
              replace: navigate,
              refresh: navigate,
            },
          }}
        >
          <ConfigProvider
            config={{
              ...config,
              collections: [],
              admin: {
                ...config.admin,
                routes: {
                  ...config.admin.routes,
                  account: "/account",
                  logout: "/logout",
                },
              },
              routes: { ...config.routes, admin: "/web-studio" },
            }}
          >
            <ServerFunctionsProvider serverFunction={recentDocs}>
              <AuthProvider user={user}>
                <PreferencesProvider>{children}</PreferencesProvider>
              </AuthProvider>
            </ServerFunctionsProvider>
          </ConfigProvider>
        </RouterAdapterContext>
      ),
    }),
  );

  expect(session).toHaveBeenCalledOnce();
  expect(session.mock.settledResults).toEqual([
    expect.objectContaining({ type: "fulfilled" }),
  ]);
  onTestFinished(() => {
    expect(navigate).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recentDocs).toHaveBeenCalledExactlyOnceWith(recentQuery);
    expect(
      recentDocs.mock.settledResults.map((outcome) => outcome.type),
    ).toEqual(["fulfilled"]);
  });
  vi.stubGlobal("fetch", fetchMock);
  rerender(
    <PathnameContext value={pathname}>
      <SearchParamsContext value={searchParams}>
        <StudioStarterFamilies families={families}>
          <TemplateGalleryView />
        </StudioStarterFamilies>
      </SearchParamsContext>
    </PathnameContext>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fixture.search = "";
});

describe("the starter gallery (D-18: WP6 part 2b replaces the page-templates collection, its thumbnails and New template with four starters in code)", () => {
  it("offers only Page and Article without confirmed owner contracts", async () => {
    await renderGallery(["standard", "article"]);
    expect(
      screen
        .getAllByRole("article")
        .map((card) => within(card).getByRole("heading").textContent),
    ).toEqual(["Page", "Article"]);
    expect(
      screen.queryByRole("link", { name: /giving page|project page/i }),
    ).toBeNull();
  });

  it("lists the four starters as cards that start New page with the matching starter, loading nothing", async () => {
    await renderGallery();
    const cards = screen.getAllByRole("article");
    expect(
      cards.map((card) => within(card).getByRole("heading").textContent),
    ).toEqual(["Page", "Article", "Missionary giving page", "Project page"]);
    expect(
      cards.map((card) =>
        within(card)
          .getByRole("link", { name: /Use template/ })
          .getAttribute("href"),
      ),
    ).toEqual([
      "/web-studio/pages/new-from-template?template=standard",
      "/web-studio/pages/new-from-template?template=article",
      "/web-studio/pages/new-from-template?template=missionary-giving",
      "/web-studio/pages/new-from-template?template=project",
    ]);
    expect(screen.queryByRole("link", { name: /New template/ })).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("filters by page type with named links that keep the missionary context", async () => {
    fixture.search = "family=missionary&missionaryId=m-1";
    await renderGallery();
    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(1);
    const card1 = cards[0];
    assert.isDefined(card1);
    expect(
      within(card1)
        .getByRole("link", { name: /Use template/ })
        .getAttribute("href"),
    ).toBe(
      "/web-studio/pages/new-from-template?template=missionary-giving&missionaryId=m-1",
    );
    const filter = screen.getByRole("navigation", { name: "Page type" });
    const giving = within(filter).getByRole("link", { name: "Giving page" });
    expect(giving.getAttribute("aria-current")).toBe("page");
    expect(
      within(filter).getByRole("link", { name: "All" }).getAttribute("href"),
    ).toBe("/web-studio/templates?missionaryId=m-1");
    expect(
      within(filter)
        .getByRole("link", { name: "Project page" })
        .getAttribute("href"),
    ).toBe("/web-studio/templates?family=project&missionaryId=m-1");
  });

  it("says so, and offers every starter, when a filter matches none", async () => {
    fixture.search = "family=ministry_update";
    await renderGallery();
    expect(screen.queryAllByRole("article")).toEqual([]);
    expect(screen.getByText("No templates yet")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Show all templates" })
        .getAttribute("href"),
    ).toBe("/web-studio/templates");
  });
});
