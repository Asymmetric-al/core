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
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  afterAll,
  afterEach,
  beforeAll,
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
import { PageMenus } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/MenuPositions";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { findShownAlert, shownAlerts } from "../../helpers/shown-alerts";
import { answerWhoEdits } from "./web-studio-who-edits";

import type { ReactNode } from "react";

const DOC = "11111111-1111-4111-8111-111111111111";
const OTHER_DOC = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";
const TENANT = "44444444-4444-4444-8444-444444444444";
const HEAD = "55555555-5555-4555-8555-555555555555";
const RELEASE = "66666666-6666-4666-8666-666666666666";
const VERSION = "77777777-7777-4777-8777-777777777777";
const NEXT_VERSION = "88888888-8888-4888-8888-888888888888";
const THIRD_VERSION = "99999999-9999-4999-8999-999999999999";

const OPENED = "2026-12-01T08:00:00.000Z";
const SAVED = "2026-12-01T08:01:00.000Z";
const SAVED_AGAIN = "2026-12-01T08:02:00.000Z";
const COLLEAGUE = "2026-12-01T08:03:00.000Z";

const LOADED_AT = "x-asym-web-studio-loaded-at";
const PAGE_API = `/web-studio/api/pages/${DOC}`;
const AUTOSAVE = `${PAGE_API}?autosave=true&depth=0&draft=true`;
const SAVE_DRAFT = `${PAGE_API}?depth=0&draft=true`;

const REFUSED =
  "This was saved somewhere else after you opened it, so your last change was not saved. Copy anything you want to keep, then reload to continue from the newest version.";

const fixture = vi.hoisted(() => ({
  fields: {},
  navigate: () => undefined,
  router: { push: () => undefined },
  autosaved: false,
  info: {},
  getPreference: async () => undefined,
  serverFunction: async () => ({ items: [], page: 1, totalDocs: 0 }),
  setPreference: async () => undefined,
  setPreviewURL: () => undefined,
}));

function openedPage(updatedAt: string, id = DOC) {
  return {
    id,
    collectionSlug: "pages",
    data: {
      id,
      _status: "draft",
      slug: "about",
      site: SITE,
      tenant: TENANT,
      updatedAt,
    },
    docPermissions: { read: true, update: true },
    hasPublishedDoc: false,
    hasPublishPermission: true,
    hasSavePermission: true,
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    mostRecentVersionIsAutosaved: fixture.autosaved,
    unpublishedVersionCount: 0,
    versionCount: 1,
  };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload's form, document and preference providers need an initialized admin. These cases hold the loaded document fixed and drive the saves Payload would send through the document's own fetch.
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
    }) => (
      <div>
        {BeforeDocumentControls}
        <label htmlFor="title">Title</label>
        <input id="title" defaultValue="About" />
      </div>
    ),
    Link: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    useAuth: () => ({ user: null }),
    useConfig: () => ({
      config: {
        collections: [],
        globals: [],
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio", api: "/web-studio/api" },
      },
    }),
    useDocumentDrawerContext: () => ({}),
    useModal: () => ({ isModalOpen: () => false }),
    useDocumentInfo: () => fixture.info,
    useDocumentTitle: () => ({ title: "About" }),
    useAllFormFields: () => [fixture.fields],
    useForm: () => ({
      formRef: { current: null },
      getData: () => fixture.fields,
      isValid: true,
    }),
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
      previewURL: undefined,
      setPreviewURL: fixture.setPreviewURL,
    }),
    useLocale: () => ({ code: "en" }),
    usePreferences: () => ({
      getPreference: fixture.getPreference,
      setPreference: fixture.setPreference,
    }),
    useServerFunctions: () => ({ serverFunction: fixture.serverFunction }),
  }),
);

type Call = { body: string; headers: Headers; method: string; url: string };

type Heads = {
  head?: {
    sourceUpdatedAt: string | null;
    sourceVersionId: string | null;
  } | null;
  latestVersionId?: string;
  latestVersionUpdatedAt?: string | null;
};

const calls: Call[] = [];
const answers: (() => Promise<Response> | Response)[] = [];
let heads: Heads = {};

