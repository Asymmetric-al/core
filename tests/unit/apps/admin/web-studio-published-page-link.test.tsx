// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NativeCollectionEditView } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/NativeCollectionEditView";

import type { usePreferences } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import type { ComponentProps, ReactNode } from "react";

type SetPreference = ReturnType<typeof usePreferences>["setPreference"];

const DOC_A = "11111111-1111-4111-8111-111111111111";
const DOC_B = "22222222-2222-4222-8222-222222222222";
const SITE_A = "33333333-3333-4333-8333-333333333333";
const TENANT_A = "44444444-4444-4444-8444-444444444444";
const HEAD_A = "55555555-5555-4555-8555-555555555555";
const REL_A = "66666666-6666-4666-8666-666666666666";
const VER_1 = "77777777-7777-4777-8777-777777777777";
const VER_2 = "88888888-8888-4888-8888-888888888888";

const fixture = vi.hoisted(() => ({
  info: {
    id: "11111111-1111-4111-8111-111111111111",
    collectionSlug: "pages",
    data: {
      id: "11111111-1111-4111-8111-111111111111",
      _status: "draft",
      slug: "about",
      site: "33333333-3333-4333-8333-333333333333",
      tenant: "44444444-4444-4444-8444-444444444444",
      updatedAt: "2026-11-10T10:00:00.000Z",
    },
    docPermissions: { read: true, update: true },
    hasPublishedDoc: false,
    hasPublishPermission: true,
    hasSavePermission: true,
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    unpublishedVersionCount: 0,
    versionCount: 1,
  },
  api: "/web-studio-api",
  locale: { code: "en" },
  getPreference: vi.fn(async () => undefined),
  setPreference: vi.fn<SetPreference>(async () => {}),
  setPreviewURL: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The Payload form, locale and live-preview providers require an initialized editor while this test exercises the separate Core release-head requests.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    DefaultEditView: ({
      BeforeDocumentControls,
    }: {
      BeforeDocumentControls?: ReactNode;
    }) => <div>{BeforeDocumentControls}</div>,
    useAuth: () => ({ user: null }),
    Link: ({ children, ...props }: ComponentProps<"a">) => (
      <a {...props}>{children}</a>
    ),
    useServerFunctions: () => ({ serverFunction: recentDocs }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio", api: fixture.api },
      },
    }),
    useDocumentInfo: () => fixture.info,
    useDocumentTitle: () => ({ title: "About" }),
    useLocale: () => fixture.locale,
    useForm: () => ({ isValid: true }),
    useFormBackgroundProcessing: () => false,
    useFormInitializing: () => false,
    useFormModified: () => false,
    useFormProcessing: () => false,
    useFormSubmitted: () => false,
    useLivePreviewContext: () => ({
      isLivePreviewEnabled: false,
      previewURL: `/web-studio/preview/pages/${DOC_A}`,
      setPreviewURL: fixture.setPreviewURL,
    }),
    usePreferences: () => ({
      getPreference: fixture.getPreference,
      setPreference: fixture.setPreference,
    }),
  }),
);

const recentDocs = vi.fn(async () => ({ items: [], page: 1, totalDocs: 0 }));
const unexpected: string[] = [];
const fetchMock = vi.fn<typeof fetch>();
let queryClient: QueryClient;

