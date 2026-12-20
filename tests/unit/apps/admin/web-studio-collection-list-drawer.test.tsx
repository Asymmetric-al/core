// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
} from "@testing-library/react";
import {
  beforeEach,
  onTestFinished,
  afterEach,
  expect,
  test,
  vi,
} from "vitest";

import { NativeCollectionListView } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/NativeCollectionListView";
import { StudioLayout } from "../../../../apps/admin/src/cms-ui/web-studio/shell/studio-layout";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  bfcacheId: "studio",
};

function render(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  onTestFinished(() => client.clear());

  return renderView(
    <QueryClientProvider client={client}>
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/web-studio/collections/media">
          {ui}
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    </QueryClientProvider>,
  );
}

const TABBABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";

function tabStops(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && !element.closest("[hidden],[inert]"),
  );
}

function skipLinks() {
  return screen
    .getAllByRole("link")
    .filter((link) => /^skip to/i.test(link.textContent ?? ""));
}

const request = vi
  .fn<typeof fetch>()
  .mockRejectedValue(new Error("Unexpected Studio request"));

beforeEach(() => {
  vi.stubGlobal("fetch", request);

  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const fixture = vi.hoisted(() => ({
  isInDrawer: false,
  hasRecord: false,
  selected: false,
  preference: vi.fn(async () => null),
  recent: vi.fn(async () => ({ items: [], page: 1, totalDocs: 0 })),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload supplies drawer mode, column and selection state and owns the bulk dialogs, which need its running admin form and server actions.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useListDrawerContext: () => ({ isInDrawer: fixture.isInDrawer }),
    DefaultListView: ({ collectionSlug }: { collectionSlug: string }) => (
      <div data-testid="payload-list">{collectionSlug}</div>
    ),
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useAuth: () => ({ user: { email: "editor@example.test" } }),
    usePreferences: () => ({
      getPreference: fixture.preference,
      setPreference: vi.fn(),
    }),
    useServerFunctions: () => ({
      serverFunction: fixture.recent,
    }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio" },
      },
      getEntityConfig: () => ({
        slug: "media",
        admin: { useAsTitle: "title" },
        fields: [],
        labels: { plural: "Media" },
      }),
    }),
    TableColumnsProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    RelationshipProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    SelectionProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    useRouteTransition: () => ({ isTransitioning: false }),
    useTableColumns: () => ({ columns: [] }),
    useSelection: () => ({
      count: fixture.selected ? 1 : 0,
      selected: new Map([["record", fixture.selected]]),
      selectedIDs: fixture.selected ? ["record"] : [],
    }),

    useListQuery: () => ({
      data: fixture.hasRecord
        ? { docs: [{ id: "record", title: "First record" }], totalDocs: 1 }
        : { docs: [], totalDocs: 0 },
    }),
    EditMany: () => <button type="button">Edit selection</button>,
    DeleteMany: ({ hasDeletePermission }: { hasDeletePermission: boolean }) => (
      <button type="button" disabled={!hasDeletePermission}>
        Delete selection
      </button>
    ),
  }),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (request.mock.calls.length > 0) {
    throw new Error("Unexpected Studio request");
  }

  fixture.isInDrawer = false;
  fixture.hasRecord = false;
  fixture.selected = false;
});

const props = {
  collectionSlug: "media",
  columnState: [],
  hasCreatePermission: true,
  newDocumentURL: "/web-studio/collections/media/create",
  viewType: "list",
} satisfies React.ComponentProps<typeof NativeCollectionListView>;

test.each([["navigation", "Navigation", "New navigation"]] as const)(
  "uses the shared records grid for %s, a collection without drafts (D-18: WP6 part 2b retires the cms-users and tenants lists)",
  (collectionSlug, title, createLabel) => {
    fixture.hasRecord = true;
    render(
      <NativeCollectionListView
        {...props}
        collectionSlug={collectionSlug}
        newDocumentURL={`/web-studio/collections/${collectionSlug}/create`}
      />,
    );
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: createLabel }).getAttribute("href"),
    ).toBe(`/web-studio/collections/${collectionSlug}/create`);
    expect(screen.getByRole("region", { name: title })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: /status/i })).toBeNull();
    expect(
      screen.getByRole("link", { name: "First record" }).getAttribute("href"),
    ).toBe(`/web-studio/collections/${collectionSlug}/record`);
    expect(screen.getByRole("link", { name: "Skip to records" })).toBeTruthy();
  },
);

