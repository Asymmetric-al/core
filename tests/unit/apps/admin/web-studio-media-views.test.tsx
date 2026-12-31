// @vitest-environment jsdom

import type { PictureUse } from "@asym/api/cms/media/picture-use";
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
import { PicturePanel } from "../../../../apps/admin/src/cms-ui/web-studio/media/PicturePanel";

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

describe("a picture answer that Core does not confirm", () => {
  const live: PictureUse = {
    siteId: "00000000-0000-4000-8000-000000000006",
    website: "Harbor",
    assetId: "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f",
    revision: 1,
    source: "own",
    safety: "no",
    safetyWithdrawal: false,
    lastDay: null,
    state: "allowed",
    reason: "confirmed",
  };

  const withdrawn: PictureUse = {
    ...live,
    revision: 2,
    safetyWithdrawal: true,
    state: "blocked",
    reason: "withdrawn",
  };

  const core = {
    reads: vi.fn<() => Promise<Response>>(),
    writes: vi.fn<() => Promise<Response>>(),
  };

  const down = async () => new Response(null, { status: 503 });

  const panel = () =>
    within(
      screen.getByRole("region", { name: "Where this picture may be shown" }),
    );

  function press(name: string) {
    const button = panel().getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  }

  const announced = () =>
    document.querySelector('[data-ui-sdk-announcer][aria-live="polite"]')
      ?.textContent;

  beforeEach(() => {
    state.canPublish = true;
    core.reads.mockReset().mockResolvedValueOnce(Response.json([live]));
    core.writes.mockReset();
    vi.stubGlobal(
      "fetch",
      async (_url: string, { body }: { body: string }) =>
        await (body.includes('"action"') ? core.writes() : core.reads()),
    );
  });

  async function withdraw() {
    render(<PicturePanel assetId={live.assetId} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Withdraw permission" }),
    );
    fireEvent.click(
      screen.getByRole("radio", { name: "Somebody needs protection" }),
    );
    press("Withdraw permission");
  }

  it("keeps the withdrawal open and says that the picture may still be public", async () => {
    core.reads.mockImplementation(down);
    core.writes.mockImplementationOnce(down);
    await withdraw();

    const refusal = await screen.findByText(
      "We couldn’t confirm the withdrawal. This picture may still be public. Try again.",
    );

    await waitFor(() => expect(document.activeElement).toBe(refusal));
    expect(
      screen.getByRole("radio", {
        name: "Somebody needs protection",
        checked: true,
      }),
    ).toBeTruthy();

    core.writes.mockResolvedValueOnce(Response.json(withdrawn));
    press("Withdraw permission");
    await waitFor(() =>
      expect(announced()).toBe("Permission withdrawn. Blocked."),
    );
    expect(
      screen.getByRole("heading", { name: "your website · Blocked" }),
    ).toBeTruthy();
    expect(
      screen.getByText("We couldn’t read the latest answers."),
    ).toBeTruthy();
  });

  it("settles a withdrawal whose answer was lost with the next read", async () => {
    core.reads.mockResolvedValue(Response.json([withdrawn]));
    core.writes.mockRejectedValueOnce(new TypeError("connection lost"));
    await withdraw();
    await waitFor(() =>
      expect(announced()).toBe("Permission withdrawn. Blocked."),
    );
    expect(panel().queryByRole("alert")).toBeNull();
    expect(panel().queryByRole("radio")).toBeNull();
  });

  it("keeps a withdrawal open when the next read shows another reason", async () => {
    core.reads.mockResolvedValue(
      Response.json([{ ...withdrawn, safetyWithdrawal: false }]),
    );
    core.writes.mockResolvedValueOnce(Response.json(null, { status: 409 }));
    await withdraw();
    await expect(panel().findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "The answers changed. Cancel and review the latest answers before trying again.",
    );
    expect(panel().getAllByRole("radio")).toHaveLength(3);
  });

  it("keeps typed answers and offers no picture while the latest answers can't be read", async () => {
    core.reads.mockImplementation(down);
    core.writes.mockImplementation(down);
    render(<PicturePanel assetId={live.assetId} choose={() => {}} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Answer the questions" }),
    );
    fireEvent.click(
      screen.getByRole("radio", { name: "We were given permission to use it" }),
    );
    press("Save answers");
    await screen.findByText(
      "We couldn’t confirm that your answers were saved. Try again.",
    );
    expect(
      screen.getByRole("radio", {
        name: "We were given permission to use it",
        checked: true,
      }),
    ).toBeTruthy();
    press("Cancel");
    expect(
      panel().queryByRole("button", { name: "Use this picture" }),
    ).toBeNull();
    core.reads.mockResolvedValue(Response.json([live]));
    press("Try again");
    await expect(
      panel().findByRole("button", { name: "Use this picture" }),
    ).resolves.toBeTruthy();
    expect(panel().queryByRole("alert")).toBeNull();
  });
});