beforeEach(() => {
  Object.assign(fixture.info, {
    id: DOC_A,
    collectionSlug: "pages",
    data: {
      id: DOC_A,
      _status: "draft",
      slug: "about",
      site: SITE_A,
      tenant: TENANT_A,
      updatedAt: "2026-11-10T10:00:00.000Z",
    },
    docPermissions: { read: true, update: true },
    hasPublishedDoc: false,
    hasPublishPermission: true,
    hasSavePermission: true,
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    unpublishedVersionCount: 0,
    versionCount: 1,
  });
  fixture.api = "/web-studio-api";
  fixture.locale = { code: "en" };
  unexpected.length = 0;

  fetchMock.mockReset().mockImplementation(async () => {
    unexpected.push("extra head read");
    throw new Error("Unexpected additional head request");
  });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (
      path === "/web-studio-api/payload-preferences/pinned-documents" &&
      !init?.method
    ) {
      return Promise.resolve(Response.json({ value: [] }));
    }

    if (
      init?.method === "POST" &&
      (path === "/web-studio-api/web-studio/publish" ||
        path === "/web-studio-api/web-studio/withdraw")
    ) {
      return Promise.resolve(Response.json({}));
    }

    if (
      path !==
        `/web-studio-api/web-studio/heads?docKind=page&docId=${fixture.info.id}&siteId=${SITE_A}&locale=en` ||
      init?.method !== "GET"
    ) {
      unexpected.push(path);
      throw new Error(`Unexpected Web Studio request ${path}`);
    }

    return fetchMock(path, init);
  });
  vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://give.example.org");
  vi.stubEnv("DONOR_APP_URL", "");
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected Studio requests ${unexpected.join(", ")}`);
  }
});

function editor() {
  return (
    <QueryClientProvider client={queryClient}>
      <NativeCollectionEditView
        studioCollection="pages"
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />
    </QueryClientProvider>
  );
}

function headResponse(
  overrides: {
    status?: "live" | "withdrawn";
    path?: string | null;
    reach?: "listed" | "link_only" | null;
    sourceVersionId?: string | null;
    latestVersionId?: string | null;
    canPublish?: boolean;
    head?: null;
    siteHost?: string | null;
  } = {},
) {
  return Response.json({
    canPublish: overrides.canPublish ?? false,
    orgDefaultReach: "listed",
    latestVersionId: overrides.latestVersionId ?? VER_1,
    siteHost:
      overrides.siteHost === undefined
        ? "site-a.example.org"
        : overrides.siteHost,
    head:
      overrides.head === null
        ? null
        : {
            id: HEAD_A,
            status: overrides.status ?? "live",
            path: overrides.path === undefined ? "/about" : overrides.path,
            releaseId: REL_A,
            headRevision: 1,
            reach: overrides.reach === undefined ? "listed" : overrides.reach,
            sourceVersionId:
              overrides.sourceVersionId === undefined
                ? VER_1
                : overrides.sourceVersionId,
            publishedAt: "2026-12-01T07:00:00.000Z",
            updatedAt: "2026-12-01T07:00:00.000Z",
          },
    siteNavigations: [],
  });
}

function expectNoPublishedLinks() {
  expect(screen.queryAllByRole("link", { name: /View live page/ })).toEqual([]);
  expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  expect(
    screen
      .getByRole("link", { name: "Open preview (opens in a new tab)" })
      .getAttribute("href"),
  ).toBe(`/web-studio/preview/pages/${DOC_A}`);
}

async function expectPublishedLinks(href: string) {
  await waitFor(() => {
    const links = screen.getAllByRole("link", { name: /View live page/ });
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      href,
      href,
    ]);
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getByRole("menuitem", { name: /Open published page/ })
      .getAttribute("href"),
  ).toBe(href);
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

describe("Web Studio published page address from Core heads", () => {
  it("invalidates the cached Pages list when publishing and withdrawing without any Payload edit", async () => {
    const listKey = [
      "web-studio",
      "page-publication",
      fixture.api,
      "en",
      [DOC_A],
      [fixture.info.data.updatedAt],
    ];

    queryClient.setQueryData(listKey, { [DOC_A]: "editors_only" });
    fetchMock
      .mockResolvedValueOnce(headResponse({ head: null, canPublish: true }))
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(
        headResponse({ status: "withdrawn", canPublish: true }),
      );
    render(editor());

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));

    const publish = await screen.findByRole("dialog", {
      name: /Publish page/i,
    });

    fireEvent.click(
      within(publish).getByRole("button", { name: "Publish now" }),
    );
    await screen.findByRole("button", { name: "Withdraw" });
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);

    queryClient.setQueryData(listKey, { [DOC_A]: "public" });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const withdraw = await screen.findByRole("dialog", {
      name: /Withdraw from site/i,
    });

    fireEvent.change(within(withdraw).getByLabelText("Reason"), {
      target: { value: "Campaign ended" },
    });
    fireEvent.click(
      within(withdraw).getByRole("button", { name: "Withdraw now" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true),
    );
  });

  it("opens the live page on the Site's own live name, and offers no link while the Site has none", async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse({ path: "/", siteHost: null }),
    );
    const view = render(editor());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryAllByRole("link", { name: /View live page/ })).toEqual(
      [],
    );

    fetchMock.mockResolvedValueOnce(
      headResponse({ path: "/", siteHost: "www.mission.example" }),
    );
    fixture.info.versionCount += 1;
    view.rerender(editor());
    await expectPublishedLinks("https://www.mission.example/");
  });

  it("reads the live address and visibility from /web-studio/heads instead of Payload _status", async () => {
    fetchMock.mockImplementationOnce(async () =>
      headResponse({ path: "/about" }),
    );
    const view = render(editor());
    await expectPublishedLinks("https://site-a.example.org/about");
    expect(fetchMock).toHaveBeenCalledWith(
      `/web-studio-api/web-studio/heads?docKind=page&docId=${DOC_A}&siteId=${SITE_A}&locale=en`,
      expect.objectContaining({
        method: "GET",
        credentials: "include",
        cache: "no-store",
      }),
    );

    fetchMock.mockImplementationOnce(async () =>
      headResponse({
        path: "/about",
        sourceVersionId: VER_1,
        latestVersionId: VER_2,
      }),
    );
    fixture.info.versionCount = 2;
    view.rerender(editor());
    await waitFor(() => {
      expect(
        screen.getAllByText("Older version public").length,
      ).toBeGreaterThan(0);
    });
  });

  it("shows no live page link when Payload says published but Core head is absent or withdrawn", async () => {
    fixture.info.hasPublishedDoc = true;
    fixture.info.data._status = "published";
    fetchMock.mockResolvedValueOnce(headResponse({ head: null }));
    const view = render(editor());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expectNoPublishedLinks();
    expect(screen.getAllByText("Editors only").length).toBeGreaterThan(0);

    fetchMock.mockResolvedValueOnce(
      headResponse({ status: "withdrawn", path: "/about" }),
    );
    fixture.info.versionCount = 2;
    view.rerender(editor());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expectNoPublishedLinks();
    expect(screen.getAllByText("Withdrawn").length).toBeGreaterThan(0);
  });

  it("maps home head path / and supports missionary and project families from Core heads", async () => {
    fetchMock.mockResolvedValueOnce(headResponse({ path: "/" }));
    const view = render(editor());
    await expectPublishedLinks("https://site-a.example.org/");

    const missionary = { ...fixture.info.data, family: "missionary" };
    fixture.info.data = missionary;
    fixture.info.versionCount += 1;
    fetchMock.mockResolvedValueOnce(headResponse({ path: "/ana-north" }));
    view.rerender(editor());
    await expectPublishedLinks("https://site-a.example.org/ana-north");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts old request on document or locale change and hides link on failure", async () => {
    const oldReq = Promise.withResolvers<Response>();
    const newReq = Promise.withResolvers<Response>();
    fetchMock
      .mockReturnValueOnce(oldReq.promise)
      .mockReturnValueOnce(newReq.promise);
    const view = render(editor());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const oldSignal = fetchMock.mock.calls[0]?.[1]?.signal;

    fixture.info.id = DOC_B;
    fixture.info.data = { ...fixture.info.data, id: DOC_B };
    view.rerender(editor());
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => newReq.resolve(headResponse({ path: "/next" })));
    await expectPublishedLinks("https://site-a.example.org/next");
    await act(async () => oldReq.resolve(headResponse({ path: "/stale" })));
    await expectPublishedLinks("https://site-a.example.org/next");

    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 503 }));
    fixture.info.versionCount += 1;
    view.rerender(editor());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryAllByRole("link", { name: /View live page/ })).toEqual(
      [],
    );
  });
});
