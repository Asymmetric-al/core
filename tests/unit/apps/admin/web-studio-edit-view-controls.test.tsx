// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  onTestFinished,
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

import { RouterAdapterContext } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import Link from "next/link";
import type { ReactNode } from "react";
import { useState } from "react";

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
  info: documentInfo(),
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
        admin: { routes: { account: "/account" } },
        serverURL: "",
        routes: { api: "/web-studio/api", admin: "/web-studio" },
      },
    }),
    useDocumentInfo: () => fixture.info,
    useDocumentTitle: () => ({ title: "About" }),
    useLocale: () => ({ code: "en" }),
    useForm: () => ({ isValid: true }),
    useFormBackgroundProcessing: () => false,
    useFormInitializing: () => false,
    useFormModified: () => false,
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
let queryClient: QueryClient;

beforeEach(() => {
  onTestFinished(() => {
    if (unexpected.length > 0) {
      throw new Error(
        `Unexpected network requests: ${unexpected.splice(0).join(", ")}`,
      );
    }
  });
  fixture.user = { id: ME };
  fixture.info = documentInfo();
  fixture.previewURL = "/web-studio/preview/pages/42";
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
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

function editor() {
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterAdapterContext.Provider value={adapter}>
        <NativeCollectionEditView
          studioCollection="pages"
          documentSubViewType="default"
          formState={{}}
          viewType="document"
        />
      </RouterAdapterContext.Provider>
    </QueryClientProvider>,
  );
}

describe("the edit view offers nothing the server refuses (WP6 rest, pull request 2, invariant 7)", () => {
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

  it("says Locked when another person holds the lock", () => {
    Object.assign(fixture.info, {
      documentIsLocked: true,
      currentEditor: { id: OTHER },
    });
    editor();
    expect(screen.getAllByText("Locked").length).toBeGreaterThan(0);
  });
});
