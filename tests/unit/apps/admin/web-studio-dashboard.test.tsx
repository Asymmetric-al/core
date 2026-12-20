// @vitest-environment jsdom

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
import { fakePayload } from "./web-studio-dashboard-payload";

import { loadWebStudioDashboardData } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data";
import { WebStudioDashboard } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/web-studio-dashboard";

import type { WebStudioDashboardData } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data";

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
    usePreferences: () => ({
      getPreference: readPreference,
      setPreference: vi.fn(),
    }),
    useServerFunctions: () => ({ serverFunction: readDocuments }),
  }),
);

const readPreference = async () => undefined;
const readDocuments = async () => ({ items: [], page: 1, totalDocs: 0 });

function renderDashboard(data: WebStudioDashboardData) {
  return render(
    <QueryProvider>
      <WebStudioDashboard data={data} />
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
  it("counts every native collection through tenant-scoped Local API reads", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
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
      drafts: 1,
    });

    const media = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "media");

    expect(media).toMatchObject({ total: 6, drafts: null });

    expect(data.recent.map((doc) => doc.title)).toEqual([
      "Latest navigation",
      "Latest pages",
      "Latest media",
    ]);
    expect(data.recent[0]).toMatchObject({
      href: "/web-studio/collections/navigation/navigation-1",
      collectionLabel: "Navigation",
      status: null,
    });
    expect(data.recent[1]).toMatchObject({ status: "draft" });
    expect(data.recent[2]).toMatchObject({ status: null });
    expect(
      fixture.count.mock.calls.map(([args]) => args.collection),
    ).not.toEqual(expect.arrayContaining(["cms-users"]));
  });

  it("lists no administration, whatever the reader may read", async () => {
    const fixture = await fakePayload();

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: {
        collections: {
          "principal-links": { fields: {}, read: true },
          "site-presentations": { fields: {}, read: true },
        },
      },
    });

    expect(Object.keys(data).sort()).toEqual([
      "groups",
      "recent",
      "recentFailedCollections",
    ]);
    const counted = fixture.count.mock.calls.map(([args]) => args.collection);
    expect(counted).not.toContain("principal-links");
    expect(counted).not.toContain("site-presentations");
  });

  it("marks a live document with a newer draft as changed, like the lists", async () => {
    const fixture = await fakePayload({ publishedParents: ["pages-1"] });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });

    expect(
      data.recent.find((doc) => doc.collectionSlug === "pages"),
    ).toMatchObject({ status: "changed" });
    expect(
      data.recent.find((doc) => doc.collectionSlug === "navigation"),
    ).toMatchObject({ status: null });

    for (const call of fixture.findVersions.mock.calls) {
      expect(call[0]).toMatchObject({
        overrideAccess: false,
        req: fixture.req,
      });
    }
  });

  it("marks publication status unknown when the version check fails", async () => {
    const fixture = await fakePayload({
      publishedParents: ["pages-1"],
      failVersions: true,
    });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });

    expect(
      data.recent.find((doc) => doc.collectionSlug === "pages"),
    ).toMatchObject({ status: "unknown" });
  });

  it.each(["all", ["pages"]] as const)(
    "reports recent-read failures without calling them empty: %s",
    async (failRecentFor) => {
      const fixture = await fakePayload({
        failRecentFor: failRecentFor === "all" ? "all" : [...failRecentFor],
      });

      const data = await loadWebStudioDashboardData({
        payload: fixture.payload,
        req: fixture.req,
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
    const fixture = await fakePayload({ anonymous: true });
    fixture.find.mockResolvedValue(fixture.emptyPage);

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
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
      permissions: { collections: {} },
    });

    const pages = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "pages");

    expect(pages).toMatchObject({ total: null, drafts: null });
  });
});

