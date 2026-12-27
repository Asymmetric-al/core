// @vitest-environment jsdom

import { getQueryClient } from "@asym/database/providers";
import NextLink from "next/link";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect } from "react";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  AuthProvider,
  ConfigProvider,
  PreferencesProvider,
  RouterAdapterContext,
  ServerFunctionsProvider,
  useAuth,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  DOCUMENT_PAGES,
  PINNED,
  VIEWED,
  holdDocumentUpdate,
  readPinnedPost,
} from "./web-studio-pinned-preference";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { WebStudioDashboardView } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/WebStudioDashboardView";
import { YourDocuments } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/your-documents";

import { webStudioRefusalDigest } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { WebStudioServerFunctionUnavailableError as StudioOutage } from "../../../../apps/admin/src/cms/web-studio-server-function-unavailable-error";
import { dashboardRequest } from "./web-studio-dashboard-payload";
import { createClientConfig } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type {
  DashboardDocument,
  DashboardDocumentsPage,
  DocumentsTab,
} from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/dashboard-documents";

const fixture = vi.hoisted(() => ({
  initialDocuments:
    vi.fn<(input: { type: DocumentsTab }) => Promise<DashboardDocumentsPage>>(),
  serverFunction:
    vi.fn<
      (call: {
        name: string;
        args: { type: DocumentsTab; page: number; limit: number };
      }) => Promise<DashboardDocumentsPage>
    >(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload imports DocumentHeader/Tabs/Tab/index.css before Vitest can collect this dashboard test, so the registry supplies both initial pages while browser reads stay pending.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/serverFunctionRegistry.js",
  () => ({
    sharedServerFunctions: {
      "get-activity-widget-docs": fixture.initialDocuments,
    },
  }),
);

const request = await dashboardRequest();

const config = createClientConfig({
  config: request.payload.config,
  i18n: request.i18n,
  importMap: {},
  user: true,
});

const permissions = {
  collections: {
    pages: { read: { permission: true, where: { tenant: 1 } } },
    media: { read: true },
    tenants: {},
  },
};

const collections = ["pages", "media", "tenants", "payload-preferences"].map(
  (slug): (typeof config.collections)[number] => ({
    slug,
    admin: slug === "payload-preferences" ? { group: false } : {},
    _sanitized: true,
    fields: [],
    labels: { singular: slug, plural: slug },
    timestamps: true,
    authorship: { createdBy: false, updatedBy: false },
    upload: { staticDir: undefined, uploadInstructions: { useInAdmin: false } },
  }),
);

const unexpectedCalls: Error[] = [];

function unexpectedClientCall(detail?: unknown): never {
  const error = new Error("Unexpected dashboard operation", { cause: detail });
  unexpectedCalls.push(error);
  throw error;
}

const activityCall = z.strictObject({
  name: z.literal("get-activity-widget-docs"),
  args: z.strictObject({
    type: z.enum(["pinned", "recents"]),
    page: z.number().int().positive(),
    limit: z.literal(5),
    excludedCollections: z
      .tuple([z.literal("tenants"), z.literal("payload-preferences")])
      .optional(),
  }),
});

function readDocuments(call: unknown) {
  const parsed = activityCall.safeParse(call);

  if (!parsed.success) {
    return unexpectedClientCall(call);
  }

  return fixture.serverFunction(parsed.data);
}

function Providers({ children }: React.PropsWithChildren) {
  return (
    <RouterAdapterContext
      value={{
        Link: NextLink,
        pathname: "/web-studio",
        params: {},
        searchParams: new URLSearchParams(),
        router: {
          back: unexpectedClientCall,
          push: unexpectedClientCall,
          replace: unexpectedClientCall,
          refresh: unexpectedClientCall,
        },
      }}
    >
      <ConfigProvider
        config={{
          ...config,
          admin: {
            ...config.admin,
            routes: { ...config.admin.routes, account: "/account" },
          },
          routes: { ...config.routes, api: "/api/cms", admin: "/web-studio" },
          serverURL: "",
          collections,
        }}
      >
        <ServerFunctionsProvider serverFunction={readDocuments}>
          <AuthProvider user={request.user}>
            <PreferencesProvider>{children}</PreferencesProvider>
          </AuthProvider>
        </ServerFunctionsProvider>
      </ConfigProvider>
    </RouterAdapterContext>
  );
}

function LoadPermissions() {
  const { refreshPermissions } = useAuth();

  useEffect(() => {
    refreshPermissions().catch(unexpectedClientCall);
  }, [refreshPermissions]);

  return null;
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let renderDocuments: ReturnType<typeof render>["rerender"];

beforeEach(async () => {
  const bootstrap = new Map([
    ["/api/cms/users/me", Response.json({ user: request.user })],
    ["/api/cms/access", Response.json(permissions)],
  ]);

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = bootstrap.get(url);

    if (!response || (init?.method ?? "GET") !== "GET") {
      return unexpectedClientCall(url);
    }

    bootstrap.delete(url);

    return response;
  });

  const view = await act(async () =>
    render(<LoadPermissions />, { wrapper: Providers }),
  );

  if (bootstrap.size > 0) {
    throw new Error("Payload did not load the dashboard user and permissions");
  }

  renderDocuments = view.rerender;
  vi.stubGlobal("fetch", unexpectedClientCall);
});

function stubPins(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  writable = false,
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/cms/payload-preferences/pinned-documents");
    expect(writable ? ["GET", "POST"] : ["GET"]).toContain(
      init?.method ?? "GET",
    );

    return await handler(url, init);
  });

  vi.stubGlobal("fetch", fetchMock);
  onTestFinished(() => {
    expect(
      fetchMock.mock.settledResults.filter(
        (result) => result.type !== "fulfilled",
      ),
    ).toEqual([]);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpectedCalls.length > 0) {
    throw new AggregateError(
      unexpectedCalls.splice(0),
      "Unexpected dashboard operations",
    );
  }
});