function headsResponse(): Response {
  const source = heads.head;

  return Response.json({
    canPublish: true,
    orgDefaultReach: "listed",
    latestVersionId: heads.latestVersionId ?? VERSION,
    latestVersionUpdatedAt: heads.latestVersionUpdatedAt ?? null,
    siteHost: "site-a.example.org",
    plannedPath: "/about",
    head: source
      ? {
          id: HEAD,
          status: "live",
          visibility: "shown",
          path: "/about",
          releaseId: RELEASE,
          withdrawalCause: null,
          headRevision: 1,
          reach: "listed",
          publishedAt: OPENED,
          updatedAt: OPENED,
          ...source,
        }
      : null,
    siteNavigations: [],
  });
}

async function network(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(
    input instanceof Request ? input : new URL(input, window.location.href),
    init,
  );

  const { pathname, search } = new URL(request.url);

  const whoEdits = answerWhoEdits(request.url);

  if (whoEdits) {
    return whoEdits;
  }

  if (pathname === "/web-studio/api/web-studio/heads") {
    return headsResponse();
  }

  if (pathname === "/web-studio/api/web-studio/page-publication") {
    return Response.json({
      states: { [DOC]: "public" },
      visibility: { [DOC]: "shown" },
      paths: { [DOC]: "/about" },
    });
  }

  if (pathname.startsWith("/web-studio/api/payload-preferences/")) {
    return new Response("{}", { status: 404 });
  }

  calls.push({
    body: await request.text(),
    headers: request.headers,
    method: request.method,
    url: `${pathname}${search}`,
  });

  const answer = answers.shift();

  if (!answer) {
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }

  return await answer();
}

const saved = (updatedAt: string) => () =>
  Response.json({ doc: { id: DOC, updatedAt }, message: "Updated." });

const refused =
  (loadedAt: string, collection = "pages") =>
  () =>
    Response.json(
      {
        errors: [
          {
            name: "APIError",
            message: REFUSED,
            data: {
              code: "stale_document",
              collection,
              id: DOC,
              loadedAt,
              savedAt: COLLEAGUE,
            },
          },
        ],
      },
      { status: 409 },
    );

const originalFetch = window.fetch;
let queryClient: QueryClient;

beforeAll(() => {
  window.fetch = network;
});

beforeEach(() => {
  window.history.replaceState(null, "", `/web-studio/collections/pages/${DOC}`);
  fixture.autosaved = false;
  fixture.info = openedPage(OPENED);
  heads = {
    head: { sourceUpdatedAt: OPENED, sourceVersionId: VERSION },
    latestVersionUpdatedAt: OPENED,
  };
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  calls.length = 0;

  if (answers.splice(0).length > 0) {
    throw new Error("A prepared answer was never asked for");
  }
});

afterAll(() => {
  window.fetch = originalFetch;
});

function studio(view: ReactNode) {
  return (
    <WebStudioDocument
      scope={{
        userId: "00000000-0000-4000-8000-0000000000c1",
        tenantId: TENANT,
        assignmentId: "00000000-0000-4000-8000-0000000000a1",
        addressPrefix: "",
      }}
      organization={{
        name: "Alpha Mission",
        canSwitch: false,
        missionControlHref: "/",
      }}
    >
      <QueryClientProvider client={queryClient}>{view}</QueryClientProvider>
    </WebStudioDocument>
  );
}

function editor() {
  return studio(
    <NativeCollectionEditView
      studioCollection="pages"
      documentSubViewType="default"
      formState={{}}
      viewType="document"
    />,
  );
}

async function openEditor() {
  const view = render(editor());
  await screen.findAllByText("Visibility");
  await waitFor(() =>
    expect(screen.queryByText("Checking publication state")).toBeNull(),
  );

  return view;
}

async function send(url: string, method = "PATCH"): Promise<Response> {
  let response = Response.error();

  await act(async () => {
    response = await window.fetch(url, { method, body: "{}" });
  });

  return response;
}

const loadedTimes = () => calls.map(({ headers }) => headers.get(LOADED_AT));

const stateLabels = ({ hidden = false } = {}) =>
  screen
    .getAllByRole("region", { name: "Document state", hidden })
    .flatMap((region) => within(region).getAllByRole("definition", { hidden }))
    .map((definition) => definition.textContent);

