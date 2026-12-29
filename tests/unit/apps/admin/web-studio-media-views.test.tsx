// @vitest-environment jsdom

import { cleanup, render as renderView, screen } from "@testing-library/react";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { MediaNativeEditView } from "../../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView";
import { MediaNativeListView } from "../../../../apps/admin/src/cms-ui/web-studio/media/list/MediaNativeListView";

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

const request = vi
  .fn<typeof fetch>()
  .mockRejectedValue(new Error("Unexpected Studio request"));

beforeEach(() => {
  state.permissions = {};
  state.docPermissions = {};
  state.canPublish = false;
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
    if (
      url === "/web-studio-api/payload-preferences/pinned-documents" &&
      !init?.method
    ) {
      return Promise.resolve(Response.json({ value: { items: [] } }));
    }

    if (
      url === "/web-studio/api/web-studio/media/answers" &&
      init?.method === "POST" &&
      state.docPermissions.update
    ) {
      return Promise.resolve(Response.json([]));
    }

    return request(url, init);
  });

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (request.mock.calls.length > 0) {
    throw new Error("Unexpected Studio request");
  }
});

type UpdatePermission =
  | boolean
  | { permission: boolean; where: { tenant: { equals: string } } };

type Access = {
  canPublish: boolean;
  permissions: { collections?: { media: { update: UpdatePermission } } };
  docPermissions: { update?: boolean };
};

const fixture = vi.hoisted(() => ({
  preference: vi.fn(async () => null),
  recent: vi.fn(async () => ({ items: [], page: 1, totalDocs: 0 })),
}));

const state = vi.hoisted((): Access => ({
  canPublish: false,
  permissions: {},
  docPermissions: {},
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Upload and delete depend on distinct collection and document permissions from the Payload admin providers, unavailable without its editor.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (original) => ({
    ServerFunctionsContext: (
      await original<
        typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
      >()
    ).ServerFunctionsContext,
    Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useAuth: () => ({
      user: state.canPublish ? { canPublish: true } : null,
      permissions: state.permissions,
    }),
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
        routes: { api: "/web-studio-api", admin: "/web-studio" },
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
    useSelection: () => ({ count: 0, selected: new Map(), selectedIDs: [] }),

    useListDrawerContext: () => ({ isInDrawer: false }),
    useListQuery: () => ({ data: { docs: [], totalDocs: 0 } }),
    useDocumentTitle: () => ({ title: "A new well" }),
    useLocale: () => ({ code: "en" }),
    useLivePreviewContext: () => ({ isLivePreviewEnabled: false }),
    DefaultEditView: () => null,

    useDocumentInfo: () => ({
      id: "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f",
      collectionSlug: "media",
      versionCount: 1,
      unpublishedVersionCount: 0,
      data: { id: "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f", alt: "A new well" },
      docPermissions: state.docPermissions,
    }),
  }),
);

describe("the media library offers its controls only to people who may edit (WP6 rest, pull request 2)", () => {
  it.each([
    ["contained", "Image contained", "Delete image"],
    ["deleted", "File deleted", "Finish deletion"],
  ] as const)(
    "shows the Core state of a %s image without offering another containment or preview",
    (status, label, action) => {
      state.canPublish = true;
      state.docPermissions = { update: true };

      const { unmount, container } = render(
        <MediaNativeEditView
          documentSubViewType="default"
          formState={{}}
          viewType="document"
        />,
      );

      expect(
        screen.getByRole("button", { name: "Contain image" }),
      ).toBeTruthy();
      expect(container.querySelector('img[src*="/api/media/"]')).toBeTruthy();
      unmount();

      const { container: updated } = render(
        <MediaNativeEditView
          documentSubViewType="default"
          formState={{}}
          viewType="document"
          custody={status}
        />,
      );

      expect(screen.getByText(label)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Contain image" }),
      ).toBeNull();
      expect(updated.querySelector('img[src*="/api/media/"]')).toBeNull();
      expect(screen.getByRole("button", { name: action })).toBeTruthy();
    },
  );

  it.each([
    ["an unrestricted update", true],
    [
      "a tenant-scoped update, as Payload keeps it",
      { permission: true, where: { tenant: { equals: "t" } } },
    ],
  ] satisfies [string, UpdatePermission][])(
    "shows Upload image to an editor holding %s",
    (_label, update) => {
      state.permissions = { collections: { media: { update } } };
      render(
        <MediaNativeListView
          columnState={[]}
          hasCreatePermission={false}
          newDocumentURL="/web-studio/collections/media/create"
          viewType="list"
        />,
      );
      expect(screen.getByRole("button", { name: "Upload image" })).toBeTruthy();
    },
  );

  it("shows no Upload image to a reader", () => {
    state.permissions = { collections: { media: { update: false } } };
    render(
      <MediaNativeListView
        columnState={[]}
        hasCreatePermission={false}
        newDocumentURL="/web-studio/collections/media/create"
        viewType="list"
      />,
    );
    expect(screen.queryAllByRole("button", { name: "Upload image" })).toEqual(
      [],
    );
  });

  it("shows Delete image to an editor of the record and not to a reader", () => {
    state.docPermissions = { update: true };

    const { unmount } = render(
      <MediaNativeEditView
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />,
    );

    expect(screen.getByRole("button", { name: "Delete image" })).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Where this picture may be shown" }),
    ).toBeTruthy();
    unmount();
    state.docPermissions = { update: false };
    render(
      <MediaNativeEditView
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />,
    );
    expect(
      screen.queryByRole("region", { name: "Where this picture may be shown" }),
    ).toBeNull();
    expect(screen.queryAllByRole("button", { name: "Delete image" })).toEqual(
      [],
    );
  });
});
