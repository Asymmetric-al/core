// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  startTransition,
  use,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  ListQueryProvider,
  RootProviders,
  TableColumnsProvider,
  useListQuery,
  useRouteTransition,
  useTableColumns,
} from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { createClientConfig } from "../../../apps/admin/node_modules/payload/dist/index.js";
import { Link } from "../../../apps/admin/src/cms-ui/web-studio/routing";
import { NextRouterAdapter } from "../../../apps/admin/src/cms/payload-next-router-adapter";
import { runDetached } from "../../../packages/database/detached";
import { installStudioBrowser } from "../apps/admin/web-studio-browser";
import { dashboardRequest } from "../apps/admin/web-studio-dashboard-payload";

import type { Column } from "../../../apps/admin/node_modules/payload/dist/index.js";
import type { ComponentProps, ReactNode } from "react";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-1346: Next's bundler gives the App Router its own Link under this name. Outside the bundler the name leads to the Pages Router's Link, which these pages never use.
vi.mock("next/link", () => import("./app-router-link"));

const LIST = "/web-studio/collections/pages";
const MENU = "/web-studio/collections/navigation/7";

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const eventually = (check: () => void) => vi.waitFor(check, 5000);

const { payload, i18n } = await dashboardRequest();

const user = {
  id: "00000000-0000-4000-8000-0000000000c1",
  collection: "users",
  email: "editor@example.org",
};

const rootData: ComponentProps<typeof RootProviders>["data"] = {
  clientConfig: createClientConfig({
    config: payload.config,
    i18n,
    importMap: {},
    user: true,
  }),
  dateFNSKey: "en-US",
  dir: "ltr",
  fallbackLang: "en",
  highContrastMode: false,
  isEmbedded: false,
  isNavOpen: true,
  languageCode: "en",
  languageOptions: [],
  permissions: null,
  suppressHydrationWarning: false,
  theme: "light",
  themeSource: "default",
  translations: i18n.translations,
  user,
};

const columnsIn = (order: string): Column[] =>
  order.split(",").map((accessor) => ({
    accessor,
    active: true,
    field: { name: accessor, type: "text" },
    Heading: null,
    renderedCells: [],
  }));

