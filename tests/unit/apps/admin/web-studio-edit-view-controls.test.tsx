// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { LexicalExtensionComposer } from "../../../../node_modules/.bun/node_modules/@lexical/react/dist/LexicalExtensionComposer.js";
import { loadWithLimits } from "../../../fixtures/cms-capacity";
import { NativeCollectionEditView } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/NativeCollectionEditView";

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

const ME = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";

function documentInfo() {
  return {
    id: 42,
    collectionSlug: "pages",
    currentEditor: null,
    data: {
      id: 42,
      _status: "draft",
      slug: "about",
      tenant: 7,
      updatedAt: "2026-11-27T10:00:00.000Z",
    },
    docPermissions: { read: true, update: true },
    documentIsLocked: false,
    documentLockState: { current: { isLocked: false, user: null } },
    setCurrentEditor: (currentEditor: unknown) =>
      Object.assign(fixture.info, { currentEditor }),
    setDocumentIsLocked: (documentIsLocked: boolean) =>
      Object.assign(fixture.info, { documentIsLocked }),
    hasPublishedDoc: false,
    hasPublishPermission: true,
    hasSavePermission: true,
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    unpublishedVersionCount: 0,
    versionCount: 1,
  };
}

const fixture = {
  setDisabled: vi.fn<(disabled: boolean) => void>(),
  info: documentInfo(),
  modified: false,
  user: { id: ME },
  previewURL: "/web-studio/preview/pages/42",
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Payload supplies lock ownership, publish permissions and form controls from its live document store. These cases hold those inputs fixed for the Studio refusal checks.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useServerFunctions: () => ({}),
    DefaultEditView: ({
      BeforeDocumentControls,
      PublishButton,
      UnpublishButton,
    }: {
      BeforeDocumentControls?: ReactNode;
      PublishButton?: ReactNode;
      UnpublishButton?: ReactNode;
    }) => (
      <div>
        {BeforeDocumentControls}
        {PublishButton ?? <button type="button">Publish changes</button>}
        {UnpublishButton ?? <button type="button">Unpublish</button>}
        <button type="button">Save draft</button>
      </div>
    ),
    useAuth: () => ({ user: fixture.user }),
    useConfig: () => ({
      config: {
        collections: [],
        globals: [],
        admin: { routes: { account: "/account" } },
        serverURL: "",
        routes: { api: "/web-studio/api", admin: "/web-studio" },
      },
    }),
    useDocumentInfo: () => fixture.info,
    useDocumentTitle: () => ({ title: "About" }),
    useLocale: () => ({ code: "en" }),
    useForm: () => ({ isValid: true, setDisabled: fixture.setDisabled }),
    useFormBackgroundProcessing: () => false,
    useFormInitializing: () => false,
    useFormModified: () => fixture.modified,
    useFormProcessing: () => false,
    useFormSubmitted: () => false,
    useLivePreviewContext: () => {
      const [previewURL, setPreviewURL] = useState(fixture.previewURL);

      return { isLivePreviewEnabled: false, previewURL, setPreviewURL };
    },
    usePreferences: () => ({
      getPreference: vi.fn(async () => undefined),
      setPreference: vi.fn(async () => undefined),
    }),
  }),
);

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

const unexpected: string[] = [];
const released: URL[] = [];
let queryClient: QueryClient;

beforeEach(() => {
  onTestFinished(() => {
    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected network requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });
  fixture.setDisabled.mockClear();
  fixture.user = { id: ME };
  fixture.info = documentInfo();
  fixture.modified = false;
  fixture.previewURL = "/web-studio/preview/pages/42";
  released.length = 0;
  window.history.replaceState(null, "", "/web-studio/collections/pages/42");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const address = new URL(url, window.location.href);

    if (
      (init?.method ?? "GET") === "GET" &&
      address.pathname === "/web-studio/api/payload-locked-documents" &&
      address.searchParams.get("where[document.relationTo][equals]") ===
        "pages" &&
      address.searchParams.get("where[document.value][equals]") ===
        String(fixture.info.data.id)
    ) {
      return Response.json({ docs: [] });
    }

    if (
      init?.method === "DELETE" &&
      init.keepalive &&
      address.pathname === "/web-studio/api/payload-locked-documents"
    ) {
      released.push(address);

      return Response.json({ docs: [], errors: [] });
    }

    if (
      (init?.method ?? "GET") === "GET" &&
      url === "/web-studio/api/payload-preferences/pinned-documents"
    ) {
      return new Response("{}", { status: 404 });
    }

    unexpected.push(url);
    throw new Error(`Unexpected request: ${url}`);
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const adapter = {
  Link,
  pathname: "/web-studio/collections/pages/42",
  params: {},
  searchParams: new URLSearchParams(),
  router,
};

function editorElement() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterAdapterContext.Provider value={adapter}>
        <NativeCollectionEditView
          studioCollection="pages"
          documentSubViewType="default"
          formState={{}}
          viewType="document"
        />
      </RouterAdapterContext.Provider>
    </QueryClientProvider>
  );
}

