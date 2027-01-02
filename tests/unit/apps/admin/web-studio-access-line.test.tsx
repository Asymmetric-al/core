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
import { answerWhoEdits } from "./web-studio-who-edits";

import type { WebStudioCollectionSlug } from "../../../../apps/admin/src/cms-ui/web-studio/collections/config";
import type { ComponentProps, ReactNode } from "react";

const DOC = "11111111-1111-4111-8111-111111111111";
const SITE = "33333333-3333-4333-8333-333333333333";
const TENANT = "44444444-4444-4444-8444-444444444444";
const EDITOR = "00000000-0000-4000-8000-0000000000a1";

const MAY_PUBLISH = {
  strip: "read, edit, publish",
  inspector: "read, edit, publish",
};

const MAY_EDIT = { strip: "read, edit", inspector: "read, edit" };

const PAYLOAD_PUBLISH_FLAG = {
  forms: false,
  media: false,
  navigation: false,
  pages: true,
};

const fixture = vi.hoisted(() => ({
  info: {},
  user: {},
  form: {
    formRef: { current: null },
    getData: () => ({}),
    isValid: true,
    setModified: () => undefined,
  },
  formFields: [{}, () => undefined],
  router: { push: () => undefined },
  getPreference: vi.fn<() => Promise<{ inspectorOpen: boolean } | undefined>>(),
  serverFunction: async () => ({ items: [], page: 1, totalDocs: 0 }),
  setPreference: async () => undefined,
  setPreviewURL: () => undefined,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2671: Payload's form, document, session and preference providers need an initialized admin. These cases hold the session's publish right and Payload's own flag fixed and drive the publication read through fetch.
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
    Link: ({ children, ...props }: ComponentProps<"a">) => (
      <a {...props}>{children}</a>
    ),
    useAllFormFields: () => fixture.formFields,
    useAuth: () => ({ user: fixture.user }),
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
    useForm: () => fixture.form,
    useFormBackgroundProcessing: () => false,
    useFormFields: (select: (context: typeof fixture.formFields) => boolean) =>
      select(fixture.formFields),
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
    useRouter: () => fixture.router,
    useRouteTransition: () => ({
      startRouteTransition: (move: () => void) => move(),
    }),
    useServerFunctions: () => ({ serverFunction: fixture.serverFunction }),
    useTranslation: () => ({ t: (key: string) => key }),
  }),
);

const heads = vi.fn<(address: string) => Promise<Response>>();
const repairs = vi.fn<(body: unknown) => void>();
const unexpected: string[] = [];
let lineObserver: MutationObserver | undefined;
let queryClient: QueryClient;

beforeEach(() => {
  unexpected.length = 0;
  fixture.getPreference.mockReset().mockResolvedValue(undefined);
  repairs.mockClear();
  heads.mockReset().mockImplementation(async (address) => {
    unexpected.push(address);
    throw new Error(`Unexpected publication read ${address}`);
  });
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const whoEdits = answerWhoEdits(address);

    if (whoEdits) {
      return whoEdits;
    }

    if (address === "/web-studio/api/payload-preferences/pinned-documents") {
      return Response.json({ value: [] });
    }

    if (
      address.startsWith("/web-studio/api/web-studio/heads?") &&
      init?.method === "GET"
    ) {
      return await heads(address);
    }

    if (address.startsWith("/web-studio/api/web-studio/old-addresses?")) {
      return Response.json({ rows: [], hidden: 0, more: false });
    }

    if (address.startsWith("/web-studio/api/web-studio/address-targets?")) {
      return Response.json({
        pages: [{ title: "Welcome", releaseId: DOC, path: "/welcome" }],
      });
    }

    if (address === "/web-studio/api/web-studio/repair-address") {
      repairs(init?.body);
      throw new TypeError("Reply lost");
    }

    unexpected.push(address);
    throw new Error(`Unexpected Web Studio request ${address}`);
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
});