function openStudio() {
  const answers: (() => void)[] = [];
  const asked: string[] = [];
  const columnOrders: string[] = [];
  const holds: (() => void)[] = [];
  const shown: { address: string; isTransitioning: boolean }[] = [];
  let draws = 0;
  let endedChanges = 0;

  function Reader({ address }: { address: string }) {
    const { isTransitioning } = useRouteTransition();

    useLayoutEffect(() => {
      shown.push({ address, isTransitioning });
    }, [address, isTransitioning]);

    return <output>{address}</output>;
  }

  function NextApp({ children }: { children: ReactNode }) {
    const [address, setAddress] = useState<Promise<URL> | URL>(
      () => new URL(LIST, window.location.href),
    );

    const { pathname, search } =
      address instanceof URL ? address : use(address);

    const router = useMemo(() => {
      const go = (href: string) => {
        const next = new URL(href, new URL(LIST, window.location.href));
        asked.push(href);

        const answered = new Promise<void>((resolve) => {
          answers.push(resolve);
        });

        startTransition(() => setAddress(answered.then(() => next)));
      };

      return {
        back: vi.fn(),
        bfcacheId: "studio",
        forward: vi.fn(),
        prefetch: vi.fn(),
        push: go,
        refresh: vi.fn(),
        replace: go,
      };
    }, []);

    useInsertionEffect(() => {
      window.history.replaceState(null, "", `${pathname}${search}`);
    }, [pathname, search]);

    const searchParams = useMemo(() => new URLSearchParams(search), [search]);
    const order = searchParams.get("columns") ?? '["title","slug"]';

    const columnState = useMemo(
      () => columnsIn(order.replaceAll(/["[\]]/gu, "")),
      [order],
    );

    return (
      <AppRouterContext value={router}>
        <PathnameContext value={pathname}>
          <PathParamsContext value={{}}>
            <SearchParamsContext value={searchParams}>
              <RootProviders
                data={rootData}
                RouterAdapter={NextRouterAdapter}
                serverFunction={async () => await Promise.resolve(null)}
              >
                <ListQueryProvider
                  collectionSlug="pages"
                  data={undefined}
                  modifySearchParams
                  query={{ limit: 10 }}
                >
                  <TableColumnsProvider
                    collectionSlug="pages"
                    columnState={columnState}
                  >
                    {children}
                    <Reader address={`${pathname}${search}`} />
                  </TableColumnsProvider>
                </ListQueryProvider>
              </RootProviders>
            </SearchParamsContext>
          </PathParamsContext>
        </PathnameContext>
      </AppRouterContext>
    );
  }

  function DrawCounter() {
    useRouteTransition();
    draws += 1;

    return null;
  }

  function Panel() {
    const { holdRouteTransition } = useRouteTransition();

    useEffect(() => holdRouteTransition(), [holdRouteTransition]);

    return <p>A panel that asks for more time</p>;
  }

  function PanelSwitch() {
    const [isOpen, setIsOpen] = useState(false);

    return (
      <>
        <button
          type="button"
          onClick={() => startTransition(() => setIsOpen(!isOpen))}
        >
          Panel
        </button>
        {isOpen ? <Panel /> : null}
      </>
    );
  }

  function Controls() {
    const { holdRouteTransition, startRouteTransition } = useRouteTransition();
    const list = useListQuery();
    const { columns, setColumns } = useTableColumns();
    const router = use(AppRouterContext);
    const order = columns.map(({ accessor }) => accessor).join(",");

    useLayoutEffect(() => {
      columnOrders.push(order);
    }, [order]);

    const search = (words: string) => () =>
      runDetached(Promise.resolve(list.handleSearchChange?.(words)));

    const change = async () => {
      await startRouteTransition();
      endedChanges += 1;
    };

    const controls = new Map<string, () => void>([
      ["Change", () => runDetached(change())],
      [
        "Hold",
        () => {
          holds.push(holdRouteTransition());
        },
      ],
      [
        "Hold and leave",
        () =>
          startTransition(() => {
            holds.push(holdRouteTransition());
            router?.push(MENU);
          }),
      ],
      [
        "Next page",
        () => runDetached(Promise.resolve(list.handlePageChange?.(2))),
      ],
      ["Search one", search("one")],
      ["Search two", search("two")],
      ["Slug first", () => runDetached(setColumns(columnsIn("slug,title")))],
      [
        "Sort",
        () => runDetached(Promise.resolve(list.handleSortChange?.("title"))),
      ],
    ]);

    return Array.from(controls, ([name, run]) => (
      <button key={name} type="button" onClick={run}>
        {name}
      </button>
    ));
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  onTestFinished(() => {
    for (const release of holds) {
      release();
    }

    root.unmount();
  });

  root.render(
    <NextApp>
      <DrawCounter />
      <Link href={MENU}>Menu</Link>
      <Controls />
      <PanelSwitch />
    </NextApp>,
  );

  return {
    address: () => container.querySelector("output")?.textContent ?? "",
    answer: () => answers.shift()?.(),
    asked,
    click: (name: string) =>
      [...container.querySelectorAll<HTMLElement>("a, button")]
        .find((element) => element.textContent === name)
        ?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        ),
    columnOrders,
    draws: () => draws,
    endedChanges: () => endedChanges,
    lines: () =>
      [
        ...container.querySelectorAll<HTMLElement>(
          ".progress-bar:not(.progress-bar--fade-out) > .progress-bar__progress",
        ),
      ].map(({ style }) => style.width),
    opened: async () => {
      await eventually(() => expect(container.textContent).toContain("Sort"));
      await pause(50);
      draws = 0;
    },
    release: () => holds.shift()?.(),
    shown,
    text: () => container.textContent,
  };
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });

beforeEach(() => {
  window.history.replaceState(null, "", LIST);
  installStudioBrowser(() => false);
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ user })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("while another page is on its way", () => {
  it.each([
    ["a link", "Menu", MENU],
    ["a sorted list", "Sort", "sort=title"],
    ["a search", "Search one", "search=one"],
    ["the next page of a list", "Next page", "page=2"],
  ])(
    "draws the shown page once, under one line, and once more when the new one comes: %s",
    async (_label, name, destination) => {
      const studio = openStudio();
      await studio.opened();

      studio.click(name);
      await pause(1500);
      expect(studio.asked).toHaveLength(1);
      expect(studio.address()).toBe(LIST);
      expect(studio.lines()).toEqual(["40%"]);
      expect(studio.draws()).toBe(1);

      studio.answer();
      await eventually(() => expect(studio.address()).toContain(destination));
      await eventually(() => expect(studio.lines()).toEqual([]));
      expect(studio.draws()).toBe(2);
      expect(studio.shown).toEqual([
        { address: LIST, isTransitioning: false },
        { address: LIST, isTransitioning: true },
        { address: studio.address(), isTransitioning: false },
      ]);
    },
  );

  it("goes on with the last search when a second one comes before the first answer", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Search one");
    await eventually(() => expect(studio.asked).toHaveLength(1));
    studio.click("Search two");
    await eventually(() => expect(studio.asked).toHaveLength(2));
    studio.answer();
    await pause(600);
    expect(studio.address()).toBe(LIST);

    studio.answer();
    await eventually(() => expect(studio.address()).toContain("search=two"));
    expect(studio.shown.map(({ address }) => address)).not.toContainEqual(
      expect.stringContaining("search=one"),
    );
  });

  it("shows moved columns at once and never the old order again", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Slug first");
    await eventually(() => expect(studio.asked).toHaveLength(1));
    await pause(600);
    expect(studio.address()).toBe(LIST);
    expect(studio.lines()).toEqual(["40%"]);

    studio.answer();
    await eventually(() => expect(studio.address()).toContain("columns="));
    await eventually(() => expect(studio.lines()).toEqual([]));
    expect(studio.columnOrders).toEqual(["title,slug", "slug,title"]);
  });

  it("waits for a part that asks for more time", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Hold");
    studio.click("Menu");
    await eventually(() => expect(studio.asked).toHaveLength(1));
    studio.answer();
    await pause(300);
    expect(studio.address()).toBe(LIST);
    expect(studio.lines()).toEqual(["40%"]);

    studio.release();
    await eventually(() => expect(studio.address()).toBe(MENU));
    await eventually(() => expect(studio.lines()).toEqual([]));
    expect(studio.shown.at(-1)).toEqual({
      address: MENU,
      isTransitioning: false,
    });
  });

  it("waits also for a part that asks while the change is waiting already", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Hold");
    studio.click("Change");
    await pause(50);
    studio.click("Hold");
    studio.release();
    await pause(300);
    expect(studio.endedChanges()).toBe(0);
    expect(studio.lines()).toEqual(["40%"]);

    studio.release();
    await eventually(() => expect(studio.endedChanges()).toBe(1));
    await eventually(() => expect(studio.lines()).toEqual([]));
  });

  it("shows a held page also when the hold before it is still on its way", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Hold and leave");
    await eventually(() => expect(studio.asked).toEqual([MENU]));
    studio.release();
    studio.click("Hold");
    await eventually(() => expect(studio.lines()).toEqual(["40%"]));
    expect(studio.shown.at(-1)).toEqual({
      address: LIST,
      isTransitioning: true,
    });

    studio.answer();
    await eventually(() => expect(studio.address()).toBe(MENU));
    expect(studio.lines()).toEqual(["40%"]);

    studio.release();
    await eventually(() => expect(studio.lines()).toEqual([]));
  });

  it("lets a part that asked for more time be taken away", async () => {
    const studio = openStudio();
    await studio.opened();

    studio.click("Panel");
    await eventually(() => expect(studio.text()).toContain("more time"));
    await eventually(() => expect(studio.lines()).toEqual(["40%"]));

    studio.click("Panel");
    await eventually(() => expect(studio.text()).not.toContain("more time"));
    await eventually(() => expect(studio.lines()).toEqual([]));
  });
});
