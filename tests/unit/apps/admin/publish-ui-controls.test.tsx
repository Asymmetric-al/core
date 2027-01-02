// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createContext, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { toast, Toaster } from "sonner";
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

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { MCProvider } from "@asym/lib/mission-control/context";
import { runDetached } from "../../../../apps/admin/lib/detached";
import SitesPage from "../../../../apps/admin/app/(app)/settings/sites/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../../../apps/admin/src/cms-ui/web-studio/collections/config";
import { BROKEN_LIMITS, setLimitForTest } from "../../../fixtures/cms-capacity";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { OldAddresses } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/old-addresses";
import { DocumentPublishControls } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-controls";
import { createPublishNotice } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-notice";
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

import type { WebStudioRefusal } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import type { DocumentPublishControlsProps } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-controls";
import type { JsonObject } from "../../../../apps/admin/lib/value-guards";

configure({ asyncUtilTimeout: 10_000 });

function typeInto(label: HTMLElement, text: string) {
  const box = z.instanceof(HTMLTextAreaElement).parse(label);
  const value = box.maxLength < 0 ? text : text.slice(0, box.maxLength);
  fireEvent.change(box, { target: { value } });
}

function fetchCallUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) {
    return input.url;
  }

  return input instanceof URL ? input.toString() : input;
}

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

const OpenDocumentId = createContext<string | null>(null);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The publish dialogs need the editor's changing document, locale and API root. Mounting Payload's full editor would fetch its own revisions during the controlled release-head race.
vi.mock(
  "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  () => ({
    useDocumentInfo: () => {
      const id = useContext(OpenDocumentId);
      const info = payloadUiMocks.docInfo;

      return id ? { ...info, id, data: { ...info.data, id } } : info;
    },
    useConfig: () => ({ config: { routes: { api: "/web-studio/api" } } }),
    useLocale: () => ({ code: "en" }),
    useModal: () => ({ modalState: {} }),
    useTranslation: () => ({ t: (key: string) => key }),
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
      publishNotice={releaseHead.publishNotice}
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
      onCheckAddress={releaseHead.refetch}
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

function StandalonePublishControls(
  props: Omit<
    DocumentPublishControlsProps,
    "publishNotice" | "onCheckAddress"
  > & {
    onCheckAddress?: DocumentPublishControlsProps["onCheckAddress"];
  },
) {
  const [publishNotice] = useState(createPublishNotice);

  return (
    <DocumentPublishControls
      onCheckAddress={vi.fn<DocumentPublishControlsProps["onCheckAddress"]>()}
      {...props}
      publishNotice={publishNotice}
    />
  );
}

async function openPageWithMenu() {
  render(
    <StandalonePublishControls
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
    fetchMock.mockResolvedValueOnce(
      Response.json({
        canPublish: true,
        head: { status: "live", releaseId: ASSET_ID },
      }),
    );
    fireEvent.pointerDown(menu, { pointerType: "touch" });
    fireEvent.click(menu);
    await waitFor(() => expect(shown()).toBe("Main Menu"));
    await waitFor(() =>
      expect(
        within(dialog).queryByText("Checking the published menu…"),
      ).toBeNull(),
    );
    fetchMock.mockClear();
  };

  return { chooseMenu, dialog, shown, trigger };
}

const searchLines = ["Looking for pages…", "2 pages found.", "1 page found."];

async function repeatFailedSearch() {
  const dialog = within(screen.getByRole("dialog"));

  const type = (value: string) =>
    fireEvent.change(dialog.getByLabelText("Find a listed page"), {
      target: { value },
    });

  const pages = [
    { releaseId: VER_ID, title: "Camp guide", path: "/guide" },
    { releaseId: NAV_ID, title: "Camp dates", path: "/dates" },
  ];

  const answer = Promise.withResolvers<Response>();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  type("Camp");
  const status = await dialog.findByText("We couldn’t load pages. Try again.");
  fetchMock
    .mockReturnValueOnce(Promise.withResolvers<Response>().promise)
    .mockReturnValueOnce(answer.promise)
    .mockResolvedValueOnce(Response.json({ pages: pages.slice(0, 1) }));
  type("Cam");
  type("Camp");
  const waiting = status.textContent;
  expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull();
  answer.resolve(Response.json({ pages }));
  await dialog.findByRole("button", { name: /Camp dates/ });
  const several = status.textContent;
  type("Camp guide");
  await waitFor(() =>
    expect(dialog.queryByRole("button", { name: /Camp dates/ })).toBeNull(),
  );
  await dialog.findByRole("button", { name: /Camp guide/ });

  return [waiting, several, status.textContent];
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
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("Old web addresses", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
  });

  const history = {
    rows: [
      { path: "/first", revision: null },
      { path: "/manual", revision: ASSET_ID },
    ],
    hidden: 1,
    more: false,
  };

  const openWith = async (
    first: { rows: object[]; hidden: number; more: boolean },
    automatic = true,
  ) => {
    fetchMock.mockResolvedValueOnce(Response.json(first));
    render(
      <OldAddresses
        apiRoute="/web-studio/api"
        siteId={SITE_ID}
        docId={DOC_ID}
        automatic={automatic}
      />,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Old web addresses" }));

    return within(await screen.findByRole("dialog"));
  };

  const open = async () => {
    const dialog = await openWith(history);
    await dialog.findByText("Protected automatically");

    return dialog;
  };

  it("uses the address time limit for both reading and repairing a link", async ({
    onTestFinished,
  }) => {
    setLimitForTest("address.requestTime", 4321);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    onTestFinished(() => timeouts.mockRestore());
    const dialog = await open();
    expect(timeouts).toHaveBeenCalledWith(4321);
    timeouts.mockClear();
    fireEvent.click(dialog.getByRole("button", { name: "Remove /manual" }));
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "Changed" }, { status: 409 }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Confirm removal" }));
    await dialog.findByRole("alert");
    expect(timeouts).toHaveBeenCalledWith(4321);
  });

  it("shows automatic links without actions, counts hidden addresses and confirms removal against the reviewed revision", async () => {
    const dialog = await open();
    expect(dialog.getByText("1 address is hidden for safety.")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: /first/ })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Remove /manual" }));
    expect(
      dialog.getByText(
        "Visitors at /manual will see “Page not found”. Links to it in your menus disappear. This address stays reserved.",
      ),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: "This address changed. Check it again." },
        { status: 409 },
      ),
    );
    fireEvent.click(
      dialog.getByRole("button", {
        name: "Confirm removal",
        description:
          "Visitors at /manual will see “Page not found”. Links to it in your menus disappear. This address stays reserved.",
      }),
    );
    expect((await dialog.findByRole("alert")).textContent).toContain(
      "This address changed",
    );
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({
      siteId: SITE_ID,
      revision: ASSET_ID,
      targetReleaseId: null,
      path: "/manual",
    });
  });

  it("reads aloud what the page search found, where visitors will go and what the change did", async () => {
    const readAloud = (line: Element) => {
      const live = line.firstElementChild;
      expect(live?.getAttribute("aria-live")).toBe("polite");
      expect(live?.getAttribute("aria-atomic")).toBe("true");

      return live;
    };

    const dialog = await open();
    expect(readAloud(dialog.getByRole("status"))?.textContent).toBe(
      "1 address is hidden for safety.",
    );
    fetchMock.mockResolvedValueOnce(Response.json({ pages: [], more: false }));
    fireEvent.click(
      dialog.getByRole("button", { name: "Fix an old web address" }),
    );
    const [found, effect] = dialog.getAllByRole("status").map(readAloud);
    await waitFor(() =>
      expect(found?.textContent).toBe(
        "No matching pages. Try another title or address.",
      ),
    );
    expect(effect?.textContent).toBe("");
    fireEvent.change(dialog.getByLabelText("Old web address"), {
      target: { value: "/retreat" },
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        pages: [{ releaseId: VER_ID, title: "Welcome", path: "/welcome" }],
      }),
    );
    fireEvent.change(dialog.getByLabelText("Find a listed page"), {
      target: { value: "Welcome" },
    });
    fireEvent.click(await dialog.findByRole("button", { name: /Welcome/ }));
    const sentence = "Visitors at /retreat will go to “Welcome” (/welcome).";
    expect(dialog.getByText(sentence)).toBe(effect);
    fetchMock
      .mockImplementationOnce(async (_input, init) =>
        Response.json({
          current: true,
          revision: z
            .object({ requestKey: z.guid() })
            .parse(JSON.parse(z.string().parse(init?.body))).requestKey,
        }),
      )
      .mockResolvedValueOnce(Response.json(history));
    fireEvent.click(
      dialog.getByRole("button", {
        name: "Confirm fix",
        description: sentence,
      }),
    );

    const result =
      "Old web address updated. /retreat now leads to “Welcome”. You can change it under Old web addresses on that page.";

    await dialog.findByText(result);
    await waitFor(() =>
      expect(
        document.querySelector('[data-ui-sdk-announcer=""]')?.textContent,
      ).toBe(result),
    );
  });

  const changedSince = (path: string) =>
    `Your change to ${path} was saved, but this address or its page has changed since. Open the address to check where it leads now.`;

  it.each([true, false])("retry still current: %s", async (current) => {
    const dialog = await open();

    const pages = {
      pages: [{ releaseId: VER_ID, title: "Welcome", path: "/welcome" }],
    };

    fetchMock.mockResolvedValueOnce(Response.json(pages));
    fireEvent.click(
      dialog.getByRole("button", { name: "Fix an old web address" }),
    );
    const address = dialog.getByLabelText<HTMLInputElement>("Old web address");
    fireEvent.change(address, { target: { value: "/typed" } });
    fireEvent.click(
      await dialog.findByRole("button", { name: /Welcome.*welcome/ }),
    );
    expect(document.activeElement).toBe(
      dialog.getByRole("button", { name: "Choose a different page" }),
    );
    expect(dialog.getByText(/Visitors at .*typed.*Welcome/)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "Choose another address." }, { status: 409 }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Confirm fix" }));
    await dialog.findByRole("alert");
    expect(address.value).toBe("/typed");
    fireEvent.change(address, { target: { value: "/corrected" } });
    fetchMock.mockRejectedValueOnce(new TypeError("lost reply"));
    fireEvent.click(dialog.getByRole("button", { name: "Confirm fix" }));
    const retry = await dialog.findByRole("button", { name: "Try again" });
    const body = fetchMock.mock.calls.at(-1)?.[1]?.body;

    const request = z
      .object({ requestKey: z.guid() })
      .parse(JSON.parse(z.string().parse(body)));

    fetchMock
      .mockResolvedValueOnce(
        Response.json({ revision: request.requestKey, current }),
      )
      .mockResolvedValueOnce(Response.json(history));
    fireEvent.click(retry);
    await dialog.findByText("Protected automatically");
    expect(fetchMock.mock.calls.at(-2)?.[1]?.body).toBe(body);
    expect(
      dialog.getByText(
        current
          ? "Old web address updated. /corrected now leads to “Welcome”. You can change it under Old web addresses on that page."
          : changedSince("/corrected"),
      ),
    ).toBeTruthy();
  });

  it.each([true, false])("removal still current: %s", async (current) => {
    const dialog = await open();
    fireEvent.click(dialog.getByRole("button", { name: "Remove /manual" }));
    fetchMock.mockRejectedValueOnce(new TypeError("lost reply"));
    fireEvent.click(dialog.getByRole("button", { name: "Confirm removal" }));
    const retry = await dialog.findByRole("button", { name: "Try again" });

    fetchMock.mockImplementationOnce(async (_input, init) =>
      Response.json({
        current,
        revision: z
          .object({ requestKey: z.guid() })
          .parse(JSON.parse(z.string().parse(init?.body))).requestKey,
      }),
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ rows: [], hidden: 0, more: false }),
    );
    fireEvent.click(retry);
    await dialog.findByText("No old addresses yet.");
    await expect(
      dialog.findByText(
        current
          ? "Old web address updated. Visitors at /manual now see “Page not found”."
          : changedSince("/manual"),
      ),
    ).resolves.toBeTruthy();
  });

  it("asks for the next batch after the configured number of old addresses", async () => {
    setLimitForTest("address.historyRows", 2);
    const dialog = await openWith({ ...history, more: true });
    await dialog.findByText("Showing 1–2.");
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...history, rows: [history.rows[0]] }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Next" }));
    await dialog.findByText("Showing 3–3.");
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("offset=2");
  });

  it("keeps the list and the keyboard's place while more old addresses load, and says which ones are shown", async () => {
    const dialog = await openWith({
      rows: Array.from({ length: 20 }, (_, index) => ({
        path: `/old-${index + 1}`,
        revision: null,
      })),
      hidden: 0,
      more: true,
    });

    await dialog.findByText("Showing 1–20.");
    const later = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(later.promise);
    const next = dialog.getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await dialog.findByText("Checking old addresses…");
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(dialog.getByText("/old-1")).toBeTruthy();
    expect(document.activeElement).toBe(next);
    later.resolve(
      Response.json({
        rows: [{ path: "/old-21", revision: null }],
        hidden: 0,
        more: false,
      }),
    );
    await dialog.findByText("Showing 21–21.");
    expect(document.activeElement).toBe(next);
    const earlier = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(earlier.promise);
    const previous = dialog.getByRole("button", { name: "Previous" });
    previous.focus();
    fireEvent.click(previous);
    await dialog.findByText("Checking old addresses…");
    expect(previous.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(previous);
    earlier.resolve(
      Response.json({
        rows: [{ path: "/old-1", revision: null }],
        hidden: 0,
        more: true,
      }),
    );
    await dialog.findByText("Showing 1–1.");
    expect(document.activeElement).toBe(previous);
  });

  it("keeps the keyboard's place while more pages load in the page search", async () => {
    setLimitForTest("address.searchCharacters", 8);
    setLimitForTest("page.addressCharacters", 13);
    setLimitForTest("address.targetRows", 1);
    const dialog = await open();

    const page = (title: string, more: boolean) =>
      Response.json({
        pages: [{ releaseId: VER_ID, title, path: "/welcome" }],
        more,
      });

    fetchMock.mockResolvedValueOnce(page("Welcome", true));
    fireEvent.click(
      dialog.getByRole("button", { name: "Fix an old web address" }),
    );
    await dialog.findByRole("button", { name: /Welcome/ });
    expect(dialog.getByText("Showing 1–1.")).toBeTruthy();

    expect(dialog.getByLabelText("Find a listed page")).toHaveProperty(
      "maxLength",
      8,
    );
    expect(dialog.getByLabelText("Old web address")).toHaveProperty(
      "maxLength",
      14,
    );

    for (const [name, title, more] of [
      ["Next", "Later", false],
      ["Previous", "Earlier", true],
    ] as const) {
      const answer = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(answer.promise);
      const control = dialog.getByRole("button", { name });
      control.focus();
      fireEvent.click(control);
      await dialog.findByText("Looking for pages…");
      expect(fetchMock.mock.calls.at(-1)?.[0]).toContain(
        name === "Next" ? "offset=1" : "offset=0",
      );
      expect(control.hasAttribute("disabled")).toBe(false);
      expect(document.activeElement).toBe(control);
      answer.resolve(page(title, more));
      await dialog.findByRole("button", { name: new RegExp(title) });
      expect(
        dialog.getByText(name === "Next" ? "Showing 2–2." : "Showing 1–1."),
      ).toBeTruthy();
      expect(document.activeElement).toBe(control);
    }
  });

  it("says what the newest search found, not that an earlier one failed", async () => {
    const dialog = await open();
    fetchMock.mockResolvedValueOnce(Response.json({ pages: [] }));
    fireEvent.click(
      dialog.getByRole("button", { name: "Fix an old web address" }),
    );
    await expect(repeatFailedSearch()).resolves.toEqual(searchLines);
  });

  it("promises automatic protection only on pages that have it", async () => {
    const empty = { rows: [], hidden: 0, more: false };
    const dialog = await openWith(empty, false);
    expect(
      dialog.getByText("You can fix a link from an older website."),
    ).toBeTruthy();
    expect(dialog.queryByText(/protected automatically/)).toBeNull();
  });
});