const editor = () => render(editorElement());

test("names the profile limits for an invalid video title and start time", async () => {
  const { PageVideo } = await loadWithLimits(
    [
      ["video.titleCharacters", 40],
      ["video.startSeconds", 3600],
    ],
    () =>
      import("../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageVideo"),
  );

  const { feature } = PageVideo({ featureKey: "pageVideo", order: 1 });

  const plugin =
    "plugins" in feature
      ? feature.plugins?.find((entry) => entry.position === "aboveContainer")
      : undefined;

  if (!plugin) {
    throw new Error("Missing video controls");
  }

  const VideoTools = plugin.Component;

  render(
    <LexicalExtensionComposer
      extension={{ name: "page" }}
      contentEditable={null}
    >
      <VideoTools clientProps={undefined} />
    </LexicalExtensionComposer>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add video" }));
  fireEvent.change(await screen.findByRole("spinbutton"), {
    target: { value: "-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Insert video" }));

  expect(
    screen.getAllByRole("alert").map((alert) => alert.textContent),
  ).toEqual(
    expect.arrayContaining([
      "Write a visible title of up to 40 characters.",
      "Use a whole number from 0 to 3,600.",
    ]),
  );
});

describe("the edit view offers nothing the server refuses (WP6 rest, pull request 2, invariant 7)", () => {
  it("names the publication language beside the page address", () => {
    editor();
    const subtitle = screen.getByText("/about").closest("p");
    expect(subtitle?.textContent).toContain("English");
    expect(screen.queryByRole("combobox", { name: /language/i })).toBeNull();
  });

  it("shows no Publish and no Unpublish, even to a person Payload would let publish, and keeps Save draft", () => {
    editor();
    expect(screen.queryAllByRole("button", { name: /publish/i })).toEqual([]);
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
  });

  it("tells only a person without save permission that they can view but not save", () => {
    const view = editor();
    expect(screen.queryByText("View only")).toBeNull();
    expect(screen.queryByText("You can view but not save changes.")).toBeNull();
    view.unmount();
    fixture.info.hasSavePermission = false;
    editor();
    expect(screen.getByText("View only")).toBeTruthy();
    expect(screen.getByText("You can view but not save changes.")).toBeTruthy();
  });

  it("points the preview at the open document when it still holds another document's address", () => {
    fixture.previewURL = "/web-studio/preview/pages/41";
    editor();
    expect(
      new Set(
        screen
          .getAllByRole("link", { name: /preview/i })
          .map((link) => link.getAttribute("href")),
      ),
    ).toEqual(new Set(["/web-studio/preview/pages/42"]));
  });

  it("never says another editor is active on the person's own lock", () => {
    Object.assign(fixture.info, {
      documentIsLocked: true,
      currentEditor: { id: ME },
    });
    editor();
    expect(screen.queryAllByText("Locked")).toEqual([]);
    expect(
      screen.queryAllByText("Another editor is active on this document."),
    ).toEqual([]);
  });

  it("never says another editor is active on a page that was never saved", () => {
    Object.assign(fixture.info, {
      id: undefined,
      data: { _status: "draft", tenant: 7 },
      documentIsLocked: true,
    });
    fixture.modified = true;
    editor();
    expect(screen.queryAllByText("Locked")).toEqual([]);
    expect(screen.getAllByText("Unsaved changes").length).toBeGreaterThan(0);
  });

  it("says Locked when another person holds the lock", () => {
    Object.assign(fixture.info, {
      documentIsLocked: true,
      currentEditor: { id: OTHER },
    });
    editor();
    expect(screen.getAllByText("Locked").length).toBeGreaterThan(0);
  });
});

describe("leaving a document gives its edit lock back (FR-183)", () => {
  function editorHoldingLock(holder: string) {
    Object.assign(fixture.info, {
      documentIsLocked: true,
      currentEditor: { id: holder },
    });

    return editor();
  }

  const leaveFor = (address: string) =>
    window.history.pushState(null, "", address);

  const hidePage = (persisted: boolean) =>
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted }));

  it("releases the person's own lock on this document, and no other, when the page is left", () => {
    const view = editorHoldingLock(ME);
    expect(released).toEqual([]);

    leaveFor("/web-studio/collections/pages");
    view.unmount();

    expect(
      released.map(({ searchParams }) => Object.fromEntries(searchParams)),
    ).toEqual([
      {
        "where[document.relationTo][equals]": "pages",
        "where[document.value][equals]": "42",
        "where[user.value][equals]": ME,
      },
    ]);
  });

  it("releases it when the browser loads another page or closes the tab", () => {
    editorHoldingLock(ME);
    hidePage(false);
    expect(released).toHaveLength(1);
  });

  it("releases it when the person typed and leaves before the page heard about its lock", () => {
    fixture.modified = true;
    editor();
    hidePage(false);
    expect(released).toHaveLength(1);
  });

  it("keeps it while the browser may bring the page back with its text", () => {
    editorHoldingLock(ME);
    hidePage(true);
    expect(released).toEqual([]);
  });

  it("keeps it on the document's own pages, such as Versions", () => {
    const view = editorHoldingLock(ME);
    leaveFor("/web-studio/collections/pages/42/versions");
    view.unmount();
    expect(released).toEqual([]);
  });

  it("asks nothing with unsaved text once another person holds the lock", () => {
    fixture.modified = true;
    editorHoldingLock(OTHER);
    expect(fixture.setDisabled).toHaveBeenCalledWith(true);
    hidePage(false);
    expect(released).toEqual([]);
  });

  it("asks nothing when another person holds the lock, or nobody does", () => {
    const locked = editorHoldingLock(OTHER);
    leaveFor("/web-studio/collections/pages");
    locked.unmount();

    fixture.info = documentInfo();
    window.history.replaceState(null, "", "/web-studio/collections/pages/42");
    const free = editor();
    leaveFor("/web-studio/collections/pages");
    free.unmount();
    hidePage(false);

    expect(released).toEqual([]);
  });

  describe("after the person took the document over, and the page was read again", () => {
    const readAgain = () =>
      Object.assign(fixture.info, {
        currentEditor: undefined,
        documentIsLocked: false,
        documentLockState: { current: { isLocked: true, user: { id: ME } } },
      });

    const takeOver = () => {
      readAgain();
      const view = editor();
      view.rerender(editorElement());

      return view;
    };

    it("releases the lock they took", () => {
      const view = takeOver();
      leaveFor("/web-studio/collections/pages");
      view.unmount();
      expect(
        released.map(({ searchParams }) =>
          searchParams.get("where[user.value][equals]"),
        ),
      ).toEqual([ME]);
    });

    it("knows the lock is theirs before the tab can be closed", () => {
      const seen: unknown[] = [];

      function FirstToRun() {
        useEffect(() => {
          seen.push(fixture.info.currentEditor);
        }, []);

        return null;
      }

      readAgain();
      render(
        <>
          <FirstToRun />
          {editorElement()}
        </>,
      );

      expect(seen).toEqual([{ id: ME }]);
    });

    it("does not tell them that another editor is active once they type", () => {
      const view = takeOver();
      fixture.info.documentIsLocked = true;
      view.rerender(editorElement());
      expect(screen.queryAllByText("Locked")).toEqual([]);
    });

    it("releases it after a save too", () => {
      const view = takeOver();
      fixture.info.documentIsLocked = false;
      view.rerender(editorElement());
      leaveFor("/web-studio/collections/pages");
      view.unmount();
      expect(released).toHaveLength(1);
    });
  });

  it("asks nothing when another person took the document over", () => {
    Object.assign(fixture.info, {
      currentEditor: undefined,
      documentLockState: { current: { isLocked: true, user: OTHER } },
    });
    const view = editor();
    view.rerender(editorElement());
    leaveFor("/web-studio/collections/pages");
    view.unmount();
    expect(released).toEqual([]);
  });

  it("believes the page, not an old note of the lock, once another person holds it", () => {
    Object.assign(fixture.info, {
      currentEditor: { id: OTHER },
      documentIsLocked: true,
      documentLockState: { current: { isLocked: true, user: { id: ME } } },
    });
    const view = editor();
    view.rerender(editorElement());

    expect(fixture.info.currentEditor).toEqual({ id: OTHER });
    leaveFor("/web-studio/collections/pages");
    view.unmount();
    expect(released).toEqual([]);
  });

  const savedBeforeTheLastCheckWasAnswered = () => {
    fixture.modified = true;
    const view = editor();
    fixture.modified = false;
    view.rerender(editorElement());

    return view;
  };

  it("releases it after a save, because a check still on its way then writes the lock again unseen", () => {
    savedBeforeTheLastCheckWasAnswered();
    hidePage(false);
    expect(
      released.map(({ searchParams }) =>
        searchParams.get("where[user.value][equals]"),
      ),
    ).toEqual([ME]);
  });

  it("asks nothing for the next document, which the person only reads", () => {
    const view = savedBeforeTheLastCheckWasAnswered();
    leaveFor("/web-studio/collections/pages/43");
    const next = documentInfo();
    fixture.info = { ...next, data: { ...next.data, id: 43 } };
    view.rerender(editorElement());
    hidePage(false);
    expect(
      released.map(({ searchParams }) =>
        searchParams.get("where[document.value][equals]"),
      ),
    ).toEqual(["42"]);
  });
});

test("Back recovers only the most recent texts allowed by the profile", async () => {
  const { WebStudioSavedTexts, useSavedTexts } = await loadWithLimits(
    [["save.cachedTexts", 2]],
    () =>
      import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-saved-texts"),
  );

  const { result } = renderHook(useSavedTexts, {
    wrapper: WebStudioSavedTexts,
  });

  const text = { fields: {}, isSending: false, savedAt: null };

  for (const id of ["first", "second", "third"]) {
    result.current.remember(id, text);
  }

  expect(["first", "second", "third"].map(result.current.read)).toEqual([
    null,
    text,
    text,
  ]);
});
