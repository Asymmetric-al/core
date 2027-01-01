// @vitest-environment jsdom

import { StudioStarterFamilies } from "../../../../apps/admin/src/cms-ui/web-studio/flows/studio-templates";
import { PAGE_FAMILIES } from "../../../../apps/admin/src/cms/page-family";

import { cleanup, render, screen, within } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { sanitizePermissions } from "../../../../apps/admin/node_modules/payload/dist/utilities/sanitizePermissions.js";
import {
  coreSession,
  fakePayload,
  LATEST_PAGE,
  TENANT,
} from "./web-studio-dashboard-payload";

import { WEB_STUDIO_COLLECTIONS } from "../../../../apps/admin/src/cms-ui/web-studio/collections/config";
import { loadWebStudioDashboardData } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data";
import { WebStudioDashboard } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/web-studio-dashboard";

import type { WebStudioDashboardData } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data";

const READS_PER_LOAD = 2 * WEB_STUDIO_COLLECTIONS.length + 4;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The dashboard renders permissions from its supplied data without starting Payload's admin session, loading preferences or fetching recent documents.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useAuth: () => ({ user: { id: 1 } }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account" } },
        routes: { api: "/api/cms", admin: "/web-studio" },
        collections: [],
        serverURL: "",
      },
    }),
    useLocale: () => ({ code: "en" }),
    usePreferences: () => ({
      getPreference: readPreference,
      setPreference: vi.fn(),
    }),
    useServerFunctions: () => ({ serverFunction: readDocuments }),
  }),
);

const OTHER_PAGE = "6b222222-2222-4222-8222-222222222222";
const APPEAL_PAGE = "7c333333-3333-4333-8333-333333333333";

const readPreference = async () => undefined;
const readDocuments = async () => ({ items: [], page: 1, totalDocs: 0 });

