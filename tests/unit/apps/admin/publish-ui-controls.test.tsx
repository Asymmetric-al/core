// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { MCProvider } from "@asym/lib/mission-control/context";
import { runDetached } from "../../../../apps/admin/lib/detached";
import SitesPage from "../../../../apps/admin/app/(app)/settings/sites/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../../../apps/admin/src/cms-ui/web-studio/collections/config";
import { DocumentPublishControls } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-controls";
import { buildNativeDocumentStateItems } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/editor-state";
import {
  releaseHeadPayload,
  useDocumentReleaseHead,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-document-release-head";
import { MediaContainButton } from "../../../../apps/admin/src/cms-ui/web-studio/media/media-library-controls";
import { loadedSaveKey } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import {
  LOST_ANSWER,
  readSaveStatus,
  settleEarlierSave,
  settleSave,
  STALE_SAVE,
  startSave,
  useOpenSaveStatus,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";

import type { JsonObject } from "../../../../apps/admin/lib/value-guards";

type MockDocumentInfo = {
  id: string;
  collectionSlug: string;
  data: {
    id: string | number;
    site: string | number | { id: string | number };
    tenant: string | { id: string };
    updatedAt: string;
  };
  docPermissions: { read: boolean };
  isInitializing: boolean;
  isTrashed: boolean;
  lastUpdateTime: number;
  versionCount: number;
};

const payloadUiMocks = vi.hoisted(() => {
  const docInfo: MockDocumentInfo = {
    id: "11111111-1111-4111-8111-111111111111",
    collectionSlug: "pages",
    data: {
      id: "11111111-1111-4111-8111-111111111111",
      site: "22222222-2222-4222-8222-222222222222",
      tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      updatedAt: "2026-12-01T07:00:00.000Z",
    },
    docPermissions: { read: true },
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    versionCount: 1,
  };

  return { docInfo };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The publish dialogs need the editor's changing document, locale and API root. Mounting Payload's full editor would fetch its own revisions during the controlled release-head race.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useDocumentInfo: () => payloadUiMocks.docInfo,
    useConfig: () => ({ config: { routes: { api: "/web-studio/api" } } }),
    useLocale: () => ({ code: "en" }),
  }),
);

function SiteSettings({
  canRestrictPublication = true,
}: {
  canRestrictPublication?: boolean;
}) {
  return (
    <MCProvider
      initialState={{
        user: null,
        tenant: null,
        role: "admin",
        capabilities: canRestrictPublication
          ? ["sites.manage", "safety.restrict_publication"]
          : ["sites.manage"],
      }}
    >
      <SitesPage />
    </MCProvider>
  );
}

function jsonResponse(body: JsonObject, status: number) {
  return Response.json(body, {
    status,
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
  });
}

function releaseControls(
  releaseHead: ReturnType<typeof useDocumentReleaseHead>,
) {
  if (!releaseHead.data?.canPublish) {
    return null;
  }

  if (releaseHead.documentId === null || releaseHead.siteId === null) {
    throw new Error("Publishable document requires document and site IDs");
  }

  return (
    <DocumentPublishControls
      headAvailable={releaseHead.status === "ready"}
      apiRoute={releaseHead.apiRoute}
      docKind="page"
      docId={releaseHead.documentId}
      siteId={releaseHead.siteId}
      locale={releaseHead.locale}
      latestVersionId={releaseHead.data.latestVersionId}
      navigationUpdatedAt={null}
      modified={false}
      headState={releaseHead.data}
      onChanged={() => {
        runDetached(releaseHead.refetch());
      }}
    />
  );
}

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const SITE_ID = "22222222-2222-4222-8222-222222222222";
const NAV_ID = "33333333-3333-4333-8333-333333333333";
const VER_ID = "44444444-4444-4444-8444-444444444444";
const ASSET_ID = "55555555-5555-4555-8555-555555555555";

const fetchMock = vi.fn<typeof fetch>();

async function openPageWithMenu() {
  render(
    <DocumentPublishControls
      headAvailable
      apiRoute="/web-studio/api"
      docKind="page"
      docId={DOC_ID}
      siteId={SITE_ID}
      locale="en"
      latestVersionId={VER_ID}
      navigationUpdatedAt={null}
      modified={false}
      headState={{
        siteHost: null,
        canPublish: true,
        orgDefaultReach: "listed",
        latestVersionId: VER_ID,
        head: null,
        siteNavigations: [
          {
            id: NAV_ID,
            label: "Main Menu",
            updatedAt: "2026-12-01T06:00:00.000Z",
          },
        ],
      }}
      onChanged={vi.fn<() => void>()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  const dialog = await screen.findByRole("dialog", { name: /Publish page/i });

  const trigger = within(dialog).getByRole("combobox", {
    name: "Publish navigation together (optional)",
  });

  const shown = () =>
    trigger.querySelector('[data-slot="select-value"]')?.textContent;

  const chooseMenu = async () => {
    const menu = await screen.findByRole("option", { name: "Main Menu" });
    fireEvent.pointerDown(menu, { pointerType: "touch" });
    fireEvent.click(menu);
    await waitFor(() => expect(shown()).toBe("Main Menu"));
  };

  return { chooseMenu, dialog, shown, trigger };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Promise.resolve(
        Response.json({ user: { id: "staff-1", email: null } }),
      );
    }

    return fetchMock(url, init);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AL-2680 publish, withdraw, contain and default reach UI controls", () => {
  it("DocumentPublishControls hides actions without canPublish, publishes with reach, and withdraws with required reason", async () => {
    const onChanged = vi.fn<() => void>();

    const { rerender } = render(
      <DocumentPublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="page"
        docId={DOC_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={VER_ID}
        navigationUpdatedAt={null}
        modified={false}
        headState={{
          siteHost: null,
          canPublish: false,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          head: null,
          siteNavigations: [],
        }}
        onChanged={onChanged}
      />,
    );

    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();

    rerender(
      <DocumentPublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="page"
        docId={DOC_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={VER_ID}
        navigationUpdatedAt={null}
        modified={false}
        headState={{
          siteHost: null,
          canPublish: true,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          head: {
            id: "66666666-6666-4666-8666-666666666666",
            status: "live",
            path: "/about",
            releaseId: "77777777-7777-4777-8777-777777777777",
            headRevision: 1,
            reach: "listed",
            sourceVersionId: VER_ID,
            sourceUpdatedAt: null,
            withdrawalCause: null,
            publishedAt: "2026-12-01T07:00:00.000Z",
            updatedAt: "2026-12-01T07:00:00.000Z",
          },
          siteNavigations: [
            {
              id: NAV_ID,
              label: "Main Menu",
              updatedAt: "2026-12-01T06:00:00.000Z",
            },
          ],
        }}
        onChanged={onChanged}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const publishDialog = await screen.findByRole("dialog", {
      name: /Publish page/i,
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          intentId: "88888888-8888-4888-8888-888888888888",
          pageReleaseId: "99999999-9999-4999-8999-999999999999",
          reach: "listed",
          path: "/about",
        },
        200,
      ),
    );
    fireEvent.click(
      within(publishDialog).getByRole("button", { name: "Publish now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/web-studio/api/web-studio/publish",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
      }),
    );
    fetchMock.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const withdrawDialog = await screen.findByRole("dialog", {
      name: /Withdraw from site/i,
    });

    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(within(withdrawDialog).getByLabelText("Reason"), {
      target: { value: "Campaign ended" },
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: "withdrawn" }, 200));
    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/web-studio/api/web-studio/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          siteId: SITE_ID,
          docKind: "page",
          docId: DOC_ID,
          locale: "en",
          reason: "Campaign ended",
          expectedReleaseId: "77777777-7777-4777-8777-777777777777",
        }),
      }),
    );
  });

  it("names the choice not to publish navigation, never its stored value, and sends the menu once chosen", async () => {
    const { chooseMenu, dialog, shown, trigger } = await openPageWithMenu();
    expect(shown()).toBe("Don't publish navigation");
    fireEvent.click(trigger);
    expect(
      (await screen.findAllByRole("option")).map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Don't publish navigation", "Main Menu"]);
    await chooseMenu();
    fetchMock.mockResolvedValueOnce(jsonResponse({ intentId: "x" }, 200));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Publish now" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      navigation: { docId: NAV_ID, updatedAt: "2026-12-01T06:00:00.000Z" },
    });
  });

  it("holds a page back while the menu chosen with it has a save without an answer", async () => {
    const key = loadedSaveKey("navigation", NAV_ID);
    renderHook(() => useOpenSaveStatus(key));
    settleSave(key, startSave(key, "One"), LOST_ANSWER, "One", true);

    const { chooseMenu, dialog, trigger } = await openPageWithMenu();

    const publish = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Publish now",
    });

    expect(publish.disabled).toBe(false);
    expect(within(dialog).queryByRole("alert")).toBeNull();

    fireEvent.click(trigger);
    await chooseMenu();
    expect(publish.disabled).toBe(true);
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Unsaved changesWe need to confirm the save of “Main Menu” before publishing it.",
    );
    assert(publish.form);
    fireEvent.submit(publish.form);
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => settleEarlierSave(key));
    expect(publish.disabled).toBe(false);
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("asks to wait while a save is still running, and not to confirm it", async () => {
    const page = loadedSaveKey("pages", DOC_ID);
    const menu = loadedSaveKey("navigation", NAV_ID);
    renderHook(() => useOpenSaveStatus(page));
    renderHook(() => useOpenSaveStatus(menu));
    const { chooseMenu, dialog, trigger } = await openPageWithMenu();
    fireEvent.click(trigger);
    await chooseMenu();

    const publish = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Publish now",
    });

    for (const [key, hold] of [
      [page, "Wait for the save to finish before publishing."],
      [
        menu,
        "Wait for the save of “Main Menu” to finish before publishing it.",
      ],
    ] as const) {
      expect(publish.disabled).toBe(false);
      act(() => {
        startSave(key, "One");
      });
      expect(publish.disabled).toBe(true);
      expect(within(dialog).getByRole("alert").textContent).toBe(
        `Unsaved changes${hold}`,
      );

      act(() => {
        settleSave(key, readSaveStatus(key)?.attempt ?? 0, STALE_SAVE);
      });
      expect(within(dialog).queryByRole("alert")).toBeNull();
    }
  });

  describe("FR-80: a page that links to pages nobody can open", () => {
    const openDialog = async (
      missingPagePaths?: (string | null)[] | null,
      linksToEmptyGivingList?: boolean | null,
      {
        docKind = "page",
        hiddenPagePaths,
      }: {
        docKind?: "page" | "navigation";
        hiddenPagePaths?: string[];
      } = {},
    ) => {
      render(
        <DocumentPublishControls
          headAvailable
          apiRoute="/web-studio/api"
          docKind={docKind}
          docId={DOC_ID}
          siteId={SITE_ID}
          locale="en"
          latestVersionId={VER_ID}
          navigationUpdatedAt={
            docKind === "page" ? null : "2026-12-01T06:00:00.000Z"
          }
          modified={false}
          headState={{
            siteHost: null,
            canPublish: true,
            orgDefaultReach: "listed",
            latestVersionId: VER_ID,
            missingPagePaths,
            hiddenPagePaths,
            linksToEmptyGivingList,
            head: null,
            siteNavigations: [],
          }}
          onChanged={vi.fn<() => void>()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));

      return await screen.findByRole("dialog", {
        name: /Publish (?:page|navigation)/i,
      });
    };

    const publishes = async (dialog: HTMLElement) => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ intentId: "x" }, 200));
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Publish now" }),
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        "/web-studio/api/web-studio/publish",
        expect.objectContaining({ method: "POST" }),
      );
    };

    it.each([
      [
        ["/give"],
        "This page links to /give, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link.",
      ],
      [
        ["/"],
        "This page links to the home page, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link.",
      ],
      [
        ["/", "/about-us", "/give"],
        "This page links to the home page, /about-us, and /give, which aren’t published. Visitors will see “Page not found” there. Publish those pages or change the links.",
      ],
      [
        ["/About"],
        "This page links to /About, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link. Page addresses have no capital letters, so write /about.",
      ],
      [
        ["/About", "/Our-Team", "/give"],
        "This page links to /About, /Our-Team, and /give, which aren’t published. Visitors will see “Page not found” there. Publish those pages or change the links. Page addresses have no capital letters, so write /about and /our-team.",
      ],
      [
        ["/%20Team", "/i%6Edex"],
        "This page links to /%20Team and /i%6Edex. No page can have those addresses, so visitors will see “Page not found” there. Change the links.",
      ],
      [
        ["/about_us", "/help"],
        "This page links to /about_us and /help. No page can have those addresses, so visitors will see “Page not found” there. Change the links.",
      ],
      [
        ["/login"],
        "This page links to /login. No page can have that address, so visitors will see “Page not found” there. Change the link.",
      ],
      [
        ["/Login"],
        "This page links to /Login. No page can have that address, so visitors will see “Page not found” there. Change the link.",
      ],
      [
        ["/about/team"],
        "This page links to /about/team. No page can have that address, so visitors will see “Page not found” there. Change the link.",
      ],
      [
        ["/choose-organization/start", "/operator%20"],
        "This page links to /choose-organization/start and /operator%20. No page can have those addresses, so visitors will see “Page not found” there. Change the links.",
      ],
      [
        ["/", "/About", "/Login", "/Operator", null],
        "This page links to the home page and /About, which aren’t published. Visitors will see “Page not found” there. Publish those pages or change the links. Page addresses have no capital letters, so write /about. It also links to /Login and /Operator. No page can have those addresses, so visitors will see “Page not found” there. Change the links. We couldn’t check every link on this page, so check the others after you publish.",
      ],
      [
        ["/give", null],
        "This page links to /give, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link. We couldn’t check every link on this page, so check the others after you publish.",
      ],
    ])("names %j and still publishes", async (paths, text) => {
      const dialog = await openDialog(paths);

      expect(within(dialog).getByText(text)).toBeTruthy();
      await publishes(dialog);
    });

    it.each([[null], [[null]]])(
      "says when the links could not be checked (%j), and still publishes",
      async (paths) => {
        const dialog = await openDialog(paths);

        expect(
          within(dialog).getByText(
            "We couldn’t check whether the pages this page links to are published. Check its links after you publish.",
          ),
        ).toBeTruthy();
        await publishes(dialog);
      },
    );

    it.each([
      [
        true,
        "This page links to “Support our ministry” on the home page, but no gift to the organization can be made there right now. Check that the home page is published, an organization fund is open and giving is set up, or change the link.",
      ],
      [
        null,
        "This page links to “Support our ministry” on the home page. We couldn’t check whether people can give there right now.",
      ],
    ])(
      "AL-2671: says what visitors meet at the giving list this page links to (empty: %j), and still publishes",
      async (empty, text) => {
        const dialog = await openDialog([], empty);

        expect(within(dialog).getByRole("alert").textContent).toBe(text);
        await publishes(dialog);
      },
    );

    it.each([
      [
        ["/"],
        "This page links to the home page, which is published but not showing to visitors, so they will see “Page not found” there. Open that page in Web Studio to see why, or change the link.",
      ],
      [
        ["/about", "/team"],
        "This page links to /about and /team, which are published but not showing to visitors, so they will see “Page not found” there. Open those pages in Web Studio to see why, or change the links.",
      ],
    ])(
      "AL-2671 FR-181: says that visitors do not get %j, and still publishes",
      async (hiddenPagePaths, text) => {
        const dialog = await openDialog([], false, { hiddenPagePaths });

        expect(within(dialog).getByRole("alert").textContent).toBe(text);
        await publishes(dialog);
      },
    );

    it("AL-2671 FR-181: calls a menu a menu", async () => {
      const dialog = await openDialog(["/give", "/help", null], true, {
        docKind: "navigation",
        hiddenPagePaths: ["/team"],
      });

      expect(
        within(dialog)
          .getAllByRole("alert")
          .map((alert) => alert.textContent),
      ).toEqual([
        "This menu links to /give, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link. It also links to /help. No page can have that address, so visitors will see “Page not found” there. Change the link. We couldn’t check every link on this menu, so check the others after you publish.",
        "This menu links to /team, which is published but not showing to visitors, so they will see “Page not found” there. Open that page in Web Studio to see why, or change the link.",
        "This menu links to “Support our ministry” on the home page, but no gift to the organization can be made there right now. Check that the home page is published, an organization fund is open and giving is set up, or change the link.",
      ]);
      cleanup();

      const unchecked = await openDialog(null, null, { docKind: "navigation" });
      expect(
        within(unchecked)
          .getAllByRole("alert")
          .map((alert) => alert.textContent),
      ).toEqual([
        "We couldn’t check whether the pages this menu links to are published. Check its links after you publish.",
        "This menu links to “Support our ministry” on the home page. We couldn’t check whether people can give there right now.",
      ]);
    });

    it("AL-2671: says nothing about a giving list where people can give", async () => {
      const dialog = await openDialog([], false);

      expect(within(dialog).queryByRole("alert")).toBeNull();
    });

    it.each([[[]], [undefined]])(
      "says nothing when there is nothing to say: %j",
      async (paths) => {
        const dialog = await openDialog(paths);

        expect(within(dialog).queryByRole("alert")).toBeNull();
        expect(dialog.textContent).not.toMatch(/links to|not found/i);
      },
    );

    it("reads the answer the server sends, and treats a malformed one as not checked", () => {
      const answer = {
        canPublish: true,
        orgDefaultReach: null,
        latestVersionId: null,
        siteHost: null,
        head: null,
        siteNavigations: [],
      };

      const read = (missingPagePaths: unknown) =>
        releaseHeadPayload.parse({ ...answer, missingPagePaths })
          .missingPagePaths;

      expect(read(["/give"])).toEqual(["/give"]);
      expect(read([])).toEqual([]);
      expect(read(["/give", null])).toEqual(["/give", null]);
      expect(read(null)).toBeNull();
      expect(read("/give")).toBeNull();
      expect(read(undefined)).toBeUndefined();

      const givingList = (linksToEmptyGivingList: unknown) =>
        releaseHeadPayload.parse({ ...answer, linksToEmptyGivingList })
          .linksToEmptyGivingList;

      expect(givingList(true)).toBe(true);
      expect(givingList(null)).toBeNull();
      expect(givingList("yes")).toBeNull();
      expect(givingList(undefined)).toBeUndefined();
    });
  });

  it("3b item 11: Withdraw names the live release it was opened on, says so when a newer release goes live meanwhile, never switches to it, and shows the server's refusal", async () => {
    const onChanged = vi.fn<() => void>();
    const RELEASE_N = "77777777-7777-4777-8777-777777777777";
    const RELEASE_N1 = "78888888-8888-4888-8888-888888888888";

    const headAt = (releaseId: string, headRevision: number) => ({
      siteHost: null,
      canPublish: true,
      orgDefaultReach: "listed" as const,
      latestVersionId: VER_ID,
      head: {
        id: "66666666-6666-4666-8666-666666666666",
        status: "live" as const,
        path: "/about",
        releaseId,
        headRevision,
        reach: "listed" as const,
        sourceVersionId: VER_ID,
        sourceUpdatedAt: null,
        withdrawalCause: null,
        publishedAt: "2026-12-01T07:00:00.000Z",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      siteNavigations: [],
    });

    const controls = (releaseId: string, headRevision: number) => (
      <DocumentPublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="page"
        docId={DOC_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={VER_ID}
        navigationUpdatedAt={null}
        modified={false}
        headState={headAt(releaseId, headRevision)}
        onChanged={onChanged}
      />
    );

    const { rerender } = render(controls(RELEASE_N, 1));

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const dialog = await screen.findByRole("dialog", {
      name: /Withdraw from site/i,
    });

    expect(within(dialog).queryByText(/newer version/i)).toBeNull();

    rerender(controls(RELEASE_N1, 2));
    await expect(
      within(dialog).findByText(/newer version went live/i),
    ).resolves.toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Campaign ended" },
    });

    const refusal =
      "This document was published again since you looked. Review the newer version before withdrawing it.";

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: refusal }, 409));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw now" }),
    );
    await expect(within(dialog).findByText(refusal)).resolves.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
    const firstCall = fetchMock.mock.calls[0];
    assert.isDefined(firstCall);
    const [, init] = firstCall;
    expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({
      expectedReleaseId: RELEASE_N,
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(screen.getByRole("dialog", { name: /Withdraw from site/i })).toBe(
      dialog,
    );
  });

  it("3b publish help: before a publish is confirmed, the dialog states what the name check refuses and what it does not catch, and the confirm button is described by it", async () => {
    render(
      <DocumentPublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="page"
        docId={DOC_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={VER_ID}
        navigationUpdatedAt={null}
        modified={false}
        headState={{
          siteHost: null,
          canPublish: true,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          head: null,
          siteNavigations: [],
        }}
        onChanged={vi.fn<() => void>()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = await screen.findByRole("dialog", { name: /Publish page/i });
    const confirm = within(dialog).getByRole("button", { name: "Publish now" });

    const describedBy = (confirm.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean);

    const help = describedBy
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ");

    expect(help).toMatch(/name check/i);

    for (const kind of [
      /two words or more/i,
      /one-word name/i,
      /nicknames/i,
      /initials/i,
      /misspellings/i,
      /photos/i,
      /video/i,
      /two links away/i,
      /other websites/i,
      /search engines/i,
    ]) {
      expect(help).toMatch(kind);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("B7: DocumentPublishControls omits visibility reach choice for navigation and publishes as listed even without an org default", async () => {
    const onChanged = vi.fn<() => void>();
    render(
      <DocumentPublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="navigation"
        docId={NAV_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={null}
        navigationUpdatedAt="2026-12-01T06:00:00.000Z"
        modified={false}
        headState={{
          siteHost: null,
          canPublish: true,
          orgDefaultReach: null,
          latestVersionId: null,
          head: null,
          siteNavigations: [],
        }}
        onChanged={onChanged}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const dialog = await screen.findByRole("dialog", {
      name: /Publish navigation/i,
    });

    expect(within(dialog).queryByText(/Link only/i)).toBeNull();
    expect(within(dialog).queryByText(/Visibility reach/i)).toBeNull();

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          intentId: "88888888-8888-4888-8888-888888888888",
          navigationReleaseId: "99999999-9999-4999-8999-999999999999",
          reach: "listed",
          path: null,
        },
        200,
      ),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Publish now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      "/web-studio/api/web-studio/publish",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          siteId: SITE_ID,
          locale: "en",
          reach: "listed",
          navigation: {
            docId: NAV_ID,
            updatedAt: "2026-12-01T06:00:00.000Z",
          },
        }),
      }),
    );
  });

  it("MediaContainButton validates reason and posts to /api/cms/media/contain", async () => {
    const onContained = vi.fn<() => void>();
    render(
      <MediaContainButton
        id={ASSET_ID}
        label="Field photo"
        onContained={onContained}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Contain image" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: /Contain this image/i,
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Contain now" }),
    );
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Safety containment" },
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          assetId: ASSET_ID,
          status: "contained",
          containedAt: "2026-12-01T08:00:00.000Z",
        },
        200,
      ),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Contain now" }),
    );
    await waitFor(() => expect(onContained).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cms/media/contain",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          assetId: ASSET_ID,
          reason: "Safety containment",
        }),
      }),
    );
  });

  it("SitesPage renders Default page visibility below All Sites with Set default visibility button and preserves unique Save/All Sites selectors", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/admin/sites") {
        return jsonResponse(
          {
            sites: [
              {
                id: SITE_ID,
                name: "GiveHope",
                is_default: true,
                status: "active",
                primary_domain: "givehope.localhost",
                footer_credit: false,
              },
            ],
            brand: { display_name: "GiveHope" },
          },
          200,
        );
      }

      if (
        url === "/api/admin/publication-reach-default" &&
        (!init?.method || init.method === "GET")
      ) {
        return jsonResponse(
          {
            defaultReach: "link_only",
            reason: "Initial default",
            setAt: "2026-12-01T07:00:00.000Z",
          },
          200,
        );
      }

      if (
        url === "/api/admin/publication-reach-default" &&
        init?.method === "PUT"
      ) {
        return jsonResponse(
          {
            defaultReach: "listed",
            setAt: "2026-12-01T08:30:00.000Z",
          },
          200,
        );
      }

      return jsonResponse({}, 404);
    });

    render(
      <QueryClientProvider client={queryClient}>
        <SiteSettings />
      </QueryClientProvider>,
    );

    const reachSection = await screen.findByRole("region", {
      name: "Default page visibility",
    });

    const visibility = within(reachSection);
    await visibility.findByText("Link only");
    expect(reachSection.textContent).toContain(
      "Web Studio uses this default across your organization unless you choose a different option when publishing a page.",
    );
    expect(reachSection.textContent).toContain(
      "Pages about workers marked Restricted or High risk can never be listed.",
    );

    const options = within(
      visibility.getByRole("group", {
        name: "How can people find published pages?",
      }),
    );

    expect(
      options.getByRole("radio", {
        name: "Link only — anyone with the link can view and share the page",
        checked: true,
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "All Sites" })).toHaveLength(
      1,
    );

    const sitesRegion = screen.getByRole("region", { name: "All Sites" });
    expect(
      sitesRegion.compareDocumentPosition(reachSection) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(
      options.getByRole("radio", {
        name: "Listed — pages can appear in directories and search results",
      }),
    );
    fireEvent.change(visibility.getByLabelText("Reason"), {
      target: { value: "Public catalog approved" },
    });
    fireEvent.click(
      visibility.getByRole("button", { name: "Set default visibility" }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/publication-reach-default",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            defaultReach: "listed",
            reason: "Public catalog approved",
          }),
        }),
      ),
    );
  });

  it("SitesPage hides Default page visibility and makes no default-reach GET without safety.restrict_publication", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/admin/sites") {
        return jsonResponse(
          {
            sites: [
              {
                id: SITE_ID,
                name: "GiveHope",
                is_default: true,
                status: "active",
                primary_domain: "givehope.localhost",
                footer_credit: false,
              },
            ],
            brand: { display_name: "GiveHope" },
          },
          200,
        );
      }

      return jsonResponse({}, 404);
    });

    render(
      <QueryClientProvider client={queryClient}>
        <SiteSettings canRestrictPublication={false} />
      </QueryClientProvider>,
    );

    await screen.findByRole("region", { name: "All Sites" });
    expect(
      screen.queryByRole("region", { name: "Default page visibility" }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/admin/publication-reach-default",
      expect.anything(),
    );
  });

  it("B10 (T1): SitesPage shows an error with Retry and keeps the default-reach form disabled when the read fails", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let reachCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/admin/sites") {
        return jsonResponse(
          {
            sites: [
              {
                id: SITE_ID,
                name: "GiveHope",
                is_default: true,
                status: "active",
                primary_domain: "givehope.localhost",
                footer_credit: false,
              },
            ],
            brand: { display_name: "GiveHope" },
          },
          200,
        );
      }

      if (url === "/api/admin/publication-reach-default") {
        reachCalls += 1;

        if (reachCalls === 1) {
          return jsonResponse({ error: "Database timeout" }, 503);
        }

        return jsonResponse(
          {
            defaultReach: "listed",
            reason: "Loaded on retry",
            setAt: "2026-12-01T08:00:00.000Z",
          },
          200,
        );
      }

      return jsonResponse({}, 404);
    });

    render(
      <QueryClientProvider client={queryClient}>
        <SiteSettings />
      </QueryClientProvider>,
    );

    const reachSection = await screen.findByRole("region", {
      name: "Default page visibility",
    });

    const retryButton = await within(reachSection).findByRole("button", {
      name: "Retry",
    });

    expect(within(reachSection).getByRole("alert")).toBeTruthy();
    expect(within(reachSection).queryByText("Not set")).toBeNull();
    expect(
      within(reachSection).getByLabelText<HTMLTextAreaElement>("Reason")
        .disabled,
    ).toBe(true);
    expect(
      within(reachSection).getByRole<HTMLButtonElement>("button", {
        name: "Set default visibility",
      }).disabled,
    ).toBe(true);

    for (const radio of within(reachSection).getAllByRole("radio")) {
      expect(radio.getAttribute("aria-disabled")).toBe("true");
    }

    fireEvent.click(retryButton);
    await within(reachSection).findByText("Listed");
    expect(
      within(reachSection).getByLabelText<HTMLTextAreaElement>("Reason")
        .disabled,
    ).toBe(false);
  });

  it("B6: useDocumentReleaseHead reports unavailable with retry before first success, keeps last confirmed state and open dialog during refetch/failure, and clears on document switch", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    payloadUiMocks.docInfo = {
      id: DOC_ID,
      collectionSlug: "pages",
      data: {
        id: DOC_ID,
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      docPermissions: { read: true },
      isInitializing: false,
      isTrashed: false,
      lastUpdateTime: 1,
      versionCount: 1,
    };

    function Harness({ tick }: { tick: number }) {
      const releaseHead = useDocumentReleaseHead(
        WEB_STUDIO_COLLECTION_CONFIGS.pages,
      );

      return (
        <div data-tick={tick}>
          <span data-testid="head-status">{releaseHead.status}</span>
          <span data-testid="head-path">
            {releaseHead.data?.head?.path ?? "no-link"}
          </span>
          {releaseHead.status === "unavailable" ? (
            <button
              type="button"
              onClick={() => {
                runDetached(releaseHead.refetch());
              }}
            >
              Retry publication state
            </button>
          ) : null}
          {releaseControls(releaseHead)}
        </div>
      );
    }

    let resolveRefetch!: (res: Response) => void;
    let callCount = 0;

    const firstErrorResponse = jsonResponse({ error: "Unavailable" }, 503);

    const refetchErrorResponse = jsonResponse({ error: "Network blip" }, 503);

    fetchMock.mockImplementation(() => {
      callCount += 1;

      if (callCount === 1) {
        return Promise.resolve(firstErrorResponse);
      }

      if (callCount === 2) {
        return Promise.resolve(
          jsonResponse(
            {
              canPublish: true,
              orgDefaultReach: "listed",
              latestVersionId: VER_ID,
              head: {
                id: "66666666-6666-4666-8666-666666666666",
                status: "live",
                path: "/live-page",
                releaseId: "77777777-7777-4777-8777-777777777777",
                headRevision: 1,
                reach: "listed",
                sourceVersionId: VER_ID,
                sourceUpdatedAt: null,
                withdrawalCause: null,
                publishedAt: "2026-12-01T07:00:00.000Z",
                updatedAt: "2026-12-01T07:00:00.000Z",
              },
              siteNavigations: [],
            },
            200,
          ),
        );
      }

      if (callCount === 3) {
        return new Promise<Response>((resolve) => {
          resolveRefetch = resolve;
        });
      }

      return new Promise<Response>(() => {});
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Harness tick={1} />
      </QueryClientProvider>,
    );

    const retryBtn = await screen.findByRole("button", {
      name: "Retry publication state",
    });

    expect(firstErrorResponse.bodyUsed).toBe(true);
    expect(screen.getByTestId("head-status").textContent).toBe("unavailable");
    expect(screen.getByTestId("head-path").textContent).toBe("no-link");
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();

    fireEvent.click(retryBtn);
    const publishBtn = await screen.findByRole("button", { name: "Publish" });
    expect(screen.getByTestId("head-status").textContent).toBe("ready");
    expect(screen.getByTestId("head-path").textContent).toBe("/live-page");

    fireEvent.click(publishBtn);
    await screen.findByRole("dialog", { name: /Publish page/i });

    payloadUiMocks.docInfo = {
      ...payloadUiMocks.docInfo,
      lastUpdateTime: 2,
      versionCount: 2,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <Harness tick={2} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(callCount).toBe(3));
    expect(screen.getByTestId("head-status").textContent).toBe("ready");
    expect(screen.getByRole("dialog", { name: /Publish page/i })).toBeTruthy();

    resolveRefetch(refetchErrorResponse);
    await waitFor(() => expect(refetchErrorResponse.bodyUsed).toBe(true));
    await waitFor(() =>
      expect(screen.getByTestId("head-status").textContent).toBe("unavailable"),
    );
    expect(screen.getByRole("dialog", { name: /Publish page/i })).toBeTruthy();

    const otherDoc = "99999999-9999-4999-8999-999999999999";
    payloadUiMocks.docInfo = {
      ...payloadUiMocks.docInfo,
      id: otherDoc,
      data: {
        ...payloadUiMocks.docInfo.data,
        id: otherDoc,
      },
      lastUpdateTime: 3,
      versionCount: 1,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <Harness tick={3} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("head-path").textContent).toBe("no-link"),
    );
    expect(screen.getByTestId("head-status").textContent).toBe("loading");
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  });

  it("N8: Default page visibility shows a loading placeholder with no form values while pending, the form on success, and error with Retry on failure", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let resolveReach!: (response: Response) => void;
    fetchMock.mockImplementation((url) => {
      if (url === "/api/admin/sites") {
        return Promise.resolve(
          jsonResponse(
            {
              sites: [
                {
                  id: SITE_ID,
                  name: "GiveHope",
                  is_default: true,
                  status: "active",
                  primary_domain: "givehope.localhost",
                  footer_credit: false,
                },
              ],
              brand: { display_name: "GiveHope" },
            },
            200,
          ),
        );
      }

      if (url === "/api/admin/publication-reach-default") {
        return new Promise<Response>((resolve) => {
          resolveReach = resolve;
        });
      }

      return Promise.resolve(jsonResponse({}, 404));
    });

    const first = render(
      <QueryClientProvider client={queryClient}>
        <SiteSettings />
      </QueryClientProvider>,
    );

    const reachSection = await screen.findByRole("region", {
      name: "Default page visibility",
    });

    const busy = within(reachSection).getByRole("status");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(within(reachSection).queryAllByRole("radio")).toHaveLength(0);
    expect(within(reachSection).queryByLabelText("Reason")).toBeNull();
    expect(within(reachSection).queryByText("Not set")).toBeNull();

    resolveReach(
      jsonResponse(
        {
          defaultReach: "link_only",
          reason: "Safety default",
          setAt: "2026-12-01T08:00:00.000Z",
        },
        200,
      ),
    );

    await within(reachSection).findByText("Link only");
    expect(within(reachSection).queryByRole("status")).toBeNull();
    expect(within(reachSection).getAllByRole("radio")).toHaveLength(2);
    expect(
      within(reachSection).getByLabelText<HTMLTextAreaElement>("Reason")
        .disabled,
    ).toBe(false);
    first.unmount();

    const failClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    fetchMock.mockImplementation((url) => {
      if (url === "/api/admin/sites") {
        return Promise.resolve(
          jsonResponse(
            {
              sites: [
                {
                  id: SITE_ID,
                  name: "GiveHope",
                  is_default: true,
                  status: "active",
                  primary_domain: "givehope.localhost",
                  footer_credit: false,
                },
              ],
              brand: { display_name: "GiveHope" },
            },
            200,
          ),
        );
      }

      if (url === "/api/admin/publication-reach-default") {
        return Promise.resolve(jsonResponse({ error: "Unavailable" }, 503));
      }

      return Promise.resolve(jsonResponse({}, 404));
    });

    render(
      <QueryClientProvider client={failClient}>
        <SiteSettings />
      </QueryClientProvider>,
    );

    const failedSection = await screen.findByRole("region", {
      name: "Default page visibility",
    });

    await within(failedSection).findByRole("button", { name: "Retry" });
    expect(within(failedSection).getByRole("alert")).toBeTruthy();
    expect(within(failedSection).queryByRole("status")).toBeNull();
  });

  it("N9: after a successful read, a 503 on refresh reports unconfirmed state with Retry, withholds current public link, keeps open publish dialog usable, and recovers when Retry succeeds", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    payloadUiMocks.docInfo = {
      id: DOC_ID,
      collectionSlug: "pages",
      data: {
        id: DOC_ID,
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      docPermissions: { read: true },
      isInitializing: false,
      isTrashed: false,
      lastUpdateTime: 10,
      versionCount: 1,
    };

    function N9Harness({ tick }: { tick: number }) {
      const releaseHead = useDocumentReleaseHead(
        WEB_STUDIO_COLLECTION_CONFIGS.pages,
      );

      const stateItems = buildNativeDocumentStateItems({
        backgroundProcessing: false,
        coreHead: releaseHead.data?.head ?? null,
        coreHeadStatus: releaseHead.status,
        currentUpdatedAt: "2026-12-01T07:00:00.000Z",
        currentVersionId: releaseHead.data?.latestVersionId ?? null,
        documentId: DOC_ID,
        documentIsLocked: false,
        hasDrafts: true,
        hasPublishedDoc: false,
        isTrashed: false,
        isValid: true,
        modified: false,
        mostRecentVersionIsAutosaved: false,
        previewSupported: true,
        previewURL: null,
        processing: false,
        status: "draft",
        submitted: false,
        unpublishedVersionCount: 0,
        uploadStatus: undefined,
      });

      const publication = stateItems.find((item) => item.id === "publication");

      return (
        <div data-tick={tick}>
          <span data-testid="n9-status">{releaseHead.status}</span>
          <span data-testid="n9-pub-label">{publication?.label ?? ""}</span>
          <span data-testid="n9-pub-desc">
            {publication?.description ?? ""}
          </span>
          <span data-testid="n9-confirmed-link">
            {releaseHead.confirmedHead?.path ?? "no-current-link"}
          </span>
          {releaseHead.status === "unavailable" ? (
            <button
              type="button"
              onClick={() => {
                runDetached(releaseHead.refetch());
              }}
            >
              Retry
            </button>
          ) : null}
          {releaseControls(releaseHead)}
        </div>
      );
    }

    const liveHeadPayload = (path: string) =>
      jsonResponse(
        {
          canPublish: true,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          head: {
            id: "66666666-6666-4666-8666-666666666666",
            status: "live",
            visibility: "shown",
            path,
            releaseId: "77777777-7777-4777-8777-777777777777",
            headRevision: 1,
            reach: "listed",
            sourceVersionId: VER_ID,
            sourceUpdatedAt: null,
            withdrawalCause: null,
            publishedAt: "2026-12-01T07:00:00.000Z",
            updatedAt: "2026-12-01T07:00:00.000Z",
          },
          siteNavigations: [],
        },
        200,
      );

    let callCount = 0;
    fetchMock.mockImplementation(() => {
      callCount += 1;

      if (callCount === 1) {
        return Promise.resolve(liveHeadPayload("/live-page"));
      }

      if (callCount === 2) {
        return Promise.resolve(jsonResponse({ error: "Unavailable" }, 503));
      }

      return Promise.resolve(liveHeadPayload("/live-page-reconfirmed"));
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <N9Harness tick={1} />
      </QueryClientProvider>,
    );

    const publishBtn = await screen.findByRole("button", { name: "Publish" });
    expect(screen.getByTestId("n9-status").textContent).toBe("ready");
    expect(screen.getByTestId("n9-pub-label").textContent).toBe("Public");
    expect(screen.getByTestId("n9-confirmed-link").textContent).toBe(
      "/live-page",
    );

    fireEvent.click(publishBtn);
    await screen.findByRole("dialog", { name: /Publish page/i });

    payloadUiMocks.docInfo = {
      ...payloadUiMocks.docInfo,
      lastUpdateTime: 11,
      versionCount: 2,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <N9Harness tick={2} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(callCount).toBe(2));
    await waitFor(() =>
      expect(screen.getByTestId("n9-status").textContent).toBe("unavailable"),
    );
    expect(screen.getByTestId("n9-pub-label").textContent).toBe(
      "Publication state unconfirmed",
    );
    expect(screen.getByTestId("n9-pub-desc").textContent).toMatch(
      /could not confirm.*last confirmed:\s*public/i,
    );
    expect(screen.getByTestId("n9-confirmed-link").textContent).toBe(
      "no-current-link",
    );
    const openDialog = screen.getByRole("dialog", { name: /Publish page/i });
    expect(openDialog).toBeTruthy();
    expect(
      within(openDialog).getByRole<HTMLButtonElement>("button", {
        name: "Publish now",
      }).disabled,
    ).toBe(false);

    fireEvent.click(within(openDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /Publish page/i }),
      ).toBeNull(),
    );

    const retryBtn = await screen.findByRole("button", { name: "Retry" });
    fireEvent.click(retryBtn);
    await waitFor(() =>
      expect(screen.getByTestId("n9-status").textContent).toBe("ready"),
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByTestId("n9-pub-label").textContent).toBe("Public");
    expect(screen.getByTestId("n9-confirmed-link").textContent).toBe(
      "/live-page-reconfirmed",
    );
  });

  it("3b fix round item 5: Withdraw is not offered while the head's status is unavailable after a failed refresh; Retry and the last confirmed state are shown, and Withdraw returns once Retry confirms the head", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    payloadUiMocks.docInfo = {
      id: DOC_ID,
      collectionSlug: "pages",
      data: {
        id: DOC_ID,
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      docPermissions: { read: true },
      isInitializing: false,
      isTrashed: false,
      lastUpdateTime: 20,
      versionCount: 1,
    };

    function UnconfirmedHarness({ tick }: { tick: number }) {
      const releaseHead = useDocumentReleaseHead(
        WEB_STUDIO_COLLECTION_CONFIGS.pages,
      );

      const publication = buildNativeDocumentStateItems({
        backgroundProcessing: false,
        coreHead: releaseHead.data?.head ?? null,
        coreHeadStatus: releaseHead.status,
        currentUpdatedAt: "2026-12-01T07:00:00.000Z",
        currentVersionId: releaseHead.data?.latestVersionId ?? null,
        documentId: DOC_ID,
        documentIsLocked: false,
        hasDrafts: true,
        hasPublishedDoc: false,
        isTrashed: false,
        isValid: true,
        modified: false,
        mostRecentVersionIsAutosaved: false,
        previewSupported: true,
        previewURL: null,
        processing: false,
        status: "draft",
        submitted: false,
        unpublishedVersionCount: 0,
        uploadStatus: undefined,
      }).find((item) => item.id === "publication");

      return (
        <div data-tick={tick}>
          <span data-testid="i5-status">{releaseHead.status}</span>
          <span data-testid="i5-pub-desc">
            {publication?.description ?? ""}
          </span>
          {releaseHead.status === "unavailable" ? (
            <button
              type="button"
              onClick={() => {
                runDetached(releaseHead.refetch());
              }}
            >
              Retry
            </button>
          ) : null}
          {releaseControls(releaseHead)}
        </div>
      );
    }

    const liveHead = () =>
      jsonResponse(
        {
          canPublish: true,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          head: {
            id: "66666666-6666-4666-8666-666666666666",
            status: "live",
            visibility: "shown",
            path: "/live-page",
            releaseId: "77777777-7777-4777-8777-777777777777",
            headRevision: 1,
            reach: "listed",
            sourceVersionId: VER_ID,
            sourceUpdatedAt: null,
            withdrawalCause: null,
            publishedAt: "2026-12-01T07:00:00.000Z",
            updatedAt: "2026-12-01T07:00:00.000Z",
          },
          siteNavigations: [],
        },
        200,
      );

    let calls = 0;
    fetchMock.mockImplementation(() => {
      calls += 1;

      if (calls === 2) {
        return Promise.resolve(jsonResponse({ error: "Unavailable" }, 503));
      }

      return Promise.resolve(liveHead());
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <UnconfirmedHarness tick={1} />
      </QueryClientProvider>,
    );

    await expect(
      screen.findByRole("button", { name: "Withdraw" }),
    ).resolves.toBeTruthy();

    payloadUiMocks.docInfo = {
      ...payloadUiMocks.docInfo,
      lastUpdateTime: 21,
      versionCount: 2,
    };
    rerender(
      <QueryClientProvider client={queryClient}>
        <UnconfirmedHarness tick={2} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("i5-status").textContent).toBe("unavailable"),
    );
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
    expect(screen.getByTestId("i5-pub-desc").textContent).toMatch(
      /could not confirm.*last confirmed:\s*public/i,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.getByTestId("i5-status").textContent).toBe("ready"),
    );
    await expect(
      screen.findByRole("button", { name: "Withdraw" }),
    ).resolves.toBeTruthy();
  });

  it("item 13: submitting Publish or Withdraw dialogs never bubbles submit to an ancestor editor form", async () => {
    const editorSubmit = vi.fn();
    const onChanged = vi.fn<() => void>();

    const liveHead = {
      siteHost: null,
      canPublish: true,
      orgDefaultReach: "listed" as const,
      latestVersionId: VER_ID,
      head: {
        id: "66666666-6666-4666-8666-666666666666",
        status: "live" as const,
        path: "/about",
        releaseId: "77777777-7777-4777-8777-777777777777",
        headRevision: 1,
        reach: "listed" as const,
        sourceVersionId: VER_ID,
        sourceUpdatedAt: null,
        withdrawalCause: null,
        publishedAt: "2026-12-01T07:00:00.000Z",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      siteNavigations: [],
    };

    function EditorWithPortaledControls({ modified }: { modified: boolean }) {
      const [publishTarget, setPublishTarget] =
        useState<HTMLSpanElement | null>(null);

      return (
        <div>
          <span ref={setPublishTarget} />
          <form
            onSubmit={(event) => {
              event.preventDefault();
              editorSubmit();
            }}
          >
            {publishTarget
              ? createPortal(
                  <DocumentPublishControls
                    headAvailable
                    apiRoute="/web-studio/api"
                    docKind="page"
                    docId={DOC_ID}
                    siteId={SITE_ID}
                    locale="en"
                    latestVersionId={VER_ID}
                    navigationUpdatedAt={null}
                    modified={modified}
                    headState={liveHead}
                    onChanged={onChanged}
                  />,
                  publishTarget,
                )
              : null}
          </form>
        </div>
      );
    }

    const { rerender } = render(
      <EditorWithPortaledControls modified={false} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));

    const publishDialog = await screen.findByRole("dialog", {
      name: /Publish page/i,
    });

    expect(editorSubmit).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          intentId: "88888888-8888-4888-8888-888888888888",
          pageReleaseId: "99999999-9999-4999-8999-999999999999",
          reach: "listed",
          path: "/about",
        },
        200,
      ),
    );
    fireEvent.click(
      within(publishDialog).getByRole("button", { name: "Publish now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const publishDialogAgain = await screen.findByRole("dialog", {
      name: /Publish page/i,
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          intentId: "88888888-8888-4888-8888-888888888888",
          pageReleaseId: "99999999-9999-4999-8999-999999999999",
          reach: "listed",
          path: "/about",
        },
        200,
      ),
    );
    const publishDialogAgainForm = publishDialogAgain.querySelector("form");
    assert.isNotNull(publishDialogAgainForm);
    fireEvent.submit(publishDialogAgainForm);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(editorSubmit).not.toHaveBeenCalled();

    rerender(<EditorWithPortaledControls modified={true} />);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const modifiedPublishDialog = await screen.findByRole("dialog", {
      name: /Publish page/i,
    });

    const modifiedPublishDialogForm =
      modifiedPublishDialog.querySelector("form");

    assert.isNotNull(modifiedPublishDialogForm);
    fireEvent.submit(modifiedPublishDialogForm);
    expect(editorSubmit).not.toHaveBeenCalled();
    fireEvent.click(
      within(modifiedPublishDialog).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /Publish page/i }),
      ).toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const withdrawDialog = await screen.findByRole("dialog", {
      name: /Withdraw from site/i,
    });

    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.change(within(withdrawDialog).getByLabelText("Reason"), {
      target: { value: "Seasonal campaign ended" },
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: "withdrawn" }, 200));
    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(3));
    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const withdrawDialogAgain = await screen.findByRole("dialog", {
      name: /Withdraw from site/i,
    });

    fireEvent.change(within(withdrawDialogAgain).getByLabelText("Reason"), {
      target: { value: "Submitted by Enter" },
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: "withdrawn" }, 200));
    const withdrawDialogAgainForm = withdrawDialogAgain.querySelector("form");
    assert.isNotNull(withdrawDialogAgainForm);
    fireEvent.submit(withdrawDialogAgainForm);
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(4));
    expect(editorSubmit).not.toHaveBeenCalled();
  });

  describe("useDocumentReleaseHead payload decoding", () => {
    function renderReleaseHead() {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      return renderHook(
        () => useDocumentReleaseHead(WEB_STUDIO_COLLECTION_CONFIGS.pages),
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
    }

    function documentInfo(
      data: Omit<MockDocumentInfo["data"], "updatedAt">,
    ): MockDocumentInfo {
      return {
        id: " 42 ",
        collectionSlug: "pages",
        data: { ...data, updatedAt: "2026-12-01T07:00:00.000Z" },
        docPermissions: { read: true },
        isInitializing: false,
        isTrashed: false,
        lastUpdateTime: 1,
        versionCount: 1,
      };
    }

    it("reads ids from trimmed text, numbers and populated references, and keeps each field's fallback for malformed values", async () => {
      payloadUiMocks.docInfo = documentInfo({
        id: 42,
        site: { id: 7 },
        tenant: { id: " tenant-1 " },
      });
      fetchMock.mockResolvedValueOnce(
        Response.json({
          canPublish: true,
          orgDefaultReach: "everyone",
          latestVersionId: 5,
          siteHost: "",
          head: {
            id: "head-1",
            status: "live",
            path: 3,
            releaseId: "release-1",
            headRevision: "2",
            reach: "link_only",
            sourceVersionId: null,
            sourceUpdatedAt: "2026-12-01T06:00:00.000Z",
            withdrawalCause: "other",
            publishedAt: "2026-12-01T06:30:00.000Z",
            extra: true,
          },
          siteNavigations: [
            {
              id: NAV_ID,
              label: "Main",
              updatedAt: "2026-12-01T05:00:00.000Z",
              extra: 1,
            },
            { id: 2, label: "Footer", updatedAt: "2026-12-01T05:00:00.000Z" },
            "junk",
          ],
        }),
      );

      const { result } = renderReleaseHead();

      await waitFor(() => expect(result.current.status).toBe("ready"));

      const [url] = fetchMock.mock.calls[0] ?? [];
      const href = z.string().parse(url);
      const params = new URL(href, "http://localhost").searchParams;

      expect(params.get("docKind")).toBe("page");
      expect(params.get("docId")).toBe("42");
      expect(params.get("siteId")).toBe("7");
      expect(params.get("locale")).toBe("en");
      expect(result.current.documentId).toBe("42");
      expect(result.current.siteId).toBe("7");
      expect(result.current.data).toEqual({
        canPublish: true,
        orgDefaultReach: null,
        latestVersionId: null,
        siteHost: null,
        head: {
          id: "head-1",
          status: "live",
          visibility: "unchecked",
          path: null,
          releaseId: "release-1",
          headRevision: 0,
          reach: "link_only",
          sourceVersionId: null,
          sourceUpdatedAt: "2026-12-01T06:00:00.000Z",
          withdrawalCause: null,
          publishedAt: "2026-12-01T06:30:00.000Z",
          updatedAt: null,
        },
        siteNavigations: [
          {
            id: NAV_ID,
            label: "Main",
            updatedAt: "2026-12-01T05:00:00.000Z",
          },
        ],
      });
    });

    it("drops a head without a known status and a navigation list that is not a list", async () => {
      payloadUiMocks.docInfo = documentInfo({
        id: "42",
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      });
      fetchMock.mockResolvedValueOnce(
        Response.json({
          canPublish: false,
          orgDefaultReach: "listed",
          latestVersionId: VER_ID,
          siteHost: "example.org",
          head: { id: "head-1", status: "archived" },
          siteNavigations: { id: NAV_ID },
        }),
      );

      const { result } = renderReleaseHead();

      await waitFor(() => expect(result.current.status).toBe("ready"));
      expect(result.current.data).toEqual({
        canPublish: false,
        orgDefaultReach: "listed",
        latestVersionId: VER_ID,
        siteHost: "example.org",
        head: null,
        siteNavigations: [],
      });
    });

    it("reports a payload without a boolean canPublish as unavailable", async () => {
      payloadUiMocks.docInfo = documentInfo({
        id: "42",
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      });
      fetchMock.mockResolvedValueOnce(Response.json({ canPublish: "yes" }));

      const { result } = renderReleaseHead();

      await waitFor(() => expect(result.current.status).toBe("unavailable"));
      expect(result.current.data).toBeNull();
    });

    it("stays idle without a request when the stored id does not match the document", () => {
      payloadUiMocks.docInfo = documentInfo({
        id: "43",
        site: SITE_ID,
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      });

      const { result } = renderReleaseHead();

      expect(result.current.status).toBe("idle");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("stays idle for a blank site reference", () => {
      payloadUiMocks.docInfo = documentInfo({
        id: "42",
        site: { id: "  " },
        tenant: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      });

      const { result } = renderReleaseHead();

      expect(result.current.status).toBe("idle");
      expect(result.current.siteId).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