test("renders the Studio list page on its own route", () => {
  render(<NativeCollectionListView {...props} />);
  expect(screen.getByTestId("web-studio-native-shell")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Media" })).toBeTruthy();
  expect(screen.queryByTestId("payload-list")).toBeNull();
});

test("skips list controls and focuses the records", () => {
  render(<NativeCollectionListView {...props} />);
  const skip = screen.getByRole("link", { name: "Skip to records" });
  const targetId = skip.getAttribute("href")?.slice(1);
  const target = targetId ? document.querySelector(`[id="${targetId}"]`) : null;
  expect(target?.contains(screen.getByRole("region", { name: "Media" }))).toBe(
    true,
  );
  expect(target?.getAttribute("tabindex")).toBe("-1");
  fireEvent.click(skip);
  expect(document.activeElement).toBe(target);
});

test("puts both skip links before shell controls and focuses the first record", () => {
  fixture.hasRecord = true;
  render(<NativeCollectionListView {...props} />);
  const content = screen.getByRole("link", { name: "Skip to main content" });
  const skip = screen.getByRole("link", { name: "Skip to records" });
  expect(tabStops(document.body).slice(0, 2)).toEqual([content, skip]);
  expect(skipLinks()).toEqual([content, skip]);
  fireEvent.click(skip);
  expect(document.activeElement).toBe(
    screen.getByRole("link", { name: "First record" }),
  );
});

test.each([
  ["wide", false],
  ["narrow", true],
])(
  "lets a standalone Studio screen skip its top bar and rail on a %s screen",
  (_label, narrow) => {
    vi.stubGlobal("innerWidth", narrow ? 390 : 1280);
    render(
      <StudioLayout currentLabel="Page not found">
        <h1>Page not found</h1>
        <a href="/web-studio">Back to Web Studio</a>
      </StudioLayout>,
    );

    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(tabStops(document.body)[0]).toBe(skip);
    expect(skipLinks()).toEqual([skip]);

    const targetId = skip.getAttribute("href")?.slice(1) ?? "";
    const target = document.querySelector<HTMLElement>(`[id="${targetId}"]`);

    if (!target) {
      throw new Error(`Missing skip target #${targetId}`);
    }

    expect(target.tabIndex).toBe(-1);
    expect(tabStops(target)[0]).toBe(
      screen.getByRole("link", { name: "Back to Web Studio" }),
    );
    expect(target.contains(screen.getByTestId("web-studio-native-shell"))).toBe(
      false,
    );

    const rail = screen.getByRole("navigation", { name: "Studio sections" });
    expect(target.contains(rail)).toBe(false);
    expect(
      rail.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  },
);

test("the document drawer skips to its own content while the page behind it is inert", () => {
  render(
    <>
      <div aria-hidden="true" inert>
        <StudioLayout sectionLabel="Navigation">Edit navigation</StudioLayout>
      </div>
      <StudioLayout sectionLabel="Pages">Edit linked page</StudioLayout>
    </>,
  );

  const skip = screen.getByRole("link", { name: "Skip to main content" });
  const targetId = skip.getAttribute("href")?.slice(1);
  const target = document.querySelector(`[id="${targetId}"]`);
  expect(target).toBe(screen.getByRole("main"));
});

test("hands Payload's list drawers its stock list, so rows select instead of navigating", () => {
  fixture.isInDrawer = true;
  render(<NativeCollectionListView {...props} />);
  expect(screen.getByTestId("payload-list").textContent).toBe("media");
  expect(screen.queryByTestId("web-studio-native-shell")).toBeNull();
});

test("offers Payload's bulk actions only where its list allows row selection", () => {
  fixture.hasRecord = true;
  fixture.selected = true;
  const view = render(<NativeCollectionListView {...props} />);
  expect(screen.queryByRole("checkbox", { name: /First record/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete selection" })).toBeNull();
  view.unmount();
  render(
    <NativeCollectionListView
      {...props}
      enableRowSelections
      disableBulkEdit
      hasDeletePermission
    />,
  );
  expect(screen.getByRole("checkbox", { name: /First record/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit selection" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Delete selection" }),
  ).toHaveProperty("disabled", false);
});