function renderDashboard(data: WebStudioDashboardData) {
  return render(
    <QueryProvider>
      <StudioStarterFamilies families={PAGE_FAMILIES}>
        <WebStudioDashboard data={data} />
      </StudioStarterFamilies>
    </QueryProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadWebStudioDashboardData (D-18: WP6 part 2b leaves pages, navigation and media, and retires the Administration lists)", () => {
  it("does not read releases for the organization when there is no website", async () => {
    const fixture = await fakePayload({ siteId: null });
    const open = vi.fn(coreSession({ [LATEST_PAGE]: "not_shown" }));

    const { pagesToCheck, takenDown } = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open,
      permissions: undefined,
    });

    expect(open).not.toHaveBeenCalled();
    expect(pagesToCheck).toEqual({ items: [], more: 0, unchecked: "none" });
    expect(takenDown).toEqual({ items: [], more: 0, failed: false });
  });

  it("counts every native collection through tenant-scoped Local API reads", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: sanitizePermissions({
        collections: {
          "cms-users": { fields: {}, read: { permission: true } },
          tenants: { fields: {}, read: { permission: false } },
        },
      }),
    });

    for (const call of [
      ...fixture.count.mock.calls,
      ...fixture.find.mock.calls,
    ]) {
      expect(call[0]).toMatchObject({
        overrideAccess: false,
        req: fixture.req,
      });
    }

    const pages = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "pages");

    expect(pages).toMatchObject({
      title: "Pages",
      href: "/web-studio/collections/pages",
      total: 14,
      editorsOnly: 14,
      editorsOnlyFailed: false,
    });
    expect(
      fixture.count.mock.calls.filter(([args]) => args.collection === "pages"),
    ).toHaveLength(1);

    const media = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "media");

    expect(media).toMatchObject({
      total: 6,
      editorsOnly: null,
      editorsOnlyFailed: false,
    });

    expect(data.recent.map((doc) => doc.title)).toEqual([
      "Latest navigation",
      "Latest pages",
      "Latest media",
    ]);
    expect(data.recent[0]).toMatchObject({
      href: "/web-studio/collections/navigation/navigation-1",
      collectionLabel: "Navigation",
    });
    expect(
      fixture.count.mock.calls.map(([args]) => args.collection),
    ).not.toEqual(expect.arrayContaining(["cms-users"]));
  });

  it("lists no administration, whatever the reader may read", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: {
        collections: {
          "principal-links": { fields: {}, read: true },
          "site-presentations": { fields: {}, read: true },
        },
      },
    });

    expect(Object.keys(data).sort()).toEqual([
      "groups",
      "pagesToCheck",
      "recent",
      "recentFailedCollections",
      "takenDown",
    ]);
    const counted = fixture.count.mock.calls.map(([args]) => args.collection);
    expect(counted).not.toContain("principal-links");
    expect(counted).not.toContain("site-presentations");
  });

  it("AL-2671: counts pages by what Core serves, never by Payload's _status", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({
        [LATEST_PAGE]: "shown",
        [OTHER_PAGE]: "not_shown",
        [APPEAL_PAGE]: "giving_off",
      }),
      permissions: undefined,
    });

    expect(
      data.groups
        .flatMap((group) => group.collections)
        .find((collection) => collection.slug === "pages"),
    ).toMatchObject({ total: 14, editorsOnly: 11, editorsOnlyFailed: false });
    expect(
      fixture.count.mock.calls.flatMap(([{ where }]) =>
        where?.and ? [where.and[0]] : [],
      ),
    ).toEqual([{ id: { not_in: [LATEST_PAGE, OTHER_PAGE, APPEAL_PAGE] } }]);
    expect(data.pagesToCheck).toEqual({
      items: [
        {
          id: OTHER_PAGE,
          title: "Page 6b",
          href: `/web-studio/collections/pages/${OTHER_PAGE}`,
          visibility: "not_shown",
        },
        {
          id: APPEAL_PAGE,
          title: "Page 7c",
          href: `/web-studio/collections/pages/${APPEAL_PAGE}`,
          visibility: "giving_off",
        },
      ],
      more: 0,
      unchecked: "none",
    });
  });

  it("AL-2671 FR-168: does not count a withdrawn page as one that only editors have seen", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({ [LATEST_PAGE]: "shown" }, undefined, undefined, [
        OTHER_PAGE,
        APPEAL_PAGE,
      ]),
      permissions: undefined,
    });

    expect(
      data.groups
        .flatMap((group) => group.collections)
        .find((collection) => collection.slug === "pages"),
    ).toMatchObject({ total: 14, editorsOnly: 11, editorsOnlyFailed: false });
    expect(
      fixture.count.mock.calls.flatMap(([{ where }]) =>
        where?.and ? [where.and[0]] : [],
      ),
    ).toEqual([{ id: { not_in: [LATEST_PAGE, OTHER_PAGE, APPEAL_PAGE] } }]);
    expect(data.pagesToCheck).toEqual({
      items: [],
      more: 0,
      unchecked: "none",
    });
    expect(fixture.error).not.toHaveBeenCalled();
  });

  it("excludes withdrawn pages even when no pages are live", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}, undefined, undefined, [OTHER_PAGE]),
      permissions: undefined,
    });

    expect(
      data.groups
        .flatMap((group) => group.collections)
        .find((collection) => collection.slug === "pages"),
    ).toMatchObject({ total: 14, editorsOnly: 13, editorsOnlyFailed: false });
    expect(fixture.count).toHaveBeenCalledWith({
      collection: "pages",
      overrideAccess: false,
      req: fixture.req,
      user: fixture.req.user,
      where: {
        and: [{ id: { not_in: [OTHER_PAGE] } }, { tenant: { equals: TENANT } }],
      },
    });
  });

  it("AL-2671 FR-168: leaves only the editors-only count unknown while the withdrawn pages cannot be read, and reports it", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession(
        { [LATEST_PAGE]: "not_shown" },
        undefined,
        undefined,
        "down",
      ),
      permissions: undefined,
    });

    expect(
      data.groups
        .flatMap((group) => group.collections)
        .find((collection) => collection.slug === "pages"),
    ).toMatchObject({ total: 14, editorsOnly: null, editorsOnlyFailed: true });
    expect(data.pagesToCheck).toMatchObject({
      items: [{ id: LATEST_PAGE, visibility: "not_shown" }],
      unchecked: "none",
    });
    expect(fixture.error).toHaveBeenCalledOnce();
  });

  it("AL-2671: says how many more pages need a look than it lists", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession(
        Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [
            `8${index}111111-1111-4111-8111-111111111111`,
            "not_shown" as const,
          ]),
        ),
      ),
      permissions: undefined,
    });

    expect(data.pagesToCheck).toMatchObject({ more: 2, unchecked: "none" });
    renderDashboard(data);
    const region = screen.getByRole("region", { name: "Pages to check" });
    expect(within(region).getAllByRole("link")).toHaveLength(6);
    expect(region.textContent).toContain("2 more.");
  });

  it.each([
    ["Core does not answer", coreSession("down"), "all"],
    ["there is no Core session", async (): Promise<null> => null, "all"],
    [
      "one page is left out of the answer",
      coreSession({ [LATEST_PAGE]: "shown", [OTHER_PAGE]: "unchecked" }),
      "some",
    ],
    [
      "no page is in the answer",
      coreSession({ [OTHER_PAGE]: "unchecked" }),
      "all",
    ],
  ] as const)(
    "AL-2671: says it could not check when %s",
    async (_, open, unchecked) => {
      const fixture = await fakePayload();

      const data = await loadWebStudioDashboardData({
        payload: fixture.payload,
        req: fixture.req,
        open,
        permissions: undefined,
      });

      expect(data.pagesToCheck).toEqual({ items: [], more: 0, unchecked });
      renderDashboard(data);
      expect(
        screen.getByRole("region", { name: "Pages to check" }).textContent,
      ).toContain("We couldn’t check");
    },
  );

  it.each(["all", ["pages"]] as const)(
    "reports recent-read failures without calling them empty: %s",
    async (failRecentFor) => {
      const fixture = await fakePayload({
        failRecentFor: failRecentFor === "all" ? "all" : [...failRecentFor],
      });

      const data = await loadWebStudioDashboardData({
        payload: fixture.payload,
        req: fixture.req,
        open: coreSession({}),
        permissions: { collections: {} },
      });

      expect(data.recentFailedCollections).toBeGreaterThan(0);
      renderDashboard(data);
      expect(screen.queryByText("No documents yet")).toBeNull();

      expect(data.recent.map((document) => document.title)).toEqual(
        failRecentFor === "all" ? [] : ["Latest navigation", "Latest media"],
      );

      const messages =
        failRecentFor === "all"
          ? ["Recent documents could not load"]
          : [
              "Latest navigation",
              "Some collections could not load. Reload to try again.",
            ];

      for (const message of messages) {
        expect(screen.getByText(message)).toBeTruthy();
      }
    },
  );

  it("shows the true empty state only after successful recent reads", async () => {
    const fixture = await fakePayload();
    fixture.find.mockResolvedValue(fixture.emptyPage);

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: undefined,
    });

    expect(data.recentFailedCollections).toBe(0);
    renderDashboard(data);
    expect(screen.getByText("No documents yet")).toBeTruthy();
  });

  it("reports an unavailable count instead of failing the whole page", async () => {
    const fixture = await fakePayload({ failCountFor: "pages" });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: { collections: {} },
    });

    const pages = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "pages");

    expect(pages).toMatchObject({
      total: null,
      editorsOnly: null,
      editorsOnlyFailed: false,
    });
    expect(fixture.error).toHaveBeenCalledOnce();
  });
});