afterEach(() => {
  lineObserver?.disconnect();
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected Studio requests ${unexpected.join(", ")}`);
  }
});

function headsAnswer(canPublish: boolean, confirmationScope = "publisher") {
  return Response.json({
    confirmationScope,
    canPublish,
    orgDefaultReach: "listed",
    latestVersionId: null,
    siteHost: null,
    head: null,
    siteNavigations: [],
  });
}

function openDocument({
  collection,
  saved = true,
  sessionCanPublish,
}: {
  collection: WebStudioCollectionSlug;
  saved?: boolean;
  sessionCanPublish: boolean;
}) {
  fixture.user = { id: EDITOR, canPublish: sessionCanPublish };
  fixture.info = {
    id: saved ? DOC : undefined,
    collectionSlug: collection,
    data: saved
      ? {
          id: DOC,
          site: SITE,
          tenant: TENANT,
          updatedAt: "2026-12-01T08:00:00.000Z",
        }
      : {},
    docPermissions: { read: true, update: true },
    documentLockState: { current: null },
    hasPublishedDoc: false,
    hasPublishPermission: PAYLOAD_PUBLISH_FLAG[collection],
    hasSavePermission: true,
    isInitializing: false,
    isTrashed: false,
    lastUpdateTime: 1,
    unpublishedVersionCount: 0,
    versionCount: 1,
  };
  render(
    <QueryClientProvider client={queryClient}>
      <NativeCollectionEditView
        studioCollection={collection}
        documentSubViewType="default"
        formState={{}}
        viewType="document"
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
}

function accessLines() {
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  const labels = screen.getAllByText("Your access");

  const read = (inInspector: boolean) =>
    labels
      .filter((label) => inspector.contains(label) === inInspector)
      .map((label) => label.nextElementSibling?.textContent)
      .join(" | ");

  return { strip: read(false), inspector: read(true) };
}

function recordAccessLines() {
  const seen = new Set<string>();

  const note = () => {
    const { strip, inspector } = accessLines();
    seen.add(strip).add(inspector);
  };

  lineObserver = new MutationObserver(note);
  lineObserver.observe(document.body, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  note();

  return seen;
}

describe("Old addresses in the page inspector", () => {
  const openRepair = async () => {
    heads.mockResolvedValueOnce(headsAnswer(true));
    openDocument({ collection: "pages", sessionCanPublish: true });

    const inspector = within(
      screen.getByRole("complementary", { name: "Inspector" }),
    );

    fireEvent.click(
      await inspector.findByRole("button", { name: "Old web addresses" }),
    );

    const dialog = within(
      await screen.findByRole("dialog", { name: "Old web addresses" }),
    );

    fireEvent.click(
      await dialog.findByRole("button", { name: "Fix an old web address" }),
    );
    fireEvent.change(dialog.getByLabelText("Old web address"), {
      target: { value: "/old-camp" },
    });
    fireEvent.click(
      await dialog.findByRole("button", { name: /Welcome.*welcome/ }),
    );

    return dialog;
  };

  const refresh = async (response: Response) => {
    heads.mockResolvedValueOnce(response);
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: ["web-studio", "release-head"],
      });
    });
  };

  it.each(["editing", "waiting for confirmation"])(
    "keeps the address and page through a failed publication check while %s",
    async (stage) => {
      const dialog = await openRepair();

      if (stage === "waiting for confirmation") {
        fireEvent.click(dialog.getByRole("button", { name: "Confirm fix" }));
        await dialog.findByRole("button", { name: "Try again" });
      }

      await refresh(new Response(null, { status: 503 }));
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: "Retry", hidden: true }).length,
        ).toBeGreaterThan(0),
      );

      const current = within(
        screen.getByRole("dialog", { name: "Old web addresses" }),
      );

      expect(
        current.getByLabelText<HTMLInputElement>("Old web address").value,
      ).toBe("/old-camp");
      expect(current.getByText(/Visitors at .*old-camp.*Welcome/)).toBeTruthy();
      await refresh(headsAnswer(true));
      const action = stage === "editing" ? "Confirm fix" : "Try again";
      fireEvent.click(current.getByRole("button", { name: action }));
      await current.findByRole("button", { name: "Try again" });
      expect(repairs).toHaveBeenCalledTimes(stage === "editing" ? 1 : 2);
      expect(repairs.mock.calls.at(-1)?.[0]).toEqual(
        repairs.mock.calls[0]?.[0],
      );
    },
  );

  it.each([
    { change: "permission", answer: () => headsAnswer(false) },
    { change: "forbidden", answer: () => new Response(null, { status: 403 }) },
    { change: "scope", answer: () => headsAnswer(true, "another assignment") },
  ])(
    "closes the previous repair on a confirmed change of $change",
    async ({ change, answer }) => {
      await openRepair();
      await refresh(answer());
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Old web addresses" }),
        ).toBeNull(),
      );
      expect(
        screen.queryAllByRole("button", { name: "Old web addresses" }).length >
          0,
      ).toBe(change === "scope");
    },
  );

  it("keeps the accessible state and retry without a hidden address button when the inspector is off", async () => {
    fixture.getPreference.mockResolvedValue({ inspectorOpen: false });
    heads.mockResolvedValueOnce(headsAnswer(true));
    openDocument({ collection: "pages", sessionCanPublish: true });
    await waitFor(() =>
      expect(
        screen.queryByRole("complementary", { name: "Inspector" }),
      ).toBeNull(),
    );
    await refresh(new Response(null, { status: 503 }));

    const state = within(
      await screen.findByRole("region", { name: "Document state" }),
    );

    expect(state.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      state.queryByRole("button", { name: "Old web addresses" }),
    ).toBeNull();
  });
});

describe("Web Studio editor access line (FR-89)", () => {
  it("tells a publisher on navigation that they can publish, in the state strip and the inspector", async () => {
    heads.mockResolvedValueOnce(headsAnswer(true));
    openDocument({ collection: "navigation", sessionCanPublish: true });

    await expect(
      screen.findByRole("button", { name: "Publish" }),
    ).resolves.toBeTruthy();
    expect(accessLines()).toEqual(MAY_PUBLISH);
  });

  it("never tells staff without the publish right that they can publish a page, even when Payload's own flag says so", async () => {
    heads.mockResolvedValueOnce(headsAnswer(false));
    openDocument({ collection: "pages", sessionCanPublish: false });

    await waitFor(() => expect(heads).toHaveBeenCalledOnce());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(accessLines()).toEqual(MAY_EDIT);
  });

  it.each([
    { collection: "navigation", canPublish: true, line: MAY_PUBLISH },
    { collection: "pages", canPublish: true, line: MAY_PUBLISH },
    { collection: "navigation", canPublish: false, line: MAY_EDIT },
    { collection: "pages", canPublish: false, line: MAY_EDIT },
  ] as const)(
    "shows the session's publish right ($canPublish) on $collection while heads loads, and keeps the line still when heads agrees",
    async ({ collection, canPublish, line }) => {
      const answer = Promise.withResolvers<Response>();
      heads.mockReturnValueOnce(answer.promise);
      openDocument({ collection, sessionCanPublish: canPublish });

      await waitFor(() => expect(heads).toHaveBeenCalledOnce());
      expect(accessLines()).toEqual(line);

      const seen = recordAccessLines();
      await act(async () => answer.resolve(headsAnswer(canPublish)));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryAllByRole("button", { name: "Publish" })).toHaveLength(
        canPublish ? 1 : 0,
      );
      expect(accessLines()).toEqual(line);
      expect([...seen]).toEqual([line.strip]);
    },
  );

  it.each([
    { collection: "navigation", canPublish: true, line: MAY_PUBLISH },
    { collection: "pages", canPublish: false, line: MAY_EDIT },
  ] as const)(
    "shows the session's publish right ($canPublish) on an unsaved $collection document, which has no publication to read",
    ({ collection, canPublish, line }) => {
      openDocument({ collection, saved: false, sessionCanPublish: canPublish });

      expect(accessLines()).toEqual(line);
      expect(heads).not.toHaveBeenCalled();
    },
  );

  it.each([
    { session: true, answer: false, before: MAY_PUBLISH, after: MAY_EDIT },
    { session: false, answer: true, before: MAY_EDIT, after: MAY_PUBLISH },
  ])(
    "follows heads, like the Publish control, when it answers $answer and the session says $session",
    async ({ session, answer, before, after }) => {
      const read = Promise.withResolvers<Response>();
      heads.mockReturnValueOnce(read.promise);
      openDocument({ collection: "pages", sessionCanPublish: session });

      await waitFor(() => expect(heads).toHaveBeenCalledOnce());
      expect(accessLines()).toEqual(before);

      await act(async () => read.resolve(headsAnswer(answer)));
      await waitFor(() => expect(accessLines()).toEqual(after));
      expect(screen.queryAllByRole("button", { name: "Publish" })).toHaveLength(
        answer ? 1 : 0,
      );
    },
  );

  it.each(["forms", "media"] as const)(
    "never offers to publish %s on its own, even to a publisher",
    (collection) => {
      openDocument({ collection, sessionCanPublish: true });

      expect(accessLines()).toEqual(MAY_EDIT);
      expect(heads).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    },
  );
});
