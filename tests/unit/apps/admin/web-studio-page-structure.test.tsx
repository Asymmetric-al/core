// @vitest-environment jsdom

import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import NextLink from "next/link";
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ConfigProvider,
  RouterAdapterContext,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { dashboardRequest } from "./web-studio-dashboard-payload";
import {
  fetchSitePageOrders,
  fetchSitePages,
  SITE_PAGES_QUERY_KEY,
  SITE_PAGE_ORDERS_QUERY_KEY,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages";
import { MovePageDialog } from "../../../../apps/admin/src/cms-ui/web-studio/pages/list/MovePageDialog";
import {
  PageStructureList,
  PageStructureWorkspace,
} from "../../../../apps/admin/src/cms-ui/web-studio/pages/list/PageStructureView";
import { buildPageTree } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model";

import type { SitePageSummary } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model";

configure({ asyncUtilTimeout: 10_000 });

const TEAM_PAGE: SitePageSummary = {
  id: "p-team",
  title: "Team",
  slug: "team",
  family: "standard",
  parentPage: "p-about",
  updatedAt: "2026-12-01T00:00:00.000Z",
  position: 0,
};

const reports = Array.from({ length: 150 }, (_, index) => ({
  ...TEAM_PAGE,
  id: String(index),
  title: `Report ${String(index + 1).padStart(3, "0")}`,
  slug: `report-${index + 1}`,
  parentPage: null,
}));

const PAGES: readonly SitePageSummary[] = [
  {
    id: "p-home",
    title: "Home",
    slug: "home",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-about",
    title: "About",
    slug: "about",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    position: 1,
  },
  {
    id: "p-who",
    title: "Who we are",
    slug: "who-we-are",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    position: 2,
  },
  TEAM_PAGE,
  {
    id: "p-board",
    title: "Board",
    slug: "board",
    family: "standard",
    parentPage: "p-about",
    updatedAt: "2026-12-01T00:00:00.000Z",
    position: 1,
  },
];

function waitForFocusFrames() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("buildPageTree", () => {
  it("orders siblings by saved position with nested addresses derived from one helper", () => {
    const roots = buildPageTree(
      PAGES,
      new Map([
        ["p-who", 0],
        ["p-about", 1],
      ]),
    );

    expect(roots.map((node) => node.id)).toEqual([
      "p-who",
      "p-about",
      "p-home",
    ]);
    const about = roots.find((node) => node.id === "p-about");
    expect(about?.address).toBe("/about");
    expect(about?.children.map((child) => child.address)).toEqual([
      "/about/team",
      "/about/board",
    ]);
  });
});

describe("PageStructureWorkspace", () => {
  function unexpectedNavigation(): never {
    throw new Error("Opening the action menu must keep the page tree open.");
  }

  async function renderWorkspace(client: QueryClient, api = "/api") {
    const { payload, i18n } = await dashboardRequest();

    const config = createClientConfig({
      config: payload.config,
      i18n,
      importMap: {},
      user: true,
    });

    return render(
      <RouterAdapterContext
        value={{
          Link: NextLink,
          pathname: "/web-studio/collections/pages",
          params: {},
          searchParams: new URLSearchParams(),
          router: {
            back: unexpectedNavigation,
            push: unexpectedNavigation,
            replace: unexpectedNavigation,
            refresh: unexpectedNavigation,
          },
        }}
      >
        <ConfigProvider
          config={{
            ...config,
            serverURL: "",
            routes: { ...config.routes, api, admin: "/web-studio" },
          }}
        >
          <QueryClientProvider client={client}>
            <PageStructureWorkspace />
          </QueryClientProvider>
        </ConfigProvider>
      </RouterAdapterContext>,
    );
  }

  it.each(["click", "Enter"])(
    "opens the first row menu by %s without repeatedly rendering a flat tree",
    async (action) => {
      const { payload, i18n } = await dashboardRequest();

      const config = createClientConfig({
        config: payload.config,
        i18n,
        importMap: {},
        user: true,
      });

      const client = new QueryClient({
        defaultOptions: { queries: { refetchOnMount: false, retry: false } },
      });

      const api = "/api";
      const site = "main";

      client.setQueryData(
        ["web-studio", "sites", api],
        [{ id: site, label: "Main" }],
      );
      client.setQueryData(
        [...SITE_PAGES_QUERY_KEY, api, site],
        PAGES.filter((page) => !page.parentPage),
      );
      client.setQueryData(
        [...SITE_PAGE_ORDERS_QUERY_KEY, api, site],
        new Map(),
      );

      let renders = 0;

      function countRenders() {
        renders += 1;

        if (renders > 20) {
          throw new Error(
            "The page structure kept rendering without any changes.",
          );
        }
      }

      render(
        <RouterAdapterContext
          value={{
            Link: NextLink,
            pathname: "/web-studio/collections/pages",
            params: {},
            searchParams: new URLSearchParams(),
            router: {
              back: unexpectedNavigation,
              push: unexpectedNavigation,
              replace: unexpectedNavigation,
              refresh: unexpectedNavigation,
            },
          }}
        >
          <ConfigProvider
            config={{
              ...config,
              serverURL: "",
              routes: { ...config.routes, api, admin: "/web-studio" },
            }}
          >
            <QueryClientProvider client={client}>
              <Profiler id="structure" onRender={countRenders}>
                <PageStructureWorkspace />
              </Profiler>
            </QueryClientProvider>
          </ConfigProvider>
        </RouterAdapterContext>,
      );

      const trigger = screen.getByRole("button", { name: "Actions for About" });

      trigger.focus();

      if (action === "Enter") {
        const activate = fireEvent.keyDown(trigger, {
          key: "Enter",
          code: "Enter",
        });

        if (activate) {
          fireEvent.click(trigger, { detail: 0 });
        }

        fireEvent.keyUp(trigger, { key: "Enter", code: "Enter" });
      } else {
        fireEvent.click(trigger);
      }

      const menu = await screen.findByRole("menu");

      expect(
        within(menu).getByRole("menuitem", { name: "Move page…" }),
      ).toBeTruthy();
      expect(screen.getByText("/about")).toBeTruthy();
    },
  );

  it("leaves the keyboard alone after a person blurs the retry button", async () => {
    const recovered = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockReturnValueOnce(recovered.promise);

    await renderWorkspace(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    retry.blur();
    recovered.resolve(Response.json({ sites: [] }));
    await screen.findByText(
      "This organization has no website in Web Studio yet.",
    );
    await waitForFocusFrames();
    expect(document.activeElement).toBe(document.body);
  });

  it("hands the website retry to the structure when the website list recovers", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ sites: [] }));

    await renderWorkspace(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByText(
      "This organization has no website in Web Studio yet.",
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Page structure",
      ),
    );
  });

  it("shows an empty state instead of loading forever when the organization has no websites", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { refetchOnMount: false, retry: false } },
    });

    client.setQueryData(["web-studio", "sites", "/api"], []);
    await renderWorkspace(client);

    expect(
      screen.getByText("This organization has no website in Web Studio yet."),
    ).toBeTruthy();
    expect(screen.queryByText("Loading page structure…")).toBeNull();
  });

  it("requests a unique sort for every batch of pages and saved positions", async () => {
    const sorts: (string | null)[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = input instanceof Request ? input.url : input;
      const url = new URL(path, "https://admin.example.org");
      const hasNextPage = url.searchParams.get("page") === "1";
      sorts.push(url.searchParams.get("sort"));

      return Response.json({
        docs: [],
        hasNextPage,
        nextPage: hasNextPage ? 2 : null,
      });
    });

    const site = { apiRoute: "/web-studio/api", siteId: "site-a" };

    await fetchSitePages(site);
    await fetchSitePageOrders(site);

    expect(sorts).toEqual(["-createdAt,id", "-createdAt,id", "id", "id"]);
  });

  it.each([
    { reason: "missing rows", data: { hasNextPage: false } },
    {
      reason: "missing position",
      data: { docs: [{ id: "o-1", page: "p-who" }], hasNextPage: false },
    },
    {
      reason: "missing page",
      data: { docs: [{ id: "o-1", position: 0 }], hasNextPage: false },
    },
    {
      reason: "broken pagination",
      data: { docs: [], hasNextPage: true, nextPage: 1 },
    },
  ])("rejects an incomplete order with $reason", async ({ data }) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(data));
    await expect(
      fetchSitePageOrders({
        apiRoute: "/web-studio/api",
        siteId: "11111111-1111-4111-8111-111111111111",
      }),
    ).rejects.toThrow("Couldn’t load the page order.");
  });

  it("waits for page orders, refuses reordering on a 503 order read, and lets staff retry", async () => {
    const siteId = "11111111-1111-4111-8111-111111111111";
    const ordersDeferred = Promise.withResolvers<Response>();
    let orderAttempts = 0;

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : String(input);

        if (url.includes("/web-studio/sites")) {
          return Response.json({ sites: [{ id: siteId, label: "Main" }] });
        }

        if (url.includes("/pages?")) {
          return Response.json({
            docs: PAGES.filter((page) => !page.parentPage),
            hasNextPage: false,
            nextPage: null,
          });
        }

        if (url.includes("/page-orders?")) {
          orderAttempts += 1;

          if (orderAttempts === 1) {
            return await ordersDeferred.promise;
          }

          return Response.json({
            docs: [
              { id: "o-1", page: "p-who", position: 0 },
              { id: "o-2", page: "p-about", position: 1 },
            ],
            hasNextPage: false,
            nextPage: null,
          });
        }

        return Response.json({ states: {}, visibility: {}, paths: {} });
      });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);

    expect(screen.getByText("Loading page structure…")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Actions for About" }),
    ).toBeNull();

    ordersDeferred.resolve(
      Response.json({ error: "unavailable" }, { status: 503 }),
    );

    await expect(
      screen.findByText("Couldn’t load the page structure."),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Actions for About" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        (input instanceof Request ? input.url : String(input)).includes(
          "/web-studio/page-order",
        ),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await expect(
      screen.findByRole("button", { name: "Actions for About" }),
    ).resolves.toBeTruthy();
  });

  it.each([
    { remains: true, named: false },
    { remains: false, named: false },
    { remains: true, named: true },
    { remains: false, named: true },
  ])(
    "reloads a conflicting order and restores focus (row remains $remains, named position $named)",
    async ({ remains, named }) => {
      const siteId = "11111111-1111-4111-8111-111111111111";
      const refreshDeferred = Promise.withResolvers<Response>();
      let orderFetches = 0;
      let pageFetches = 0;
      let postCount = 0;
      let requestBody: unknown;

      const flatPages = PAGES.filter((page) => !page.parentPage);

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);

        if (url.includes("/web-studio/sites")) {
          return Response.json({ sites: [{ id: siteId, label: "Main" }] });
        }

        if (url.includes("/pages?")) {
          pageFetches += 1;

          return Response.json({
            docs:
              remains || pageFetches === 1
                ? flatPages
                : flatPages.filter((page) => page.id !== "p-who"),
            hasNextPage: false,
            nextPage: null,
          });
        }

        if (url.includes("/page-orders?")) {
          orderFetches += 1;

          if (orderFetches === 2) {
            return await refreshDeferred.promise;
          }

          return Response.json({
            docs: [
              { id: "o-home", page: "p-home", position: 0 },
              { id: "o-about", page: "p-about", position: 1 },
              { id: "o-who", page: "p-who", position: 2 },
            ],
            hasNextPage: false,
            nextPage: null,
          });
        }

        if (url.includes("/web-studio/page-order") && init?.method === "POST") {
          postCount += 1;
          requestBody = JSON.parse(z.string().parse(init.body));

          if (postCount === 1) {
            return Response.json({ positions: { "p-who": 1, "p-about": 2 } });
          }

          return Response.json(
            {
              error:
                "Somebody else changed these pages. Check the order, then move the page again.",
            },
            { status: 409 },
          );
        }

        return Response.json({ states: {}, visibility: {}, paths: {} });
      });

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      await renderWorkspace(client);

      const whoTrigger = await screen.findByRole("button", {
        name: "Actions for Who we are",
      });

      fireEvent.click(whoTrigger);
      fireEvent.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", {
          name: "Move up",
        }),
      );

      await waitFor(() => expect(orderFetches).toBe(2));

      fireEvent.click(whoTrigger);
      const secondMenu = await screen.findByRole("menu");

      expect(
        within(secondMenu)
          .getByRole("menuitem", { name: "Move up" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(postCount).toBe(1);
      expect(requestBody).toEqual({
        siteId,
        parentPage: null,
        pages: [
          { id: "p-home", position: 0 },
          { id: "p-who", position: 2 },
          { id: "p-about", position: 1 },
        ],
      });

      refreshDeferred.resolve(
        Response.json({
          docs: [
            { id: "o-home", page: "p-home", position: 0 },
            { id: "o-who", page: "p-who", position: 1 },
            { id: "o-about", page: "p-about", position: 2 },
          ],
          hasNextPage: false,
          nextPage: null,
        }),
      );

      await waitFor(() =>
        expect(
          within(secondMenu)
            .getByRole("menuitem", { name: "Move up" })
            .getAttribute("aria-disabled"),
        ).not.toBe("true"),
      );
      await waitForFocusFrames();

      const pagesBeforeMismatch = pageFetches;

      if (named) {
        fireEvent.click(
          within(secondMenu).getByRole("menuitem", { name: "Move before…" }),
        );
        fireEvent.click(
          within(await screen.findByRole("dialog")).getByRole("button", {
            name: /Home/,
          }),
        );
      } else {
        fireEvent.click(
          within(secondMenu).getByRole("menuitem", { name: "Move up" }),
        );
      }

      await expect(
        screen.findByText(
          "Somebody else changed these pages. Check the order, then move the page again.",
        ),
      ).resolves.toBeTruthy();
      await waitFor(() =>
        expect(pageFetches).toBeGreaterThan(pagesBeforeMismatch),
      );
      await waitFor(() => expect(orderFetches).toBe(3));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          remains
            ? whoTrigger
            : within(
                screen.getByRole("group", { name: "Page structure" }),
              ).getByRole("alert"),
        ),
      );
    },
  );

  const conflict = "Somebody else changed these pages.";

  async function openActions(title: string) {
    fireEvent.click(
      await screen.findByRole("button", { name: `Actions for ${title}` }),
    );

    return within(await screen.findByRole("menu"));
  }

  async function chooseAction(title: string, name: string) {
    const menu = await openActions(title);
    fireEvent.click(menu.getByRole("menuitem", { name }));
    await waitForFocusFrames();
  }

  it("checks publication once for at most 100 rows after typing on a 2,000-page site", async () => {
    const id = (number: number) =>
      `10000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

    const pages = [
      { id: id(0), title: "Home", slug: "home", parentPage: null },
      ...Array.from({ length: 25 }, (_, i) => ({
        id: id(i + 1),
        title: `Group ${i}`,
        slug: `group-${i}`,
        parentPage: id(0),
      })),
      ...Array.from({ length: 1974 }, (_, i) => ({
        id: id(i + 26),
        title: `${"xyz".slice(0, Math.max(0, 10 - (i % 79)))} Page ${i}`,
        slug: `page-${i}`,
        parentPage: id(1 + Math.floor(i / 79)),
      })),
    ];

    const batches: number[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );

      if (url.pathname.endsWith("/sites")) {
        return Response.json({ sites: [{ id: "main", label: "Main" }] });
      }

      if (url.pathname.endsWith("/pages")) {
        const page = Number(url.searchParams.get("page"));

        return Response.json({
          docs: pages.slice((page - 1) * 100, page * 100),
          hasNextPage: page < 20,
          nextPage: page + 1,
        });
      }

      if (url.pathname.endsWith("/page-orders")) {
        return Response.json({ docs: [], hasNextPage: false });
      }

      if (url.pathname.endsWith("/page-publication")) {
        batches.push(url.searchParams.get("ids")?.split(",").length ?? 0);
      }

      return Response.json({ states: {}, paths: {}, visibility: {} });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);
    const search = await screen.findByRole("searchbox");
    await waitFor(() => expect(batches).toEqual([26]));
    batches.length = 0;

    for (const value of ["x", "xy", "xyz"]) {
      fireEvent.change(search, { target: { value } });
    }

    expect(batches).toHaveLength(0);
    await screen.findByText("200 pages found");
    await waitFor(() => expect(batches).toEqual([100]));
    expect(screen.getAllByRole("link")).toHaveLength(100);
    expect(screen.getByText("112 remaining")).toBeTruthy();

    const next = screen.getByRole("button", { name: "Next results" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() => expect(batches).toEqual([100, 100]));
    expect(document.activeElement).toBe(screen.getAllByRole("link")[0]);
    expect(screen.getByText("24 remaining")).toBeTruthy();
    next.focus();
    fireEvent.click(next);
    await waitFor(() => expect(batches).toEqual([100, 100, 28]));
    expect(document.activeElement).toBe(screen.getAllByRole("link")[0]);
    expect(next.getAttribute("aria-disabled")).toBe("true");

    const previous = screen.getByRole("button", { name: "Previous results" });
    previous.focus();
    fireEvent.click(previous);
    expect(screen.getByText("24 remaining")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getAllByRole("link")[0]);
  });

  const busy = "Somebody else is changing the page structure. Try again.";

  const notConfirmed =
    "Couldn’t confirm the new order. This is the order right now.";

  async function reorderUnderTeam(holdRead = false) {
    const reading = Promise.withResolvers<boolean>();
    const secondRead = Promise.withResolvers<Response>();
    const post = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<boolean>();
    let orderReads = 0;
    let otherReads = 0;
    let saved = true;

    const pages = [
      ...PAGES,
      ...["South", "North"].map((title) => ({
        ...TEAM_PAGE,
        id: title.toLowerCase(),
        title,
        slug: title.toLowerCase(),
        parentPage: TEAM_PAGE.id,
      })),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({
          sites: [
            { id: "main", label: "Main" },
            { id: "other", label: "Other" },
          ],
        });
      }

      if (
        url.includes("=other") &&
        (url.includes("/pages?") || url.includes("/page-orders?"))
      ) {
        otherReads += 1;
      }

      if (url.includes("/pages?") && url.includes("=other")) {
        return Response.json({
          docs: [
            { id: "root", title: "Other root" },
            { id: "child", title: "Other child", parentPage: "root" },
            { id: "sibling", title: "Other sibling" },
          ],
          hasNextPage: false,
        });
      }

      if (url.includes("/pages?")) {
        return Response.json({ docs: pages, hasNextPage: false });
      }

      if (url.includes("/page-orders?")) {
        orderReads += 1;

        if (holdRead && orderReads === 2) {
          reading.resolve(true);

          return await secondRead.promise;
        }

        return Response.json({
          docs: pages.map(({ id }, position) => ({
            id,
            page: id,
            position:
              orderReads === 1 || !saved ? position : pages.length - position,
          })),
          hasNextPage: false,
        });
      }

      if (url.includes("/web-studio/page-order") && init?.method === "POST") {
        started.resolve(true);

        return await post.promise;
      }

      return Response.json({ states: {}, paths: {}, visibility: {} });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);
    const search = await screen.findByRole("searchbox");

    expect(screen.queryByText("North")).toBeNull();
    fireEvent.change(search, { target: { value: "north" } });
    await chooseAction("North", "Move up");
    await started.promise;

    const release = () => post.resolve(Response.json({ positions: {} }));

    return {
      search,
      otherReads: () => otherReads,
      release,
      refuse(status: number) {
        saved = false;

        if (status === 0) {
          post.reject(new TypeError("Lost reply"));
        } else {
          post.resolve(
            Response.json(
              { error: status === 503 ? busy : conflict },
              { status },
            ),
          );
        }
      },
      reading: reading.promise,
      finishRead: () =>
        secondRead.resolve(Response.json({ docs: [], hasNextPage: false })),
      finish: async () => {
        release();
        await waitFor(() => {
          expect(orderReads).toBe(2);
          expect(client.isFetching()).toBe(0);
        });
      },
    };
  }

  it("keeps search text and focus after clearing during a reorder under a collapsed parent", async () => {
    const { search, finish } = await reorderUnderTeam();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await finish();

    for (const value of ["d", "do", "donate"]) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByDisplayValue(value)).toBe(search);
    }

    expect(document.activeElement).toBe(search);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.queryByText("North")).toBeNull();
  });

  it("keeps search text and focus when a new query is typed while saving an order", async () => {
    const { search, finish } = await reorderUnderTeam();
    search.focus();
    fireEvent.change(search, { target: { value: "who" } });
    await finish();
    await expect(screen.findByText("Who we are")).resolves.toBeTruthy();
    expect(screen.getByDisplayValue("who")).toBe(search);
    expect(document.activeElement).toBe(search);
  });

  async function chooseWebsite(name = "Other") {
    const website = screen.getByRole("combobox", { name: /^Website/ });
    website.focus();
    fireEvent.keyDown(website, {
      key: "ArrowDown",
      keyCode: 40,
    });
    const option = await screen.findByRole("option", { name });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
  }

  it("keeps the branch closed and the next row focused after clearing search during a read", async () => {
    const pending = await reorderUnderTeam(true);
    pending.release();
    await pending.reading;
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    const row = screen.getByText("About");
    row.focus();
    pending.finishRead();
    await waitForFocusFrames();
    expect(document.activeElement).toBe(row);
    expect(screen.queryByText("North")).toBeNull();
  });

  it.each(["picker", "away"])(
    "speaks the saved order on returning to the same website before the answer (%s)",
    async (place) => {
      const pending = await reorderUnderTeam();
      await chooseWebsite();
      await screen.findByText("Other child");
      await chooseWebsite("Main");
      await screen.findByText("Team");
      const picker = screen.getByRole("combobox", { name: /^Website/ });
      await waitFor(() => expect(document.activeElement).toBe(picker));

      if (place === "away") {
        picker.blur();
      }

      pending.release();
      await waitFor(
        () =>
          expect(
            document.querySelector("[data-ui-sdk-announcer]")?.textContent,
          ).toBe("“North” moved up."),
        { timeout: 5000 },
      );
      expect(screen.queryByText("North")).toBeNull();
      expect(document.activeElement).toBe(
        place === "away" ? document.body : picker,
      );
    },
  );

  it("keeps the other website's branches open when a saved order arrives late", async () => {
    const { release, otherReads } = await reorderUnderTeam();
    await chooseWebsite();
    await screen.findByText("Other child");
    release();
    const actions = await openActions("Other sibling");

    await waitFor(() =>
      expect(
        actions
          .getByRole("menuitem", { name: "Move up" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    expect(screen.queryByText("Other child")).toBeTruthy();
    expect(otherReads()).toBe(2);
  });

  it("keeps the website picker focused and the new branch open when switching during the second order read", async () => {
    const pending = await reorderUnderTeam(true);
    const speaker = document.querySelector('[data-ui-sdk-announcer=""]');

    if (!speaker) {
      throw new Error("Missing page structure announcement region.");
    }

    const messages = vi.spyOn(speaker, "replaceChildren");
    pending.release();
    await pending.reading;
    await chooseWebsite();
    await screen.findByText("Other child");
    pending.finishRead();
    await waitForFocusFrames();
    expect(screen.queryByText("Other child")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: /^Website/ }),
    );
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "child" } });
    await waitFor(() => expect(speaker.textContent).toBe("1 page found"), {
      timeout: 5000,
    });
    expect(
      messages.mock.calls
        .flat()
        .map((entry) => (entry instanceof Node ? entry.textContent : entry)),
    ).not.toContain("“North” moved up.");
  });

  function controlFrames() {
    const frames = new Map<number, FrameRequestCallback>();
    let holdFrames = false;
    let serial = 0;

    const requestFrame = globalThis.requestAnimationFrame.bind(globalThis);
    const cancelFrame = globalThis.cancelAnimationFrame.bind(globalThis);

    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((draw) => {
      if (!holdFrames) {
        return requestFrame(draw);
      }

      const id = --serial;
      frames.set(id, draw);

      return id;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
      if (!frames.delete(id)) {
        cancelFrame(id);
      }
    });

    return {
      hold(value: boolean) {
        holdFrames = value;
      },
      draw() {
        for (const [id, draw] of frames) {
          frames.delete(id);
          draw(performance.now());
        }
      },
    };
  }

  it("keeps the focus for a refused move when the frame of the move before it runs late", async () => {
    const frames = controlFrames();
    const refusal = Promise.withResolvers<Response>();
    const flatPages = PAGES.filter((page) => !page.parentPage);
    let orderPosts = 0;
    let orderReads = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({ sites: [{ id: "main", label: "Main" }] });
      }

      if (url.includes("/pages?")) {
        return Response.json({
          docs:
            orderPosts < 2
              ? flatPages
              : flatPages.filter((page) => page.id !== "p-who"),
          hasNextPage: false,
        });
      }

      if (url.includes("/page-orders?")) {
        orderReads += 1;

        return Response.json({
          docs: flatPages.map(({ id }, position) => ({
            id,
            page: id,
            position,
          })),
          hasNextPage: false,
        });
      }

      if (url.includes("/web-studio/page-order") && init?.method === "POST") {
        orderPosts += 1;

        return orderPosts === 1
          ? Response.json({ positions: {} })
          : await refusal.promise;
      }

      return Response.json({ states: {}, visibility: {}, paths: {} });
    });

    await renderWorkspace(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );

    const first = await openActions("Who we are");
    frames.hold(true);
    fireEvent.click(first.getByRole("menuitem", { name: "Move up" }));
    await waitFor(() => expect(orderReads).toBe(2));
    await screen.findByText("“Who we are” moved up.");

    frames.hold(false);
    const second = await openActions("Who we are");
    fireEvent.click(second.getByRole("menuitem", { name: "Move up" }));
    await waitFor(() => expect(orderPosts).toBe(2));
    await waitFor(() =>
      expect(document.querySelector('[role="menu"][data-open]')).toBeNull(),
    );

    refusal.resolve(Response.json({ error: conflict }, { status: 409 }));

    for (let turn = 0; turn < 200; turn += 1) {
      await Promise.resolve();
    }

    expect(orderReads).toBe(3);

    frames.draw();

    await screen.findByText(conflict);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Actions for Who we are" }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByRole("group", { name: "Page structure" })).getByRole(
          "alert",
        ),
      ),
    );
  });

  async function renderWithPageReload(
    initialPages = PAGES,
    order?: Promise<Response>,
    stale = false,
    heldPost?: Promise<Response>,
  ) {
    const reload = Promise.withResolvers<Response>();
    let reads = 0;
    let pages = initialPages;
    let moveAnswer: Promise<Response> | undefined;
    let orderReads = 0;
    const reading = Promise.withResolvers<boolean>();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({
          sites: [
            { id: "main", label: "Main" },
            { id: "other", label: "Other" },
          ],
        });
      }

      if (url.includes("/pages?")) {
        reads += 1;

        if (!order && reads === 2) {
          reading.resolve(true);

          return await reload.promise;
        }

        return Response.json({
          docs: url.includes("=other")
            ? [{ id: "new", title: "Another page" }]
            : pages,
          hasNextPage: false,
        });
      }

      if (url.includes("/page-orders?")) {
        orderReads += 1;

        if (order && orderReads === 2) {
          reading.resolve(true);

          return await reload.promise;
        }

        return Response.json({
          docs: pages.map(({ id }, position) => ({ id, page: id, position })),
          hasNextPage: false,
        });
      }

      if (url.includes("/web-studio/page-order")) {
        const answer = heldPost ?? order;

        return answer
          ? await answer
          : Response.json({ error: conflict }, { status: 409 });
      }

      if (init?.method === "PATCH") {
        if (stale) {
          const data = {
            code: "stale_document",
            collection: "pages",
            id: TEAM_PAGE.id,
            loadedAt: TEAM_PAGE.updatedAt,
            savedAt: "2026-12-02T00:00:00.000Z",
          };

          return Response.json({ errors: [{ data }] }, { status: 409 });
        }

        const answer = await moveAnswer?.catch(() => null);

        if (answer) {
          return answer;
        }

        const { parentPage } = z
          .object({ parentPage: z.string() })
          .parse(JSON.parse(z.string().parse(init.body)));

        const moved = pages.find((page) => url.includes(`/pages/${page.id}?`));

        pages = pages.map((page) =>
          page === moved ? { ...page, parentPage } : page,
        );

        if (answer === null) {
          throw new TypeError("Lost the reply");
        }

        return Response.json({ doc: { ...moved, parentPage } });
      }

      if (url.includes(`/pages/${TEAM_PAGE.id}?`)) {
        return Response.json(pages.find((page) => page.id === TEAM_PAGE.id));
      }

      return Response.json({ states: {}, visibility: {}, paths: {} });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { container } = await renderWorkspace(client);

    return {
      container,
      client,
      reload,
      showPages(next: readonly SitePageSummary[]) {
        pages = next;
      },
      holdMove() {
        const answer = Promise.withResolvers<Response>();
        moveAnswer = answer.promise;

        return answer;
      },
      reading: reading.promise,
      async finish(docs: readonly unknown[] = pages) {
        reload.resolve(Response.json({ docs, hasNextPage: false }));
        await waitFor(() => expect(client.isFetching()).toBe(0));
        await waitForFocusFrames();
      },
    };
  }

  async function uncertainOrder(status: number, nextPages = PAGES) {
    const reply = Promise.withResolvers<Response>();
    const pending = await renderWithPageReload(PAGES, reply.promise);
    await chooseAction("Who we are", "Move before…");
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /Home/,
      }),
    );

    pending.showPages(nextPages);

    if (status) {
      reply.resolve(Response.json({}, { status }));
    } else {
      reply.reject(new TypeError("Lost reply"));
    }

    return pending;
  }

  it.each([0, 408, 425, 429, 500, 503])(
    "recovers a saved order after an uncertain reply (%i)",
    async (status) => {
      const pending = await uncertainOrder(status);
      await pending.finish(
        ["p-who", "p-home", "p-about"].map((page, position) => ({
          id: page,
          page,
          position,
        })),
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-ui-sdk-announcer]")?.textContent,
        ).toBe("“Who we are” moved before “Home”."),
      );
      expect(screen.getAllByRole("button", { name: /^Actions for/ })[0]).toBe(
        screen.getByRole("button", { name: "Actions for Who we are" }),
      );
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Who we are" }),
      );
    },
  );

  it("shows the current order after an uncertain reply with a different order", async () => {
    const pending = await uncertainOrder(503);
    await pending.finish(
      ["p-about", "p-home", "p-who"].map((page, position) => ({
        id: page,
        page,
        position,
      })),
    );
    await screen.findByText(notConfirmed);
    expect(screen.getAllByRole("button", { name: /^Actions for/ })[0]).toBe(
      screen.getByRole("button", { name: "Actions for About" }),
    );
  });

  it("reports an offline order check at once and checks again on reconnect", async () => {
    const pending = await renderWithPageReload();
    await screen.findByText("Who we are");
    pending.reload.resolve(Response.json({ docs: PAGES, hasNextPage: false }));
    const offline = new TypeError("Network unavailable");

    const sent = vi
      .mocked(globalThis.fetch)
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline);

    const before = sent.mock.calls.length;
    window.dispatchEvent(new Event("offline"));

    try {
      await chooseAction("Who we are", "Move up");

      await screen.findByText(
        "Couldn’t check the saved order. The page order may be out of date.",
      );

      const warning = within(pending.container).getByRole("alert");
      await waitFor(() => expect(document.activeElement).toBe(warning));
      expect(
        within(warning).getByRole("button", { name: "Try again" }),
      ).toBeTruthy();
      expect(sent.mock.calls.length - before).toBe(3);
    } finally {
      window.dispatchEvent(new Event("online"));
    }

    await screen.findByText(notConfirmed);
    expect(screen.getByRole("searchbox")).toBeTruthy();
  });

  it("shows the busy reason from our 503 without guessing the order", async () => {
    const pending = await reorderUnderTeam();
    pending.refuse(503);
    await screen.findByText(busy);
    expect(screen.queryByText(notConfirmed)).toBeNull();
  });

  it.each(["added", "removed"])(
    "confirms the surviving order after a colleague %s a sibling",
    async (change) => {
      const extra = {
        ...TEAM_PAGE,
        id: "p-new",
        title: "News",
        parentPage: null,
      };

      const pages =
        change === "added"
          ? [...PAGES, extra]
          : PAGES.filter(({ id }) => id !== "p-about");

      const pending = await uncertainOrder(0, pages);
      const ids = ["p-who", "p-new", "p-home", "p-about"];

      await pending.finish(
        ids.map((page, position) => ({ id: page, page, position })),
      );

      await waitFor(() =>
        expect(
          document.querySelector("[data-ui-sdk-announcer]")?.textContent,
        ).toBe("“Who we are” moved before “Home”."),
      );
      expect(screen.queryByText(notConfirmed)).toBeNull();
    },
  );

  it("cannot confirm an order when the moved page left this level", async () => {
    const pages = PAGES.map((page) =>
      page.id === "p-who" ? { ...page, parentPage: "p-about" } : page,
    );

    const pending = await uncertainOrder(0, pages);

    await pending.finish(
      ["p-home", "p-about"].map((page, position) => ({
        id: page,
        page,
        position,
      })),
    );

    await expect(screen.findByText(notConfirmed)).resolves.toBeTruthy();
  });

  it.each([true, false])(
    "offers a focused retry after an uncertain reply and reports the result (saved %s)",
    async (saved) => {
      const pending = await uncertainOrder(0);
      pending.reload.resolve(Response.json({}, { status: 500 }));

      const warning = await screen.findByText(
        /The page order may be out of date/,
      );

      const alert = within(pending.container).getByRole("alert");
      expect(alert.contains(warning)).toBe(true);
      await waitFor(() => expect(document.activeElement).toBe(alert));
      const retry = within(alert).getByRole("button", { name: "Try again" });

      if (saved) {
        pending.showPages(
          [...PAGES].sort(
            (a, b) => Number(b.id === "p-who") - Number(a.id === "p-who"),
          ),
        );
      }

      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("searchbox");
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("group", { name: "Page structure" }),
        ),
      );
      expect(warning.isConnected).toBe(false);

      const expected = saved
        ? "“Who we are” moved before “Home”."
        : notConfirmed;

      await waitFor(() => {
        const answer = saved
          ? document.querySelector("[data-ui-sdk-announcer]")
          : within(pending.container).queryByRole("alert");

        expect(answer?.textContent).toContain(expected);
      });
    },
  );

  async function refuseReorder() {
    const pending = await renderWithPageReload();
    await chooseAction("Who we are", "Move up");
    await screen.findByText(conflict);

    return pending;
  }

  async function openMove(title: string) {
    await chooseAction(title, "Move page…");

    return within(await screen.findByRole("dialog"));
  }

  async function chooseParent(title: string, parent: string) {
    const dialog = await openMove(title);
    fireEvent.click(dialog.getByRole("button", { name: /New parent page/ }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search parent pages" }),
      { target: { value: parent } },
    );
    fireEvent.click(screen.getByRole("option", { name: new RegExp(parent) }));

    return dialog.getByRole("button", { name: "Move page" });
  }

  async function submitMove(title: string, parent: string) {
    fireEvent.click(await chooseParent(title, parent));
  }

  async function moveTeam() {
    await submitMove("Team", "Who we are");
    await screen.findByRole("region", { name: "Move result" });
  }

  async function saveAndHoldRead(kind: string) {
    const order =
      kind === "order"
        ? Promise.resolve(Response.json({ positions: {} }))
        : undefined;

    const pending = await renderWithPageReload(PAGES, order);

    if (kind === "order") {
      await chooseAction("Who we are", "Move up");
    } else {
      const toggle = await screen.findByRole("button", {
        name: "Collapse pages below About",
      });

      fireEvent.click(toggle);
      fireEvent.click(toggle);
      await moveTeam();
    }

    await pending.reading;

    return pending;
  }

  function swappedReports() {
    const order = reports.map(({ id }) => id);
    order.splice(99, 2, "100", "99");

    return order.map((page, position) => ({ id: page, page, position }));
  }

  it("leaves a failed read behind when switching website", async () => {
    const pending = await saveAndHoldRead("move");
    await chooseWebsite();
    await screen.findByText("Another page");
    pending.reload.resolve(Response.json({}, { status: 500 }));
    await waitForFocusFrames();
    expect(within(pending.container).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: /^Website/ }),
    );
  });

  it("speaks the same range again after an order turned the window back", async () => {
    const post = Promise.withResolvers<Response>();
    const pending = await renderWithPageReload(reports, post.promise);
    const next = await screen.findByRole("button", { name: "Next 50 pages" });
    const spoken = document.querySelector("[data-ui-sdk-announcer]");
    const range = "Showing 101–150 of 150 pages";
    fireEvent.click(next);
    await waitFor(() => expect(spoken?.textContent).toBe(range), {
      timeout: 5000,
    });
    const first = spoken?.firstChild;
    await chooseAction("Report 101", "Move up");
    post.resolve(Response.json({ positions: {} }));
    await pending.reading;
    await pending.finish(swappedReports());
    await screen.findByText("Showing 1–100 of 150 pages");
    fireEvent.click(next);
    await waitFor(
      () => {
        expect(spoken?.textContent).toBe(range);
        expect(spoken?.firstChild).not.toBe(first);
      },
      { timeout: 5000 },
    );
  });

  const onlyTeam = PAGES.filter(({ id }) => id !== "p-board");

  it.each(["deleted", "moved", "no matches", "empty website"])(
    "keeps a place after Reload list when the only child is gone (%s)",
    async (caseName) => {
      const pending = await renderWithPageReload(onlyTeam, undefined, true);
      const search = await screen.findByRole("searchbox");

      if (caseName === "no matches") {
        fireEvent.change(search, { target: { value: "/about/team" } });
        await screen.findByText("1 page found");
      }

      await submitMove("Team", "Who we are");
      const reload = await screen.findByRole("button", { name: "Reload list" });
      reload.focus();
      fireEvent.click(reload);
      await pending.reading;
      const trigger = screen.getByRole("button", { name: "Actions for Team" });
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      const blur = vi.fn<() => void>();
      trigger.addEventListener("blur", blur);

      const remaining = onlyTeam.filter(({ id }) => id !== TEAM_PAGE.id);

      if (caseName === "moved") {
        remaining.push({ ...TEAM_PAGE, parentPage: "p-who" });
      }

      await pending.finish(caseName === "empty website" ? [] : remaining);
      expect(trigger.isConnected).toBe(false);
      expect(blur).not.toHaveBeenCalled();

      const fallback =
        caseName === "empty website"
          ? screen.getByRole("group", { name: "Page structure" })
          : screen.queryByText("About");

      const expected = caseName === "no matches" ? search : fallback;
      expect(document.activeElement).toBe(expected);
    },
  );

  it.each(["outside", "blur"])(
    "waits a frame for the person to move on after a row disappears (%s)",
    async (where) => {
      const pending = await refuseReorder();
      const frames = controlFrames();
      const row = screen.getByText("About");
      row.focus();
      expect(document.activeElement).toBe(row);
      frames.hold(true);
      pending.reload.resolve(
        Response.json({
          docs: onlyTeam.filter(
            ({ id, parentPage }) => id !== "p-about" && !parentPage,
          ),
          hasNextPage: false,
        }),
      );
      await waitFor(() => expect(row.isConnected).toBe(false));
      expect(document.activeElement).toBe(document.body);
      const outside = document.createElement("button");
      pending.container.append(outside);

      if (where === "outside") {
        outside.focus();
      } else {
        const search = screen.getByRole("searchbox");
        search.focus();
        search.blur();
      }

      frames.hold(false);
      frames.draw();
      await waitForFocusFrames();
      expect(document.activeElement).toBe(
        where === "outside" ? outside : document.body,
      );
    },
  );

  it("cancels the frame from Dismiss before a replacement workspace mounts", async () => {
    const pending = await renderWithPageReload();
    await moveTeam();
    await pending.finish();
    const frames = controlFrames();
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    dismiss.focus();
    frames.hold(true);
    fireEvent.click(dismiss);
    cleanup();
    render(
      <PageStructureList
        pages={PAGES}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
      />,
    );
    frames.hold(false);
    frames.draw();
    await waitForFocusFrames();
    expect(document.activeElement).toBe(document.body);
  });

  it("retires a refusal when the same website is read again without a new change", async () => {
    const pending = await refuseReorder();
    await pending.finish();
    expect(screen.getByText(conflict)).toBeTruthy();
    await pending.client.refetchQueries({ queryKey: SITE_PAGES_QUERY_KEY });
    await waitFor(() => expect(screen.queryByText(conflict)).toBeNull());
  });

  it("keeps the place of the second row when a list is shortened", async () => {
    const pending = await refuseReorder();
    const about = screen.getByText("About");
    about.focus();
    expect(document.activeElement).toBe(about);
    await pending.finish(
      PAGES.filter(({ id, parentPage }) => id !== "p-about" && !parentPage),
    );
    expect(document.activeElement).toBe(screen.getByText("Who we are"));
  });

  it("reveals the moved row when the list arrives even while publication is refreshing", async () => {
    const pending = await renderWithPageReload(onlyTeam);
    const publishing = Promise.withResolvers<undefined>();
    vi.spyOn(pending.client, "invalidateQueries").mockReturnValue(
      publishing.promise,
    );

    const toggle = await screen.findByRole("button", {
      name: "Collapse pages below About",
    });

    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await moveTeam();
    await pending.reading;
    await pending.finish();

    try {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Team" }),
      );
    } finally {
      publishing.resolve(undefined);
    }
  });

  it("forgets a completed move if a later reload removes its only child", async () => {
    const pending = await renderWithPageReload(onlyTeam);
    await moveTeam();
    await pending.finish();
    const trigger = screen.getByRole("button", { name: "Actions for Team" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    pending.client.setQueriesData(
      { queryKey: SITE_PAGES_QUERY_KEY },
      onlyTeam.filter(({ id }) => id !== TEAM_PAGE.id),
    );
    await waitFor(() => expect(trigger.isConnected).toBe(false));
    await waitForFocusFrames();
    expect(document.activeElement).toBe(screen.getByText("Who we are"));
  });

  it("keeps the last child in reach after closing and reopening its parent during a move", async () => {
    const pending = await renderWithPageReload(onlyTeam);
    await moveTeam();

    const toggle = screen.getByRole("button", {
      name: "Collapse pages below About",
    });

    toggle.focus();
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    screen.getByText("Team").focus();
    await pending.finish();
    expect(document.activeElement).toBe(screen.getByText("About"));
  });

  it("respects the dialog closed just before the earlier move finishes", async () => {
    const pending = await renderWithPageReload(onlyTeam);

    const parent = await screen.findByRole("button", {
      name: "Collapse pages below About",
    });

    fireEvent.click(parent);
    fireEvent.click(parent);
    await moveTeam();
    const dialog = await openMove("About");
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    await pending.finish(
      onlyTeam.filter(({ id, parentPage }) => id !== "p-about" && !parentPage),
    );
    expect(document.activeElement).toBe(screen.getByText("Who we are"));
  });

  it.each(["disabled button", "browser tab"])(
    "returns to the row when a move loses its reply after focusout from the %s",
    async (from) => {
      const pending = await renderWithPageReload();
      const answer = pending.holdMove();
      const submit = await chooseParent("Team", "Who we are");
      await waitForFocusFrames();
      submit.focus();
      fireEvent.click(submit);
      expect(submit.matches(":disabled")).toBe(true);

      if (from === "browser tab") {
        fireEvent.focusOut(document.activeElement ?? submit);
      } else if (document.activeElement === submit) {
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.removeAttribute("tabindex");
      }

      answer.reject(new TypeError("Lost the reply"));
      await screen.findByRole("region", { name: "Move result" });
      await pending.reading;
      await pending.finish();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Team" }),
      );
    },
  );

  it("keeps the keyboard inside a refused move and returns to the row on Escape", async () => {
    const pending = await renderWithPageReload();
    const answer = pending.holdMove();
    const submit = await chooseParent("Team", "Who we are");
    await waitForFocusFrames();
    submit.focus();
    fireEvent.click(submit);
    const title = screen.getByRole("heading", { name: "Move “Team”" });
    expect(document.activeElement).toBe(title);
    answer.resolve(
      Response.json({ error: "Choose a different parent." }, { status: 422 }),
    );
    await screen.findByText("Choose a different parent.");
    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: "Escape" });
    await waitForFocusFrames();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Team" }),
    );
  });

  it.each(["moved row", "read error"])(
    "keeps the keyboard on the %s after switching browser tabs during a read",
    async (outcome) => {
      const pending = await saveAndHoldRead("move");
      const trigger = screen.getByRole("button", { name: "Actions for Team" });
      trigger.focus();
      fireEvent.focusOut(trigger);
      expect(document.activeElement).toBe(trigger);

      if (outcome === "read error") {
        pending.reload.resolve(Response.json({}, { status: 500 }));
        await screen.findByText("Couldn’t load the page structure.");
        await waitForFocusFrames();
      } else {
        await pending.finish();
      }

      expect(trigger.isConnected).toBe(false);
      expect(document.activeElement).toBe(
        outcome === "read error"
          ? within(pending.container).getByRole("alert")
          : screen.getByRole("button", { name: "Actions for Team" }),
      );
    },
  );

  it.each(["link", "menu"])(
    "keeps the newer %s and its hundred rows when a browser tab loses focus",
    async (place) => {
      const post = Promise.withResolvers<Response>();
      const pending = await renderWithPageReload(reports, post.promise);
      await chooseAction("Report 100", "Move down");

      const target =
        place === "menu"
          ? (await openActions("Report 050")).getByRole("menuitem", {
              name: "Move page…",
            })
          : screen.getByText("Report 050");

      target.focus();
      fireEvent.focusOut(target);
      expect(document.activeElement).toBe(target);
      post.resolve(Response.json({ positions: {} }));
      await pending.reading;
      await pending.finish(swappedReports());
      expect(screen.queryByText("Showing 1–100 of 150 pages")).toBeTruthy();
      expect(document.activeElement).toBe(target);
    },
  );

  function pressBackdrop(from: HTMLElement) {
    const backdrop = document.querySelector("[data-slot=dialog-overlay]");

    if (!backdrop) {
      throw new Error("Missing dialog backdrop");
    }

    from.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.pointerDown(backdrop);
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
  }

  it.each(["list refresh", "refusal alone"])(
    "keeps focus in the open move dialog after a backdrop press and a %s",
    async (outcome) => {
      const pending = await renderWithPageReload();
      const answer = pending.holdMove();
      const submit = await chooseParent("Team", "Who we are");
      await waitForFocusFrames();
      submit.focus();
      fireEvent.click(submit);
      const dialog = screen.getByRole("dialog", { name: "Move “Team”" });
      const title = within(dialog).getByRole("heading");
      const close = within(dialog).getByRole("button", { name: "Close" });
      await waitForFocusFrames();
      expect(document.activeElement).toBe(title);
      pressBackdrop(title);
      close.focus();
      await waitForFocusFrames();
      expect(document.activeElement).toBe(close);
      pressBackdrop(close);

      if (outcome === "list refresh") {
        const reading = pending.client.refetchQueries({
          queryKey: SITE_PAGES_QUERY_KEY,
        });

        await pending.reading;
        await pending.finish(onlyTeam);
        await reading;
      }

      answer.resolve(
        Response.json({ error: "Choose a different parent." }, { status: 422 }),
      );
      await within(dialog).findByText("Choose a different parent.");
      await waitForFocusFrames();
      expect(document.activeElement).toBe(dialog);
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitForFocusFrames();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Team" }),
      );
    },
  );

  it("returns from the move dialog when pressing its backdrop takes focus first", async () => {
    await renderWithPageReload();
    const dialog = await openMove("Team");
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    cancel.focus();
    pressBackdrop(cancel);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitForFocusFrames();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Team" }),
    );
  });

  it.each([
    ["Move before…", "stay"],
    ["Move before…", "focus Close"],
    ["Move page…", "focus Close"],
    ["Move page…", "switch tabs"],
  ])(
    "returns to the nearest sibling when the page disappears during %s (%s)",
    async (action, next) => {
      const pending = await renderWithPageReload();
      await chooseAction("Team", action);
      const dialog = within(await screen.findByRole("dialog"));

      const initial =
        action === "Move before…"
          ? dialog.getByRole("searchbox")
          : dialog.getByRole("button", { name: "Cancel" });

      initial.focus();

      const reading = pending.client.refetchQueries({
        queryKey: SITE_PAGES_QUERY_KEY,
      });

      await pending.reading;
      await pending.finish(PAGES.filter(({ id }) => id !== TEAM_PAGE.id));
      await reading;
      expect(document.activeElement).toBe(initial);

      const target =
        next === "focus Close"
          ? dialog.getByRole("button", { name: "Close" })
          : initial;

      if (next === "switch tabs") {
        fireEvent.focusOut(initial);
        fireEvent.focusIn(initial);
      }

      target.focus();
      expect(document.activeElement).toBe(target);
      fireEvent.keyDown(target, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitForFocusFrames();
      expect(document.activeElement).toBe(screen.getByText("Board"));
    },
  );

  it("leaves focus alone if the person leaves the workspace while saving", async () => {
    const pending = await saveAndHoldRead("move");
    const row = screen.getByText("Team");
    row.focus();
    row.blur();
    expect(document.activeElement).toBe(document.body);
    await pending.finish();
    expect(document.activeElement).toBe(document.body);
  });

  it.each(["saved", "refused"])(
    "keeps the newer move when an older order is %s last",
    async (answer) => {
      const post = Promise.withResolvers<Response>();

      const pending = await renderWithPageReload(
        onlyTeam,
        undefined,
        false,
        post.promise,
      );

      await chooseAction("Who we are", "Move up");
      screen.getByRole("button", { name: "Actions for Team" }).focus();
      await moveTeam();
      await pending.reading;
      await pending.finish();
      const action = screen.getByRole("button", { name: "Actions for Team" });
      await waitFor(() => expect(document.activeElement).toBe(action));
      const current = await openActions("Team");
      const item = current.getByRole("menuitem", { name: "Move page…" });
      item.focus();

      post.resolve(
        answer === "saved"
          ? Response.json({ positions: {} })
          : Response.json({ error: conflict }, { status: 409 }),
      );

      await waitForFocusFrames();
      await waitFor(() => expect(pending.client.isFetching()).toBe(0));
      expect(document.activeElement).toBe(item);
      expect(screen.getByText("Team")).toBeTruthy();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitForFocusFrames();
      expect(document.activeElement).toBe(action);
    },
  );

  it("keeps the newer of two moves when the first read arrives last", async () => {
    const pending = await renderWithPageReload(onlyTeam);
    await moveTeam();
    await pending.reading;
    screen.getByRole("button", { name: "Actions for Who we are" }).focus();
    await submitMove("Who we are", "About");
    const notice = await screen.findByRole("region", { name: "Move result" });
    await within(notice).findByText(/Moved “Who we are”/);
    await waitFor(() =>
      expect(
        screen
          .getByText("Who we are")
          .closest("ul")
          ?.parentElement?.closest("li")?.textContent,
      ).toContain("About"),
    );

    const action = screen.getByRole("button", {
      name: "Actions for Who we are",
    });

    await waitFor(() => expect(document.activeElement).toBe(action));
    await pending.finish(onlyTeam.filter(({ id }) => id !== TEAM_PAGE.id));
    expect(document.activeElement).toBe(action);
    expect(notice.textContent).toContain("Moved “Who we are”");
  });

  it("lands above an only child moved away during a second move", async () => {
    const pending = await renderWithPageReload(onlyTeam);
    await moveTeam();
    const dialog = await openMove("Team");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Team" }),
      ),
    );
    await pending.finish();
    expect(document.activeElement).toBe(screen.getByText("About"));
  });

  it.each(["move", "position"])(
    "hands a disappearing %s dialog to the load error and keeps it closed on recovery",
    async (kind) => {
      const pending =
        kind === "move"
          ? await saveAndHoldRead("move")
          : await renderWithPageReload();

      await chooseAction(
        "About",
        kind === "move" ? "Move page…" : "Move before…",
      );
      const dialog = within(await screen.findByRole("dialog"));

      const target =
        kind === "move"
          ? dialog.getByRole("button", { name: "Cancel" })
          : dialog.getByRole("searchbox");

      target.focus();

      const reading =
        kind === "position"
          ? pending.client.refetchQueries({ queryKey: SITE_PAGES_QUERY_KEY })
          : Promise.resolve();

      await pending.reading;
      pending.reload.resolve(Response.json({}, { status: 500 }));
      await reading;
      await screen.findByText("Couldn’t load the page structure.");
      const error = within(pending.container).getByRole("alert");
      await waitForFocusFrames();
      expect(document.activeElement).toBe(error);
      fireEvent.click(within(error).getByRole("button", { name: "Try again" }));
      await screen.findByText("About");
      await waitForFocusFrames();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("group", { name: "Page structure" }),
      );
    },
  );

  it("restores the current list when its pager disappears at the boundary", async () => {
    const pending = await renderWithPageReload(reports.slice(0, 101));
    await submitMove("Report 005", "Report 006");
    await screen.findByRole("region", { name: "Move result" });
    await pending.reading;
    fireEvent.click(screen.getByRole("button", { name: "Next 1 page" }));
    const previous = screen.getByRole("button", { name: "Previous 100 pages" });
    previous.focus();
    await pending.finish();
    expect(previous.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByText("Report 001"));
  });

  it.each(["order", "move", "old parent", "dialog", "displaced menu"])(
    "keeps the newer place when a late change crosses a hundred (%s)",
    async (kind) => {
      const order = kind === "order" || kind === "displaced menu";
      const post = Promise.withResolvers<Response>();

      const pages =
        kind === "old parent"
          ? [...reports, { ...TEAM_PAGE, parentPage: "0" }]
          : reports;

      const pending = await renderWithPageReload(
        pages,
        order ? post.promise : undefined,
      );

      if (order) {
        await chooseAction("Report 100", "Move down");
      } else {
        await submitMove(
          kind === "old parent" ? "Team" : "Report 003",
          "Report 150",
        );
        await screen.findByRole("region", { name: "Move result" });
        await pending.reading;
      }

      if (kind === "displaced menu") {
        fireEvent.click(screen.getByRole("button", { name: "Next 50 pages" }));
      }

      let target = screen.getByText(
        kind === "displaced menu" ? "Report 101" : "Report 001",
      );

      if (kind === "dialog") {
        target = (await openMove("Report 050")).getByRole("button", {
          name: "Cancel",
        });
      } else if (kind !== "old parent") {
        const menu = await openActions(
          kind === "displaced menu" ? "Report 101" : "Report 050",
        );

        target = menu.getByRole("menuitem", { name: "Move page…" });
      }

      target.focus();
      expect(document.activeElement).toBe(target);

      if (order) {
        post.resolve(Response.json({ positions: {} }));
        await pending.reading;
      }

      await pending.finish(order ? swappedReports() : undefined);
      expect(document.activeElement).toBe(
        kind === "displaced menu" ? screen.getByText("Report 100") : target,
      );
      expect(
        screen.getByText(
          kind === "displaced menu" ? "Report 150" : "Report 050",
        ),
      ).toBeTruthy();
    },
  );

  it.each(["move", "order"])(
    "keeps focus in the chosen search window when a late %s displaces its first row",
    async (kind) => {
      const post = Promise.withResolvers<Response>();

      const pending = await renderWithPageReload(
        reports,
        kind === "order" ? post.promise : undefined,
      );

      fireEvent.change(await screen.findByRole("searchbox"), {
        target: { value: "Report" },
      });
      await screen.findByText("150 pages found");

      if (kind === "move") {
        await submitMove("Report 001", "Report 150");
        await screen.findByRole("region", { name: "Move result" });
        await pending.reading;
      } else {
        await chooseAction("Report 100", "Move down");
      }

      const next = screen.getByRole("button", { name: "Next results" });
      next.focus();
      fireEvent.click(next);
      expect(document.activeElement).toBe(screen.getByText("Report 101"));

      if (kind === "order") {
        post.resolve(Response.json({ positions: {} }));
        await pending.reading;
        await pending.finish(swappedReports());
      } else {
        await pending.finish();
      }

      expect(screen.queryByText("Report 101")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByText(kind === "order" ? "Report 100" : "Report 102"),
      );
    },
  );

  it.each(["Report 099", "Actions for Report 101"])(
    "keeps a place when a late order crosses a window while focused on %s",
    async (title) => {
      const post = Promise.withResolvers<Response>();
      const pending = await renderWithPageReload(reports, post.promise);
      await chooseAction("Report 100", "Move down");
      const otherWindow = title.startsWith("Actions");

      if (otherWindow) {
        fireEvent.click(screen.getByRole("button", { name: "Next 50 pages" }));
      }

      const target = screen.getByRole(otherWindow ? "button" : "link", {
        name: title,
      });

      target.focus();
      post.resolve(Response.json({ positions: {} }));
      await pending.reading;
      await pending.finish(swappedReports());
      expect(document.activeElement).toBe(
        otherWindow ? screen.getByText("Report 100") : target,
      );
    },
  );

  it("keeps the newer level window and focused row when an order arrives", async () => {
    const post = Promise.withResolvers<Response>();
    const pending = await renderWithPageReload(reports, post.promise);
    await chooseAction("Report 003", "Move up");
    const next = screen.getByRole("button", { name: "Next 50 pages" });
    next.focus();
    fireEvent.click(next);
    const row = screen.getByText("Report 110");
    row.focus();
    post.resolve(Response.json({ positions: {} }));
    await pending.reading;
    await pending.finish([]);
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(row);
  });

  it.each(["tree", "search"])(
    "respects a branch closed in the %s while an order is saving",
    async (place) => {
      const post = Promise.withResolvers<Response>();
      const pending = await renderWithPageReload(PAGES, post.promise);

      if (place === "search") {
        fireEvent.change(await screen.findByRole("searchbox"), {
          target: { value: "/about" },
        });
        await screen.findByText("3 pages found");
      }

      await chooseAction("Team", "Move down");

      const toggle = screen.getByRole("button", {
        name: "Collapse pages below About",
      });

      toggle.focus();
      fireEvent.click(toggle);
      post.resolve(Response.json({ positions: {} }));
      await pending.reading;
      await pending.finish([]);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByText("Team")).toBeNull();
      expect(document.activeElement).toBe(toggle);
    },
  );

  it("leaves the destination closed when the person closes it during the move read", async () => {
    const pending = await renderWithPageReload([
      ...PAGES,
      {
        ...TEAM_PAGE,
        id: "p-news",
        title: "News",
        slug: "news",
        parentPage: "p-who",
      },
    ]);

    await moveTeam();

    const toggle = screen.getByRole("button", {
      name: "Collapse pages below Who we are",
    });

    toggle.focus();
    fireEvent.click(toggle);
    await pending.finish();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  const withoutTeam = PAGES.filter(({ id }) => id !== TEAM_PAGE.id);

  it.each([true, false])(
    "keeps a landing after dismissing a move during the read (page remains %s)",
    async (remains) => {
      const pending = await renderWithPageReload();
      await moveTeam();
      const dismiss = screen.getByRole("button", { name: "Dismiss" });
      dismiss.focus();
      fireEvent.click(dismiss);
      const original = screen.getByRole("button", { name: "Actions for Team" });
      await waitFor(() => expect(document.activeElement).toBe(original));
      await pending.finish(remains ? undefined : withoutTeam);
      expect(original.isConnected).toBe(false);
      expect(document.activeElement).toBe(
        remains
          ? screen.getByRole("button", { name: "Actions for Team" })
          : screen.getByRole("group", { name: "Page structure" }),
      );
    },
  );

  it.each(["order", "move"])(
    "leaves the empty search box focused after a late %s",
    async (kind) => {
      const pending = await saveAndHoldRead(kind);
      const search = screen.getByRole("searchbox");
      search.focus();
      await pending.finish(kind === "order" ? [] : withoutTeam);
      expect(document.activeElement).toBe(search);
    },
  );

  it.each(["order", "move"])(
    "hands focus to a failed read after a saved %s and ends the request on recovery",
    async (kind) => {
      const pending = await saveAndHoldRead(kind);
      pending.reload.resolve(Response.json({}, { status: 500 }));
      await screen.findByText("Couldn’t load the page structure.");
      const error = within(pending.container).getByRole("alert");
      await waitFor(() => expect(document.activeElement).toBe(error));
      const retry = within(error).getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("searchbox");
      const structure = screen.getByRole("group", { name: "Page structure" });
      await waitFor(() => expect(document.activeElement).toBe(structure));

      const toggle = screen.getByRole("button", {
        name:
          kind === "move"
            ? "Expand pages below Who we are"
            : "Collapse pages below About",
      });

      toggle.focus();
      fireEvent.click(toggle);
      await waitForFocusFrames();
      expect(document.activeElement).toBe(toggle);
    },
  );

  it("hands the search box to the load error if an order read fails after typing", async () => {
    const pending = await saveAndHoldRead("order");
    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.change(search, { target: { value: "Team" } });
    pending.reload.resolve(Response.json({}, { status: 500 }));
    await screen.findByText("Couldn’t load the page structure.");
    await waitForFocusFrames();
    expect(document.activeElement).toBe(
      within(pending.container).getByRole("alert"),
    );
  });

  it.each(["dialog", "menu", "another row"])(
    "preserves focus during a refused order reload in %s",
    async (place) => {
      const pending = await refuseReorder();
      let target = screen.getByRole("button", { name: "Actions for About" });

      if (place !== "another row") {
        const menu = await openActions("About");
        target = menu.getByRole("menuitem", { name: "Move page…" });

        if (place === "dialog") {
          fireEvent.click(target);
          await waitForFocusFrames();
          target = within(await screen.findByRole("dialog")).getByRole(
            "button",
            { name: "Cancel" },
          );
        }
      }

      target.focus();
      expect(document.activeElement).toBe(target);
      await pending.finish();
      expect(document.activeElement).toBe(target);
    },
  );

  it.each(["the button", "the message"])(
    "focuses the load error after a refused order and the structure on recovery from %s",
    async (place) => {
      const { reload, container } = await refuseReorder();
      reload.resolve(Response.json({}, { status: 500 }));
      await screen.findByText("Couldn’t load the page structure.");
      const error = within(container).getByRole("alert");
      await waitFor(() => expect(document.activeElement).toBe(error));

      const retry = within(error).getByRole("button", { name: "Try again" });

      if (place === "the button") {
        retry.focus();
      }

      fireEvent.click(retry);

      const structure = await screen.findByRole("group", {
        name: "Page structure",
      });

      await waitFor(() => expect(document.activeElement).toBe(structure));
    },
  );

  it("waits for the page list after moving a page before allowing another reorder", async () => {
    const pending = await renderWithPageReload();
    await moveTeam();
    const menu = await openActions("About");

    for (const name of ["Move up", "Move down"]) {
      expect(
        menu.getByRole("menuitem", { name }).getAttribute("aria-disabled"),
      ).toBe("true");
    }

    await pending.finish();

    for (const name of ["Move up", "Move down"]) {
      expect(
        menu.getByRole("menuitem", { name }).getAttribute("aria-disabled"),
      ).not.toBe("true");
    }
  });

  it("keeps the website picker available and focused while loading the next website", async () => {
    const pending = await renderWithPageReload();
    await screen.findByText("Team");
    await chooseWebsite();
    await screen.findByText("Loading page structure…");
    const picker = screen.getByRole("combobox", { name: /^Website/ });
    await waitFor(() => expect(document.activeElement).toBe(picker));
    await pending.finish([{ id: "other-page", title: "Events" }]);
    expect(screen.getByText("Events")).toBeTruthy();
    expect(document.activeElement).toBe(picker);
  });

  it.each([
    [409, conflict],
    [0, notConfirmed],
    [503, busy],
  ] as const)(
    "shows a late order refusal only on return to its website (%s)",
    async (status, message) => {
      const pending = await reorderUnderTeam();
      await chooseWebsite();
      await screen.findByText("Other child");
      pending.refuse(status);
      const actions = await openActions("Other sibling");

      await waitFor(() =>
        expect(
          actions
            .getByRole("menuitem", { name: "Move up" })
            .getAttribute("aria-disabled"),
        ).not.toBe("true"),
      );

      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitForFocusFrames();
      expect(screen.queryByText(message)).toBeNull();
      expect(pending.otherReads()).toBe(2);
      await chooseWebsite("Main");
      await screen.findByText("Team");
      await screen.findByText(message);
    },
  );

  it("checks a lost order on return when the website changes during the read", async () => {
    const pending = await reorderUnderTeam(true);
    pending.refuse(0);
    await pending.reading;
    await chooseWebsite();
    await screen.findByText("Other child");
    pending.finishRead();
    await waitForFocusFrames();
    expect(screen.queryByText(notConfirmed)).toBeNull();
    expect(pending.otherReads()).toBe(2);
    await chooseWebsite("Main");
    await screen.findByText(notConfirmed);
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: /^Website/ }),
    );
  });

  it("keeps a move notice and its announcement on their own website", async () => {
    const pending = await renderWithPageReload();
    await moveTeam();
    await pending.finish();
    const spoken = document.querySelector('[data-ui-sdk-announcer=""]');

    await waitFor(() => expect(spoken?.textContent).toContain("Moved “Team”"), {
      timeout: 5000,
    });

    await chooseWebsite();
    await screen.findByText("Another page");
    expect(screen.queryByRole("region", { name: "Move result" })).toBeNull();
    expect(spoken?.textContent).not.toContain("Team");
    await chooseWebsite("Main");
    await screen.findByText("Team");
    expect(
      screen.getByRole("region", { name: "Move result" }).textContent,
    ).toContain("Moved “Team”");
  });

  it("clears a refused order when changing websites", async () => {
    const pending = await refuseReorder();
    await pending.finish();
    await chooseWebsite();
    await screen.findByText("Another page");
    expect(screen.queryByText(conflict)).toBeNull();
    await chooseWebsite("Main");
    await screen.findByText("About");
    expect(screen.queryByText(conflict)).toBeNull();
  });

  it("clears a refused order after a successful move to another parent", async () => {
    const pending = await refuseReorder();
    await pending.finish();
    await moveTeam();
    expect(screen.queryByText(conflict)).toBeNull();
  });

  it("expands all ancestors to a closed third-level destination, announces once, and restores focus to the moved row", async () => {
    const siteId = "11111111-1111-4111-8111-111111111111";
    const l1Id = "22222222-2222-4222-8222-222222222221";
    const l2Id = "22222222-2222-4222-8222-222222222222";
    const l3Id = "22222222-2222-4222-8222-222222222223";
    const moveId = "22222222-2222-4222-8222-222222222224";

    let serverPages: SitePageSummary[] = [
      {
        id: l1Id,
        title: "Level 1",
        slug: "l1",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: l2Id,
        title: "Level 2",
        slug: "l2",
        family: "standard",
        parentPage: l1Id,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: l3Id,
        title: "Level 3",
        slug: "l3",
        family: "standard",
        parentPage: l2Id,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: moveId,
        title: "Moved Page",
        slug: "moved-page",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({ sites: [{ id: siteId, label: "Main" }] });
      }

      if (url.includes("/pages?")) {
        return Response.json({
          docs: serverPages,
          hasNextPage: false,
          nextPage: null,
        });
      }

      if (url.includes("/page-orders?")) {
        return Response.json({ docs: [], hasNextPage: false, nextPage: null });
      }

      if (url.includes(`/pages/${moveId}`) && init?.method === "PATCH") {
        serverPages = serverPages.map((item) =>
          item.id === moveId
            ? {
                ...item,
                parentPage: l3Id,
                updatedAt: "2026-12-02T00:00:00.000Z",
              }
            : item,
        );

        return Response.json({
          doc: {
            id: moveId,
            parentPage: l3Id,
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        });
      }

      return Response.json({
        states: {
          [l1Id]: "public",
          [l2Id]: "public",
          [l3Id]: "public",
          [moveId]: "editors_only",
        },
        visibility: {
          [l1Id]: "shown",
          [l2Id]: "shown",
          [l3Id]: "shown",
        },
        paths: {
          [l1Id]: "/l1",
          [l2Id]: "/l1/l2",
          [l3Id]: "/l1/l2/l3",
        },
      });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);

    const trigger = await screen.findByRole("button", {
      name: "Actions for Moved Page",
    });

    expect(screen.queryByText("Level 3")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Move page…",
      }),
    );

    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: /New parent page/ }),
    );
    fireEvent.click(screen.getByRole("option", { name: /Level 3/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await expect(
      screen.findByText("/l1/l2/l3/moved-page"),
    ).resolves.toBeTruthy();

    const movedTrigger = screen.getByRole("button", {
      name: "Actions for Moved Page",
    });

    await waitFor(() => expect(document.activeElement).toBe(movedTrigger));

    const notice = screen.getByRole("region", { name: "Move result" });

    expect(notice.getAttribute("role")).toBe("region");
    fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(document.activeElement).toBe(movedTrigger));
  });

  async function moveVanishingPage() {
    const siteId = "11111111-1111-4111-8111-111111111111";

    const publication = Promise.withResolvers<Response>();
    let held = false;
    let ordered = false;

    let serverPages: SitePageSummary[] = [
      { ...TEAM_PAGE, parentPage: null },
      {
        id: "22222222-2222-4222-8222-222222222222",
        title: "About",
        slug: "about",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-gone",
        title: "Vanishing Page",
        slug: "vanishing",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({ sites: [{ id: siteId, label: "Main" }] });
      }

      if (url.includes("/pages?")) {
        return Response.json({
          docs: serverPages,
          hasNextPage: false,
          nextPage: null,
        });
      }

      if (url.includes("/page-orders?")) {
        return Response.json({ docs: [], hasNextPage: false, nextPage: null });
      }

      if (url.includes("/web-studio/page-order") && init?.method === "POST") {
        ordered = true;

        return Response.json({ positions: {} });
      }

      if (
        url.includes("/page-publication") &&
        !serverPages.some(({ id }) => id === "p-gone")
      ) {
        held = true;

        return await publication.promise;
      }

      if (url.includes("/pages/p-gone") && init?.method === "PATCH") {
        serverPages = serverPages.filter((item) => item.id !== "p-gone");

        return Response.json({ doc: { id: "p-gone" } });
      }

      return Response.json({ states: {}, visibility: {}, paths: {} });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);

    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Vanishing Page" }),
    );
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Move page…",
      }),
    );

    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: /New parent page/ }),
    );
    fireEvent.click(screen.getByRole("option", { name: /About/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    const notice = await screen.findByRole("region", { name: "Move result" });

    await waitFor(() => expect(held).toBe(true));
    await waitFor(() =>
      expect(screen.queryByText("Vanishing Page")).toBeNull(),
    );

    return {
      notice,
      ordered: () => ordered,
      finish: async () => {
        publication.resolve(
          Response.json({ states: {}, visibility: {}, paths: {} }),
        );
        await waitFor(() => expect(client.isFetching()).toBe(0));
        await waitForFocusFrames();
      },
    };
  }

  it("keeps the newer reorder focus when the earlier move loses its row", async () => {
    const pending = await moveVanishingPage();
    await chooseAction("Team", "Move up");
    await waitFor(() => expect(pending.ordered()).toBe(true));

    const trigger = screen.getByRole("button", { name: "Actions for Team" });

    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await pending.finish();
    expect(document.activeElement).toBe(trigger);
  });

  it("stops waiting and focuses the result notice when the moved row disappears after refetch", async () => {
    const { notice, finish } = await moveVanishingPage();
    await finish();
    await waitFor(() => expect(document.activeElement).toBe(notice));
    fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("group", { name: "Page structure" }),
      ),
    );
  });

  it("turns to the right hundred after moving a page beyond the first 100 siblings", async () => {
    const siteId = "11111111-1111-4111-8111-111111111111";
    const destId = "33333333-3333-4333-8333-333333333331";
    const zetaId = "33333333-3333-4333-8333-333333333332";

    const initialSiblings: SitePageSummary[] = Array.from(
      { length: 100 },
      (_, index) => ({
        id: `p-c-${index + 1}`,
        title: `Alpha ${String(index + 1).padStart(3, "0")}`,
        slug: `alpha-${index + 1}`,
        family: "standard",
        parentPage: destId,
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );

    let serverPages: SitePageSummary[] = [
      {
        id: destId,
        title: "Destination",
        slug: "destination",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: zetaId,
        title: "Zeta Page",
        slug: "zeta-page",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      ...initialSiblings,
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/web-studio/sites")) {
        return Response.json({ sites: [{ id: siteId, label: "Main" }] });
      }

      if (url.includes("/pages?")) {
        return Response.json({
          docs: serverPages,
          hasNextPage: false,
          nextPage: null,
        });
      }

      if (url.includes("/page-orders?")) {
        return Response.json({ docs: [], hasNextPage: false, nextPage: null });
      }

      if (url.includes(`/pages/${zetaId}`) && init?.method === "PATCH") {
        serverPages = serverPages.map((item) =>
          item.id === zetaId
            ? {
                ...item,
                parentPage: destId,
                updatedAt: "2026-12-02T00:00:00.000Z",
              }
            : item,
        );

        return Response.json({ doc: { id: zetaId, parentPage: destId } });
      }

      return Response.json({
        states: {
          [destId]: "public",
          [zetaId]: "editors_only",
        },
        visibility: { [destId]: "shown" },
        paths: { [destId]: "/destination" },
      });
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    await renderWorkspace(client);

    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Zeta Page" }),
    );
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Move page…",
      }),
    );

    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: /New parent page/ }),
    );
    fireEvent.click(screen.getByRole("option", { name: /Destination/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await expect(
      screen.findByText("/destination/zeta-page"),
    ).resolves.toBeTruthy();

    const zetaTrigger = screen.getByRole("button", {
      name: "Actions for Zeta Page",
    });

    await waitFor(() => expect(document.activeElement).toBe(zetaTrigger));
  });

  it.each([
    { title: "Alpha 100", action: "Move down" },
    { title: "Alpha 001", action: "Move after…" },
  ])(
    "follows a page that its new order puts on the next hundred via $action",
    async ({ title, action }) => {
      const siblings: SitePageSummary[] = Array.from(
        { length: 101 },
        (_, index) => ({
          id: `p-${index + 1}`,
          title: `Alpha ${String(index + 1).padStart(3, "0")}`,
          slug: `alpha-${index + 1}`,
          family: "standard",
          parentPage: null,
          updatedAt: "2026-12-01T00:00:00.000Z",
        }),
      );

      let order = siblings.map((page) => page.id);
      const writes: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);

        if (init?.method === "POST" || init?.method === "PATCH") {
          writes.push(url);
        }

        if (url.includes("/web-studio/sites")) {
          return Response.json({
            sites: [
              { id: "11111111-1111-4111-8111-111111111111", label: "Main" },
            ],
          });
        }

        if (url.includes("/pages?")) {
          return Response.json({
            docs: siblings,
            hasNextPage: false,
            nextPage: null,
          });
        }

        if (url.includes("/page-orders?")) {
          return Response.json({
            docs: order.map((page, position) => ({
              id: `o-${page}`,
              page,
              position,
            })),
            hasNextPage: false,
            nextPage: null,
          });
        }

        if (url.includes("/web-studio/page-order") && init?.method === "POST") {
          order = z
            .object({
              pages: z.array(
                z.object({ id: z.string(), position: z.number() }),
              ),
            })
            .parse(JSON.parse(z.string().parse(init.body)))
            .pages.map(({ id }) => id);

          return Response.json({ positions: {} });
        }

        return Response.json({ states: {}, visibility: {}, paths: {} });
      });

      await renderWorkspace(
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      );

      if (action === "Move after…") {
        fireEvent.change(await screen.findByRole("searchbox"), {
          target: { value: "Alpha" },
        });
        await screen.findByText("101 pages found");
      }

      fireEvent.click(
        await screen.findByRole("button", { name: `Actions for ${title}` }),
      );
      fireEvent.click(
        within(await screen.findByRole("menu")).getByRole("menuitem", {
          name: action,
        }),
      );

      if (action === "Move after…") {
        const dialog = within(await screen.findByRole("dialog"));

        const input = dialog.getByPlaceholderText(
          "Search by title or draft address",
        );

        fireEvent.change(input, { target: { value: "/missing" } });
        dialog.getByText("No matching titles or draft addresses");
        fireEvent.change(input, {
          target: { value: "/alpha-101" },
        });
        fireEvent.click(dialog.getByRole("button", { name: /Alpha 101/ }));
      }

      await screen.findByText("Showing 101–101 of 101 pages");
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("aria-label")).toBe(
          `Actions for ${title}`,
        ),
      );

      const moved = action === "Move after…" ? 1 : 100;

      const others = siblings.flatMap(({ id }) =>
        id === `p-${moved}` ? [] : [id],
      );

      expect(order).toEqual([...others, `p-${moved}`]);
      expect(screen.getByText(`/alpha-${moved}`)).toBeTruthy();
      expect(writes).toEqual(["/api/web-studio/page-order"]);
    },
  );
});

describe("PageStructureList", () => {
  it("speaks identical ranges in two different lists and names each parent", async () => {
    const parents = ["About", "Who we are"];

    const pages = parents.flatMap((title) => [
      { ...TEAM_PAGE, id: title, title, parentPage: null },
      ...reports
        .slice(0, 101)
        .map((page) => ({ ...page, id: title + page.id, parentPage: title })),
    ]);

    render(
      <PageStructureList
        pages={pages}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
      />,
    );

    for (const parent of parents) {
      const row = screen.getByText(parent).closest("li");

      if (!row) {
        throw new Error("Expected a list item for each parent.");
      }

      fireEvent.click(within(row).getByRole("button", { name: "Next 1 page" }));
      await waitFor(
        () =>
          expect(
            document.querySelector("[data-ui-sdk-announcer]")?.textContent,
          ).toBe(`Pages below ${parent}. Showing 101–101 of 101 pages`),
        { timeout: 5000 },
      );
    }
  });

  it.each(["level", "search"])(
    "focuses the first page of each %s window in both directions",
    async (kind) => {
      render(
        <PageStructureList
          pages={reports}
          positions={new Map()}
          onMovePage={vi.fn<() => void>()}
          onReorder={vi.fn<() => void>()}
        />,
      );

      const search = screen.getByRole("searchbox");
      search.focus();

      if (kind === "search") {
        fireEvent.change(search, { target: { value: "Report" } });
        await screen.findByText("150 pages found");
      }

      const next = screen.getByRole("button", { name: /^Next/ });
      const previous = screen.getByRole("button", { name: /^Previous/ });
      expect(document.activeElement).toBe(search);
      next.focus();
      fireEvent.click(next);
      expect(document.activeElement).toBe(screen.getByText("Report 101"));
      expect(next.getAttribute("aria-disabled")).toBe("true");

      await waitFor(
        () =>
          expect(
            document.querySelector("[data-ui-sdk-announcer]")?.textContent,
          ).toBe("Showing 101–150 of 150 pages"),
        { timeout: 5000 },
      );

      next.focus();
      expect(document.activeElement).toBe(next);
      previous.focus();
      fireEvent.click(previous);
      expect(document.activeElement).toBe(screen.getByText("Report 001"));
      expect(previous.getAttribute("aria-disabled")).toBe("true");
      previous.focus();
      expect(document.activeElement).toBe(previous);
    },
  );

  it("finds titles and full addresses under collapsed ancestors, counts only hits and restores the tree", async () => {
    const people = ["North", "South"].map((title) => ({
      ...TEAM_PAGE,
      id: title,
      title: `${title} office`,
      slug: title.toLowerCase(),
      parentPage: TEAM_PAGE.id,
    }));

    render(
      <PageStructureList
        pages={[...PAGES, ...people]}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Collapse pages below About" }),
    );

    const search = screen.getByRole("searchbox", {
      name: "Search page structure",
    });

    expect(search.getAttribute("placeholder")).toBe(
      "Search by title or draft address",
    );
    fireEvent.change(search, { target: { value: " OFFICE " } });
    await screen.findByText("2 pages found");
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(
      ["About", "Team", "North office", "South office"],
    );
    fireEvent.change(search, { target: { value: "/ABOUT/team/south" } });
    await screen.findByText("1 page found");
    expect(screen.queryByText("North office")).toBeNull();
    expect(screen.getByText("South office")).toBeTruthy();
    fireEvent.change(search, { target: { value: "nowhere" } });
    await screen.findByText("No matching titles or draft addresses");
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    expect(screen.queryByText("Team")).toBeNull();
    expect(screen.getByText("Home")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Expand pages below About" }),
    ).toBeTruthy();
  });

  it("announces matching choices and focuses the first new choice on the last batch", async () => {
    const pages = Array.from({ length: 102 }, (_, i) => ({
      ...TEAM_PAGE,
      parentPage: null,
      id: `p-${i}`,
      slug: `page-${i}`,
      title: `Page ${String(i).padStart(3, "0")}`,
    }));

    render(
      <PageStructureList
        pages={pages}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Page 000" }),
    );
    const menu = within(await screen.findByRole("menu"));
    fireEvent.click(menu.getByRole("menuitem", { name: "Move after…" }));
    await waitForFocusFrames();
    const dialog = within(await screen.findByRole("dialog"));
    const input = dialog.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "Page 100" } });
    expect(dialog.getByRole("status").textContent).toBe("1 page found");
    const count = dialog.getByText("1 page found");
    expect(count.getAttribute("aria-live")).toBe("polite");
    fireEvent.change(input, { target: { value: "Page" } });
    expect(dialog.getByRole("status").textContent).toBe("101 pages found");
    expect(dialog.getByText("101 pages found")).toBe(count);
    const more = dialog.getByRole("button", { name: "Show more pages" });
    more.focus();
    fireEvent.click(more);
    expect(document.activeElement).toBe(
      dialog.getByRole("button", { name: /Page 101/ }),
    );
    expect(more.isConnected).toBe(false);
  });

  it("renders a nested list with expand/collapse buttons, addresses, and row actions", async () => {
    const onMovePage = vi.fn<() => void>();
    const onReorder = vi.fn<() => void>();

    render(
      <PageStructureList
        pages={PAGES}
        positions={
          new Map([
            ["p-home", 0],
            ["p-about", 1],
            ["p-who", 2],
          ])
        }
        onMovePage={onMovePage}
        onReorder={onReorder}
      />,
    );

    const toggle = screen.getByRole("button", {
      name: "Collapse pages below About",
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("/about/team")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("/about/team")).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByText("/about/team")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Actions for About" }));
    const menu = await screen.findByRole("menu");

    expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move down" }));
    expect(onReorder).toHaveBeenCalledWith(
      null,
      ["p-home", "p-about", "p-who"],
      expect.objectContaining({ id: "p-about" }),
      "down",
    );

    fireEvent.click(screen.getByRole("button", { name: "Actions for About" }));
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Move page…",
      }),
    );
    expect(onMovePage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p-about" }),
      expect.anything(),
    );
  });

  it("paginates levels larger than 100 pages and keeps visible pages synced when the last page shrinks", async () => {
    const many: SitePageSummary[] = Array.from({ length: 101 }, (_, index) => ({
      id: `p-${index + 1}`,
      title: `Page ${String(index + 1).padStart(3, "0")}`,
      slug: `page-${index + 1}`,
      family: "standard",
      parentPage: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));

    let reportedVisible = 0;

    const view = render(
      <PageStructureList
        pages={many}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
        onVisibleChange={(visible) => {
          reportedVisible = visible.length;
        }}
      />,
    );

    expect(screen.getByText("Page 001")).toBeTruthy();
    expect(screen.queryByText("Page 101")).toBeNull();
    expect(screen.getByText("Showing 1–100 of 101 pages")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Previous 0/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next 1 page" }));
    expect(screen.getByText("Page 101")).toBeTruthy();
    expect(screen.queryByText("Page 001")).toBeNull();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(reportedVisible).toBe(1);

    const search = screen.getByRole("searchbox", {
      name: "Search page structure",
    });

    fireEvent.change(search, { target: { value: "Page 001" } });
    await screen.findByText("Page 001");
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByText("Page 101")).toBeTruthy();
    expect(screen.queryByText("Page 001")).toBeNull();

    view.rerender(
      <PageStructureList
        pages={many.slice(0, 100)}
        positions={new Map()}
        onMovePage={vi.fn<() => void>()}
        onReorder={vi.fn<() => void>()}
        onVisibleChange={(visible) => {
          reportedVisible = visible.length;
        }}
      />,
    );

    expect(screen.getByText("Page 001")).toBeTruthy();
    expect(reportedVisible).toBe(100);
  });
});

describe("MovePageDialog", () => {
  it("saves the draft with the loaded timestamp and reports the publish reminder", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ doc: { id: "p-team" } }));

    const onMoved =
      vi.fn<
        (result: {
          parentPage: string | null;
          page: { updatedAt: string };
        }) => void
      >();

    const onClose = vi.fn<() => void>();

    render(
      <MovePageDialog
        open
        apiRoute="/web-studio/api"
        page={TEAM_PAGE}
        pages={PAGES}
        onMoved={onMoved}
        onClose={onClose}
      />,
    );

    const dialog = await screen.findByRole("dialog");

    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "New parent page About (/about)",
      }),
    );
    fireEvent.click(screen.getByRole("option", { name: /Who we are/ }));

    expect(
      within(dialog).getByText("New address: /who-we-are/team"),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/web-studio/api/pages/p-team?draft=true&depth=0");
    expect(init?.method).toBe("PATCH");
    expect(init?.body).toBe(JSON.stringify({ parentPage: "p-who" }));
    expect(new Headers(init?.headers).get("x-asym-web-studio-loaded-at")).toBe(
      "2026-12-01T00:00:00.000Z",
    );

    expect(onMoved).toHaveBeenCalledWith({
      page: TEAM_PAGE,
      parentPage: "p-who",
      message: "Not public yet. Publish “Team” to change its address.",
    });
  });

  it("shows the 503 lock-wait message verbatim without losing the dialog", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json(
        {
          errors: [
            {
              message:
                "Somebody else is changing the page structure. Your text is still here. Try again.",
            },
          ],
        },
        { status: 503 },
      ),
    );

    const onMoved =
      vi.fn<
        (result: {
          parentPage: string | null;
          page: { updatedAt: string };
        }) => void
      >();

    render(
      <MovePageDialog
        open
        apiRoute="/web-studio/api"
        page={TEAM_PAGE}
        pages={PAGES}
        onMoved={onMoved}
        onClose={vi.fn<() => void>()}
      />,
    );

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "New parent page About (/about)",
      }),
    );
    fireEvent.click(screen.getByRole("option", { name: /Top level/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await expect(
      within(dialog).findByText(
        "Somebody else is changing the page structure. Your text is still here. Try again.",
      ),
    ).resolves.toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
  });

  it("plans from the chosen parent’s live address, warns for unpublished parents, and notes returning to a live address", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ doc: { id: "p-team" } }));

    const onMoved =
      vi.fn<
        (result: {
          parentPage: string | null;
          page: { updatedAt: string };
        }) => void
      >();

    const movedTeamPage: SitePageSummary = {
      id: "p-team",
      title: "Team",
      slug: "team",
      family: "standard",
      parentPage: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    const renamedParentPages: readonly SitePageSummary[] = [
      {
        id: "p-about",
        title: "About us",
        slug: "who-we-are",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-draft",
        title: "Draft parent",
        slug: "draft-parent",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      movedTeamPage,
    ];

    render(
      <MovePageDialog
        open
        apiRoute="/web-studio/api"
        page={movedTeamPage}
        pages={renamedParentPages}
        publication={{
          status: "ready",
          states: {
            "p-about": "older_version_public",
            "p-draft": "editors_only",
            "p-team": "older_version_public",
          },
          visibility: {
            "p-about": "shown",
            "p-team": "shown",
          },
          paths: {
            "p-about": "/about",
            "p-team": "/about/team",
          },
        }}
        onMoved={onMoved}
        onClose={vi.fn<() => void>()}
      />,
    );

    const dialog = await screen.findByRole("dialog");

    const picker = within(dialog).getByRole("button", {
      name: "New parent page Top level",
    });

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /Draft parent/ }));
    expect(
      within(dialog).getByRole("button", {
        name: "New parent page Draft parent (/draft-parent)",
      }),
    ).toBe(picker);
    expect(
      within(dialog).getByText(
        "Publish “Draft parent” first before publishing “Team” here.",
      ),
    ).toBeTruthy();

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /About us/ }));
    expect(
      within(dialog).getByRole("button", {
        name: "New parent page About us (/who-we-are)",
      }),
    ).toBe(picker);
    expect(within(dialog).getByText("New address: /about/team")).toBeTruthy();
    expect(
      within(dialog).queryByText("New address: /who-we-are/team"),
    ).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onMoved).toHaveBeenCalledWith(
      expect.objectContaining({
        parentPage: "p-about",
        message: "Moved “Team” back to its live address (/about/team).",
      }),
    );
  });

  it.each([
    { reason: "missing page", data: {} },
    {
      reason: "no parent field",
      data: { id: "p-team", updatedAt: TEAM_PAGE.updatedAt },
    },
    {
      reason: "invalid parent",
      data: { id: "p-team", parentPage: {}, updatedAt: TEAM_PAGE.updatedAt },
    },
    { reason: "missing timestamp", data: { id: "p-team", parentPage: null } },
    {
      reason: "another page",
      data: { id: "p-who", parentPage: null, updatedAt: TEAM_PAGE.updatedAt },
    },
  ])(
    "does not confirm a top-level move from a read with $reason",
    async ({ data }) => {
      const moved = {
        id: "p-team",
        parentPage: null,
        updatedAt: "2026-12-02T00:00:00.000Z",
      };

      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValueOnce(new TypeError("lost reply"))
        .mockResolvedValueOnce(Response.json(data))
        .mockResolvedValueOnce(Response.json(moved));

      const onMoved = vi.fn<() => void>();

      render(
        <MovePageDialog
          open
          apiRoute="/web-studio/api"
          page={TEAM_PAGE}
          pages={PAGES}
          onMoved={onMoved}
          onClose={vi.fn<() => void>()}
        />,
      );
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.click(dialog.getByRole("button", { name: /New parent page/ }));
      fireEvent.click(screen.getByRole("option", { name: /Top level/ }));
      const move = dialog.getByRole("button", { name: "Move page" });
      fireEvent.click(move);
      await waitFor(() => expect(move.hasAttribute("disabled")).toBe(false));
      expect(onMoved).not.toHaveBeenCalled();
      expect(dialog.getByRole("alert")).toBeTruthy();
      fireEvent.click(move);
      await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
        "PATCH",
        "GET",
        "GET",
      ]);
    },
  );

  it.each([
    { reason: "truncated", reply: () => new Response('{"doc":') },
    {
      reason: "for another page",
      reply: () => Response.json({ doc: { id: "p-who" } }),
    },
    {
      reason: "for another destination",
      reply: () =>
        Response.json({ doc: { id: "p-team", parentPage: "p-about" } }),
    },
  ])(
    "reads the saved page when a successful move reply is $reason",
    async ({ reply }) => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(reply())
        .mockResolvedValueOnce(
          Response.json({
            id: "p-team",
            parentPage: null,
            updatedAt: "2026-12-02T00:00:00.000Z",
          }),
        );

      const onMoved = vi.fn<() => void>();

      render(
        <MovePageDialog
          open
          apiRoute="/web-studio/api"
          page={TEAM_PAGE}
          pages={PAGES}
          onMoved={onMoved}
          onClose={vi.fn<() => void>()}
        />,
      );
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.click(dialog.getByRole("button", { name: /New parent page/ }));
      fireEvent.click(screen.getByRole("option", { name: /Top level/ }));
      fireEvent.click(dialog.getByRole("button", { name: "Move page" }));
      await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
        "PATCH",
        "GET",
      ]);
      expect(onMoved.mock.calls).toMatchObject([
        [{ page: { updatedAt: "2026-12-02T00:00:00.000Z" }, parentPage: null }],
      ]);
    },
  );

  it("reconciles a lost move reply against the server before retrying so it never blames another editor", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("still offline"))
      .mockResolvedValueOnce(
        Response.json({
          id: "p-team",
          parentPage: "p-who",
          updatedAt: "2026-12-02T00:00:00.000Z",
        }),
      );

    const onMoved =
      vi.fn<
        (result: {
          parentPage: string | null;
          page: { updatedAt: string };
        }) => void
      >();

    render(
      <MovePageDialog
        open
        apiRoute="/web-studio/api"
        page={TEAM_PAGE}
        pages={PAGES}
        onMoved={onMoved}
        onClose={vi.fn<() => void>()}
      />,
    );

    const dialog = await screen.findByRole("dialog");

    const picker = within(dialog).getByRole("button", {
      name: /New parent page/,
    });

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /Who we are/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await expect(
      within(dialog).findByText(
        "Couldn’t save the move. Check your connection and try again.",
      ),
    ).resolves.toBeTruthy();
    expect(picker.getAttribute("aria-invalid")).toBe("true");
    expect(onMoved).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Move page" }));

    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH"),
    ).toHaveLength(1);
    const movedCall = onMoved.mock.calls[0]?.[0];

    expect(movedCall?.parentPage).toBe("p-who");
    expect(movedCall?.page.updatedAt).toBe("2026-12-02T00:00:00.000Z");
  });
});
