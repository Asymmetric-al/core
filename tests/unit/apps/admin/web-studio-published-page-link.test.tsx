// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NativeCollectionEditView } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/NativeCollectionEditView";
import { shownAlerts } from "../../helpers/shown-alerts";
import { answerWhoEdits } from "./web-studio-who-edits";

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

configure({ defaultIgnore: "script, style, [data-ui-sdk-announcer]" });

const warnings = () => shownAlerts().map(({ textContent }) => textContent);

const fixture = vi.hoisted(() => ({
  fields: {},
  navigate: () => undefined,
  router: { push: () => undefined },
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
  async (original) => ({
    ServerFunctionsContext: (
      await original<
        typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
      >()
    ).ServerFunctionsContext,
    ConfigProvider: ({ children }: { children: ReactNode }) => children,
    useRouteCache: () => ({}),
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
        collections: [],
        globals: [],
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio", api: fixture.api },
      },
    }),
    useDocumentDrawerContext: () => ({}),
    useModal: () => ({ isModalOpen: () => false }),
    useDocumentInfo: () => fixture.info,
    useDocumentTitle: () => ({ title: "About" }),
    useLocale: () => fixture.locale,
    useAllFormFields: () => [fixture.fields],
    useForm: () => ({ formRef: { current: null }, isValid: true }),
    useFormFields: (select: (context: [object]) => boolean) =>
      select([fixture.fields]),
    useRouter: () => fixture.router,
    useRouteTransition: () => ({ startRouteTransition: fixture.navigate }),
    useTranslation: () => ({ t: (key: string) => key }),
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
    const whoEdits = answerWhoEdits(path);

    if (whoEdits) {
      return Promise.resolve(whoEdits);
    }

    if (
      path === "/web-studio-api/payload-preferences/pinned-documents" &&
      !init?.method
    ) {
      return Promise.resolve(Response.json({ value: [] }));
    }

    if (
      init?.method === "POST" &&
      path === "/web-studio-api/web-studio/publish"
    ) {
      return Promise.resolve(
        Response.json({ intentId: HEAD_A, pageReleaseId: REL_A }),
      );
    }

    if (
      init?.method === "POST" &&
      path === "/web-studio-api/web-studio/withdraw"
    ) {
      return Promise.resolve(
        Response.json({ status: "withdrawn", withdrawnReleaseId: REL_A }),
      );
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
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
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
    withdrawalCause?: "manual" | "worker_restriction";
    head?: null;
    hasUnavailableFund?: boolean | null;
    hasEmptyGivingList?: boolean | null;
    isSubjectGivingOff?: boolean | null;
    visibility?: string;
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
            releaseId: overrides.status === "withdrawn" ? null : REL_A,
            withdrawalCause: overrides.withdrawalCause ?? null,
            headRevision: 1,
            visibility:
              "visibility" in overrides ? overrides.visibility : "shown",
            hasUnavailableFund: overrides.hasUnavailableFund,
            hasEmptyGivingList: overrides.hasEmptyGivingList,
            isSubjectGivingOff: overrides.isSubjectGivingOff,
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

async function refuseWithdrawal(status: number, error: string) {
  const read = globalThis.fetch;
  const withdraw = vi.fn(async () => Response.json({ error }, { status }));
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input === "/web-studio-api/web-studio/withdraw" && init?.method === "POST"
      ? withdraw()
      : read(input, init),
  );
  render(editor());
  fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));

  const dialog = within(
    await screen.findByRole("dialog", { name: "Withdraw from the website" }),
  );

  fireEvent.change(dialog.getByLabelText("Reason"), {
    target: { value: "Campaign ended" },
  });

  const submit = dialog.getByRole<HTMLButtonElement>("button", {
    name: "Withdraw now",
  });

  fireEvent.click(submit);

  return { dialog, submit, withdraw };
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
      name: /Withdraw from the website/i,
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

  it("leaves a newer draft to the Visibility state and lists no second answer among the details", async () => {
    fetchMock.mockResolvedValueOnce(headResponse({ latestVersionId: VER_2 }));
    render(editor());
    await screen.findAllByText("Older version public");

    const details = within(screen.getByRole("region", { name: "Details" }));

    expect(
      details.getAllByRole("term").map((term) => term.textContent),
    ).toEqual([
      "Document ID",
      "Organization ID",
      "Versions including autosaves",
      "Your access",
    ]);
  });

  it("warns editors about the live version’s fund even with a newer draft, and clears the warning on recovery", async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse({
        hasUnavailableFund: true,
        latestVersionId: VER_2,
      }),
    );
    const view = render(editor());
    await expectPublishedLinks("https://site-a.example.org/about");
    expect(warnings()).toEqual([expect.stringContaining("closed or hidden")]);
    expect(screen.getAllByText("Older version public").length).toBeGreaterThan(
      0,
    );
    fetchMock.mockResolvedValueOnce(
      headResponse({ hasUnavailableFund: false }),
    );
    fixture.info.versionCount += 1;
    view.rerender(editor());
    await waitFor(() => expect(warnings()).toEqual([]));
  });

  it("keeps the published link and reports an unknown fund status when the check fails", async () => {
    fetchMock.mockResolvedValueOnce(headResponse({ hasUnavailableFund: null }));
    render(editor());
    await expectPublishedLinks("https://site-a.example.org/about");
    expect(warnings()).toEqual([expect.stringContaining("couldn’t check")]);
  });

  it("says a published page is not showing to visitors, offers no link to it, and recovers", async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse({ visibility: "not_shown", canPublish: true }),
    );
    const view = render(editor());
    await screen.findAllByText("Not showing to visitors");
    expect(screen.queryByText("Public")).toBeNull();
    expect(screen.queryByText("Published")).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
    expectNoPublishedLinks();

    fetchMock.mockResolvedValueOnce(headResponse());
    fixture.info.versionCount += 1;
    view.rerender(editor());
    await expectPublishedLinks("https://site-a.example.org/about");
    expect(screen.queryByText("Not showing to visitors")).toBeNull();
  });

  it.each([
    [
      undefined,
      "Earlier addresses for this page are protected automatically. You can also fix a link from an older website.",
    ],
    [
      "standard",
      "Earlier addresses for this page are protected automatically. You can also fix a link from an older website.",
    ],
    [
      "article",
      "Earlier addresses for this page are protected automatically. You can also fix a link from an older website.",
    ],
    ["missionary", "You can fix a link from an older website."],
    ["project", "You can fix a link from an older website."],
  ])(
    "says what happens to old addresses on a page of the kind %s",
    async (family, sentence) => {
      const read = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
        input.startsWith("/web-studio-api/web-studio/old-addresses?")
          ? Promise.resolve(Response.json({ rows: [], hidden: 0, more: false }))
          : read(input, init),
      );
      Object.assign(fixture.info, { data: { ...fixture.info.data, family } });
      fetchMock.mockResolvedValueOnce(headResponse({ canPublish: true }));
      render(editor());
      fireEvent.click(
        await screen.findByRole("button", { name: "Old web addresses" }),
      );

      const dialog = within(
        await screen.findByRole("dialog", { name: "Old web addresses" }),
      );

      expect(dialog.getByText(sentence)).toBeTruthy();
    },
  );

  it.each([["unchecked"], [undefined], ["a word this screen does not know"]])(
    "never says Public when the answer about visitors is %s",
    async (visibility) => {
      fetchMock.mockResolvedValueOnce(headResponse({ visibility }));
      render(editor());
      await screen.findAllByText("Couldn’t check if visitors see it");
      expect(screen.queryByText("Public")).toBeNull();
      expect(screen.queryByText("Published")).toBeNull();
    },
  );

  it("tells staff that the Give link of a published page leads nowhere useful", async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse({
        visibility: "giving_off",
        hasUnavailableFund: false,
        hasEmptyGivingList: true,
      }),
    );
    const view = render(editor());
    await screen.findAllByText("Public · Giving is off");
    expect(warnings()).toEqual([
      expect.stringContaining(
        "Check that the home page is published, an organization fund is open and giving is set up, or change the link.",
      ),
    ]);
    await expectPublishedLinks("https://site-a.example.org/about");

    fetchMock.mockResolvedValueOnce(
      headResponse({ hasUnavailableFund: false, hasEmptyGivingList: false }),
    );
    fixture.info.versionCount += 1;
    view.rerender(editor());
    await waitFor(() => expect(warnings()).toEqual([]));
  });

  it.each([
    [
      false,
      "Visitors can’t give right now to a person or fund this page is about or links to. Finish setting up giving.",
    ],
    [
      true,
      "A fund in the published version is closed or hidden. Visitors can’t give to it. Check the fund or update the link before publishing again.",
    ],
  ])(
    "says once why nobody can give on a page about a person or a fund (fund closed: %s)",
    async (hasUnavailableFund, words) => {
      fetchMock.mockResolvedValueOnce(
        headResponse({
          visibility: "giving_off",
          hasUnavailableFund,
          hasEmptyGivingList: false,
          isSubjectGivingOff: true,
        }),
      );
      render(editor());
      await screen.findAllByText("Public · Giving is off");
      expect(warnings()).toEqual([words]);
    },
  );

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

  it("drops the live links and Withdraw when another editor withdrew the page before this tab returned", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(
        headResponse({
          canPublish: true,
          status: "withdrawn",
          withdrawalCause: "manual",
        }),
      );
    render(editor());
    await screen.findByRole("button", { name: "Withdraw" });
    expect(screen.getAllByText("Public").length).toBeGreaterThan(0);

    fireEvent(window, new Event("visibilitychange"));

    await screen.findAllByText("Withdrawn");
    expect(screen.queryByText("Published")).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expectNoPublishedLinks();
  });

  it("detects an automatic restriction on an unchanged visible page and stops polling once withdrawn", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(
        headResponse({
          canPublish: true,
          status: "withdrawn",
          withdrawalCause: "worker_restriction",
          path: null,
        }),
      );
    render(editor());
    await screen.findByRole("button", { name: "Withdraw" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await screen.findAllByText("Withdrawn automatically");
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expectNoPublishedLinks();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rechecks a 404 withdrawal refusal and prevents repeat submission when the release is gone", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(
        headResponse({
          canPublish: true,
          status: "withdrawn",
          withdrawalCause: "manual",
        }),
      );

    const { dialog, submit, withdraw } = await refuseWithdrawal(
      404,
      "No live release to withdraw",
    );

    await dialog.findByText("This release is no longer live");
    expect(dialog.getByText("No live release to withdraw")).toBeTruthy();
    expect(submit.disabled).toBe(true);
    assert.isNotNull(submit.form);
    fireEvent.submit(submit.form);
    expect(withdraw).toHaveBeenCalledOnce();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await screen.findAllByText("Withdrawn");
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expectNoPublishedLinks();
  });

  it("shows a genuine 404 without claiming withdrawal when Core still reports a live page", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(headResponse({ canPublish: true }));
    const { dialog } = await refuseWithdrawal(404, "Route not found");
    await dialog.findByText("Route not found");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("button", { name: "Withdraw" });
    expect(screen.queryByText("Withdrawn")).toBeNull();
    await expectPublishedLinks("https://site-a.example.org/about");
  });

  it("withholds withdrawal after a failed check and recovers through Retry without resubmitting", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        headResponse({
          canPublish: true,
          status: "withdrawn",
          withdrawalCause: "worker_restriction",
        }),
      );

    const { dialog, submit, withdraw } = await refuseWithdrawal(
      404,
      "No live release to withdraw",
    );

    await dialog.findByText("Publication state unconfirmed");
    expect(submit.disabled).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    const [retry] = await screen.findAllByRole("button", { name: "Retry" });
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expectNoPublishedLinks();
    assert.isDefined(retry);
    fireEvent.click(retry);
    await screen.findAllByText("Withdrawn automatically");
    expect(withdraw).toHaveBeenCalledOnce();
  });

  it("drops publisher controls when a refused withdrawal reveals a read-only editor", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(headResponse({ canPublish: false }));
    await refuseWithdrawal(403, "Forbidden");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    await expectPublishedLinks("https://site-a.example.org/about");
  });

  it("does not restore cached publish authority when the check after a forbidden withdrawal fails", async () => {
    fetchMock
      .mockResolvedValueOnce(headResponse({ canPublish: true }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await refuseWithdrawal(403, "Forbidden");
    await screen.findAllByRole("button", { name: "Retry" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expectNoPublishedLinks();
  });

  it.each([401, 403, 404, 409])(
    "forgets the cached release and authority after a %i head read, even if Retry fails",
    async (status) => {
      fetchMock
        .mockResolvedValueOnce(headResponse({ canPublish: true }))
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      render(editor());
      fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
      await screen.findByRole("dialog", { name: "Withdraw from the website" });
      fireEvent(window, new Event("visibilitychange"));
      const [retry] = await screen.findAllByRole("button", { name: "Retry" });
      assert.isDefined(retry);
      fireEvent.click(retry);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
      expect(screen.queryByText(/Last confirmed: Public/)).toBeNull();
      expectNoPublishedLinks();
    },
  );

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