describe("AL-2671: each save names the save it started from", () => {
  it("sends the loaded save time with an autosave and with Save Draft, and moves on to its own last save", async () => {
    await openEditor();
    answers.push(saved(SAVED), saved(SAVED_AGAIN), saved(COLLEAGUE));

    await send(AUTOSAVE);
    await send(AUTOSAVE);
    await send(SAVE_DRAFT);

    expect(loadedTimes()).toEqual([OPENED, SAVED, SAVED_AGAIN]);
  });

  it("holds a second save until the first is answered, so one tab never refuses itself", async () => {
    await openEditor();
    let finishFirst: () => void = () => undefined;

    answers.push(
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve(saved(SAVED)());
        }),
      saved(SAVED_AGAIN),
    );

    const first = window.fetch(AUTOSAVE, { method: "PATCH", body: "{}" });
    const second = window.fetch(SAVE_DRAFT, { method: "PATCH", body: "{}" });
    await waitFor(() => expect(calls).toHaveLength(1));

    await act(async () => {
      finishFirst();
      await Promise.all([first, second]);
    });

    expect(loadedTimes()).toEqual([OPENED, SAVED]);
  });

  it("keeps its own last save when the page still shows the one before", async () => {
    const { rerender } = await openEditor();
    answers.push(saved(SAVED), saved(SAVED_AGAIN), saved(COLLEAGUE));
    await send(AUTOSAVE);
    await send(AUTOSAVE);

    fixture.info = openedPage(SAVED);
    rerender(editor());
    await send(AUTOSAVE);

    expect(loadedTimes()).toEqual([OPENED, SAVED, SAVED_AGAIN]);
  });

  it("starts again from a newer save once the page has loaded it", async () => {
    const { rerender } = await openEditor();
    fixture.info = openedPage(COLLEAGUE);
    rerender(editor());
    answers.push(saved("2026-12-01T08:04:00.000Z"));
    await send(AUTOSAVE);

    expect(loadedTimes()).toEqual([COLLEAGUE]);
  });

  it("names no save on a read, on another document or on another collection", async () => {
    await openEditor();
    const empty = () => Response.json({});
    answers.push(empty, empty, empty);

    await act(async () => {
      await window.fetch(PAGE_API);
    });
    await send(`/web-studio/api/pages/${OTHER_DOC}?draft=true`);
    await send(`/web-studio/api/media/${DOC}`);

    expect(loadedTimes()).toEqual([null, null, null]);
  });
});