function renderWithoutRetry() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  renderDocuments(
    <QueryClientProvider client={client}>
      <YourDocuments />
    </QueryClientProvider>,
  );

  return client;
}

function setup({
  pinned = PINNED,
  storedPins = [
    { id: 7, collectionSlug: "pages" },
    { id: 3, collectionSlug: "navigation" },
  ],
  failLoad = false,
  savePin,
}: {
  pinned?: DashboardDocument[];
  storedPins?: { id: string | number; collectionSlug: string }[];
  failLoad?: boolean;
  /** Held open to observe the row while its unpin saves. */
  savePin?: Promise<void>;
} = {}) {
  let stored = storedPins;
  fixture.serverFunction.mockImplementation(
    async ({ name, args }: { name: string; args: { type: string } }) => {
      expect(name).toBe("get-activity-widget-docs");

      if (failLoad) {
        throw new Error("offline");
      }

      const items =
        args.type === "pinned"
          ? pinned.filter((doc) =>
              stored.some(
                (pin) =>
                  pin.id === doc.id &&
                  pin.collectionSlug === doc.collectionSlug,
              ),
            )
          : VIEWED;

      return { items, page: 1, totalDocs: items.length };
    },
  );

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/cms/payload-preferences/pinned-documents");

    if (init?.method === "POST") {
      await savePin;
      stored = readPinnedPost(init).value.items;

      return Response.json({});
    }

    return Response.json({ value: { items: stored } });
  });

  stubPins(fetchMock, true);

  const client = renderWithoutRetry();

  return { client, fetchMock, stored: () => stored };
}