const DATA: WebStudioDashboardData = {
  pagesToCheck: { items: [], more: 0, unchecked: "none" },
  takenDown: { items: [], more: 0, failed: false },
  recentFailedCollections: 0,
  groups: [
    {
      id: "content",
      label: "Content",
      collections: [
        {
          slug: "pages",
          title: "Pages",
          description: "Website pages with drafts and publishing.",
          href: "/web-studio/collections/pages",
          total: 14,
          editorsOnly: 2,
          editorsOnlyFailed: false,
        },
      ],
    },
    {
      id: "site",
      label: "Website",
      collections: [
        {
          slug: "media",
          title: "Media",
          description: "Images and files used across the public website.",
          href: "/web-studio/collections/media",
          total: null,
          editorsOnly: null,
          editorsOnlyFailed: false,
        },
      ],
    },
  ],
  recent: [
    {
      id: LATEST_PAGE,
      title: "Year-End Giving",
      href: `/web-studio/collections/pages/${LATEST_PAGE}`,
      collectionSlug: "pages",
      collectionLabel: "Pages",
      updatedAt: "2026-11-07T21:06:00.000Z",
    },
    {
      id: OTHER_PAGE,
      title: "Contact Us",
      href: `/web-studio/collections/pages/${OTHER_PAGE}`,
      collectionSlug: "pages",
      collectionLabel: "Pages",
      updatedAt: "2026-11-07T20:06:00.000Z",
    },
  ],
};