const DATA: WebStudioDashboardData = {
  recentFailedCollections: 0,
  groups: [
    {
      id: "content",
      label: "Content",
      collections: [
        {
          slug: "pages",
          title: "Pages",
          description: "Site pages with drafts and publishing.",
          href: "/web-studio/collections/pages",
          total: 14,
          drafts: 2,
          draftsFailed: false,
        },
      ],
    },
    {
      id: "site",
      label: "Site",
      collections: [
        {
          slug: "media",
          title: "Media",
          description: "Images and files used across the public site.",
          href: "/web-studio/collections/media",
          total: null,
          drafts: null,
          draftsFailed: false,
        },
      ],
    },
  ],
  recent: [
    {
      id: "7",
      title: "Year-End Giving",
      href: "/web-studio/collections/pages/7",
      collectionSlug: "pages",
      collectionLabel: "Pages",
      status: "published",
      updatedAt: "2026-11-07T21:06:00.000Z",
    },
    {
      id: "8",
      title: "Contact Us",
      href: "/web-studio/collections/pages/8",
      collectionSlug: "pages",
      collectionLabel: "Pages",
      status: "changed",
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

  it("lists the collection directory with counts and an honest unavailable state", () => {
    renderDashboard(DATA);
    const directory = screen.getByRole("region", { name: "Collections" });
    const pages = within(directory).getByRole("link", { name: /^Pages/ });
    expect(pages.getAttribute("href")).toBe("/web-studio/collections/pages");
    expect(pages.textContent).toContain("2 drafts");
    // The count names what it counts for screen readers.
    expect(pages.textContent).toContain("14 documents");
    const media = within(directory).getByRole("link", { name: /^Media/ });
    expect(media.textContent).toContain("Count unavailable");
  });

  it("shows recent documents with the lists' status words and no Administration group", () => {
    renderDashboard(DATA);
    const recent = screen.getByRole("region", { name: "Recently updated" });
    const doc = within(recent).getByRole("link", { name: /Year-End Giving/ });
    expect(doc.getAttribute("href")).toBe("/web-studio/collections/pages/7");
    expect(within(doc).getByText("Published")).toBeTruthy();
    const changed = within(recent).getByRole("link", { name: /Contact Us/ });
    expect(within(changed).getByText("Changed")).toBeTruthy();
    expect(within(changed).queryByText("Draft")).toBeNull();
    const directory = screen.getByRole("region", { name: "Collections" });
    expect(
      within(directory).queryByRole("region", { name: "Administration" }),
    ).toBeNull();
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

describe("the dashboard's budget and its failures (WP6 rest, pull request 2, invariant 6)", () => {
  it("makes at most ten Payload operations per load, every one on the request's own authority, so the resolver runs once", async () => {
    const fixture = await fakePayload();
    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });

    const calls = [
      ...fixture.count.mock.calls,
      ...fixture.find.mock.calls,
      ...fixture.findVersions.mock.calls,
    ].map(([args]) => args);

    expect(calls.length).toBeLessThanOrEqual(10);

    for (const args of calls) {
      expect(args.req).toBe(fixture.req);
      expect(args.overrideAccess).toBe(false);
    }
  });

  it("shows a failed draft count as an error, never as no drafts, and reports it", async () => {
    const fixture = await fakePayload({ failDraftCountFor: "pages" });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });

    const pages = data.groups
      .flatMap((group) => group.collections)
      .find((collection) => collection.slug === "pages");

    expect(pages).toMatchObject({
      total: 14,
      drafts: null,
      draftsFailed: true,
    });
    renderDashboard(data);
    expect(screen.getByText("Draft count unavailable")).toBeTruthy();
    expect(fixture.error).toHaveBeenCalledOnce();
  });

  it("shows a failed version-status read as an unknown status, and reports it", async () => {
    const fixture = await fakePayload({ failVersions: true });

    const data = await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });

    expect(
      data.recent.find((doc) => doc.collectionSlug === "pages"),
    ).toMatchObject({ status: "unknown" });
    renderDashboard(data);
    expect(screen.getByText("Status unavailable")).toBeTruthy();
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
      permissions: { collections: {} },
    });
    expect(fixture.error).toHaveBeenCalledTimes(2);
  });

  it("reports nothing when every read succeeds", async () => {
    const fixture = await fakePayload();
    await loadWebStudioDashboardData({
      payload: fixture.payload,
      req: fixture.req,
      permissions: { collections: {} },
    });
    expect(fixture.error).not.toHaveBeenCalled();
  });
});