describe("AL-2671: a refused save", () => {
  it("keeps the typed text, stops autosaving and says so with a way to reload, never that it was saved", async () => {
    fixture.autosaved = true;
    fixture.info = openedPage(OPENED);
    await openEditor();
    expect(screen.getAllByText("Autosaved draft").length).toBeGreaterThan(0);

    const title = screen.getByLabelText<HTMLInputElement>("Title");
    fireEvent.change(title, { target: { value: "My unsaved words" } });
    answers.push(refused(OPENED));

    const first = await send(AUTOSAVE);
    expect(first.status).toBe(409);

    const notice = await findShownAlert();
    expect(notice.textContent).toContain(REFUSED);
    expect(within(notice).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(title.value).toBe("My unsaved words");
    expect(screen.queryByText("Autosaved draft")).toBeNull();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(stateLabels()).toEqual(
      expect.arrayContaining(["Not saved", "Stopped"]),
    );

    const second = await send(AUTOSAVE);
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toEqual({ errors: [] });
    expect(calls).toHaveLength(1);
    expect(title.value).toBe("My unsaved words");
  });

  it("raises no toast for the refused autosave, and leaves an explicit save its message", async () => {
    await openEditor();
    answers.push(refused(OPENED), refused(OPENED));

    await expect((await send(AUTOSAVE)).json()).resolves.toEqual({
      errors: [],
    });

    const explicit = await send(SAVE_DRAFT);
    expect(explicit.status).toBe(409);
    await expect(explicit.json()).resolves.toMatchObject({
      errors: [{ message: REFUSED }],
    });
    expect(loadedTimes()).toEqual([OPENED, OPENED]);
  });

  it("closes the notice and autosaves again once the newest version is loaded", async () => {
    const { rerender } = await openEditor();
    answers.push(refused(OPENED), saved("2026-12-01T08:04:00.000Z"));
    await send(AUTOSAVE);
    await findShownAlert();

    fixture.info = openedPage(COLLEAGUE);
    rerender(editor());
    await waitFor(() => expect(shownAlerts()).toEqual([]));
    await send(AUTOSAVE);

    expect(loadedTimes()).toEqual([OPENED, COLLEAGUE]);
  });
});

describe("AL-2671: a media item keeps no versions, so its saves name their start too", () => {
  const MEDIA_API = `/web-studio/api/media/${DOC}?depth=0`;

  function openMedia() {
    window.history.replaceState(
      null,
      "",
      `/web-studio/collections/media/${DOC}`,
    );
    fixture.info = { ...openedPage(OPENED), collectionSlug: "media" };

    return render(
      studio(
        <NativeCollectionEditView
          studioCollection="media"
          documentSubViewType="default"
          formState={{}}
          viewType="document"
        />,
      ),
    );
  }

  it("moves on to its own last save", async () => {
    openMedia();
    answers.push(saved(SAVED), saved(SAVED_AGAIN));
    await send(MEDIA_API);
    await send(MEDIA_API);
    expect(loadedTimes()).toEqual([OPENED, SAVED]);
  });

  it("keeps the typed text of a refused save, says so, and offers a reload", async () => {
    openMedia();
    const title = screen.getByLabelText<HTMLInputElement>("Title");
    fireEvent.change(title, { target: { value: "My unsaved words" } });
    answers.push(refused(OPENED, "media"));

    const explicit = await send(MEDIA_API);
    await expect(explicit.json()).resolves.toMatchObject({
      errors: [{ message: REFUSED }],
    });

    const notice = await findShownAlert();
    expect(notice.textContent).toContain(REFUSED);
    expect(within(notice).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(title.value).toBe("My unsaved words");
    expect(stateLabels({ hidden: true })).toContain("Not saved");
  });
});

describe("AL-2671: what is public is compared with the text that is open", () => {
  it("says an older version is public once the same autosave row holds newer text", async () => {
    const { rerender } = await openEditor();
    expect(screen.getAllByText("Public").length).toBeGreaterThan(0);

    answers.push(saved(SAVED));
    heads.latestVersionUpdatedAt = SAVED;
    await send(AUTOSAVE);
    fixture.info = openedPage(SAVED);
    rerender(editor());

    await screen.findAllByText("Older version public");
    expect(screen.queryByText("Public")).toBeNull();
  });

  it("notices a colleague's publish of a newer version without a reload", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await openEditor();
    expect(screen.getAllByText("Public").length).toBeGreaterThan(0);

    heads = {
      head: { sourceUpdatedAt: COLLEAGUE, sourceVersionId: NEXT_VERSION },
      latestVersionId: NEXT_VERSION,
      latestVersionUpdatedAt: COLLEAGUE,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    await screen.findAllByText("Newer version public");
    expect(screen.queryByText("Public")).toBeNull();
  });

  it("notices a colleague's first publish without a reload", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    heads = { head: null, latestVersionUpdatedAt: OPENED };
    await openEditor();
    expect(screen.getAllByText("Editors only").length).toBeGreaterThan(0);

    heads = {
      head: { sourceUpdatedAt: OPENED, sourceVersionId: VERSION },
      latestVersionUpdatedAt: OPENED,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    await screen.findAllByText("Public");
  });

  it("refreshes the open page’s menu positions after publishing without a reload", async () => {
    const places = [{ id: "row", group: null, label: "About" }];

    const position = (live: boolean) => () =>
      Response.json({
        page: { id: DOC, title: "About" },
        menus: [
          {
            id: OTHER_DOC,
            label: "Menu",
            purpose: "primary",
            draft: true,
            live,
            draftPlaces: places,
            livePlaces: live ? places : [],
            updatedAt: OPENED,
          },
        ],
      });

    answers.push(position(false));
    render(
      studio(
        <NativeCollectionEditView
          studioCollection="pages"
          documentSubViewType="default"
          formState={{}}
          viewType="document"
          documentSummary={
            <SearchParamsContext
              value={new URLSearchParams(window.location.search)}
            >
              <PageMenus siteId={SITE} pageId={DOC} />
            </SearchParamsContext>
          }
        />,
      ),
    );

    const card = within(
      await screen.findByRole("region", {
        name: "Where visitors find this page",
      }),
    );

    await card.findByText(
      "In the draft. Visitors don’t see this link in the menu now.",
    );
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    answers.push(
      () => Response.json({ intentId: HEAD, pageReleaseId: RELEASE }),
      position(true),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Publish now" }));
    await card.findByText("Live");
    expect(
      card.getByRole("list", { name: "Main menu, live and draft" }).textContent,
    ).toContain("About");
    expect(
      calls.filter(({ url }) => url.includes("/menu-placements?")),
    ).toHaveLength(2);
  });

  it("publishes the version and save that are open", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    answers.push(() =>
      Response.json({ intentId: HEAD, pageReleaseId: RELEASE }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Publish now" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(JSON.parse(calls[0]?.body ?? "null")).toMatchObject({
      page: { docId: DOC, versionId: VERSION, versionUpdatedAt: OPENED },
    });
  });

  it("does not offer to publish text saved elsewhere that is not the text on screen", async () => {
    heads = {
      head: { sourceUpdatedAt: OPENED, sourceVersionId: VERSION },
      latestVersionUpdatedAt: COLLEAGUE,
    };
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));

    expect(dialog.getByRole("alert").textContent).toContain(
      "A newer version was saved",
    );
    expect(
      dialog.getByRole<HTMLButtonElement>("button", { name: "Publish now" })
        .disabled,
    ).toBe(true);
  });
});