describe("WebStudioDashboard (D-18: WP6 part 2b starts every page from New page and retires ministry updates and the Administration lists)", () => {
  it("offers page discovery before the create flows", () => {
    renderDashboard(DATA);
    const findPage = screen.getByRole("link", { name: "Find a page" });
    expect(findPage.getAttribute("href")).toBe("/web-studio/collections/pages");
    expect(
      findPage.compareDocumentPosition(
        screen.getByRole("region", { name: "Create" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("omits the discovery shortcut when Pages is not in the directory", () => {
    renderDashboard({ ...DATA, groups: [] });
    expect(screen.queryByRole("link", { name: "Find a page" })).toBeNull();
  });

  it("leads with the Studio title and every create flow", () => {
    renderDashboard(DATA);
    expect(
      screen.getByRole("heading", { level: 1, name: "Web Studio" }),
    ).toBeTruthy();
    const create = screen.getByRole("region", { name: "Create" });

    const hrefs = within(create)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));

    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/web-studio/pages/new-from-template",
        "/web-studio/pages/new-from-template?template=article",
        "/web-studio/pages/new-from-template?template=missionary-giving",
        "/web-studio/pages/new-from-template?template=project",
      ]),
    );
    expect(hrefs.join(" ")).not.toMatch(
      /ministry-updates|\/pages\/give|\/projects\/new/,
    );
    expect(
      within(screen.getByRole("main"))
        .getByRole("link", { name: /template gallery/i })
        .getAttribute("href"),
    ).toBe("/web-studio/templates");
  });

  it("fills every column of the Create grid, leaving no empty track or orphan card (UI-107)", () => {
    renderDashboard(DATA);
    const create = screen.getByRole("region", { name: "Create" });
    const list = within(create).getByRole("list");
    const cards = within(list).getAllByRole("listitem").length;

    const columnCounts = [
      ...list.className.matchAll(/(?:^|\s)(?:\S+:)?grid-cols-(\d+)(?=\s|$)/g),
    ].map((match) => Number(match[1]));

    expect(columnCounts.length).toBeGreaterThan(0);

    for (const columns of columnCounts) {
      expect([1, cards]).toContain(columns);
    }

    expect(Math.max(...columnCounts)).toBe(cards);
  });

  it("lists the collection directory with counts and an honest unavailable state", () => {
    renderDashboard(DATA);
    const directory = screen.getByRole("region", { name: "Collections" });
    const pages = within(directory).getByRole("link", { name: /^Pages/ });
    expect(pages.getAttribute("href")).toBe("/web-studio/collections/pages");
    expect(pages.textContent).toContain("2 editors only");
    // The count names what it counts for screen readers.
    expect(pages.textContent).toContain("14 documents");
    const media = within(directory).getByRole("link", { name: /^Media/ });
    expect(media.textContent).toContain("Count unavailable");
  });

  it("shows recent pages with the Pages list's words and no Administration group", async () => {
    const asked = vi.fn(async () =>
      Response.json({
        states: {
          [LATEST_PAGE]: "public",
          [OTHER_PAGE]: "older_version_public",
        },
        visibility: { [LATEST_PAGE]: "not_shown", [OTHER_PAGE]: "shown" },
      }),
    );

    vi.stubGlobal("fetch", asked);
    renderDashboard(DATA);
    const recent = screen.getByRole("region", { name: "Recently updated" });
    const doc = within(recent).getByRole("link", { name: /Year-End Giving/ });
    expect(doc.getAttribute("href")).toBe(
      `/web-studio/collections/pages/${LATEST_PAGE}`,
    );
    await expect(
      within(doc).findByText("Not showing to visitors"),
    ).resolves.toBeTruthy();
    const changed = within(recent).getByRole("link", { name: /Contact Us/ });
    expect(within(changed).getByText("Older version public")).toBeTruthy();
    expect(
      within(recent).queryByText(/^(?:Draft|Changed|Published)$/),
    ).toBeNull();
    expect(asked).toHaveBeenCalledOnce();
    const directory = screen.getByRole("region", { name: "Collections" });
    expect(
      within(directory).queryByRole("region", { name: "Administration" }),
    ).toBeNull();
  });

  it("never calls a recent page public when its state could not be read", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    renderDashboard(DATA);
    const recent = screen.getByRole("region", { name: "Recently updated" });
    await expect(
      within(recent).findAllByText("Couldn’t check"),
    ).resolves.toHaveLength(2);
    expect(within(recent).queryByText("Public")).toBeNull();
  });

  it("lists pages visitors cannot see or give on, and nothing when all is well", () => {
    renderDashboard({
      ...DATA,
      pagesToCheck: {
        items: [
          {
            id: OTHER_PAGE,
            title: "Contact Us",
            href: `/web-studio/collections/pages/${OTHER_PAGE}`,
            visibility: "not_shown",
          },
          {
            id: APPEAL_PAGE,
            title: "School appeal",
            href: `/web-studio/collections/pages/${APPEAL_PAGE}`,
            visibility: "giving_off",
          },
        ],
        more: 0,
        unchecked: "none",
      },
    });
    const region = screen.getByRole("region", { name: "Pages to check" });
    expect(
      within(region)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Contact UsNot showing to visitors",
      "School appealGiving is off",
    ]);
    cleanup();

    renderDashboard(DATA);
    expect(screen.queryByRole("region", { name: "Pages to check" })).toBeNull();
  });

  it("keeps the user's pinned and recently viewed documents on the home", () => {
    renderDashboard(DATA);
    expect(screen.getByRole("region", { name: "Your documents" })).toBeTruthy();
  });

  it("puts recent work before the long Collections directory where the sections stack", () => {
    renderDashboard(DATA);
    const yours = screen.getByRole("region", { name: "Your documents" });
    const directory = screen.getByRole("region", { name: "Collections" });
    const recent = screen.getByRole("region", { name: "Recently updated" });
    // Reading order (and the stacked layout below xl): personal work, the
    // team's recent changes, then the directory, so recent work is not
    // a long scroll down on narrow screens.
    expect(
      yours.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      recent.compareDocumentPosition(directory) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("lays the sections out in their reading order at every width", () => {
    renderDashboard(DATA);
    const yours = screen.getByRole("region", { name: "Your documents" });
    const recent = screen.getByRole("region", { name: "Recently updated" });
    const directory = screen.getByRole("region", { name: "Collections" });
    // No section is moved by grid placement or order, so keyboard and
    // screen reader order is the visual order: on wide screens recent work
    // is one column (left) and the directory the next (right).
    const layout = directory.parentElement;
    assert.isNotNull(layout);

    for (const element of layout.querySelectorAll("*")) {
      expect(element.getAttribute("class") ?? "").not.toMatch(
        /(?:^|\s)(?:\S+:)?(?:col-start|row-start|col-end|row-end|order)-/,
      );
    }

    expect(layout.className).not.toMatch(/(?:^|\s)(?:\S+:)?order-/);
    const column = yours.parentElement;
    assert.isNotNull(column);
    expect(column.contains(recent)).toBe(true);
    expect(column.contains(directory)).toBe(false);
    expect(column.parentElement).toBe(layout);
  });

  it("shows the empty state with no Administration group", () => {
    renderDashboard({ ...DATA, recent: [] });
    expect(screen.queryByRole("region", { name: "Administration" })).toBeNull();
    expect(screen.getByText("No documents yet")).toBeTruthy();
  });
});

describe("AL-2671 FR-82: pages a worker restriction took down", () => {
  const SECTION = "Taken down for worker safety";
  const MENU = "8d444444-4444-4444-8444-444444444444";
  const YESTERDAY = "2026-12-23T12:00:00+00:00";
  const TODAY = "2026-12-24T12:00:00+00:00";

  const load = async (
    fixture: Awaited<ReturnType<typeof fakePayload>>,
    open: Parameters<typeof loadWebStudioDashboardData>[0]["open"],
  ) =>
    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open,
      permissions: { collections: {} },
    });

  it("lists each page and menu still down by its own title and date, those no longer held back first, and leaves out documents that no longer exist", async () => {
    const fixture = await fakePayload({ deleted: [LATEST_PAGE] });

    const data = await load(
      fixture,
      coreSession(
        {},
        {
          rows: [
            { id: OTHER_PAGE, at: TODAY, safetyHoldLifted: false },
            { id: LATEST_PAGE, at: TODAY, safetyHoldLifted: true },
            {
              kind: "navigation",
              id: MENU,
              at: YESTERDAY,
              safetyHoldLifted: true,
            },
          ],
        },
      ),
    );

    expect(data.takenDown).toEqual({
      items: [
        {
          id: MENU,
          title: "Menu 8d",
          href: `/web-studio/collections/navigation/${MENU}`,
          collectionSlug: "navigation",
          takenDownAt: YESTERDAY,
          safetyHoldLifted: true,
        },
        {
          id: OTHER_PAGE,
          title: "Page 6b",
          href: `/web-studio/collections/pages/${OTHER_PAGE}`,
          collectionSlug: "pages",
          takenDownAt: TODAY,
          safetyHoldLifted: false,
        },
      ],
      more: 0,
      failed: false,
    });
    renderDashboard(data);
    const region = screen.getByRole("region", { name: SECTION });

    expect(
      within(region)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      [
        "Menu 8dTaken down Dec 23, 2026No longer held back",
        `/web-studio/collections/navigation/${MENU}`,
      ],
      [
        "Page 6bTaken down Dec 24, 2026",
        `/web-studio/collections/pages/${OTHER_PAGE}`,
      ],
    ]);
    expect(region.textContent).toContain(
      "They stay down until someone publishes them again.",
    );
  });

  it("reads the titles on the editor's own access, within the reads a load may make", async () => {
    const fixture = await fakePayload();
    await load(
      fixture,
      coreSession(
        { [APPEAL_PAGE]: "not_shown" },
        {
          rows: [
            { id: OTHER_PAGE, at: TODAY, safetyHoldLifted: false },
            {
              kind: "navigation",
              id: MENU,
              at: TODAY,
              safetyHoldLifted: false,
            },
          ],
        },
      ),
    );

    const calls = [...fixture.count.mock.calls, ...fixture.find.mock.calls].map(
      ([args]) => args,
    );

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(READS_PER_LOAD);

    for (const args of calls) {
      expect(args.req).toBe(fixture.req);
      expect(args.user).toBe(fixture.req.user);
      expect(args.where?.and ?? [args.where]).toContainEqual({
        tenant: { equals: TENANT },
      });
      expect(args.overrideAccess).toBe(false);
    }
  });

  it("lists six of a list longer than one answer of the server, and counts only what an editor can still open", async () => {
    const rows = Array.from({ length: 1210 }, (_, index) => ({
      id: `9${String(index).padStart(7, "0")}-1111-4111-8111-111111111111`,
      at: TODAY,
      safetyHoldLifted: index === 1205,
    }));

    const data = await load(
      await fakePayload({ deleted: rows.slice(995, 1005).map(({ id }) => id) }),
      coreSession({}, { rows }),
    );

    expect(data.takenDown.items[0]).toMatchObject({ safetyHoldLifted: true });

    expect(data.takenDown).toMatchObject({ more: 1194, failed: false });
    renderDashboard(data);
    const region = screen.getByRole("region", { name: SECTION });

    expect(within(region).getAllByRole("link")).toHaveLength(6);
    expect(region.textContent).toContain(
      "1,194 more. The Pages list marks each such page “Withdrawn automatically” or “Withdrawn”.",
    );
  });

  it("lists them also when there are too many live pages to check each one", async () => {
    const fixture = await fakePayload();

    const data = await load(
      fixture,
      coreSession(
        { [LATEST_PAGE]: "shown" },
        { rows: [{ id: OTHER_PAGE, at: TODAY, safetyHoldLifted: true }] },
        1200,
      ),
    );

    expect(data.pagesToCheck.unchecked).toBe("all");
    expect(data.takenDown).toMatchObject({
      items: [{ id: OTHER_PAGE, safetyHoldLifted: true }],
      more: 0,
      failed: false,
    });
    expect(fixture.error).toHaveBeenCalledOnce();
  });

  it("shows nothing when nothing is down", () => {
    renderDashboard(DATA);
    expect(screen.queryByRole("region", { name: SECTION })).toBeNull();
  });

  it.each([
    ["Core does not answer at all", coreSession("down")],
    ["only this list does not answer", coreSession({}, "down")],
    ["there is no Core session", async (): Promise<null> => null],
  ] as const)(
    "says that it could not check, and reports it once, when %s",
    async (_, open) => {
      const fixture = await fakePayload();
      const data = await load(fixture, open);

      expect(data.takenDown).toEqual({ items: [], more: 0, failed: true });
      renderDashboard(data);
      expect(
        screen.getByRole("region", { name: SECTION }).textContent,
      ).toContain(
        "We couldn’t check which pages were taken down. Reload to try again.",
      );
      expect(fixture.error).toHaveBeenCalledOnce();
    },
  );
});