test("lists pinned documents with Studio names and the lists' status words (D-18: WP6 part 2b retires the giving-pages collection; navigation keeps a Studio name)", async () => {
  setup();
  const region = screen.getByRole("region", { name: "Your documents" });

  const list = await within(region).findByRole("list", {
    name: "Pinned documents",
  });

  const page = within(list).getByRole("link", { name: "Year-End Giving" });
  expect(page.getAttribute("href")).toBe("/web-studio/collections/pages/7");
  const rows = within(list).getAllByRole("listitem");
  const row = rows[0];
  assert.isDefined(row);
  expect(within(row).getByText("Couldn’t check")).toBeTruthy();
  const row1 = rows[1];
  assert.isDefined(row1);
  expect(within(row1).getByText("Navigation")).toBeTruthy();
  const row2 = rows[1];
  assert.isDefined(row2);
  expect(within(row2).getByText("Published")).toBeTruthy();
  expect(fixture.serverFunction).toHaveBeenCalledWith({
    name: "get-activity-widget-docs",
    args: { limit: 5, page: 1, type: "pinned" },
  });
});

test("AL-2671: labels pinned pages by what Core serves, never by Payload's _status", async () => {
  const pages = [
    {
      id: "5a111111-1111-4111-8111-111111111111",
      title: "Home",
      state: "public",
      visibility: "shown",
    },
    {
      id: "6b222222-2222-4222-8222-222222222222",
      title: "Team",
      state: "public",
      visibility: "not_shown",
    },
    {
      id: "7c333333-3333-4333-8333-333333333333",
      title: "Plan",
      state: "editors_only",
      visibility: undefined,
    },
  ];

  const items = pages.map(({ id, title }) => ({
    ...PINNED[0],
    id,
    title,
    href: `/web-studio/collections/pages/${id}`,
    isChanged: false,
    statusLabel: "Published",
  }));

  fixture.serverFunction.mockResolvedValue({ items, page: 1, totalDocs: 3 });

  const publication = vi.fn(async (url: string) => {
    expect(url).toContain("/web-studio/page-publication?ids=");

    return Response.json({
      states: Object.fromEntries(pages.map(({ id, state }) => [id, state])),
      visibility: Object.fromEntries(
        pages.map(({ id, visibility }) => [id, visibility]),
      ),
    });
  });

  vi.stubGlobal("fetch", publication);
  renderDocuments(
    <QueryClientProvider client={new QueryClient()}>
      <YourDocuments />
    </QueryClientProvider>,
  );

  const list = await screen.findByRole("list", { name: "Pinned documents" });
  await within(list).findByText("Public");
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((row) => row.querySelector('[data-slot="badge"]')?.textContent),
  ).toEqual(["Public", "Not showing to visitors", "Editors only"]);
  expect(publication).toHaveBeenCalledOnce();
});

test("names the tab list after the card heading", async () => {
  setup();
  await screen.findByRole("list", { name: "Pinned documents" });
  expect(screen.getByRole("tablist", { name: "Your documents" })).toBeTruthy();
});

test("unpins through Payload's pinned-documents preference and refreshes", async () => {
  const { stored } = setup();
  fireEvent.click(
    await screen.findByRole("button", { name: "Unpin Year-End Giving" }),
  );
  await waitFor(() =>
    expect(stored()).toEqual([{ id: 3, collectionSlug: "navigation" }]),
  );
  await waitFor(() =>
    expect(
      fixture.serverFunction.mock.calls.filter(
        ([call]) => call.args.type === "pinned",
      ).length,
    ).toBeGreaterThan(1),
  );
});