describe("AL-2671: a release that recorded no save is compared by version", () => {
  const released = { sourceUpdatedAt: null, sourceVersionId: VERSION };

  const labelsOnceNewerSaveIsRead = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("A newer version was saved");

    return stateLabels({ hidden: true });
  };

  it.each([
    ["in the same version row", NEXT_VERSION],
    ["as another version", THIRD_VERSION],
  ])(
    "never calls my unpublished draft public after someone saves a newer one %s",
    async (_case, latestVersionId) => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      fixture.info = openedPage(SAVED);
      heads = {
        head: released,
        latestVersionId: NEXT_VERSION,
        latestVersionUpdatedAt: SAVED,
      };
      await openEditor();
      expect(stateLabels()).toContain("Older version public");

      heads = {
        head: released,
        latestVersionId,
        latestVersionUpdatedAt: COLLEAGUE,
      };
      const labels = await labelsOnceNewerSaveIsRead();

      expect(labels).toContain("Older version public");
      expect(labels).not.toContain("Public");
    },
  );

  it("does not call a draft public when a newer one was saved before the publication state was first read", async () => {
    fixture.info = openedPage(SAVED);
    heads = {
      head: released,
      latestVersionId: NEXT_VERSION,
      latestVersionUpdatedAt: COLLEAGUE,
    };
    await openEditor();

    expect(stateLabels()).toContain("Older version public");
    expect(stateLabels()).not.toContain("Public");
  });

  it("does not call my own newer autosave public before the publication state is read again", async () => {
    heads = { head: released, latestVersionUpdatedAt: OPENED };
    await openEditor();
    expect(stateLabels()).toContain("Public");

    answers.push(saved(SAVED));
    await send(AUTOSAVE);

    expect(stateLabels()).toContain("Older version public");
    expect(stateLabels()).not.toContain("Public");
  });

  it("does not take the version of another page saved at the same moment", async () => {
    heads = { head: released, latestVersionUpdatedAt: OPENED };
    const { rerender } = await openEditor();
    expect(stateLabels()).toContain("Public");

    fixture.info = openedPage(OPENED, OTHER_DOC);
    heads = {
      head: released,
      latestVersionId: NEXT_VERSION,
      latestVersionUpdatedAt: COLLEAGUE,
    };
    rerender(editor());

    await waitFor(() =>
      expect(stateLabels()).toContain("Older version public"),
    );
    expect(stateLabels()).not.toContain("Public");
  });

  it("still says public while the released version is open, also after someone saves a newer draft", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    heads = { head: released, latestVersionUpdatedAt: OPENED };
    await openEditor();
    expect(stateLabels()).toContain("Public");

    heads = {
      head: released,
      latestVersionId: NEXT_VERSION,
      latestVersionUpdatedAt: COLLEAGUE,
    };

    await expect(labelsOnceNewerSaveIsRead()).resolves.toContain("Public");
  });
});