describe("Web Studio publish recovery", () => {
  const success = {
    intentId: VER_ID,
    pageReleaseId: ASSET_ID,
    alreadyFulfilled: true,
  };

  const onChanged = vi.fn<() => void>();
  const onAccessDenied = vi.fn<() => void>();
  const savedAt = "2026-12-01T07:00:00.000Z";

  const published = {
    status: "published",
    publishedAt: savedAt,
    pageReleaseId: ASSET_ID,
    navigationReleaseId: null,
    pageState: "current",
    navigationState: null,
    pageHeadRevision: 1,
    navigationHeadRevision: null,
  };

  const editor = (
    scope = "first",
    current: string | null = null,
    addressChanging = false,
    reach: "listed" | "link_only" = "listed",
    orgDefaultReach: "listed" | "link_only" | null = "listed",
    oldLinksCanFollow: boolean | null = true,
    canReplace = true,
  ) => {
    let plannedPath: string | undefined;

    if (current) {
      plannedPath = addressChanging ? "/about-us" : "/about";
    }

    return (
      <StandalonePublishControls
        headAvailable
        apiRoute="/web-studio/api"
        docKind="page"
        docId={DOC_ID}
        siteId={SITE_ID}
        locale="en"
        latestVersionId={VER_ID}
        navigationUpdatedAt={null}
        pageUpdatedAt={savedAt}
        modified={false}
        headState={{
          siteHost: null,
          canPublish: true,
          orgDefaultReach,
          latestVersionId: VER_ID,
          confirmationScope: scope,
          addressChanging,
          plannedPath,
          oldLinksCanFollow: oldLinksCanFollow ?? undefined,
          canReplace,
          head: current
            ? {
                id: VER_ID,
                status: "live",
                path: "/about",
                releaseId: current,
                headRevision: 1,
                reach,
                sourceVersionId: VER_ID,
                sourceUpdatedAt: savedAt,
                withdrawalCause: null,
                publishedAt: savedAt,
                updatedAt: savedAt,
              }
            : null,
          siteNavigations: [
            { id: NAV_ID, label: "Main Menu", updatedAt: savedAt },
          ],
        }}
        onChanged={onChanged}
        onAccessDenied={onAccessDenied}
      />
    );
  };

  const start = async (scope = "first", current: string | null = null) => {
    const view = render(editor(scope, current));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const button = await screen.findByRole("button", { name: "Publish now" });
    vi.useFakeTimers();

    return { ...view, button };
  };

  const tick = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  const noAnswer = {
    publish:
      "We couldn't confirm whether this was published. Check your connection, then try again. It won't be published twice.",
    withdraw:
      "We couldn't confirm whether this was withdrawn. Check your connection, then try again. A newer version won't be withdrawn.",
  };

  const spoken: string[] = [];
  let observer: MutationObserver;

  beforeEach(() => {
    spoken.length = 0;
    observer = new MutationObserver((records) => {
      const added = records.flatMap(({ target, addedNodes }) => {
        const isLive =
          target instanceof Element &&
          target.closest('[aria-live="polite"]') !== null;

        return [...addedNodes].flatMap((node) => {
          if (isLive || !(node instanceof Element)) {
            return isLive ? [node] : [];
          }

          return node.matches('[role="alert"]')
            ? [node]
            : [...node.querySelectorAll('[role="alert"]')];
        });
      });

      spoken.push(
        ...added.flatMap((node) =>
          node.textContent ? [node.textContent] : [],
        ),
      );
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });

  afterEach(async () => {
    cleanup();
    toast.dismiss();

    if (vi.isFakeTimers()) {
      await tick(60_000);
    }

    observer.disconnect();
    vi.useRealTimers();
    window.sessionStorage.clear();
  });

  const delayed =
    (ms: number, reply: Response) =>
    (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(reply), ms);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("timed out"));
        });
      });

  it("waits six seconds for one publish and announces progress once after four", async () => {
    const { button } = await start();
    const progress = "Still publishing. This can take a moment.";
    fetchMock.mockImplementationOnce(
      delayed(6000, Response.json({ ...success, alreadyFulfilled: false })),
    );
    fireEvent.click(button);
    await tick(3999);
    expect(screen.queryByText(progress)).toBeNull();
    await tick(1);
    expect(within(screen.getByRole("dialog")).getByText(progress)).toBeTruthy();
    await tick(1999);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
    await tick(1);
    expect(screen.getByText("Published")).toBeTruthy();
    await tick(3000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(spoken).toEqual([progress, "Published"]);
  });

  it("starts no retry after fifteen seconds and allows the closing check its own ten seconds", async () => {
    const { button } = await start();
    fetchMock
      .mockImplementationOnce(delayed(11_000, Response.json({})))
      .mockImplementationOnce(delayed(11_000, Response.json({})))
      .mockImplementationOnce(delayed(9999, Response.json(published)));
    fireEvent.click(button);
    await tick(10_499);
    expect(fetchMock).toHaveBeenCalledOnce();
    await tick(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/web-studio/api/web-studio/publish",
      "/web-studio/api/web-studio/publish",
      "/web-studio/api/web-studio/publish-result",
    ]);
    await tick(9999);
    expect(screen.getByText("Published")).toBeTruthy();
  });

  it.each(["invalid JSON", "incomplete receipt"])(
    "checks the result without resending after %s",
    async (mode) => {
      const { button } = await start();
      fetchMock
        .mockResolvedValueOnce(
          mode === "invalid JSON" ? new Response("bad") : Response.json({}),
        )
        .mockResolvedValueOnce(Response.json(published));
      fireEvent.click(button);
      await tick(1);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "/web-studio/api/web-studio/publish",
        "/web-studio/api/web-studio/publish-result",
      ]);
      expect(screen.getByText("Published")).toBeTruthy();
    },
  );

  it.each(["network", "server"])(
    "holds one confirmation across a double click and missing %s replies",
    async (mode) => {
      const { button } = await start();
      fetchMock.mockImplementation(async (url) => {
        if (z.string().parse(url).endsWith("/publish-result")) {
          return Response.json(published);
        }

        if (fetchMock.mock.calls.length === 4) {
          return Response.json(success);
        }

        if (mode === "network") {
          throw new TypeError("offline");
        }

        return new Response(null, { status: 503 });
      });

      fireEvent.click(button);
      fireEvent.click(button);
      await tick(499);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "Publishing…" })).toBeTruthy();
      await tick(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await tick(1500);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await tick(3000);

      const posts = fetchMock.mock.calls.filter(([url]) =>
        z.string().parse(url).endsWith("/publish"),
      );

      expect(posts).toHaveLength(4);
      expect(new Set(posts.map(([, init]) => init?.body)).size).toBe(1);

      const body = z
        .looseObject({ requestKey: z.guid() })
        .parse(JSON.parse(z.string().parse(posts[0]?.[1]?.body)));

      expect(body).toMatchObject({
        expected: { pageReleaseId: null, navigationReleaseId: null },
      });
      expect(screen.getByText("Published")).toBeTruthy();
      expect(onChanged).toHaveBeenCalledOnce();
      expect(window.sessionStorage).toHaveLength(0);
    },
  );

  const busyMessage =
    "Somebody else is publishing on this website or changing a worker's record. Nothing was published. Try again.";

  const busyReply = (status: number) =>
    Response.json({ code: "busy", error: busyMessage }, { status });

  it.each([
    [409, "unreachable"],
    [503, "unreachable"],
    [409, "published"],
    [503, "published"],
  ] as const)(
    "checks the receipt after a missing reply and three busy %i answers when the result is %s",
    async (status, result) => {
      const { button } = await start();
      fetchMock.mockRejectedValueOnce(new TypeError("offline"));

      fetchMock.mockImplementation(async (url) => {
        if (z.string().parse(url).endsWith("/publish-result")) {
          if (result === "published") {
            return Response.json(published);
          }

          throw new TypeError("offline");
        }

        return busyReply(status);
      });

      fireEvent.click(button);
      await tick(5500);
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(fetchMock.mock.calls[4]?.[0]).toMatch(/publish-result$/);
      const posts = fetchMock.mock.calls.slice(0, 4);
      expect(new Set(posts.map(([, init]) => init?.body)).size).toBe(1);
      expect(screen.queryByText(busyMessage)).toBeNull();
      expect(spoken).not.toContain(busyMessage);

      const message = result === "published" ? "Published" : noAnswer.publish;
      expect(screen.getAllByText(message).length).toBeGreaterThan(0);
      expect(window.sessionStorage).toHaveLength(
        result === "published" ? 0 : 1,
      );
    },
  );

  it("keeps an earlier lost answer when Try again gets only busy replies", async () => {
    const { button } = await start();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);
    const body = fetchMock.mock.calls[0]?.[1]?.body;

    fetchMock.mockImplementation(async (url) => {
      if (z.string().parse(url).endsWith("/publish-result")) {
        throw new TypeError("offline");
      }

      return busyReply(503);
    });

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tick(5500);
    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(
      fetchMock.mock.calls.slice(5, 9).every(([, init]) => init?.body === body),
    ).toBe(true);
    expect(screen.getByText(noAnswer.publish)).toBeTruthy();
    expect(window.sessionStorage).toHaveLength(1);
    expect(spoken).not.toContain(busyMessage);
  });

  it("allows time for a publication waiting for its first lock even after a later Try again", async () => {
    const { button, unmount } = await start();

    fetchMock.mockImplementation(async (url) => {
      if (z.string().parse(url).endsWith("/publish-result")) {
        return Response.json({ status: "not_published" });
      }

      throw new TypeError("offline");
    });

    fireEvent.click(button);
    await tick(5500);
    expect(screen.getByText(noAnswer.publish)).toBeTruthy();
    expect(window.sessionStorage).toHaveLength(1);
    await tick(300_000);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tick(5500);
    expect(screen.getByText(noAnswer.publish)).toBeTruthy();
    unmount();
    const reread = render(editor());
    await tick(1);
    expect(window.sessionStorage).toHaveLength(1);
    expect(screen.queryByText(/no completed publication/i)).toBeNull();
    reread.unmount();
    await tick(300_000);
    render(editor());
    await tick(1);
    expect(screen.getByText(/no completed publication/i)).toBeTruthy();
    expect(window.sessionStorage).toHaveLength(0);
  });

  it.each([
    ["Publish", 409],
    ["Publish", 503],
    ["Withdraw", 409],
    ["Withdraw", 503],
  ] as const)(
    "offers a new %s after all four attempts returned busy %i, including after reload",
    async (action, status) => {
      const { unmount } = render(editor("first", ASSET_ID));
      fireEvent.click(screen.getByRole("button", { name: action }));
      const name = `${action} now`;
      const submit = await screen.findByRole("button", { name });

      if (action === "Withdraw") {
        fireEvent.change(screen.getByLabelText("Reason"), {
          target: { value: "Family request" },
        });
      }

      vi.useFakeTimers();
      const message = `Another change is in progress. Try ${action} again.`;

      fetchMock.mockImplementation(async () =>
        Response.json({ code: "busy", error: message }, { status }),
      );

      fireEvent.click(submit);
      await tick(5500);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(
        new Set(fetchMock.mock.calls.map(([, init]) => init?.body)).size,
      ).toBe(1);
      expect(window.sessionStorage).toHaveLength(0);
      expect(screen.getByText(message)).toBeTruthy();
      const again = screen.getByRole("button", { name });
      expect(again.hasAttribute("disabled")).toBe(false);
      fireEvent.click(again);
      await tick(5500);
      expect(fetchMock).toHaveBeenCalledTimes(8);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await tick(500);
      expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
      unmount();
      fetchMock.mockClear();
      render(editor("first", ASSET_ID));
      await tick(500);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
    },
  );

  it.each(["succeeded", "lost"])(
    "does not keep an earlier 503 wait message when a later retry %s and result lookup fails",
    async (retryOutcome) => {
      const { button } = await start();
      let publishCalls = 0;

      fetchMock.mockImplementation(async (url) => {
        if (z.string().parse(url).endsWith("/publish-result")) {
          throw new TypeError("offline");
        }

        publishCalls += 1;

        if (publishCalls === 1) {
          return busyReply(503);
        }

        if (retryOutcome === "succeeded") {
          return Response.json(success);
        }

        throw new TypeError("offline");
      });

      fireEvent.click(button);
      await tick(5500);
      expect(publishCalls).toBe(retryOutcome === "succeeded" ? 2 : 4);
      expect(
        screen.getByText(/couldn't confirm whether this was published/i),
      ).toBeTruthy();
      expect(screen.queryByText(busyMessage)).toBeNull();
    },
  );

  it("keeps a lost answer across reload, reads it only for this publisher and tells them when it was replaced", async () => {
    const { button, unmount } = await start();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);
    expect(
      screen.getByText(/couldn't confirm whether this was published/i),
    ).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    expect(window.sessionStorage).toHaveLength(1);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(VER_ID);
    const original = fetchMock.mock.calls[0]?.[1]?.body;
    fireEvent.click(retry);
    await tick(5500);
    expect(
      fetchMock.mock.calls
        .filter(([url]) => z.string().parse(url).endsWith("/publish"))
        .every(([, init]) => init?.body === original),
    ).toBe(true);
    unmount();
    fetchMock.mockReset();
    const other = render(editor("second"));
    await tick(0);
    expect(fetchMock).not.toHaveBeenCalled();
    other.unmount();
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...published, pageState: "replaced" }),
    );
    render(editor());
    await tick(1);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/web-studio/api/web-studio/publish-result",
      expect.objectContaining({ method: "POST" }),
    );
    const notice = screen.getByText(/somebody else published a newer one/i);
    expect(window.sessionStorage).toHaveLength(0);
    await tick(3000);
    expect(spoken).toEqual([
      noAnswer.publish,
      noAnswer.publish,
      notice.textContent,
    ]);
  });

  it.each(["organization changed", "editor closed"])(
    "cancels scheduled retries when the %s",
    async (cause) => {
      const { button, rerender, unmount } = await start();
      fetchMock.mockRejectedValue(new TypeError("offline"));
      fireEvent.click(button);
      await tick(499);

      if (cause === "editor closed") {
        unmount();
      } else {
        rerender(editor("second"));
      }

      await tick(30_000);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(onChanged).not.toHaveBeenCalled();
      expect(spoken).toEqual([]);
    },
  );

  it("does not ask a closing question after the editor closes during the final retry", async () => {
    const { button, unmount } = await start();
    fetchMock
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockImplementationOnce(delayed(6000, Response.json(success)));

    fireEvent.click(button);
    await tick(5001);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    unmount();
    await tick(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("separates the page receipt from a newer menu with a complete sentence", async () => {
    const { button } = await start();
    fetchMock
      .mockResolvedValueOnce(Response.json(success))
      .mockResolvedValueOnce(
        Response.json({
          ...published,
          navigationReleaseId: NAV_ID,
          navigationState: "replaced",
          navigationHeadRevision: 1,
        }),
      );
    fireEvent.click(button);
    await tick(1);
    expect(
      screen.getByText("Published. A newer menu was published afterwards."),
    ).toBeTruthy();
  });

  it("requires a fresh confirmation when the publisher changes the reach", async () => {
    const { button } = await start();
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "Choose another reach" }, { status: 400 }),
    );
    fireEvent.click(button);
    await tick(1);
    fireEvent.click(screen.getByRole("radio", { name: /^Link only/ }));
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...success, alreadyFulfilled: false }),
    );
    fireEvent.click(button);
    await tick(1);

    const choices = fetchMock.mock.calls.map(([, init]) =>
      z
        .object({ requestKey: z.guid(), reach: z.string().nullable() })
        .parse(JSON.parse(z.string().parse(init?.body))),
    );

    expect(choices.map(({ reach }) => reach)).toEqual([null, "link_only"]);
    expect(new Set(choices.map(({ requestKey }) => requestKey)).size).toBe(2);
  });

  it("does not substitute an empty menu when the published menu could not be read", async () => {
    render(editor());
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(await screen.findByRole("combobox"));
    const option = await screen.findByRole("option", { name: "Main Menu" });
    fetchMock.mockResolvedValueOnce(
      Response.json({ canPublish: true, head: { status: "live" } }),
    );
    fireEvent.pointerDown(option, { pointerType: "touch" });
    fireEvent.click(option);
    await expect(
      screen.findByText(/couldn’t check which menu is published/),
    ).resolves.toBeTruthy();

    const confirm = screen.getByRole<HTMLButtonElement>("button", {
      name: "Publish now",
    });

    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(z.string().parse(fetchMock.mock.calls[0]?.[0])).toContain(
      "heads?docKind=navigation",
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({
        canPublish: true,
        head: { status: "live", releaseId: ASSET_ID },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(confirm.disabled).toBe(true);
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(fetchMock.mock.calls[0]?.[0]);
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...success,
        alreadyFulfilled: false,
        navigationReleaseId: NAV_ID,
      }),
    );
    vi.useFakeTimers();
    fireEvent.click(confirm);
    await tick(1000);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[2]?.[1]?.body)),
    ).toMatchObject({
      navigation: { docId: NAV_ID },
      expected: { navigationReleaseId: ASSET_ID },
    });
  });

  it("makes no promise about old links before choosing reach", async () => {
    render(editor("first", ASSET_ID, true, "listed", null));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText(/Old links/)).toBeNull();
    fireEvent.click(dialog.getByRole("radio", { name: /^Listed/ }));
    expect(
      dialog.getByText("Old links will keep working automatically."),
    ).toBeTruthy();
  });

  it("moves the keyboard to the reason each time a page is published without a reach", async () => {
    render(editor("first", ASSET_ID, false, "listed", null));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    const confirm = dialog.getByRole("button", { name: "Publish now" });

    for (let press = 1; press <= 2; press += 1) {
      confirm.focus();
      fireEvent.click(confirm);

      const reason = (await dialog.findByText(/^Choose a visibility reach/))
        .parentElement;

      expect(reason?.getAttribute("role")).toBe("alert");
      expect(document.activeElement).toBe(reason);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers no replacement when the live release is outside ordinary page history", async () => {
    render(editor("first", ASSET_ID, false, "listed", "listed", false, false));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("checkbox")).toBeNull();
    expect(
      dialog.getByText("Visitors will see “Page not found”."),
    ).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Withdraw now" })).toBeTruthy();
  });

  it("gives no verdict on earlier links when the source check fails", async () => {
    render(editor("first", ASSET_ID, true, "listed", "listed", null));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText(/Old links/)).toBeNull();
    fireEvent.click(dialog.getByRole("radio", { name: /^Link only/ }));
    expect(dialog.queryByText(/Old links/)).toBeNull();
  });

  const pickPageForWithdrawal = async (view = editor("first", ASSET_ID)) => {
    render(view);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = within(await screen.findByRole("dialog"));
    const reason = dialog.getByLabelText<HTMLTextAreaElement>("Reason");
    fireEvent.change(reason, { target: { value: "Camp ended" } });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        pages: [{ releaseId: VER_ID, title: "Camp guide", path: "/guide" }],
      }),
    );
    const choice = dialog.getByRole("checkbox");
    fireEvent.click(choice);
    const page = await dialog.findByRole("button", { name: /Camp guide/ });

    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Withdraw now",
    });

    return { dialog, choice, confirm, reason, page };
  };

  it("keeps the keyboard in the page search while the list loads again", async () => {
    render(editor("first", ASSET_ID));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = within(await screen.findByRole("dialog"));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fireEvent.click(dialog.getByRole("checkbox"));
    const again = await dialog.findByRole("button", { name: "Try again" });
    const answer = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(answer.promise);
    again.focus();
    fireEvent.click(again);
    const search = dialog.getByLabelText("Find a listed page");
    await dialog.findByText("Looking for pages…");
    expect(document.activeElement).toBe(search);

    answer.resolve(
      Response.json({
        pages: [{ releaseId: VER_ID, title: "Camp guide", path: "/guide" }],
      }),
    );
    await dialog.findByRole("button", { name: /Camp guide/ });
    expect(document.activeElement).toBe(search);
  });

  it("says what the newest search for a replacement found, not that an earlier one failed", async () => {
    await pickPageForWithdrawal();
    await expect(repeatFailedSearch()).resolves.toEqual(searchLines);
  });

  it("explains that automatic addresses follow a withdrawal destination but manual repairs stop", async () => {
    const { dialog, page } = await pickPageForWithdrawal();
    expect(
      dialog.queryByText("Visitors will see “Page not found”."),
    ).toBeNull();
    const effect = dialog.getByText(/Choose a listed page/);
    expect(effect.getAttribute("aria-live")).toBe("polite");
    fireEvent.click(page);
    expect(
      dialog.getByText(
        /automatically protected addresses.*Camp guide.*fixed by hand.*Page not found/,
      ),
    ).toBe(effect);
  });

  it("moves the keyboard to the reason when the next withdrawal is refused for another cause", async () => {
    const { dialog, page, confirm } = await pickPageForWithdrawal();
    fireEvent.click(page);
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          { code: "destination_changed", error: "Choose another page." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          pages: [{ releaseId: NAV_ID, title: "New guide", path: "/new" }],
        }),
      );
    fireEvent.click(confirm);
    await dialog.findByText("Choose another page.");
    fireEvent.click(await dialog.findByRole("button", { name: /New guide/ }));
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: "live_release_changed", error: "A newer version is live." },
        { status: 409 },
      ),
    );
    fireEvent.click(confirm);
    await dialog.findByText(/The published version changed\./);

    const reason = dialog
      .getAllByRole("alert")
      .find((alert) => alert.textContent.includes("could not finish"));

    expect(reason).toBeTruthy();
    expect(document.activeElement).toBe(reason);
  });

  it("moves the keyboard to the reason in the publish window after a withdrawal asked for another page", async () => {
    const { dialog, page, confirm } = await pickPageForWithdrawal(
      editor("first", ASSET_ID, false, "listed", null),
    );

    fireEvent.click(page);
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          { code: "destination_changed", error: "Choose another page." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ pages: [] }));
    fireEvent.click(confirm);
    await dialog.findByText("Choose another page.");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const publishing = within(await screen.findByRole("dialog"));
    fireEvent.click(publishing.getByRole("button", { name: "Publish now" }));
    await publishing.findByText("Choose a visibility reach before publishing.");

    const reason = publishing
      .getAllByRole("alert")
      .find((alert) => alert.textContent.includes("could not finish"));

    expect(reason).toBeTruthy();
    expect(document.activeElement).toBe(reason);
  });

  it.each(["choose again", "withdraw without one"])(
    "recovers from a changed destination without losing the reason, then lets staff %s",
    async (mode) => {
      const { dialog, page, choice, confirm, reason } =
        await pickPageForWithdrawal();

      fireEvent.click(page);
      fetchMock
        .mockResolvedValueOnce(
          Response.json(
            {
              code: "destination_changed",
              error: "Choose a current destination.",
            },
            { status: 409 },
          ),
        )
        .mockResolvedValueOnce(
          Response.json({
            pages: [{ releaseId: NAV_ID, title: "New guide", path: "/new" }],
          }),
        );
      fireEvent.click(confirm);
      await dialog.findByText("Choose a current destination.");
      expect(document.activeElement).toBe(
        dialog.getByLabelText("Find a listed page"),
      );
      expect(reason.value).toBe("Camp ended");
      expect(confirm.disabled).toBe(true);
      expect(dialog.queryByText(/Camp guide/)).toBeNull();
      const updated = await dialog.findByRole("button", { name: /New guide/ });
      fireEvent.click(mode === "choose again" ? updated : choice);
      expect(confirm.disabled).toBe(false);
      expect(dialog.queryByText("Choose a current destination.")).toBeNull();
      fetchMock.mockResolvedValueOnce(
        Response.json({ status: "withdrawn", withdrawnReleaseId: ASSET_ID }),
      );
      vi.useFakeTimers();
      fireEvent.click(confirm);
      await tick(0);
      await tick(1000);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(spoken).toContain("Withdrawn");

      const sent = z
        .record(z.string(), z.unknown())
        .parse(
          JSON.parse(z.string().parse(fetchMock.mock.calls.at(-1)?.[1]?.body)),
        );

      expect(sent).toMatchObject({
        reason: "Camp ended",
        expectedReleaseId: ASSET_ID,
      });
      expect(sent.replacementReleaseId).toBe(
        mode === "choose again" ? NAV_ID : undefined,
      );
    },
  );

  it("blocks a changed source even if the publisher clears the replacement", async () => {
    const { dialog, page, choice, confirm, reason } =
      await pickPageForWithdrawal();

    fireEvent.click(page);
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "live_release_changed" }, { status: 409 }),
    );
    fireEvent.click(confirm);
    await dialog.findByText(/Check which version is published/);
    fireEvent.click(choice);
    expect(confirm.disabled).toBe(true);
    expect(reason.value).toBe("Camp ended");
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("keeps withdrawal available when replacement search fails", async () => {
    render(editor("first", ASSET_ID));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.getByText("Visitors will see “Page not found”."),
    ).toBeTruthy();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));

    const choice = dialog.getByRole("checkbox", {
      name: "Send visitors to another page instead",
    });

    fireEvent.click(choice);
    await expect(
      dialog.findByText(/couldn’t load pages/),
    ).resolves.toBeTruthy();

    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Withdraw now",
    });

    expect(confirm.disabled).toBe(true);
    fireEvent.click(choice);
    expect(confirm.disabled).toBe(false);
  });

  it("checks the chosen replacement on retry and on the closing receipt after losing a reply", async () => {
    render(editor("first", ASSET_ID));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Reason"), {
      target: { value: "Retired" },
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        pages: [{ releaseId: VER_ID, title: "Welcome", path: "/welcome" }],
      }),
    );
    fireEvent.click(
      dialog.getByRole("checkbox", {
        name: "Send visitors to another page instead",
      }),
    );
    fireEvent.click(
      await dialog.findByRole("button", { name: /Welcome.*welcome/ }),
    );
    expect(document.activeElement).toBe(
      dialog.getByRole("button", { name: "Choose a different page" }),
    );
    expect(dialog.getByText(/Visitors.*Welcome.*welcome/)).toBeTruthy();
    fetchMock
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockResolvedValueOnce(
        Response.json({
          alreadyWithdrawn: true,
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
          replaced: false,
        }),
      );
    vi.useFakeTimers();
    fireEvent.click(dialog.getByRole("button", { name: "Withdraw now" }));
    await tick(1000);

    const bodies = fetchMock.mock.calls
      .slice(1)
      .map(([, request]) =>
        z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(z.string().parse(request?.body))),
      );

    expect(bodies).toEqual([
      expect.objectContaining({
        expectedReleaseId: ASSET_ID,
        replacementReleaseId: VER_ID,
      }),
      bodies[0],
      expect.objectContaining({
        requestKey: ASSET_ID,
        withdrawal: true,
        replacementReleaseId: VER_ID,
      }),
    ]);
    expect(spoken).toContain("Withdrawn");
  });

  it("describes the fate of old links as the publisher changes reach, including the organization default", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        path: "/about-us",
        rootBlocker: null,
        count: 0,
        matches: 0,
        blockerCount: 0,
        tooLarge: false,
        digest: "a".repeat(64),
        rows: [],
      }),
    );

    const { rerender } = render(
      editor("first", ASSET_ID, true, "listed", "link_only"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const dialog = await screen.findByRole("dialog");
    const options = within(dialog);
    const stops = "Old links to this page will stop working.";
    const follows = "Old links will keep working automatically.";

    const expectNotice = (text: string) => {
      expect(options.getByText(text)).toBeTruthy();
      expect(
        screen.getByRole("dialog", {
          description: (value) => value.includes(text),
        }),
      ).toBe(dialog);
    };

    expectNotice(stops);
    fireEvent.click(options.getByRole("radio", { name: /^Listed/ }));
    expectNotice(follows);
    fireEvent.click(options.getByRole("radio", { name: /^Link only/ }));
    expectNotice(stops);
    rerender(editor("first", ASSET_ID, true, "link_only"));
    expectNotice(follows);
    rerender(editor("first", ASSET_ID, true, "link_only", "listed", false));
    expectNotice(stops);
    fireEvent.click(options.getByRole("radio", { name: /^Listed/ }));
    expectNotice(stops);
  });

  it.each(["listed", "link_only"] as const)(
    "explains a changed %s address before publishing and shows the named refusal once",
    async (reach) => {
      const refusal =
        "“/about” is an old address of the page “About us”. It can't be used again.";

      const { rerender } = render(editor("first", ASSET_ID, false, reach));
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const notice = "Old links will keep working automatically.";
      expect(dialog.queryByText(notice)).toBeNull();
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/about-us",
          rootBlocker: null,
          count: 0,
          matches: 0,
          blockerCount: 0,
          tooLarge: false,
          digest: "a".repeat(64),
          rows: [],
        }),
      );
      rerender(editor("first", ASSET_ID, true, reach));
      expect(dialog.getByText(notice)).toBeTruthy();
      await waitFor(() =>
        expect(
          dialog.getByRole<HTMLButtonElement>("button", {
            name: "Publish now",
          }).disabled,
        ).toBe(false),
      );
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { code: "address_reserved", error: refusal },
          { status: 409 },
        ),
      );
      fireEvent.click(dialog.getByRole("button", { name: "Publish now" }));
      await expect(dialog.findByText(refusal)).resolves.toBeTruthy();
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          fetchCallUrl(url).includes("/web-studio/publish"),
        ),
      ).toHaveLength(1);
    },
  );

  it("keeps the version seen on opening, explains a conflict and never retries a refusal", async () => {
    const { button, rerender } = await start();
    rerender(editor("first", ASSET_ID));
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: "live_release_changed" }, { status: 409 }),
    );
    fireEvent.click(button);
    await tick(15_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ expected: { pageReleaseId: null } });
    expect(
      screen.getByText(
        "The published version changed while you were deciding. Look at what is live now, then publish again if you still want to.",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("dialog")).getAllByRole("alert"),
    ).toHaveLength(1);
  });

  const startWithdrawal = async () => {
    render(editor("first", ASSET_ID));
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    fireEvent.change(await screen.findByLabelText("Reason"), {
      target: { value: "Family request" },
    });
    vi.useFakeTimers();

    return screen.getByRole("button", { name: "Withdraw now" });
  };

  const withdrawnNow = () =>
    Response.json({ status: "withdrawn", withdrawnReleaseId: ASSET_ID });

  const sentTo = () => fetchMock.mock.calls.map(([input]) => input);

  it("withdraws with a reason of the usual length while the limit for reasons is broken", async () => {
    setLimitForTest("publish.reasonCharacters", 0);
    const button = await startWithdrawal();
    typeInto(screen.getByLabelText("Reason"), "r".repeat(501));
    fetchMock.mockResolvedValueOnce(withdrawnNow());
    fireEvent.click(button);
    await tick(1000);
    expect(spoken).toContain("Withdrawn");
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({ reason: "r".repeat(500) });
  });

  it("sends a withdrawal once while the time for repeated tries is broken", async () => {
    setLimitForTest("publish.confirmationRetryTime", 0);
    const button = await startWithdrawal();
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fetchMock.mockImplementation(async () => withdrawnNow());
    fireEvent.click(button);
    await tick(1000);
    expect(sentTo()).toEqual(["/web-studio/api/web-studio/withdraw"]);
    expect(spoken).toContain("Withdrawn");
  });

  const answerAfter = (wait: number) =>
    fetchMock.mockImplementation(
      (_input, init) =>
        new Promise((resolve, reject) => {
          setTimeout(() => resolve(withdrawnNow()), wait);
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );

  it("waits for the answer to a withdrawal while the time for one request is broken", async () => {
    setLimitForTest("publish.confirmationRequestTime", 0);
    const button = await startWithdrawal();
    answerAfter(2000);
    fireEvent.click(button);
    await tick(3000);
    expect(sentTo()).toEqual(["/web-studio/api/web-studio/withdraw"]);
    expect(spoken).toContain("Withdrawn");
  });

  it("still stops waiting for a withdrawal without an answer while both times are broken", async () => {
    setLimitForTest("publish.confirmationRequestTime", 0);
    setLimitForTest("publish.confirmationRetryTime", 0);
    const button = await startWithdrawal();
    answerAfter(600_000);
    fireEvent.click(button);
    await tick(31_000);
    expect(screen.getByText(noAnswer.withdraw)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  const toolbar = {
    publish:
      "We couldn't confirm this publication. Check again in a moment. The request can take up to five minutes.",
    withdraw:
      "We couldn't confirm this withdrawal. Check again in a moment. The request can take up to five minutes.",
  };

  async function cancelUnanswered(button: HTMLElement) {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await tick(500);
    fetchMock.mockReset();
  }

  const questionKey = () => JSON.stringify(window.sessionStorage);

  async function urgentWithdrawal() {
    const { button } = await start("first", ASSET_ID);
    await cancelUnanswered(button);
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    const previous = questionKey();
    expect(window.sessionStorage).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await tick(500);
    const dialog = within(screen.getByRole("dialog"));
    const reason = dialog.getByLabelText("Reason");
    expect(reason.hasAttribute("disabled")).toBe(false);
    expect(z.instanceof(HTMLTextAreaElement).parse(reason).value).toBe("");
    expect(dialog.queryByText(/couldn't confirm/i)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.change(reason, { target: { value: "Urgent change" } });
    const withdraw = dialog.getByRole("button", { name: "Withdraw now" });

    return { previous, withdraw };
  }

  it("clears the publication question after an urgent withdrawal succeeds", async () => {
    const { withdraw } = await urgentWithdrawal();

    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: "withdrawn",
        withdrawnReleaseId: ASSET_ID,
      }),
    );

    fireEvent.click(withdraw);
    await tick(500);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/web-studio/api/web-studio/withdraw",
      expect.objectContaining({ method: "POST" }),
    );

    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      expectedReleaseId: ASSET_ID,
      reason: "Urgent change",
    });

    expect(window.sessionStorage).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it.each([0, 300_000])(
    "restores only an unexpired earlier question when an urgent withdrawal is refused after %i ms",
    async (delay) => {
      const { previous, withdraw } = await urgentWithdrawal();
      await tick(delay);

      fetchMock.mockResolvedValueOnce(
        Response.json({ code: "live_release_changed" }, { status: 409 }),
      );
      fireEvent.click(withdraw);
      await tick(500);
      expect(screen.getByText(/The published version changed/)).toBeTruthy();
      expect(questionKey()).toBe(delay ? "{}" : previous);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await tick(500);
      const action = delay ? "Publish" : "Check again";
      expect(screen.getByRole("button", { name: action })).toBeTruthy();
      expect(screen.queryAllByText(toolbar.publish)).toHaveLength(
        delay ? 0 : 1,
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("keeps only the urgent withdrawal when its answer is lost too", async () => {
    const { withdraw, previous } = await urgentWithdrawal();
    await cancelUnanswered(withdraw);
    expect(questionKey()).not.toBe(previous);
    expect(questionKey()).toContain(ASSET_ID);
    expect(questionKey()).not.toContain("Urgent change");
    expect(screen.getByText(toolbar.withdraw)).toBeTruthy();
    expect(screen.queryByText(toolbar.publish)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await tick(500);
    expect(
      z.instanceof(HTMLTextAreaElement).parse(screen.getByLabelText("Reason"))
        .value,
    ).toBe("");
    expect(screen.getByRole("button", { name: "Withdraw now" })).toBeTruthy();
  });

  it.each(["live_release_changed", "busy"])(
    "puts the keyboard on the reason when a withdrawal is refused (%s)",
    async (code) => {
      const button = await startWithdrawal();
      button.focus();

      fetchMock.mockImplementation(async () =>
        Response.json({ code, error: "Try again later." }, { status: 409 }),
      );

      fireEvent.click(button);
      await tick(5500);
      const dialog = within(screen.getByRole("dialog"));
      const reason = dialog.getByRole("alert");
      expect(reason.textContent).toContain("Withdrawal could not finish");
      expect(document.activeElement).toBe(reason);
    },
  );

  it.each(["withdrawn", "unreachable"] as const)(
    "checks the receipt when a second withdrawal of the same version gets only busy replies and the result is %s",
    async (result) => {
      await cancelUnanswered(await startWithdrawal());
      expect(screen.getByText(toolbar.withdraw)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
      await tick(500);

      fireEvent.change(screen.getByLabelText("Reason"), {
        target: { value: "Urgent change" },
      });

      const message =
        "Somebody else is publishing on this website or changing a worker's record. Nothing was withdrawn. Try again.";

      fetchMock.mockImplementation(async (url) => {
        if (!z.string().parse(url).endsWith("/publish-result")) {
          return Response.json(
            { code: "busy", error: message },
            { status: 503 },
          );
        }

        if (result === "withdrawn") {
          return Response.json({
            status: "withdrawn",
            withdrawnReleaseId: ASSET_ID,
            replaced: false,
          });
        }

        throw new TypeError("offline");
      });

      fireEvent.click(screen.getByRole("button", { name: "Withdraw now" }));
      await tick(5500);
      expect(screen.queryByText(message)).toBeNull();
      expect(spoken).not.toContain(message);

      const expected = result === "withdrawn" ? "Withdrawn" : noAnswer.withdraw;

      expect(screen.getAllByText(expected).length).toBeGreaterThan(0);
      expect(window.sessionStorage).toHaveLength(
        result === "withdrawn" ? 0 : 1,
      );
    },
  );

  it.each(["Try again", "Check again", "a reload"])(
    "finds the first withdrawal through %s after two with other destinations got only busy replies",
    async (way) => {
      const { page, confirm } = await pickPageForWithdrawal();
      fireEvent.click(page);
      vi.useFakeTimers();
      await cancelUnanswered(confirm);
      expect(questionKey()).toContain(VER_ID);

      const asked: unknown[] = [];
      let online = false;

      fetchMock.mockImplementation(async (url, init) => {
        const { pathname } = new URL(
          z.string().parse(url),
          window.location.href,
        );

        if (pathname.endsWith("/withdraw")) {
          return Response.json({ code: "busy" }, { status: 409 });
        }

        if (!pathname.endsWith("/publish-result")) {
          return Response.json({
            pages: [{ releaseId: NAV_ID, title: "New guide", path: "/new" }],
          });
        }

        const { replacementReleaseId } = z
          .object({ replacementReleaseId: z.string().optional() })
          .parse(JSON.parse(z.string().parse(init?.body)));

        asked.push(replacementReleaseId);

        if (replacementReleaseId !== VER_ID) {
          return Response.json(
            { error: "Review the chosen destination again." },
            { status: 409 },
          );
        }

        if (!online) {
          throw new TypeError("offline");
        }

        return Response.json({
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
          replaced: false,
        });
      });

      const press = async (name: string | RegExp, delay = 500) => {
        fireEvent.click(screen.getByRole("button", { name }));
        await tick(delay);
      };

      const withdrawAgain = async (destination?: RegExp) => {
        await press("Withdraw");
        fireEvent.change(screen.getByLabelText("Reason"), {
          target: { value: "Urgent change" },
        });

        if (destination) {
          fireEvent.click(screen.getByRole("checkbox"));
          await tick(500);
          await press(destination);
        }

        await press("Withdraw now", 5500);
        expect(screen.getAllByText(noAnswer.withdraw).length).toBeGreaterThan(
          0,
        );
      };

      await withdrawAgain();
      expect(asked.splice(0)).toEqual([undefined, VER_ID]);
      await press("Cancel");
      await withdrawAgain(/New guide/);
      expect(asked.splice(0)).toEqual([NAV_ID, undefined, VER_ID]);

      online = true;

      if (way === "a reload") {
        cleanup();
        render(editor("first", ASSET_ID));
        await tick(500);
      } else {
        if (way === "Check again") {
          await press("Cancel");
        }

        await press(way, 5500);
      }

      expect(asked).toEqual([NAV_ID, undefined, VER_ID]);
      expect(
        screen.getAllByText(
          "Withdrawn. Your earlier request was the one that worked, so your last choice for visitors wasn't used.",
        ).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByText(/couldn't match this confirmation/)).toBeNull();
      expect(window.sessionStorage).toHaveLength(0);
    },
  );

  it("keeps every destination of a withdrawal when another website was open during the check", async () => {
    const { page, confirm } = await pickPageForWithdrawal();
    fireEvent.click(page);
    vi.useFakeTimers();
    await cancelUnanswered(confirm);

    const asked: unknown[] = [];
    let elsewhere = true;

    fetchMock.mockImplementation(async (url, init) => {
      if (z.string().parse(url).endsWith("/withdraw")) {
        return Response.json({ code: "busy" }, { status: 409 });
      }

      const { replacementReleaseId } = z
        .object({ replacementReleaseId: z.string().optional() })
        .parse(JSON.parse(z.string().parse(init?.body)));

      asked.push(replacementReleaseId);

      if (elsewhere) {
        elsewhere = false;

        return webStudioRefusalResponse("site_mismatch");
      }

      return replacementReleaseId
        ? Response.json({ code: "request_key_used" }, { status: 409 })
        : Response.json({
            status: "withdrawn",
            withdrawnReleaseId: ASSET_ID,
            replaced: false,
          });
    });

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await tick(500);
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Urgent change" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw now" }));
    await tick(5500);

    expect(asked.splice(0)).toEqual([undefined]);
    expect(questionKey()).toContain(VER_ID);

    cleanup();
    render(editor("first", ASSET_ID));
    await tick(500);

    expect(asked).toEqual([undefined]);
    expect(screen.getAllByText("Withdrawn").length).toBeGreaterThan(0);
    expect(window.sessionStorage).toHaveLength(0);
  });

  it("keeps focus as the live version changes beside Check again", async () => {
    const { button, rerender } = await start();
    await cancelUnanswered(button);
    const check = screen.getByRole("button", { name: "Check again" });
    expect(document.activeElement).toBe(check);
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    rerender(editor("first", ASSET_ID));
    await tick(1);
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
    expect(document.activeElement).toBe(check);
    expect(screen.getByText(toolbar.publish)).toBeTruthy();
    rerender(editor());
    await tick(1);
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(document.activeElement).toBe(check);
  });

  it("allows an urgent withdrawal while the receipt check after reload is slow", async () => {
    const { button, unmount } = await start("first", ASSET_ID);
    await cancelUnanswered(button);
    unmount();
    fetchMock.mockImplementationOnce(delayed(5000, Response.json(published)));
    render(editor("first", ASSET_ID));
    await tick(1);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await tick(5500);
    expect(screen.getByRole("button", { name: "Withdraw now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await tick(500);
    expect(screen.getByText(toolbar.publish)).toBeTruthy();
    expect(window.sessionStorage).toHaveLength(1);
  });

  it.each([undefined, NAV_ID])(
    "keeps a missing withdrawal open for five minutes, including after a move to %s",
    async (movedToReleaseId) => {
      const button = await startWithdrawal();
      fetchMock.mockRejectedValue(new TypeError("offline"));
      fireEvent.click(button);
      await tick(5500);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await tick(54_500);

      fetchMock
        .mockReset()
        .mockImplementation(async () =>
          Response.json({ status: "not_withdrawn", movedToReleaseId }),
        );

      const check = () =>
        fireEvent.click(screen.getByRole("button", { name: "Check again" }));

      check();
      await tick(1);
      expect(
        screen.queryByText(/we found no withdrawal/i, { selector: "span" }),
      ).toBeNull();
      expect(window.sessionStorage).toHaveLength(1);
      await tick(240_000);

      check();
      await tick(1);
      expect(
        screen.getByText(/we found no withdrawal/i, { selector: "span" }),
      ).toBeTruthy();
      expect(window.sessionStorage).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(
    BROKEN_LIMITS.flatMap((limit) => [
      { action: "publish" as const, status: "not_published", limit },
      { action: "withdraw" as const, status: "not_withdrawn", limit },
    ]),
  )(
    "keeps asking about an unanswered $action for five minutes while the limit for that time is $limit",
    async ({ action, status, limit }) => {
      setLimitForTest("publish.confirmationTime", limit);

      const button =
        action === "withdraw"
          ? await startWithdrawal()
          : (await start()).button;

      await cancelUnanswered(button);
      fetchMock.mockImplementation(async () => Response.json({ status }));

      const nothingFound = () =>
        screen.queryByText(
          /we found no (?:completed publication|withdrawal)/i,
          {
            selector: "span",
          },
        );

      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await tick(1);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(nothingFound()).toBeNull();
      expect(window.sessionStorage).toHaveLength(1);

      await tick(300_000);
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await tick(1);
      expect(nothingFound()).toBeTruthy();
      expect(window.sessionStorage).toHaveLength(0);
    },
  );

  it.each(["publish", "withdraw"] as const)(
    "only checks a closed %s dialog from the toolbar and announces the answer once",
    async (action) => {
      const withdrawal = action === "withdraw";

      const button = withdrawal
        ? await startWithdrawal()
        : (await start()).button;

      fetchMock.mockRejectedValue(new TypeError("offline"));
      fireEvent.click(button);
      await tick(5500);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await tick(500);
      fetchMock.mockReset();

      const answer = withdrawal
        ? { status: "withdrawn", withdrawnReleaseId: ASSET_ID, replaced: false }
        : published;

      fetchMock.mockImplementationOnce(delayed(1000, Response.json(answer)));
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await tick(1);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        "/web-studio/api/web-studio/publish-result",
        expect.objectContaining({ method: "POST" }),
      );
      expect(
        screen
          .getByRole("button", { name: "Checking…" })
          .hasAttribute("disabled"),
      ).toBe(true);
      await tick(999);

      const notice = withdrawal ? "Withdrawn" : "Published";

      expect(screen.getByText(notice)).toBeTruthy();
      await tick(3000);
      expect(spoken).toEqual([noAnswer[action], toolbar[action], notice]);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(window.sessionStorage).toHaveLength(0);
    },
  );

  it("ignores old unscoped questions and does not save new ones without a publisher scope", async () => {
    const key = `web-studio-confirmation::${SITE_ID}:page:${DOC_ID}:en`;

    const question = JSON.stringify({
      requestKey: VER_ID,
      time: Date.now(),
      withdrawal: false,
    });

    window.sessionStorage.setItem(key, question);
    const view = render(editor(""));
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    view.unmount();
    const { button } = await start("");
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(window.sessionStorage.getItem(key)).toBe(question);
    expect(window.sessionStorage).toHaveLength(1);
  });

  const refused = (status: number, reason?: WebStudioRefusal) =>
    Response.json(
      {
        errors: [
          { message: "Reload the page to continue; nothing was saved." },
        ],
      },
      { status, headers: reason && { "x-asym-web-studio-refusal": reason } },
    );

  const unchecked =
    "We couldn't check whether this was published, because your sign-in, your access or the organization changed. Go back to that organization or sign in again, then reload the page.";

  const withDismiss = (message: string) => `${message}Dismiss`;

  const checkFromReload = async (status: number) => {
    const { button, unmount } = await start();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);
    unmount();
    fetchMock.mockReset().mockResolvedValueOnce(refused(status));
    render(
      <>
        {editor()}
        <Toaster />
      </>,
    );
    await tick(1);
  };

  it.each([
    [
      400,
      "We couldn't check this confirmation. Reload the page and review the published version.",
      false,
    ],
    [401, unchecked, true],
    [403, unchecked, true],
    [
      409,
      "We couldn't match this confirmation. Reload the page and review the published version.",
      false,
    ],
  ] as const)(
    "explains a %i read refusal, announces it once and leaves it on screen",
    async (status, message, denied) => {
      await checkFromReload(status);
      expect(screen.getByText(message)).toBeTruthy();
      expect(onAccessDenied).toHaveBeenCalledTimes(denied ? 1 : 0);
      expect(window.sessionStorage).toHaveLength(denied ? 1 : 0);
      await tick(60_000);
      expect(screen.getByText(message)).toBeTruthy();
      expect(spoken).toEqual([noAnswer.publish, withDismiss(message)]);
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it.each([404, 503])(
    "keeps the question open on a %i lookup",
    async (status) => {
      await checkFromReload(status);
      expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
      expect(window.sessionStorage).toHaveLength(1);
      expect(onAccessDenied).not.toHaveBeenCalled();
    },
  );

  describe("in a Web Studio document", () => {
    const head = {
      siteHost: null,
      canPublish: true,
      orgDefaultReach: "listed",
      latestVersionId: VER_ID,
      confirmationScope: "first",
      head: null,
      siteNavigations: [],
    };

    const answers = {
      heads: (): Response => Response.json(head),
      publish: (): Response => {
        throw new TypeError("offline");
      },
    };

    const forgetFetchWrapper = () =>
      Reflect.deleteProperty(
        window,
        Symbol.for("asym.webStudio.documentFetch"),
      );

    beforeEach(() => {
      vi.resetModules();
      forgetFetchWrapper();
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      answers.heads = () => Response.json(head);
      answers.publish = () => {
        throw new TypeError("offline");
      };

      fetchMock.mockImplementation(async (url) =>
        z.string().parse(url).includes("/web-studio/heads")
          ? answers.heads()
          : answers.publish(),
      );
    });

    afterEach(() => {
      cleanup();
      forgetFetchWrapper();
      window.history.replaceState(null, "", "/");
    });

    const publishOnce = async () => {
      const [{ WebStudioDocument }, controls, release, sonner] =
        await Promise.all([
          import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document"),
          import("../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-controls"),
          import("../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-document-release-head"),
          import("sonner"),
        ]);

      function Editor() {
        const releaseHead = release.useDocumentReleaseHead(
          WEB_STUDIO_COLLECTION_CONFIGS.pages,
        );

        return releaseHead.data?.canPublish && releaseHead.documentId ? (
          <controls.DocumentPublishControls
            publishNotice={releaseHead.publishNotice}
            headAvailable={releaseHead.status === "ready"}
            apiRoute={releaseHead.apiRoute}
            docKind="page"
            docId={releaseHead.documentId}
            siteId={SITE_ID}
            locale={releaseHead.locale}
            latestVersionId={releaseHead.data.latestVersionId}
            navigationUpdatedAt={null}
            modified={false}
            headState={releaseHead.data}
            onCheckAddress={releaseHead.refetch}
            onAccessDenied={releaseHead.forgetConfirmed}
            onChanged={() => {
              runDetached(releaseHead.refetch());
            }}
          />
        ) : null;
      }

      function Page() {
        const [isOpen, setIsOpen] = useState(true);

        return (
          <>
            <button type="button" onClick={() => setIsOpen(false)}>
              All pages
            </button>
            {isOpen ? <Editor /> : null}
          </>
        );
      }

      render(
        <QueryClientProvider client={new QueryClient()}>
          <WebStudioDocument
            scope={{
              userId: "staff-1",
              tenantId: SITE_ID,
              assignmentId: DOC_ID,
              addressPrefix: "",
            }}
            organization={{
              name: "Outreach",
              canSwitch: true,
              missionControlHref: "/",
            }}
          >
            <Page />
          </WebStudioDocument>
          <sonner.Toaster />
        </QueryClientProvider>,
      );

      fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
      const button = await screen.findByRole("button", { name: "Publish now" });
      vi.useFakeTimers();
      fireEvent.click(button);
      await tick(1);
      expect(window.sessionStorage).toHaveLength(1);

      const client = new QueryClient();

      return function reader(id: string) {
        return (
          <QueryClientProvider client={client}>
            <OpenDocumentId value={id}>
              <Editor />
            </OpenDocumentId>
          </QueryClientProvider>
        );
      };
    };

    it.each(["repeated publish", "publication state"])(
      "never says that nothing was saved when the organization changed before the %s",
      async (first) => {
        await publishOnce();
        answers.heads = () => refused(409, "scope_mismatch");
        answers.publish = () => refused(409, "scope_mismatch");

        if (first === "publication state") {
          window.dispatchEvent(new Event("visibilitychange"));
        }

        await tick(800);
        const notice = screen.getByRole("alertdialog").textContent;
        expect(notice).toContain("another organization");
        expect(notice).toContain(
          "If you just published something, go back to that organization to check it.",
        );
        expect(notice).toContain("changes here can't be saved");
        expect(notice).not.toContain("nothing was saved");
        expect(screen.queryByText(unchecked)).toBeNull();
        expect(window.sessionStorage).toHaveLength(1);
      },
    );

    it.each([401, 403])(
      "leaves the explanation on screen when a %i takes the publish buttons away",
      async (status) => {
        await publishOnce();
        answers.publish = () => refused(status);
        answers.heads = () =>
          status === 401
            ? refused(401)
            : Response.json({ ...head, canPublish: false });
        await tick(800);
        expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
        expect(screen.queryByText(/nothing was saved/i)).toBeNull();
        await tick(60_000);
        expect(
          within(screen.getByRole("listitem")).getByText(unchecked),
        ).toBeTruthy();
        expect(spoken).toEqual([withDismiss(unchecked)]);
        expect(window.sessionStorage).toHaveLength(1);
      },
    );

    it.each([401, 403])(
      "checks the retained question when access returns after a %i",
      async (status) => {
        await publishOnce();
        answers.publish = () => refused(status);
        answers.heads = () =>
          status === 401
            ? refused(401)
            : Response.json({ ...head, canPublish: false });
        await tick(800);
        expect(screen.getByRole("listitem").textContent).toBe(
          withDismiss(unchecked),
        );
        answers.publish = () => Response.json(published);
        answers.heads = () => Response.json(head);
        window.dispatchEvent(new Event("visibilitychange"));
        await tick(100);
        expect(
          screen.getByText("Published", { selector: "span" }),
        ).toBeTruthy();
        await tick(1000);
        expect(screen.queryByRole("listitem")).toBeNull();
        expect(window.sessionStorage).toHaveLength(0);
      },
    );

    const askedPaths = () =>
      fetchMock.mock.calls.flatMap(([url]) => {
        const { pathname } = new URL(
          z.string().parse(url),
          window.location.href,
        );

        return pathname.endsWith("/heads") ? [] : [pathname];
      });

    it("only asks about the same publication when the sign-in is back at once", async () => {
      await publishOnce();
      answers.publish = () => refused(401);
      await tick(800);
      expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
      fetchMock.mockClear();
      answers.publish = () => Response.json(published);
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await tick(1000);
      await tick(1000);
      expect(screen.getByText("Published", { selector: "span" })).toBeTruthy();
      expect(screen.queryByRole("listitem")).toBeNull();
      expect(window.sessionStorage).toHaveLength(0);
      expect(askedPaths()).toEqual([
        "/web-studio/api/web-studio/publish-result",
      ]);
    });

    it("explains the same refusal again each time somebody tries again", async () => {
      await publishOnce();
      answers.publish = () => refused(401);
      await tick(800);
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await tick(1000);
      await tick(1000);
      expect(spoken).toEqual([withDismiss(unchecked), withDismiss(unchecked)]);
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
    });

    it.each([
      {
        status: 401,
        name: "Check again",
        change: "the next check gets no answer",
      },
      {
        status: 403,
        name: "Check again",
        change: "the right to publish is back",
      },
    ] as const)(
      "drops the explanation for a $status and shows “$name” when $change",
      async ({ status, name }) => {
        await publishOnce();
        answers.publish = () => refused(status);
        answers.heads = () =>
          status === 401
            ? refused(401)
            : Response.json({ ...head, canPublish: false });
        await tick(800);
        expect(screen.getByRole("listitem")).toBeTruthy();
        answers.publish = () => refused(503);
        answers.heads = () => Response.json(head);
        window.dispatchEvent(new Event("visibilitychange"));
        await tick(1000);
        await tick(1000);
        expect(screen.getByRole("button", { name })).toBeTruthy();
        expect(screen.queryByRole("listitem")).toBeNull();
      },
    );

    it("takes the explanation away with the page it is about", async () => {
      const reader = await publishOnce();
      answers.publish = () => refused(403);
      answers.heads = () => Response.json({ ...head, canPublish: false });
      await tick(800);
      expect(screen.getByRole("listitem")).toBeTruthy();
      const drawer = render(reader(ASSET_ID));
      await tick(1000);
      expect(screen.getByText(unchecked)).toBeTruthy();
      drawer.unmount();
      await tick(1000);
      await tick(1000);
      expect(screen.getByText(unchecked)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "All pages" }));
      await tick(1000);
      await tick(1000);
      expect(screen.queryByRole("listitem")).toBeNull();
    });

    it("keeps both editors' explanations until each leaves its document", async () => {
      const reader = await publishOnce();
      answers.publish = () => refused(403);
      answers.heads = () => Response.json({ ...head, canPublish: false });
      await tick(800);
      expect(screen.getByText(unchecked)).toBeTruthy();

      window.sessionStorage.setItem(
        `web-studio-confirmation:first:${SITE_ID}:page:${ASSET_ID}:en`,
        JSON.stringify({
          requestKey: VER_ID,
          time: Date.now(),
          withdrawal: false,
        }),
      );
      answers.heads = () => Response.json(head);
      answers.publish = () => refused(409);
      const drawer = render(reader(ASSET_ID), { reactStrictMode: true });
      await tick(1000);
      await tick(1000);
      expect(screen.getByText(/couldn't match this confirmation/)).toBeTruthy();
      expect(screen.getByText(unchecked)).toBeTruthy();

      drawer.rerender(reader(VER_ID));
      await tick(1000);
      await tick(1000);
      expect(screen.queryByText(/couldn't match this confirmation/)).toBeNull();
      expect(screen.getByText(unchecked)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "All pages" }));
      await tick(1000);
      await tick(1000);
      expect(screen.queryByRole("listitem")).toBeNull();
    });
  });

  it("replaces an earlier explanation with the refusal of the next publication", async () => {
    await checkFromReload(400);
    expect(screen.getByRole("listitem")).toBeTruthy();
    fetchMock.mockResolvedValue(
      Response.json({ code: "live_release_changed" }, { status: 409 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish now" }));
    await tick(1000);
    await tick(1000);
    expect(screen.getByText("Publishing could not finish")).toBeTruthy();
    expect(screen.queryByText(/check this confirmation/)).toBeNull();
  });

  it.each([
    [401, "automatic"],
    [403, "automatic"],
    [401, "manual"],
    [403, "manual"],
  ] as const)(
    "does not deny an earlier publication on a %i during %s recovery",
    async (status, recovery) => {
      const { button } = await start();
      render(<Toaster />);
      fetchMock.mockRejectedValue(new TypeError("offline"));
      fireEvent.click(button);
      await tick(recovery === "automatic" ? 1 : 5500);
      fetchMock.mockReset().mockResolvedValueOnce(refused(status));

      if (recovery === "manual") {
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      }

      await tick(1000);
      expect(
        screen.queryByText(/could not finish|nothing was saved/i),
      ).toBeNull();
      expect(screen.getByText(unchecked)).toBeTruthy();
      expect(onAccessDenied).toHaveBeenCalledOnce();
      expect(window.sessionStorage).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(spoken).toEqual([
        ...(recovery === "manual" ? [noAnswer.publish] : []),
        withDismiss(unchecked),
      ]);
    },
  );

  it.each([
    [409, "scope_mismatch", "automatic"],
    [409, "scope_mismatch", "manual"],
    [409, "scope_mismatch", "lookup"],
    [401, "no_session", "manual"],
    [403, "no_selection", "manual"],
  ] as const)(
    "leaves a %i for %s to Web Studio's own notice and keeps the question during %s recovery",
    async (status, reason, recovery) => {
      const { button, unmount } = await start();
      render(<Toaster />);
      fetchMock.mockRejectedValue(new TypeError("offline"));
      fireEvent.click(button);
      await tick(recovery === "automatic" ? 1 : 5500);
      fetchMock.mockReset().mockResolvedValueOnce(refused(status, reason));

      if (recovery === "manual") {
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      } else if (recovery === "lookup") {
        unmount();
        render(editor());
      }

      await tick(1000);
      expect(
        screen.queryByText(
          /could not finish|nothing was saved|couldn't check/i,
        ),
      ).toBeNull();
      expect(window.sessionStorage).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(onChanged).toHaveBeenCalledOnce();
    },
  );

  it("still reports a definite expired confirmation after an unanswered publish", async () => {
    const { button } = await start();

    const message =
      "This confirmation expired. Review your latest save and confirm again.";

    fetchMock
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(
        Response.json(
          { code: "intent_expired", error: message },
          { status: 409 },
        ),
      );
    fireEvent.click(button);
    await tick(501);
    expect(screen.getByText(message)).toBeTruthy();
    expect(window.sessionStorage).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("checks a repeated withdrawal after Try again and reports the newer release", async () => {
    const button = await startWithdrawal();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    fireEvent.click(button);
    await tick(5500);

    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
          alreadyWithdrawn: true,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
          replaced: true,
        }),
      );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tick(1);
    expect(
      screen.getByText("Withdrawn. A newer version was published afterwards."),
    ).toBeTruthy();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
      "/web-studio/api/web-studio/publish-result",
    );
  });

  it("repeats a withdrawal with its original reason in memory only", async () => {
    const button = await startWithdrawal();
    fetchMock
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(
        Response.json({ status: "withdrawn", withdrawnReleaseId: ASSET_ID }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "withdrawn",
          withdrawnReleaseId: ASSET_ID,
          replaced: false,
        }),
      );
    fireEvent.click(button);
    await tick(1);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(
      "Family request",
    );
    await tick(500);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      fetchMock.mock.calls[1]?.[1]?.body,
    );
    expect(onChanged).toHaveBeenCalledOnce();
    expect(screen.getByText("Withdrawn")).toBeTruthy();
  });
});

describe("AL-2680 publish, withdraw, contain and default reach UI controls", () => {
  it("DocumentPublishControls hides actions without canPublish, publishes with reach, and withdraws with required reason", async () => {
    const onChanged = vi.fn<() => void>();

    const { rerender } = render(
      <StandalonePublishControls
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
      <StandalonePublishControls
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
          plannedPath: "/about",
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
      name: /Withdraw from the website/i,
    });

    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(within(withdrawDialog).getByLabelText("Reason"), {
      target: { value: "Campaign ended" },
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          status: "withdrawn",
          withdrawnReleaseId: "77777777-7777-4777-8777-777777777777",
        },
        200,
      ),
    );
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
    fetchMock.mockResolvedValueOnce(
      Response.json({
        intentId: VER_ID,
        pageReleaseId: ASSET_ID,
        navigationReleaseId: NAV_ID,
      }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Publish now" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(
      JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      expected: { pageReleaseId: null, navigationReleaseId: ASSET_ID },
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
        replacedMenuPaths,
        formSection,
      }: {
        docKind?: "page" | "navigation";
        hiddenPagePaths?: string[];
        replacedMenuPaths?: string[];
        formSection?: number;
      } = {},
    ) => {
      render(
        <StandalonePublishControls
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
            formSection,
            hiddenPagePaths,
            replacedMenuPaths,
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

    it("keeps a page with a form in draft and gives staff a way back to the section", async () => {
      const dialog = await openDialog(undefined, undefined, { formSection: 0 });
      expect(
        within(dialog).getByText(
          /This page has a form that can't receive messages yet/,
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Go to form" }),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Publish now" }),
      ).toHaveProperty("disabled", true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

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
        "This page links to /about/team, which isn’t published. Visitors will see “Page not found” there. Publish that page or change the link.",
      ],
      [
        ["/give/special"],
        "This page links to /give/special. No page can have that address, so visitors will see “Page not found” there. Change the link.",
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

    it.each([
      [
        ["/camp"],
        "The link to /camp won’t show in this menu until that page is published again. Publish it or link to another page.",
      ],
      [
        ["/camp", "/team"],
        "The links to /camp and /team won’t show in this menu until those pages are published again. Publish them or link to other pages.",
      ],
    ] as const)(
      "explains why a menu omits replaced pages %j",
      async (paths, message) => {
        const dialog = await openDialog([], false, {
          docKind: "navigation",
          replacedMenuPaths: [...paths],
        });

        expect(within(dialog).getByRole("alert").textContent).toBe(message);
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
        "This menu links to /give, which isn’t published. Visitors can’t open it from this menu. Change the link or publish that page. It also links to /help. No page can have that address, so visitors will see “Page not found” there. Change the link. We couldn’t check every link on this menu, so check the others after you publish.",
        "This menu links to /team, which is published but not showing to visitors, so they can’t open it from this menu. Open that page in Web Studio to see why, or change the link.",
        "This menu links to “Support our ministry” on the home page, but no gift to the organization can be made there right now. Check that the home page is published, an organization fund is open and giving is set up, or change the link.",
      ]);
      cleanup();

      const several = await openDialog(["/About", "/give"], false, {
        docKind: "navigation",
        hiddenPagePaths: ["/news", "/team"],
      });

      expect(
        within(several)
          .getAllByRole("alert")
          .map((alert) => alert.textContent),
      ).toEqual([
        "This menu links to /About and /give, which aren’t published. Visitors can’t open them from this menu. Change the links or publish those pages. Page addresses have no capital letters, so write /about.",
        "This menu links to /news and /team, which are published but not showing to visitors, so they can’t open them from this menu. Open those pages in Web Studio to see why, or change the links.",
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

      expect(
        releaseHeadPayload.parse({ ...answer, replacedMenuPaths: ["/camp"] }),
      ).toMatchObject({
        replacedMenuPaths: ["/camp"],
      });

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
      <StandalonePublishControls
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
      name: /Withdraw from the website/i,
    });

    expect(within(dialog).queryByText(/newer version/i)).toBeNull();

    const moved = "79999999-9999-4999-8999-999999999999";
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: "not_withdrawn", movedToReleaseId: moved }, 200),
    );
    await act(async () => rerender(controls(moved, 2)));
    expect(within(dialog).queryByText(/newer version/i)).toBeNull();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/web-studio/api/web-studio/publish-result",
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain(RELEASE_N);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: "not_withdrawn" }, 200),
    );
    rerender(controls(RELEASE_N1, 3));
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
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const withdrawal = fetchMock.mock.calls[2];
    assert.isDefined(withdrawal);
    const [, init] = withdrawal;
    expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({
      expectedReleaseId: RELEASE_N,
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(
      screen.getByRole("dialog", { name: /Withdraw from the website/i }),
    ).toBe(dialog);
  });

  it("3b publish help: before a publish is confirmed, the dialog states what the name check refuses and what it does not catch, and the confirm button is described by it", async () => {
    render(
      <StandalonePublishControls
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
      <StandalonePublishControls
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
      expect.objectContaining({ method: "POST" }),
    );

    const choice = z
      .looseObject({ requestKey: z.guid() })
      .parse(JSON.parse(z.string().parse(fetchMock.mock.calls[0]?.[1]?.body)));

    expect(choice).toMatchObject({
      siteId: SITE_ID,
      locale: "en",
      reach: "listed",
      navigation: { docId: NAV_ID, updatedAt: "2026-12-01T06:00:00.000Z" },

      expected: { pageReleaseId: null, navigationReleaseId: null },
    });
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

  it("contains a picture with a reason of the usual length while the limit for reasons is broken", async () => {
    setLimitForTest("picture.reasonCharacters", 0);
    const onContained = vi.fn<() => void>();
    render(
      <MediaContainButton
        id={ASSET_ID}
        label="Field photo"
        onContained={onContained}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Contain image" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    typeInto(dialog.getByLabelText("Reason"), "r".repeat(501));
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
    fireEvent.click(dialog.getByRole("button", { name: "Contain now" }));
    await waitFor(() => expect(onContained).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ assetId: ASSET_ID, reason: "r".repeat(500) }),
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
        isHeld: false,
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
          plannedPath: path,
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
        isHeld: false,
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
      plannedPath: "/about",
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
      const [publishNotice] = useState(createPublishNotice);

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
                    publishNotice={publishNotice}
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
                    onCheckAddress={vi.fn<
                      DocumentPublishControlsProps["onCheckAddress"]
                    >()}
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
      name: /Withdraw from the website/i,
    });

    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.change(within(withdrawDialog).getByLabelText("Reason"), {
      target: { value: "Seasonal campaign ended" },
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          status: "withdrawn",
          withdrawnReleaseId: "77777777-7777-4777-8777-777777777777",
        },
        200,
      ),
    );
    fireEvent.click(
      within(withdrawDialog).getByRole("button", { name: "Withdraw now" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(3));
    expect(editorSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    const withdrawDialogAgain = await screen.findByRole("dialog", {
      name: /Withdraw from the website/i,
    });

    fireEvent.change(within(withdrawDialogAgain).getByLabelText("Reason"), {
      target: { value: "Submitted by Enter" },
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          status: "withdrawn",
          withdrawnReleaseId: "77777777-7777-4777-8777-777777777777",
        },
        200,
      ),
    );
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

  describe("AL-1354 page branch review in publish dialog", () => {
    const DIGEST_A = "a".repeat(64);
    const DIGEST_B = "b".repeat(64);

    const branchPublishBodySchema = z.object({
      branchDigest: z.string(),
      requestKey: z.string(),
    });

    function livePageProps({
      onCheckAddress = vi.fn<DocumentPublishControlsProps["onCheckAddress"]>(),
      browserParent,
      serverParent,
      plannedPath = "/who-we-are",
      addressBlockingMessage,
      orgDefaultReach = "listed",
      status = "live",
      addressChanging = true,
      oldLinksCanFollow = true,
    }: {
      onCheckAddress?: DocumentPublishControlsProps["onCheckAddress"];
      browserParent?: string;
      serverParent?: string;
      plannedPath?: string | null;
      addressBlockingMessage?: string;
      orgDefaultReach?: "listed" | "link_only" | null;
      status?: "live" | "withdrawn";
      addressChanging?: boolean;
      oldLinksCanFollow?: boolean;
    } = {}) {
      return (
        <StandalonePublishControls
          headAvailable
          apiRoute="/web-studio/api"
          docKind="page"
          docId={DOC_ID}
          siteId={SITE_ID}
          locale="en"
          latestVersionId={VER_ID}
          navigationUpdatedAt={null}
          pageUpdatedAt="2026-12-01T07:00:00.000Z"
          modified={false}
          parentBlockingMessage={browserParent ?? null}
          headState={releaseHeadPayload.parse({
            parentBlockingMessage: serverParent,
            addressBlockingMessage,
            siteHost: "hope.example",
            canPublish: true,
            orgDefaultReach,
            latestVersionId: VER_ID,
            latestVersionUpdatedAt: "2026-12-01T07:00:00.000Z",
            confirmationScope: "branch-scope",
            addressChanging,
            plannedPath: plannedPath ?? undefined,
            oldLinksCanFollow,
            head: {
              id: VER_ID,
              status,
              path: status === "live" ? "/about" : null,
              releaseId: status === "live" ? ASSET_ID : null,
              headRevision: 2,
              reach: status === "live" ? "listed" : null,
              sourceVersionId: VER_ID,
              sourceUpdatedAt: "2026-12-01T07:00:00.000Z",
              withdrawalCause: status === "withdrawn" ? "manual" : null,
              publishedAt: "2026-12-01T07:00:00.000Z",
              updatedAt: "2026-12-01T07:00:00.000Z",
            },
            siteNavigations: [],
          })}
          onCheckAddress={onCheckAddress}
          onChanged={vi.fn<() => void>()}
        />
      );
    }

    it("says nothing about an address change or old links when plannedPath is absent", async () => {
      render(
        livePageProps({
          plannedPath: null,
          addressChanging: true,
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      expect(dialog.textContent).not.toContain(
        "Old links will keep working automatically.",
      );
      expect(dialog.textContent).not.toContain(
        "Old links to this page will stop working.",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("withholds old-links claims until a reach is chosen when no organization default is set", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 0,
          matches: 0,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_A,
          rows: [],
        }),
      );

      render(livePageProps({ orgDefaultReach: null }));
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      expect(dialog.textContent).not.toContain(
        "Old links will keep working automatically.",
      );
      expect(dialog.textContent).not.toContain(
        "Old links to this page will stop working.",
      );

      fireEvent.click(
        within(dialog).getByRole("radio", { name: /^Link only/ }),
      );
      expect(dialog.textContent).toContain(
        "Old links to this page will stop working.",
      );

      fireEvent.click(within(dialog).getByRole("radio", { name: /^Listed/ }));
      expect(dialog.textContent).toContain(
        "Old links will keep working automatically.",
      );
    });

    const largeReview = {
      path: "/who-we-are",
      count: 251,
      matches: 251,
      blockerCount: 0,
      tooLarge: false,
      digest: DIGEST_B,
      search: "story",
      offset: 0,
      rows: [
        {
          pageId: DOC_ID,
          title: "New story",
          oldPath: "/about/new",
          newPath: "/who-we-are/new",
          blocker: null,
        },
      ],
    };

    it("keeps the search focused and the list available when a batch fails", async () => {
      const batch = Promise.withResolvers<Response>();

      fetchMock
        .mockResolvedValueOnce(Response.json({ ...largeReview, prepared: 250 }))
        .mockReturnValueOnce(batch.promise);

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      const search = await dialog.findByRole("textbox", {
        name: "Search affected pages",
      });

      const link = dialog.getByRole("link", { name: "New story" });
      search.focus();
      batch.reject(new TypeError("Interrupted"));
      await dialog.findByRole("button", { name: "Check again" });
      expect(document.activeElement).toBe(search);
      expect(search).toHaveProperty("value", "story");
      expect(dialog.getByRole("link", { name: "New story" })).toBe(link);
      expect(
        dialog.getByRole("button", { name: /Publish and change/ }),
      ).toHaveProperty("disabled", true);
    });

    it("keeps the list, the search and the focus when a search can't be read, and says that the list is older", async () => {
      const ready = { ...largeReview, matches: 201, prepared: 251 };

      fetchMock
        .mockResolvedValueOnce(Response.json({ ...ready, offset: 100 }))
        .mockRejectedValueOnce(new TypeError("Interrupted"))
        .mockResolvedValueOnce(
          Response.json({
            ...ready,
            matches: 1,
            rows: [{ ...largeReview.rows[0], title: "New start" }],
          }),
        )
        .mockResolvedValueOnce(Response.json({ prepared: 251 }));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      const search = await dialog.findByRole("textbox", {
        name: "Search affected pages",
      });

      const link = dialog.getByRole("link", { name: "New story" });
      search.focus();
      fireEvent.change(search, { target: { value: "new" } });
      const retry = await dialog.findByRole("button", { name: "Check again" });
      expect(document.activeElement).toBe(search);
      expect(search).toHaveProperty("value", "new");
      expect(dialog.getByRole("link", { name: "New story" })).toBe(link);
      expect(dialog.getByText("Showing 101–101 of 201 pages")).toBeTruthy();
      expect(dialog.getByText("251 of 251 pages are prepared.")).toBeTruthy();
      expect(dialog.getByRole("alert").textContent).toContain(
        "Your newest search couldn’t be read. This list is from before it.",
      );
      expect(
        dialog
          .getByRole("button", { name: "Previous" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(dialog.getByRole("button", { name: /^Publish/ })).toHaveProperty(
        "disabled",
        true,
      );

      fireEvent.click(retry);
      await dialog.findByRole("link", { name: "New start" });
      expect(dialog.queryByText(/newest search/)).toBeNull();

      const again = new URL(
        fetchCallUrl(fetchMock.mock.calls[2]?.[0] ?? ""),
        "https://hope.example",
      );

      expect(again.searchParams.get("search")).toBe("new");
      expect(again.searchParams.get("offset")).toBe("0");
      expect(again.searchParams.get("prepares")).toBe("1");
    });

    it("drops invalid progress and rows but keeps the typed search while checking a changed move again", async () => {
      const fresh = Promise.withResolvers<Response>();
      const ready = { ...largeReview, prepared: 251, offset: 100 };

      const changed = {
        ...largeReview,
        digest: DIGEST_A,
        search: "",
        prepared: 0,
      };

      fetchMock
        .mockResolvedValueOnce(Response.json(ready))
        .mockRejectedValueOnce(new TypeError("offline"))
        .mockResolvedValueOnce(Response.json(changed))
        .mockReturnValueOnce(fresh.promise)
        .mockResolvedValueOnce(Response.json({ prepared: 251 }));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      const search = await dialog.findByRole("textbox", {
        name: "Search affected pages",
      });

      expect(search).toHaveProperty("value", "story");
      fireEvent.change(search, { target: { value: "new" } });
      const retry = await dialog.findByRole("button", { name: "Check again" });
      expect(dialog.getByText("251 of 251 pages are prepared.")).toBeTruthy();
      retry.focus();
      fireEvent.click(retry);
      await dialog.findByText(/The website changed while you were looking/);
      expect.soft(dialog.queryAllByText(/251/)).toHaveLength(0);
      expect.soft(dialog.queryByRole("link", { name: "New story" })).toBeNull();
      expect.soft(dialog.queryByText(/This list is from before/)).toBeNull();
      expect
        .soft(dialog.queryByText(/No pages match|No moving pages/))
        .toBeNull();
      expect
        .soft(dialog.queryByText("Checking pages below this one…"))
        .toBeTruthy();
      expect.soft(search).toHaveProperty("value", "new");
      expect(
        dialog.getByRole("textbox", { name: "Search affected pages" }),
      ).toBe(search);
      expect(document.activeElement).toBe(retry);
      expect(retry.textContent).toBe("Checking…");
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      const publish = dialog.getByRole("button", { name: /^Publish/ });
      expect(publish).toHaveProperty("disabled", true);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

      const read = new URL(
        fetchCallUrl(fetchMock.mock.calls[3]?.[0] ?? ""),
        "https://hope.example",
      );

      expect.soft(read.searchParams.get("search")).toBe("new");
      expect(read.searchParams.get("offset")).toBe("0");
      search.focus();

      fresh.resolve(
        Response.json({
          ...changed,
          matches: 1,
          rows: [{ ...largeReview.rows[0], title: "New start" }],
        }),
      );

      await dialog.findByRole("link", { name: "New start" });
      await dialog.findByText("All pages are ready to publish.");
      expect(document.activeElement).toBe(search);
      expect(search).toHaveProperty("value", "new");
      expect(publish).toHaveProperty("disabled", false);
      expect(
        JSON.parse(z.string().parse(fetchMock.mock.calls[4]?.[1]?.body)),
      ).toMatchObject({ search: "new", offset: 0, digest: DIGEST_A });
    });

    it("keeps Publish available when only saving the new search fails", async () => {
      const ready = { ...largeReview, prepared: 251 };

      fetchMock
        .mockResolvedValueOnce(Response.json(ready))
        .mockResolvedValueOnce(Response.json(ready))
        .mockRejectedValueOnce(new TypeError("Interrupted"));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      const search = await dialog.findByRole("textbox", {
        name: "Search affected pages",
      });

      search.focus();
      fireEvent.change(search, { target: { value: "new" } });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(document.activeElement).toBe(search);
      expect(dialog.queryByRole("button", { name: "Check again" })).toBeNull();
      expect(dialog.getByRole("link", { name: "New story" })).toBeTruthy();
      expect(
        dialog.getByRole("button", { name: /Publish and change/ }),
      ).toHaveProperty("disabled", false);
    });

    it("announces readiness once when a search interrupts the final batch", async ({
      onTestFinished,
    }) => {
      const pending = Promise.withResolvers<Response>();
      const ready = { ...largeReview, prepared: 251 };
      const message = "All pages are ready to publish.";
      const heard = observeAnnouncements();
      onTestFinished(heard.disconnect);

      fetchMock
        .mockResolvedValueOnce(Response.json({ ...largeReview, prepared: 250 }))
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(Response.json(ready))
        .mockResolvedValueOnce(Response.json({ prepared: 251 }))
        .mockResolvedValueOnce(Response.json({ ...ready, search: "new" }))
        .mockResolvedValueOnce(Response.json({ prepared: 251 }));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      const search = await dialog.findByRole("textbox", {
        name: "Search affected pages",
      });

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      fireEvent.change(search, { target: { value: "new" } });
      await dialog.findByText(message);
      pending.resolve(Response.json({ prepared: 251 }));

      await waitFor(() => expect(heard.messages).toContain(message), {
        timeout: 4000,
      });

      fireEvent.change(search, { target: { value: "letter" } });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6));
      expect(heard.messages.filter((text) => text === message)).toEqual([
        message,
      ]);
    });

    it("announces a changed review and keeps the new list open after an interrupted batch", async () => {
      const review = { ...largeReview, search: "" };

      fetchMock
        .mockResolvedValueOnce(
          Response.json({ ...review, changed: true, prepared: 0 }),
        )
        .mockRejectedValueOnce(new TypeError("Interrupted"))
        .mockResolvedValueOnce(Response.json({ ...review, prepared: 250 }))
        .mockResolvedValueOnce(Response.json({ prepared: 251 }));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const retry = await dialog.findByRole("button", { name: "Check again" });
      expect(dialog.getByText("Review the updated addresses")).toBeTruthy();
      expect(
        dialog.getByRole<HTMLButtonElement>("button", {
          name: /Publish and change|Publish now/,
        }).disabled,
      ).toBe(true);
      fireEvent.click(retry);
      await dialog.findByText("All pages are ready to publish.");
      expect(dialog.getByRole("link", { name: "New story" })).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock.mock.calls[3]?.[1]?.body).toContain('"prepared":250');
    });

    it("resumes preparation and the saved search without moving focus or allowing an early confirmation", async ({
      onTestFinished,
    }) => {
      setLimitForTest("publish.branchRequestTime", 8675);
      const timeouts = vi.spyOn(AbortSignal, "timeout");
      onTestFinished(() => timeouts.mockRestore());
      const finish = Promise.withResolvers<Response>();

      fetchMock
        .mockResolvedValueOnce(
          Response.json({
            path: "/who-we-are",
            rootBlocker: null,
            count: 2000,
            matches: 201,
            blockerCount: 0,
            tooLarge: false,
            digest: DIGEST_A,
            prepared: 1750,
            search: "story",
            offset: 100,
            rows: [
              {
                pageId: DOC_ID,
                title: "Story 101",
                oldPath: "/about/story-101",
                newPath: "/who-we-are/story-101",
                blocker: null,
              },
            ],
          }),
        )
        .mockReturnValueOnce(finish.promise);

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      await dialog.findByText(/Preparing 1,750 of 2,000 pages/);
      expect(timeouts).toHaveBeenLastCalledWith(8675);

      const search = dialog.getByRole<HTMLInputElement>("textbox", {
        name: "Search affected pages",
      });

      expect(search.value).toBe("story");
      expect(dialog.getByText(/Showing 101/)).toBeTruthy();

      const submit = dialog.getByRole<HTMLButtonElement>("button", {
        name: /Publish and change/,
      });

      expect(submit.disabled).toBe(true);
      search.focus();

      await act(async () => {
        finish.resolve(Response.json({ prepared: 2000 }));
        await finish.promise;
      });

      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(document.activeElement).toBe(search);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("reviews moving descendants, supports View all with search and pagination, and sends branchDigest", async () => {
      const rows = Array.from({ length: 12 }, (_, index) => ({
        pageId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        title: `Child ${index + 1}`,
        oldPath: `/about/child-${index + 1}`,
        newPath: `/who-we-are/child-${index + 1}`,
        blocker: null,
      }));

      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 12,
          matches: 12,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_A,
          rows,
        }),
      );

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      await expect(
        within(dialog).findByText("12 pages below it move with it"),
      ).resolves.toBeTruthy();

      expect(within(dialog).getByText("Child 1")).toBeTruthy();
      expect(within(dialog).getByText("Child 5")).toBeTruthy();
      expect(within(dialog).queryByText("Child 6")).toBeNull();

      const submit = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Publish and change 13 addresses",
      });

      expect(submit.disabled).toBe(false);

      fireEvent.click(within(dialog).getByRole("button", { name: "View all" }));
      expect(within(dialog).getByText("Child 12")).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 12,
          matches: 1,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_A,
          rows: [rows[11]],
        }),
      );

      const search = within(dialog).getByRole("textbox", {
        name: "Search affected pages",
      });

      search.focus();
      expect(submit.disabled).toBe(false);
      expect(fireEvent.keyDown(search, { key: "Enter", code: "Enter" })).toBe(
        false,
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(
        fetchMock.mock.calls.some(([url]) =>
          fetchCallUrl(url).includes("/web-studio/publish"),
        ),
      ).toBe(false);

      fireEvent.change(search, { target: { value: "Child 12" } });

      await waitFor(() =>
        expect(within(dialog).queryByText("Child 1")).toBeNull(),
      );
      expect(within(dialog).getByText("Child 12")).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        Response.json({
          intentId: VER_ID,
          pageReleaseId: ASSET_ID,
          alreadyFulfilled: false,
        }),
      );

      fireEvent.click(submit);

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([url]) =>
            fetchCallUrl(url).includes("/web-studio/publish"),
          ),
        ).toBe(true),
      );

      const publishCall = fetchMock.mock.calls.find(([url]) =>
        fetchCallUrl(url).includes("/web-studio/publish"),
      );

      expect(
        JSON.parse(z.string().parse(publishCall?.[1]?.body)),
      ).toMatchObject({
        branchDigest: DIGEST_A,
      });
    });

    function reviewAnswer({
      digest = DIGEST_A,
      title = "Team",
      path = "/who-we-are",
      count = 101,
    } = {}) {
      return Response.json({
        path,
        rootBlocker: null,
        count,
        matches: count,
        blockerCount: 0,
        tooLarge: false,
        digest,
        rows:
          count === 0
            ? []
            : [
                {
                  pageId: "88888888-8888-4888-8888-888888888888",
                  title,
                  oldPath: "/about/team",
                  newPath: `${path}/team`,
                  blocker: null,
                },
              ],
      });
    }

    it("shows a refused address without offering to check it again", async () => {
      const message = "This web address is reserved. Publish “Giving” first.";

      render(
        livePageProps({ plannedPath: null, addressBlockingMessage: message }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      expect(dialog.getByText(message)).toBeTruthy();
      expect(dialog.queryByText(/couldn’t check/)).toBeNull();
      expect(
        dialog.queryByRole("button", { name: /^(Try|Check) again$/ }),
      ).toBeNull();
      expect(
        dialog.getByRole("button", { name: "Publish now" }),
      ).toHaveProperty("disabled", true);
    });

    it("keeps focus while checking and announces another failed address check", async () => {
      const pending = Promise.withResolvers<{ isError: boolean }>();
      const onCheckAddress = vi.fn(() => pending.promise);

      render(livePageProps({ plannedPath: null, onCheckAddress }));
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const failure = dialog.getByRole("alert");
      const retry = dialog.getByRole("button", { name: /^(Try|Check) again$/ });
      retry.focus();
      fireEvent.click(retry);

      expect(dialog.getByRole("status").textContent).toBe("Checking…");
      expect(dialog.getByRole("button", { name: "Checking…" })).toBe(retry);
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);
      expect(onCheckAddress).toHaveBeenCalledOnce();

      pending.resolve({ isError: false });
      await dialog.findByRole("button", { name: "Check again" });
      const repeated = dialog.getByRole("alert");
      expect(repeated).not.toBe(failure);
      expect(repeated.textContent).toContain(
        "We couldn’t check this page’s web address.",
      );
      expect(document.activeElement).toBe(retry);
    });

    it.each(["live", "withdrawn"] as const)(
      "uses only the server’s parent message for a %s page",
      async (status) => {
        const props = {
          status,
          plannedPath: null,
          browserParent: "Publish “Old parent” first.",
        };

        const view = render(livePageProps(props));

        fireEvent.click(screen.getByRole("button", { name: "Publish" }));
        const dialog = within(await screen.findByRole("dialog"));

        expect(dialog.queryByText(props.browserParent)).toBeNull();
        expect(
          dialog.getByText("We couldn’t check this page’s web address."),
        ).toBeTruthy();
        expect(
          dialog.getByRole("button", { name: "Check again" }),
        ).toBeTruthy();

        const serverParent = "Publish “Current parent” first.";
        view.rerender(livePageProps({ ...props, serverParent }));
        expect(dialog.getByText(serverParent)).toBeTruthy();
        expect(
          dialog.queryByRole("button", { name: "Check again" }),
        ).toBeNull();
        expect(
          dialog.getByRole("button", { name: "Publish now" }),
        ).toHaveProperty("disabled", true);
      },
    );

    it.each(["live", "withdrawn"] as const)(
      "checks the address again before publishing a %s page",
      async (status) => {
        const onCheckAddress = vi.fn(async () => ({ isError: false }));

        const view = render(
          livePageProps({ status, plannedPath: null, onCheckAddress }),
        );

        fireEvent.click(screen.getByRole("button", { name: "Publish" }));
        const dialog = within(await screen.findByRole("dialog"));
        expect(
          dialog.getByText("We couldn’t check this page’s web address."),
        ).toBeTruthy();
        expect(
          dialog.getByRole("button", { name: "Publish now" }),
        ).toHaveProperty("disabled", true);
        const retry = dialog.getByRole("button", { name: "Check again" });
        retry.focus();
        fireEvent.click(retry);
        expect(onCheckAddress).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
        fetchMock.mockResolvedValueOnce(
          reviewAnswer({ title: "Recovered team", count: 1 }),
        );
        view.rerender(livePageProps({ status }));
        await dialog.findByText("Recovered team");
        expect(document.activeElement).toBe(
          dialog.getByRole("heading", { name: "Publish page" }),
        );
        expect(
          dialog.getByRole("button", { name: /^Publish and change/ }),
        ).toHaveProperty("disabled", false);
      },
    );

    async function openBranchList(count = 101) {
      fetchMock.mockResolvedValueOnce(reviewAnswer({ count }));
      const view = render(livePageProps());

      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      fireEvent.click(await dialog.findByRole("button", { name: "View all" }));

      const search = dialog.getByRole("textbox", {
        name: "Search affected pages",
      });

      return { view, dialog, search };
    }

    it("uses the profile for the branch search field and the next batch", async () => {
      setLimitForTest("publish.branchSearchCharacters", 9);
      setLimitForTest("publish.branchReviewRows", 40);
      const { dialog, search } = await openBranchList(75);
      expect(search).toHaveProperty("maxLength", 9);
      fetchMock.mockResolvedValueOnce(
        reviewAnswer({ title: "Next team", count: 75 }),
      );
      fireEvent.click(dialog.getByRole("button", { name: "Next" }));
      await dialog.findByText("Next team");
      expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("offset=40");
    });

    it("keeps typing and focus in one search field, ignores obsolete answers and blocks publishing until the current result arrives", async () => {
      const { dialog, search } = await openBranchList();
      const older = Promise.withResolvers<Response>();
      const latest = Promise.withResolvers<Response>();

      fetchMock
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(latest.promise);
      expect(document.activeElement).toBe(search);

      fireEvent.change(search, { target: { value: "T" } });
      fireEvent.change(search, { target: { value: "Te" } });
      expect(dialog.getByText("Updating list…")).toBeTruthy();
      expect(dialog.getByText("Team")).toBeTruthy();
      expect(
        dialog.getByRole<HTMLButtonElement>("button", {
          name: "Publish and change 102 addresses",
        }).disabled,
      ).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(z.string().parse(fetchMock.mock.calls[1]?.[0])).toContain(
        "search=Te",
      );

      fireEvent.change(search, { target: { value: "Tea" } });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      latest.resolve(reviewAnswer({ title: "Team members" }));
      await dialog.findByText("Team members");
      await act(async () => {
        older.resolve(
          reviewAnswer({ title: "Earlier result", digest: DIGEST_B }),
        );
        await older.promise;
      });
      expect(
        dialog.getByRole("textbox", { name: "Search affected pages" }),
      ).toBe(search);
      expect(document.activeElement).toBe(search);
      expect(dialog.getByText("Team members")).toBeTruthy();
      expect(
        dialog.getByRole<HTMLButtonElement>("button", {
          name: "Publish and change 102 addresses",
        }).disabled,
      ).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it.each(["Next", "search", "planned path"])(
      "starts the review again when the list changes during %s",
      async (action) => {
        const { view, dialog, search } = await openBranchList();
        const fresh = Promise.withResolvers<Response>();
        const path = action === "planned path" ? "/our-story" : "/who-we-are";

        fetchMock
          .mockResolvedValueOnce(
            reviewAnswer({ digest: DIGEST_B, title: "Unreviewed", path }),
          )
          .mockReturnValueOnce(fresh.promise);

        if (action === "Next") {
          fireEvent.click(dialog.getByRole("button", { name: "Next" }));
        } else if (action === "search") {
          fireEvent.change(search, { target: { value: "Board" } });
        } else {
          view.rerender(livePageProps({ plannedPath: path }));
        }

        await dialog.findByText(
          "The website changed while you were looking. Check the list again.",
        );
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

        const retry = new URL(
          z.string().parse(fetchMock.mock.calls[2]?.[0]),
          "https://hope.example",
        );

        expect(retry.searchParams.get("offset")).toBe("0");
        expect(retry.searchParams.has("search")).toBe(false);
        expect(retry.searchParams.get("prepares")).toBe("1");
        expect(dialog.queryByText("Unreviewed")).toBeNull();
        expect(
          dialog.queryByRole("textbox", { name: "Search affected pages" }),
        ).toBeNull();
        expect(
          dialog.getByRole<HTMLButtonElement>("button", { name: /^Publish/ })
            .disabled,
        ).toBe(true);
        fresh.resolve(
          reviewAnswer({ digest: DIGEST_B, title: "New start", path }),
        );
        await dialog.findByText("New start");
        expect(
          dialog.getByRole<HTMLButtonElement>("button", {
            name: "Publish and change 102 addresses",
          }).disabled,
        ).toBe(false);
        expect(
          fetchMock.mock.calls.every(([url]) =>
            fetchCallUrl(url).includes("/web-studio/page-branch?"),
          ),
        ).toBe(true);
      },
    );

    it("waits for a fresh answer when the search is cleared before the next result", async () => {
      const { dialog, search } = await openBranchList();
      const fresh = Promise.withResolvers<Response>();

      fetchMock.mockReturnValueOnce(fresh.promise);
      fireEvent.change(search, { target: { value: "T" } });
      fireEvent.change(search, { target: { value: "" } });

      const publish = dialog.getByRole<HTMLButtonElement>("button", {
        name: /^Publish/,
      });

      expect(publish.disabled).toBe(true);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      fresh.resolve(reviewAnswer({ title: "All rows" }));
      await dialog.findByText("All rows");
      expect(publish.disabled).toBe(false);
    });

    it("checks the original review after a failed page read and retry", async () => {
      const { dialog } = await openBranchList();

      fetchMock.mockRejectedValueOnce(new TypeError("offline"));
      fireEvent.click(dialog.getByRole("button", { name: "Next" }));
      const retry = await dialog.findByRole("button", { name: "Check again" });

      expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: /^Publish/ })
          .disabled,
      ).toBe(true);
      fetchMock
        .mockResolvedValueOnce(reviewAnswer({ digest: DIGEST_B }))
        .mockResolvedValueOnce(
          reviewAnswer({ digest: DIGEST_B, title: "Updated team" }),
        );
      fireEvent.click(retry);
      await dialog.findByText("Updated team");
      expect(
        dialog.getByText(
          "The website changed while you were looking. Check the list again.",
        ),
      ).toBeTruthy();
      expect(dialog.getByRole("button", { name: "View all" })).toBeTruthy();
    });

    it("retries an unknown publish with the same request and reviewed addresses even if the planned address changes", async () => {
      const { dialog, view } = await openBranchList();

      vi.useFakeTimers();

      try {
        fetchMock.mockRejectedValue(new TypeError("offline"));
        fireEvent.click(
          dialog.getByRole("button", {
            name: "Publish and change 102 addresses",
          }),
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5500);
        });
        const original = fetchMock.mock.calls[1]?.[1]?.body;

        expect(
          branchPublishBodySchema.parse(JSON.parse(z.string().parse(original)))
            .branchDigest,
        ).toBe(DIGEST_A);
        view.rerender(livePageProps({ plannedPath: "/our-story" }));
        const retry = dialog.getByRole("button", { name: "Try again" });

        fireEvent.click(retry);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5500);
        });

        const attempts = fetchMock.mock.calls.filter(([url]) =>
          fetchCallUrl(url).endsWith("/publish"),
        );

        expect(attempts).toHaveLength(8);

        for (const [, init] of attempts) {
          expect(init?.body).toBe(original);
        }

        expect(
          fetchMock.mock.calls.filter(([url]) =>
            fetchCallUrl(url).endsWith("/publish-result"),
          ),
        ).toHaveLength(2);
        expect(
          fetchMock.mock.calls.filter(([url]) =>
            fetchCallUrl(url).includes("/page-branch?"),
          ),
        ).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows this page’s current and new address even without moving children", async () => {
      fetchMock.mockResolvedValueOnce(reviewAnswer({ count: 0 }));
      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      await dialog.findByText("/who-we-are");
      expect(dialog.getByText("/about")).toBeTruthy();
    });

    it("blocks publish when descendants have blockers and links to each blocked page", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 2,
          matches: 2,
          blockerCount: 1,
          tooLarge: false,
          digest: DIGEST_A,
          rows: [
            {
              pageId: "99999999-9999-4999-8999-999999999999",
              title: "Blocked Team",
              oldPath: "/about/team",
              newPath: "/who-we-are/team",
              blocker: "“/who-we-are/team” is already reserved.",
            },
            {
              pageId: "88888888-8888-4888-8888-888888888888",
              title: "History",
              oldPath: "/about/history",
              newPath: "/who-we-are/history",
              blocker: null,
            },
          ],
        }),
      );

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      await expect(
        within(dialog).findByText("“/who-we-are/team” is already reserved."),
      ).resolves.toBeTruthy();

      const link = within(dialog).getByRole<HTMLAnchorElement>("link", {
        name: "Blocked Team",
      });

      expect(link.getAttribute("href")).toBe(
        "/web-studio/collections/pages/99999999-9999-4999-8999-999999999999",
      );

      const submit = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Publish and change 3 addresses",
      });

      expect(submit.disabled).toBe(true);
    });

    it("re-reads the branch list after 409 branch_changed and lets the user confirm again with a new digest", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 1,
          matches: 1,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_A,
          rows: [
            {
              pageId: "88888888-8888-4888-8888-888888888888",
              title: "Team",
              oldPath: "/about/team",
              newPath: "/who-we-are/team",
              blocker: null,
            },
          ],
        }),
      );

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      const firstSubmit = await within(dialog).findByRole<HTMLButtonElement>(
        "button",
        { name: "Publish and change 2 addresses" },
      );

      fetchMock.mockResolvedValueOnce(
        Response.json(
          {
            code: "branch_changed",
            error:
              "The website changed while you were looking. Check the list again.",
          },
          { status: 409 },
        ),
      );

      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 2,
          matches: 2,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_B,
          rows: [
            {
              pageId: "88888888-8888-4888-8888-888888888888",
              title: "Team",
              oldPath: "/about/team",
              newPath: "/who-we-are/team",
              blocker: null,
            },
            {
              pageId: "77777777-7777-4777-8777-777777777777",
              title: "Board",
              oldPath: "/about/board",
              newPath: "/who-we-are/board",
              blocker: null,
            },
          ],
        }),
      );

      fireEvent.click(firstSubmit);

      await expect(
        within(dialog).findByText(
          "The website changed while you were looking. Check the list again.",
        ),
      ).resolves.toBeTruthy();

      const secondSubmit = await within(dialog).findByRole<HTMLButtonElement>(
        "button",
        { name: "Publish and change 3 addresses" },
      );

      expect(secondSubmit.disabled).toBe(false);

      fetchMock.mockResolvedValueOnce(
        Response.json({
          intentId: VER_ID,
          pageReleaseId: ASSET_ID,
          alreadyFulfilled: false,
        }),
      );

      fireEvent.click(secondSubmit);

      await waitFor(() =>
        expect(
          fetchMock.mock.calls.filter(([url]) =>
            fetchCallUrl(url).includes("/web-studio/publish"),
          ),
        ).toHaveLength(2),
      );

      const publishCalls = fetchMock.mock.calls.filter(([url]) =>
        fetchCallUrl(url).includes("/web-studio/publish"),
      );

      const firstBody = branchPublishBodySchema.parse(
        JSON.parse(z.string().parse(publishCalls[0]?.[1]?.body)),
      );

      const secondBody = branchPublishBodySchema.parse(
        JSON.parse(z.string().parse(publishCalls[1]?.[1]?.body)),
      );

      expect(firstBody.branchDigest).toBe(DIGEST_A);
      expect(secondBody.branchDigest).toBe(DIGEST_B);
      expect(secondBody.requestKey).not.toBe(firstBody.requestKey);
    });

    it("reviews a withdrawn page returning to live so its live children move with it", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 1,
          matches: 1,
          blockerCount: 0,
          tooLarge: false,
          digest: DIGEST_A,
          rows: [
            {
              pageId: "88888888-8888-4888-8888-888888888888",
              title: "Team",
              oldPath: "/about/team",
              newPath: "/who-we-are/team",
              blocker: null,
            },
          ],
        }),
      );

      render(
        livePageProps({
          status: "withdrawn",
          addressChanging: false,
          plannedPath: "/who-we-are",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = await screen.findByRole("dialog");

      await expect(
        within(dialog).findByText("1 page below it moves with it"),
      ).resolves.toBeTruthy();

      expect(
        within(dialog).getByRole("button", {
          name: "Publish and change 2 addresses",
        }),
      ).toBeTruthy();
    });

    it("states a lower bound when the moving branch exceeds the server cap and explains how to fix blocked pages", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          path: "/who-we-are",
          rootBlocker: null,
          count: 1001,
          matches: 1001,
          blockerCount: 1,
          tooLarge: true,
          digest: DIGEST_A,
          rows: [
            {
              pageId: "99999999-9999-4999-8999-999999999999",
              title: "Blocked Team",
              oldPath: "/about/team",
              newPath: "/who-we-are/team",
              blocker: "This address is already in use or reserved.",
            },
          ],
        }),
      );

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      await dialog.findByText("More than 1,000 pages below it move with it");
      expect(
        dialog.getByText(
          "1 page can’t move yet. Open it, fix what its note says, publish it, then check again.",
        ),
      ).toBeTruthy();
      expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: /^Publish/ })
          .disabled,
      ).toBe(true);
    });

    it("keeps keyboard focus on Next while loading another page of >100 moving rows", async () => {
      const { dialog } = await openBranchList();
      const nextPage = Promise.withResolvers<Response>();

      fetchMock.mockReturnValueOnce(nextPage.promise);
      const nextButton = dialog.getByRole("button", { name: "Next" });

      nextButton.focus();
      fireEvent.click(nextButton);

      await dialog.findByText("Updating list…");
      expect(document.activeElement).toBe(nextButton);
      expect(nextButton.getAttribute("aria-disabled")).toBe("true");

      nextPage.resolve(reviewAnswer({ title: "Row 101" }));
      await dialog.findByText("Row 101");
      expect(document.activeElement).toBe(nextButton);
    });

    it("keeps the same part of the list when the next one can't be read, and lets Next ask for it again", async () => {
      const { dialog } = await openBranchList(150);
      const shown = "Showing 1–1 of 150 pages";
      const next = dialog.getByRole("button", { name: "Next" });
      expect(dialog.getByText(shown)).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        Response.json(
          { error: "Could not check the addresses. Try again." },
          { status: 503 },
        ),
      );
      next.focus();
      fireEvent.click(next);
      const failure = await dialog.findByText(/Could not check the addresses/);
      expect(document.activeElement).toBe(next);
      expect(failure.textContent).toContain(
        "That part of the list couldn’t be read. This is the part from before.",
      );
      expect(dialog.getByRole("link", { name: "Team" })).toBeTruthy();
      expect(dialog.getByText(shown)).toBeTruthy();

      fetchMock.mockResolvedValueOnce(
        reviewAnswer({ title: "Row 101", count: 150 }),
      );
      fireEvent.click(next);
      await dialog.findByRole("link", { name: "Row 101" });
      expect(dialog.getByText("Showing 101–101 of 150 pages")).toBeTruthy();
      expect(document.activeElement).toBe(next);
      expect(
        fetchMock.mock.calls
          .slice(1)
          .map(([url]) =>
            new URL(fetchCallUrl(url), "https://hope.example").searchParams.get(
              "offset",
            ),
          ),
      ).toEqual(["100", "100"]);
    });

    it("never says that nothing matches a search that couldn't be read", async () => {
      const { dialog, search } = await openBranchList();

      fetchMock
        .mockResolvedValueOnce(
          Response.json({
            path: "/who-we-are",
            rootBlocker: null,
            count: 101,
            matches: 0,
            blockerCount: 0,
            tooLarge: false,
            digest: DIGEST_A,
            rows: [],
          }),
        )
        .mockRejectedValueOnce(new TypeError("Interrupted"));
      fireEvent.change(search, { target: { value: "Choir" } });
      await dialog.findByText("No pages match “Choir”.");
      fireEvent.change(search, { target: { value: "Team" } });
      expect(dialog.queryByText("No pages match “Team”.")).toBeNull();
      await dialog.findByText(/Your newest search couldn’t be read/);
      expect(dialog.queryByText("No pages match “Team”.")).toBeNull();
      expect(dialog.getByText("No pages match “Choir”.")).toBeTruthy();
      expect(search).toHaveProperty("value", "Team");
    });

    it("keeps the focus while it checks the pages again, and announces another failure", async () => {
      const again = Promise.withResolvers<Response>();
      const ready = { ...largeReview, prepared: 251 };

      fetchMock
        .mockResolvedValueOnce(Response.json({ ...largeReview, prepared: 250 }))
        .mockRejectedValueOnce(new TypeError("Interrupted"))
        .mockReturnValueOnce(again.promise)
        .mockResolvedValueOnce(Response.json(ready));

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const retry = await dialog.findByRole("button", { name: "Check again" });
      const link = dialog.getByRole("link", { name: "New story" });
      const failure = dialog.getByRole("alert");
      retry.focus();
      fireEvent.click(retry);

      expect(document.activeElement).toBe(retry);
      expect(retry.textContent).toBe("Checking…");
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(dialog.getByRole("status").textContent).toBe("Checking…");
      expect(dialog.getByRole("link", { name: "New story" })).toBe(link);
      fireEvent.click(retry);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      again.reject(new TypeError("Interrupted"));
      await dialog.findByRole("button", { name: "Check again" });
      const repeated = dialog.getByRole("alert");
      expect(repeated).not.toBe(failure);
      expect(repeated.textContent).toContain(
        "We couldn’t check which pages move with this one.",
      );
      expect(document.activeElement).toBe(retry);

      fireEvent.click(retry);
      await dialog.findByText("All pages are ready to publish.");
      expect(dialog.queryByText("Couldn’t check moving pages")).toBeNull();
      expect(document.activeElement).toBe(
        dialog.getByRole("heading", { name: "Publish page" }),
      );
    });

    it("says how many pages are prepared once preparing stops, and why, between the search and the list", async () => {
      const again = Promise.withResolvers<Response>();

      const review = {
        ...largeReview,
        count: 2000,
        matches: 2000,
        prepared: 250,
      };

      fetchMock
        .mockResolvedValueOnce(Response.json(review))
        .mockRejectedValueOnce(new TypeError("Interrupted"))
        .mockReturnValueOnce(again.promise)
        .mockReturnValueOnce(Promise.withResolvers<Response>().promise);

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const retry = await dialog.findByRole("button", { name: "Check again" });
      const resting = "250 of 2,000 pages are prepared.";
      expect(dialog.queryByText(/^Preparing/)).toBeNull();
      expect(dialog.getByText(resting)).toBeTruthy();

      expect(
        dialog
          .getByRole("textbox", { name: "Search affected pages" })
          .compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        retry.compareDocumentPosition(
          dialog.getByRole("link", { name: "New story" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      fireEvent.click(retry);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(dialog.getByText(resting)).toBeTruthy();
      again.resolve(Response.json(review));
      await dialog.findByText(/^Preparing 250 of 2,000 pages/);
      expect(dialog.queryByText(resting)).toBeNull();
    });

    async function failNextBeforeListChanges(list: Promise<Response>) {
      const { dialog } = await openBranchList();

      fetchMock
        .mockRejectedValueOnce(new TypeError("offline"))
        .mockResolvedValueOnce(reviewAnswer({ digest: DIGEST_B }))
        .mockReturnValueOnce(list);
      fireEvent.click(dialog.getByRole("button", { name: "Next" }));

      return dialog;
    }

    it.each(["Check again", "Cancel"])(
      "keeps focus on %s if the changed list can't be read",
      async (choice) => {
        const list = Promise.withResolvers<Response>();
        const dialog = await failNextBeforeListChanges(list.promise);

        const retry = await dialog.findByRole("button", {
          name: "Check again",
        });

        retry.focus();
        fireEvent.click(retry);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
        expect(document.activeElement).toBe(retry);
        expect(retry.textContent).toBe("Checking…");
        const publish = dialog.getByRole("button", { name: /^Publish/ });
        expect(publish).toHaveProperty("disabled", true);

        if (choice === "Cancel") {
          dialog.getByRole("button", { name: "Cancel" }).focus();
        }

        list.reject(new TypeError("offline"));

        const again = await dialog.findByRole("button", {
          name: "Check again",
        });

        expect(document.activeElement).toBe(
          dialog.getByRole("button", { name: choice }),
        );
        expect(again).toBe(retry);
        expect(publish).toHaveProperty("disabled", true);
      },
    );

    it("keeps the search and leaves focus on Cancel if a large move shrinks while checking again", async () => {
      const fresh = Promise.withResolvers<Response>();

      fetchMock
        .mockResolvedValueOnce(Response.json({ ...largeReview, prepared: 250 }))
        .mockRejectedValueOnce(new TypeError("offline"))
        .mockResolvedValueOnce(reviewAnswer({ title: "First story" }))
        .mockReturnValueOnce(fresh.promise);

      render(livePageProps());
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));
      const retry = await dialog.findByRole("button", { name: "Check again" });
      retry.focus();
      fireEvent.click(retry);
      await dialog.findByText(/The website changed while you were looking/);
      const cancel = dialog.getByRole("button", { name: "Cancel" });
      cancel.focus();
      fresh.resolve(reviewAnswer({ title: "Updated story" }));
      await dialog.findByRole("link", { name: "Updated story" });
      expect(
        dialog.getByRole("textbox", { name: "Search affected pages" }),
      ).toHaveProperty("value", "story");
      expect(document.activeElement).toBe(cancel);
    });

    it.each(["first list", "changed list"])(
      "holds the focus on Check again until the %s is there, then gives it to the heading",
      async (answer) => {
        const list = Promise.withResolvers<Response>();

        if (answer === "changed list") {
          await failNextBeforeListChanges(list.promise);
        } else {
          fetchMock
            .mockRejectedValueOnce(new TypeError("offline"))
            .mockReturnValueOnce(list.promise);
          render(livePageProps());
          fireEvent.click(screen.getByRole("button", { name: "Publish" }));
        }

        const dialog = within(await screen.findByRole("dialog"));

        const retry = await dialog.findByRole("button", {
          name: "Check again",
        });

        const calls = answer === "changed list" ? 4 : 2;
        retry.focus();
        const held = new Set<Element | null>();

        const observer = new MutationObserver(() => {
          held.add(document.activeElement);
        });

        observer.observe(document.body, { childList: true, subtree: true });
        fireEvent.click(retry);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(calls));
        expect(document.activeElement).toBe(retry);
        expect(retry.textContent).toBe("Checking…");

        list.resolve(reviewAnswer({ digest: DIGEST_B, title: "New start" }));
        await dialog.findByRole("link", { name: "New start" });
        observer.disconnect();
        const heading = dialog.getByRole("heading", { name: "Publish page" });
        expect(document.activeElement).toBe(heading);
        expect([...held].every((at) => at === retry || at === heading)).toBe(
          true,
        );
      },
    );

    it("shows the branch_changed refusal visibly even when no branch review is open", async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          {
            code: "branch_changed",
            error:
              "The website changed while you were looking. Check the list again.",
          },
          { status: 409 },
        ),
      );

      render(
        livePageProps({
          plannedPath: "/about",
          addressChanging: false,
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      fireEvent.click(dialog.getByRole("button", { name: "Publish now" }));
      await expect(
        dialog.findByText(
          "The website changed while you were looking. Check the list again.",
        ),
      ).resolves.toBeTruthy();
    });

    it("aborts a hung branch review at the profile deadline and lets staff check again", async () => {
      setLimitForTest("publish.branchRequestTime", 8675);
      const timeoutController = new AbortController();

      const timeoutSpy = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValueOnce(timeoutController.signal);

      fetchMock.mockImplementationOnce(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Timed out", "TimeoutError"));
            });
          }),
      );

      try {
        render(livePageProps());
        fireEvent.click(screen.getByRole("button", { name: "Publish" }));
        const dialog = within(await screen.findByRole("dialog"));

        expect(timeoutSpy).toHaveBeenCalledWith(8675);
        await act(async () => {
          timeoutController.abort(
            new DOMException("Timed out", "TimeoutError"),
          );
        });

        const retry = await dialog.findByRole("button", {
          name: "Check again",
        });

        expect(
          dialog.getByRole<HTMLButtonElement>("button", { name: /^Publish/ })
            .disabled,
        ).toBe(true);

        fetchMock.mockResolvedValueOnce(
          reviewAnswer({ title: "Recovered team", count: 1 }),
        );
        fireEvent.click(retry);
        await dialog.findByText("Recovered team");
        expect(
          dialog.getByRole<HTMLButtonElement>("button", {
            name: "Publish and change 2 addresses",
          }).disabled,
        ).toBe(false);
      } finally {
        timeoutSpy.mockRestore();
      }
    });

    it("blocks publishing with the parent message and hides the link-check warning when the parent is not live", async () => {
      render(
        <StandalonePublishControls
          headAvailable
          apiRoute="/web-studio/api"
          docKind="page"
          docId={DOC_ID}
          siteId={SITE_ID}
          locale="en"
          latestVersionId={VER_ID}
          navigationUpdatedAt={null}
          pageUpdatedAt="2026-12-01T07:00:00.000Z"
          modified={false}
          parentBlockingMessage="Publish “About” first."
          headState={{
            siteHost: "hope.example",
            canPublish: true,
            orgDefaultReach: "listed",
            latestVersionId: VER_ID,
            latestVersionUpdatedAt: "2026-12-01T07:00:00.000Z",
            confirmationScope: "branch-scope",
            missingPagePaths: null,
            head: null,
            siteNavigations: [],
          }}
          onChanged={vi.fn<() => void>()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const dialog = within(await screen.findByRole("dialog"));

      expect(dialog.getByText("Publish “About” first.")).toBeTruthy();
      expect(
        dialog.queryByText(
          /We couldn’t check whether the pages this page links to are published/,
        ),
      ).toBeNull();
      expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: "Publish now" })
          .disabled,
      ).toBe(true);
    });
  });
});