describe("the dashboard's budget and its failures (WP6 rest, pull request 2, invariant 6)", () => {
  it("makes at most two Payload operations for each list and four more per load, every one on the request's own authority, so the resolver runs once", async () => {
    const fixture = await fakePayload();
    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({ [OTHER_PAGE]: "not_shown" }),
      permissions: { collections: {} },
    });

    const calls = [...fixture.count.mock.calls, ...fixture.find.mock.calls].map(
      ([args]) => args,
    );

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThanOrEqual(READS_PER_LOAD);

    for (const args of calls) {
      expect(args.req).toBe(fixture.req);
      expect(args.user).toBe(fixture.req.user);
      expect(args.where?.and ?? [args.where]).toContainEqual({
        tenant: { equals: TENANT },
      });
      expect(args.overrideAccess).toBe(false);
    }
  });

  it("shows a failed count of editors-only pages as an error, never as none, and reports it", async () => {
    const fixture = await fakePayload({ failEditorsOnlyCount: true });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({ [LATEST_PAGE]: "shown" }),
      permissions: { collections: {} },
    });

    const pages = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "pages");

    expect(pages).toMatchObject({
      total: 14,
      editorsOnly: null,
      editorsOnlyFailed: true,
    });
    renderDashboard(data);
    expect(screen.getByText("Couldn’t check which are public")).toBeTruthy();
    expect(fixture.error).toHaveBeenCalledOnce();
  });

  it("shows an unreadable Core answer as unknown, never as public or editors only, and reports it", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession("down"),
      permissions: { collections: {} },
    });

    renderDashboard(data);
    expect(screen.getByText("Couldn’t check which are public")).toBeTruthy();
    expect(screen.queryByText(/editors only/)).toBeNull();
    expect(fixture.error).toHaveBeenCalledOnce();
  });

  it("reports a failed count and a failed recent read as well as showing them", async () => {
    const fixture = await fakePayload({
      failCountFor: "media",
      failRecentFor: ["navigation"],
    });

    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: { collections: {} },
    });
    expect(fixture.error).toHaveBeenCalledTimes(2);
  });

  it("reports nothing when every read succeeds", async () => {
    const fixture = await fakePayload();
    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      open: coreSession({}),
      permissions: { collections: {} },
    });
    expect(fixture.error).not.toHaveBeenCalled();
  });
});