test("keeps focus on Unpin while it saves, then hands it to the next row", async () => {
  const save = holdDocumentUpdate();
  setup({ savePin: save.promise });

  const unpin = await screen.findByRole("button", {
    name: "Unpin Year-End Giving",
  });

  unpin.focus();
  fireEvent.click(unpin);
  await waitFor(() => expect(unpin.getAttribute("aria-disabled")).toBe("true"));
  expect(unpin.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(unpin);

  await act(async () => save.resolve());

  const next = screen.getByRole("button", {
    name: "Unpin Grace Okafor - Give",
  });

  await waitFor(() => expect(document.activeElement).toBe(next));
  expect(unpin.isConnected).toBe(false);
  expect(screen.getByRole("status").textContent).toBe(
    "Unpinned Year-End Giving",
  );
});

test("hands focus to the previous row, then the tab panel when the list empties", async () => {
  setup();

  const last = await screen.findByRole("button", {
    name: "Unpin Grace Okafor - Give",
  });

  last.focus();
  fireEvent.click(last);

  const previous = screen.getByRole("button", {
    name: "Unpin Year-End Giving",
  });

  await waitFor(() => expect(document.activeElement).toBe(previous));

  fireEvent.click(previous);
  await screen.findByText("No pinned documents");
  expect(document.activeElement).toBe(
    screen.getByRole("tabpanel", { name: "Pinned" }),
  );
});

test("switches to the user's recently viewed documents", async () => {
  setup();
  await screen.findByRole("list", { name: "Pinned documents" });
  fireEvent.click(screen.getByRole("tab", { name: "Recently viewed" }));

  const list = await screen.findByRole("list", {
    name: "Recently viewed documents",
  });

  expect(
    within(list)
      .getByRole("link", { name: /Clinic photo/ })
      .getAttribute("href"),
  ).toBe("/web-studio/collections/media/m1");
  expect(within(list).getByText("5 minutes ago")).toBeTruthy();
  expect(fixture.serverFunction).toHaveBeenCalledWith({
    name: "get-activity-widget-docs",
    args: { limit: 5, page: 1, type: "recents" },
  });
});

test("shows the two access-checked initial pages while browser reads are pending", async () => {
  fixture.serverFunction.mockReturnValue(
    new Promise<DashboardDocumentsPage>(() => {}),
  );
  fixture.initialDocuments.mockImplementation(
    async ({ type }) => DOCUMENT_PAGES[type],
  );
  const req = await dashboardRequest();
  const { payload, i18n } = req;

  const unexpected = (): never => {
    throw new Error("Unexpected dashboard server operation");
  };

  const page = await WebStudioDashboardView({
    clientConfig: createClientConfig({
      config: payload.config,
      i18n,
      importMap: {},
      user: true,
    }),
    viewType: "dashboard",
    payload,
    i18n,
    server: {
      forbidden: unexpected,
      getCookies: unexpected,
      getHeaders: () => req.headers,
      notFound: unexpected,
      permanentRedirect: unexpected,
      redirect: unexpected,
      setCookie: unexpected,
      unauthorized: unexpected,
    },
    initPageResult: {
      req,
      cookies: new Map(),
      permissions: {},
      translations: i18n.translations,
      languageOptions: [],
      visibleEntities: {
        collections: ["pages", "navigation", "media"],
        globals: [],
      },
    },
    importMap: {},
  });

  const navigation = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/cms/payload-preferences/web-studio.navCollapsed");
    expect(init?.method ?? "GET").toBe("GET");

    return Response.json({});
  });

  vi.stubGlobal("fetch", navigation);
  onTestFinished(() => {
    expect(navigation.mock.settledResults.map((result) => result.type)).toEqual(
      ["fulfilled"],
    );
  });
  const client = new QueryClient();
  renderDocuments(
    <QueryClientProvider client={client}>{page}</QueryClientProvider>,
  );

  expect(fixture.initialDocuments).toHaveBeenCalledTimes(2);

  for (const type of ["pinned", "recents"]) {
    expect(fixture.initialDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ req, user: req.user, limit: 5, page: 1, type }),
    );
  }

  expect(screen.getByRole("link", { name: "Year-End Giving" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Recently viewed" }));
  expect(screen.getByRole("link", { name: /Clinic photo/ })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Year-End Giving" })).toBeNull();

  client.removeQueries({
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey.includes("pinned"),
  });
  fireEvent.click(screen.getByRole("tab", { name: "Pinned" }));
  expect(screen.queryByRole("link", { name: "Year-End Giving" })).toBeNull();
});

test("explains where pinning happens when nothing is pinned", async () => {
  setup({ pinned: [], storedPins: [] });
  const title = await screen.findByText("No pinned documents");
  expect(
    screen.getByText("Open a document and choose Pin to keep it here."),
  ).toBeTruthy();
  // One short line, so an empty list never pushes Collections down.
  const note = title.closest('[data-slot="your-documents-empty"]');
  expect(note).not.toBeNull();
  assert.isNotNull(note);
  expect(note.querySelector('[data-slot="empty"]')).toBeNull();
  // No picker button that could fail: pins are made from each document.
  expect(screen.queryByRole("button", { name: /Pin documents/ })).toBeNull();
});

test("shows only what the access-checked read returns, never a stored pin", async () => {
  fixture.serverFunction.mockImplementation(async () => ({
    items: [],
    page: 1,
    totalDocs: 0,
  }));
  stubPins(
    vi.fn(async () =>
      Response.json({
        value: { items: [{ id: "other-9", collectionSlug: "pages" }] },
      }),
    ),
  );
  renderWithoutRetry();
  const region = screen.getByRole("region", { name: "Your documents" });
  await within(region).findByText("No pinned documents");
  expect(within(region).queryAllByRole("link")).toEqual([]);
  expect(region.innerHTML).not.toContain("other-9");
  fireEvent.click(screen.getByRole("tab", { name: "Recently viewed" }));
  await within(region).findByText("Nothing viewed yet");
  expect(within(region).queryAllByRole("link")).toEqual([]);
  expect(region.innerHTML).not.toContain("other-9");
});

test("shows an inline error with Retry when the lists cannot load", async () => {
  setup({ failLoad: true });
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Couldn't load documents")).toBeTruthy();
  const before = fixture.serverFunction.mock.calls.length;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(fixture.serverFunction.mock.calls.length).toBeGreaterThan(before),
  );
});

const offline = new TypeError("Offline");

const serverError = (digest: string) =>
  Object.assign(new Error("Server error"), { digest });

const unavailable = serverError(new StudioOutage().digest);

test.each([
  [true, new Error("Fetch failed", { cause: offline })],
  [false, offline],
  [true, unavailable],
  [false, unavailable],
] as const)(
  "keeps documents through a failed refresh and retry (has pins: %s, failure: %s)",
  async (pinned, failure) => {
    const { client } = setup(pinned ? {} : { pinned: [], storedPins: [] });

    const documents = () =>
      pinned
        ? screen.getByRole("list", { name: "Pinned documents" })
        : screen.getByText("No pinned documents");

    await waitFor(documents);
    const queryKey = ["web-studio", "dashboard-documents"];
    fixture.serverFunction.mockRejectedValueOnce(failure);
    await act(() => client.refetchQueries({ queryKey }));

    const notice = await screen.findByText(
      "These are your last loaded documents. They may be out of date.",
    );

    expect(notice.closest("[role=status]")).not.toBeNull();
    expect(documents()).toBeTruthy();
    expect(screen.queryByText("Couldn't load documents")).toBeNull();
    const before = fixture.serverFunction.mock.calls.length;
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(fixture.serverFunction).toHaveBeenCalledTimes(before + 1);
    await waitFor(() =>
      expect(screen.queryByText(/may be out of date/)).toBeNull(),
    );
    expect(document.activeElement).toBe(
      pinned
        ? within(documents()).getAllByRole("link")[0]
        : screen.getByRole("tabpanel"),
    );
    expect(documents()).toBeTruthy();
    const refused = serverError(webStudioRefusalDigest("scope_mismatch"));
    fixture.serverFunction.mockRejectedValueOnce(refused);
    await act(() => client.refetchQueries({ queryKey }));
    await screen.findByText("Couldn't load documents");
    expect(screen.queryByText(/may be out of date/)).toBeNull();
  },
);

test.each([true, false])(
  "withdraws cached and unopened tabs on a scope refusal (visited: %s)",
  async (visited) => {
    const client = getQueryClient();
    onTestFinished(() => client.clear());

    fixture.serverFunction.mockReturnValue(
      new Promise<DashboardDocumentsPage>(() => {}),
    );
    renderDocuments(
      <QueryClientProvider client={client}>
        <YourDocuments initialPages={DOCUMENT_PAGES} />
      </QueryClientProvider>,
    );
    const recents = screen.getByRole("tab", { name: "Recently viewed" });
    const photo = () => screen.queryByRole("link", { name: /Clinic photo/ });

    if (visited) {
      fireEvent.click(recents);
      screen.getByRole("link", { name: /Clinic photo/ });
      fireEvent.click(screen.getByRole("tab", { name: "Pinned" }));
    }

    const failure = serverError(webStudioRefusalDigest("scope_mismatch"));
    fixture.serverFunction.mockRejectedValueOnce(failure);
    const queryKey = ["web-studio", "dashboard-documents"];
    await act(() => client.refetchQueries({ queryKey, type: "active" }));
    await screen.findByText("Couldn't load documents");
    fireEvent.click(recents);
    expect(photo()).toBeNull();
  },
);

test.each(["no_session", "no_selection", "scope_mismatch"] as const)(
  "withdraws unopened documents when switching tabs before the %s refusal renders",
  async (refusal) => {
    const client = getQueryClient();
    onTestFinished(() => client.clear());
    const pageTwo = Promise.withResolvers<DashboardDocumentsPage>();
    const recents = Promise.withResolvers<DashboardDocumentsPage>();
    fixture.serverFunction
      .mockReturnValueOnce(pageTwo.promise)
      .mockReturnValue(recents.promise);

    const initialPages = {
      ...DOCUMENT_PAGES,
      pinned: { ...DOCUMENT_PAGES.pinned, totalDocs: 6 },
    };

    renderDocuments(
      <QueryClientProvider client={client}>
        <YourDocuments initialPages={initialPages} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    const pinned = ["web-studio", "dashboard-documents", "pinned"];
    const pending = client.getQueryCache().find({ queryKey: [...pinned, 2] });
    const tab = screen.getByRole("tab", { name: "Recently viewed" });

    const switched = pending?.promise?.finally(() => {
      fireEvent.click(tab);
    });

    pageTwo.reject(serverError(webStudioRefusalDigest(refusal)));
    await expect(switched).rejects.toThrow("Document access was refused.");
    expect(client.getQueriesData({ queryKey: pinned })).toEqual([
      [[...pinned, 1], undefined],
      [[...pinned, 2], undefined],
    ]);
    const panel = screen.getByRole("tabpanel", { name: "Recently viewed" });
    expect(within(panel).queryByText("Clinic photo")).toBeNull();
    expect(fixture.serverFunction).toHaveBeenLastCalledWith({
      name: "get-activity-widget-docs",
      args: { limit: 5, page: 1, type: "recents" },
    });
    await act(async () => recents.resolve(DOCUMENT_PAGES.recents));
    await within(panel).findByRole("link", { name: /Clinic photo/ });
  },
);

async function pressRetryAfterFailedLoad() {
  setup({ failLoad: true });
  const alert = await screen.findByRole("alert");
  const retry = within(alert).getByRole("button", { name: "Retry" });

  const retried = Promise.withResolvers<DashboardDocumentsPage>();
  fixture.serverFunction.mockReturnValueOnce(retried.promise);
  retry.focus();
  fireEvent.click(retry);
  // Busy but still on screen, so focus stays on the button just pressed.
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  expect(retry.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);

  return { retry, retried };
}

test("keeps focus on Retry while a failed load retries, then hands it to the documents", async () => {
  const { retry, retried } = await pressRetryAfterFailedLoad();
  await act(async () =>
    retried.resolve({ items: PINNED, page: 1, totalDocs: PINNED.length }),
  );
  const list = await screen.findByRole("list", { name: "Pinned documents" });
  expect(retry.isConnected).toBe(false);
  expect(document.activeElement).toBe(within(list).getAllByRole("link")[0]);
});

test("keeps focus on Retry when the retry fails again", async () => {
  const { retry, retried } = await pressRetryAfterFailedLoad();
  await act(async () => retried.reject(new Error("offline")));
  await waitFor(() =>
    expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(retry.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);
  expect(screen.getByText("Couldn't load documents")).toBeTruthy();
});

test("moves back to the last page when unpinning empties the current one", async () => {
  let pinned: DashboardDocument[] = Array.from({ length: 6 }, (_, index) => ({
    ...PINNED[0],
    id: index + 1,
    title: `Doc ${index + 1}`,
    href: `/web-studio/collections/pages/${index + 1}`,
  }));

  let stored = pinned.map((doc) => ({ id: doc.id, collectionSlug: "pages" }));
  fixture.serverFunction.mockImplementation(
    async ({
      args,
    }: {
      args: { type: string; page: number; limit: number };
    }) => {
      if (args.type !== "pinned") {
        return { items: VIEWED, page: 1, totalDocs: VIEWED.length };
      }

      const start = (args.page - 1) * args.limit;

      return {
        items: pinned.slice(start, start + args.limit),
        page: args.page,
        totalDocs: pinned.length,
      };
    },
  );
  stubPins(
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        stored = readPinnedPost(init).value.items;
        pinned = pinned.filter((doc) =>
          stored.some((pin) => pin.id === doc.id),
        );

        return Response.json({});
      }

      return Response.json({ value: { items: stored } });
    }),
    true,
  );
  renderWithoutRetry();

  await screen.findByText("Page 1 of 2");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  const unpin = await screen.findByRole("button", { name: "Unpin Doc 6" });
  unpin.focus();
  fireEvent.click(unpin);

  await waitFor(() =>
    expect(
      within(
        screen.getByRole("list", { name: "Pinned documents" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(5),
  );
  expect(screen.getByRole("link", { name: "Doc 1" })).toBeTruthy();
  // Doc 5 came just before the removed row, on the page now shown.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Unpin Doc 5" }),
    ),
  );
  expect(screen.queryByText("No pinned documents")).toBeNull();
  expect(fixture.serverFunction).toHaveBeenLastCalledWith({
    name: "get-activity-widget-docs",
    args: { limit: 5, page: 1, type: "pinned" },
  });
});

test("keeps Previous on a page another session emptied", async () => {
  // Page 2 had pins when it was opened; they were unpinned elsewhere.
  let total = 6;
  fixture.serverFunction.mockImplementation(
    async ({ args }: { args: { type: string; page: number } }) => {
      if (args.type !== "pinned") {
        return { items: [], page: 1, totalDocs: 0 };
      }

      const docs = Array.from({ length: total }, (_, index) => ({
        ...PINNED[0],
        id: index + 1,
        title: `Doc ${index + 1}`,
      }));

      const start = (args.page - 1) * 5;

      return {
        items: docs.slice(start, start + 5),
        page: args.page,
        totalDocs: total,
      };
    },
  );
  stubPins(vi.fn(async () => Response.json({ value: { items: [] } })));
  renderWithoutRetry();
  await screen.findByText("Page 1 of 2");
  total = 5;
  const next = screen.getByRole("button", { name: "Next page" });
  next.focus();
  fireEvent.click(next);

  await screen.findByText("No documents on this page.");
  expect(screen.queryByText("No pinned documents")).toBeNull();
  // The pager stays the same element, so the pressed button keeps focus.
  expect(document.activeElement).toBe(next);
  const previous = screen.getByRole("button", { name: "Previous page" });
  expect(previous.getAttribute("aria-disabled")).not.toBe("true");
  previous.focus();
  fireEvent.click(previous);
  await screen.findByRole("link", { name: "Doc 5" });
  // One page is left, so the pager goes; focus moves to the list it acted on.
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Previous page" })).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("link", { name: "Doc 1" }),
  );
});

function renderPages({
  total,
  loadPage,
}: {
  total: number;
  /** Awaited before every pinned page after the first and every recents load. */
  loadPage: () => Promise<void>;
}) {
  const docs = Array.from({ length: total }, (_, index) => ({
    ...PINNED[0],
    id: index + 1,
    title: `Doc ${index + 1}`,
    href: `/web-studio/collections/pages/${index + 1}`,
  }));

  fixture.serverFunction.mockImplementation(
    async ({ args }: { args: { type: string; page: number } }) => {
      if (args.type !== "pinned") {
        await loadPage();

        return { items: VIEWED, page: 1, totalDocs: VIEWED.length };
      }

      if (args.page > 1) {
        await loadPage();
      }

      const start = (args.page - 1) * 5;

      return {
        items: docs.slice(start, start + 5),
        page: args.page,
        totalDocs: total,
      };
    },
  );
  stubPins(vi.fn(async () => Response.json({ value: { items: [] } })));
  renderWithoutRetry();
}

test("keeps the page, pager and focus on screen while the next page loads", async () => {
  const pageTwo = holdDocumentUpdate();
  renderPages({ total: 7, loadPage: () => pageTwo.promise });
  const status = await screen.findByText("Page 1 of 2");
  const next = screen.getByRole("button", { name: "Next page" });
  next.focus();
  fireEvent.click(next);

  await waitFor(() =>
    expect(fixture.serverFunction).toHaveBeenCalledWith({
      name: "get-activity-widget-docs",
      args: { limit: 5, page: 2, type: "pinned" },
    }),
  );
  expect(screen.getByRole("link", { name: "Doc 1" })).toBeTruthy();
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("aria-disabled")).toBe("true");
  expect(next.hasAttribute("disabled")).toBe(false);

  await act(async () => pageTwo.resolve());
  await screen.findByRole("link", { name: "Doc 6" });
  // The same live region announces the new page.
  expect(status.isConnected).toBe(true);
  expect(status.textContent).toBe("Page 2 of 2");
  expect(status.getAttribute("aria-live")).toBe("polite");
  // At the end Next is unavailable but keeps focus instead of dropping it.
  expect(document.activeElement).toBe(next);
  expect(next.getAttribute("aria-disabled")).toBe("true");
  expect(next.hasAttribute("disabled")).toBe(false);
});

test("never shows one tab's documents under the other while it loads", async () => {
  const recents = holdDocumentUpdate();
  renderPages({ total: 2, loadPage: () => recents.promise });
  await screen.findByRole("link", { name: "Doc 1" });
  fireEvent.click(screen.getByRole("tab", { name: "Recently viewed" }));
  const panel = screen.getByRole("tabpanel", { name: "Recently viewed" });
  expect(within(panel).queryByRole("link", { name: "Doc 1" })).toBeNull();
  await act(async () => recents.resolve());
  await within(panel).findByRole("link", { name: /Clinic photo/ });
});

test("moves focus to Retry when the next page fails to load", async () => {
  renderPages({
    total: 7,
    loadPage: () => Promise.reject(new Error("offline")),
  });
  await screen.findByText("Page 1 of 2");
  const next = screen.getByRole("button", { name: "Next page" });
  next.focus();
  fireEvent.click(next);
  const alert = await screen.findByRole("alert");
  expect(document.activeElement).toBe(
    within(alert).getByRole("button", { name: "Retry" }),
  );
});
