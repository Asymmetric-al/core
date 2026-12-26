// @vitest-environment jsdom
import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCProvider } from "@asym/lib/mission-control/context";
import { z } from "zod";

import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import type {
  RestrictionPage,
  Worker,
} from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

configure({ asyncUtilTimeout: 10_000 });

const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const PREVIEW = `/api/admin/workers/${WORKER}/restrict/preview`;
const DOWN = `/api/admin/workers/${WORKER}/withdrawn-pages`;
const CHECKING = "Checking which live pages will be taken down…";
const NONE = "No live pages will be taken down.";

const FAILED =
  "Couldn’t load the list of live pages this takes down. You can still restrict this worker.";

const pageId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function page(n: number, overrides: Partial<RestrictionPage> = {}) {
  return {
    docKind: "page",
    docId: pageId(n),
    locale: "en",
    title: `Page ${n}`,
    path: `/page-${n}`,
    basis: "worker",
    ...overrides,
  } satisfies RestrictionPage;
}

const down = (n: number, overrides: Partial<RestrictionPage> = {}) => ({
  ...page(n, overrides),
  withdrawnAt: new Date(2026, 11, 24, 12).toISOString(),
});

type Reply = { status: number; body: unknown };

let worker: Worker;
let capabilities: string[];
let client: QueryClient;
let requests: { method: string; path: string; body: unknown }[];
let previewReply: (body: unknown) => Reply | Promise<Reply>;
let downReply: () => Reply | Promise<Reply>;

const sent = (path: string) =>
  requests.filter((request) => request.path === path);

beforeEach(() => {
  worker = {
    assignmentId: WORKER,
    partyId: "00000000-0000-4000-8000-00000000d0d1",
    displayName: "Worker Kestrel",
    publicAlias: "Kite",
    securityLevel: "sensitive",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: true,
    hasLogin: true,
    createdAt: "2026-11-26T00:00:00+00:00",
  };
  capabilities = ["safety.restrict_publication", "web_studio.edit"];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  requests = [];
  previewReply = () => ({ status: 200, body: { count: 0, pages: [] } });
  downReply = () => ({ status: 200, body: { count: 0, pages: [] } });

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/auth/session") {
      return Response.json({ user: null });
    }

    const body: unknown =
      init?.body === undefined ? null : JSON.parse(z.string().parse(init.body));

    requests.push({ method: init?.method ?? "GET", path, body });

    const reply = async (): Promise<Reply> => {
      if (path === PREVIEW) {
        return await previewReply(body);
      }

      if (path === DOWN) {
        return await downReply();
      }

      return {
        status: 200,
        body: path.endsWith("/alias-warnings") ? { warnings: [] } : { worker },
      };
    };

    const answer = await reply();

    return Response.json(answer.body, { status: answer.status });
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
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{ role: "staff", user: null, tenant: null, capabilities }}
      >
        <PathParamsContext value={{ assignmentId: WORKER }}>
          <SearchParamsContext value={new URLSearchParams()}>
            <WorkerRecord />
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

async function openDialog(name: RegExp) {
  show();
  fireEvent.click(await screen.findByRole("button", { name }));

  return within(await screen.findByRole("dialog"));
}

const openRestrict = () => openDialog(/Restrict Worker Kestrel/);

type Dialog = Awaited<ReturnType<typeof openRestrict>>;

const chooseDoNotPublish = (dialog: Dialog) =>
  fireEvent.click(dialog.getByRole("checkbox", { name: "Do not publish" }));

const typeAlias = (dialog: Dialog, value: string) =>
  fireEvent.change(dialog.getByLabelText("Public alias"), {
    target: { value },
  });

const rows = (dialog: Dialog) =>
  within(
    dialog.getByRole("list", { name: "Live pages that will be taken down" }),
  )
    .getAllByRole("listitem")
    .map((item) => item.textContent);

describe("AL-2671 FR-82: the Restrict dialog says which live pages go down", () => {
  it("asks for nothing until something is chosen, then lists each page with its address and reason, never a title that was withheld", async () => {
    previewReply = () => ({
      status: 200,
      body: {
        count: 4,
        pages: [
          page(1),
          page(2, { basis: "name" }),
          page(3, { basis: "unreadable", title: null, path: null }),
          page(4, { docKind: "navigation", title: "Main menu", path: null }),
        ],
      },
    });

    const dialog = await openRestrict();

    expect(sent(PREVIEW)).toEqual([]);
    expect(dialog.queryByText(CHECKING)).toBeNull();
    chooseDoNotPublish(dialog);

    await expect(
      dialog.findByText("4 live pages will be taken down"),
    ).resolves.toBeTruthy();
    expect(rows(dialog)).toEqual([
      "Page 1/page-1Is about this worker or links to them",
      "Page 2/page-2Uses a name this restriction withholds",
      "Page with a withheld titleHas a link Core can’t check",
      "Main menuMenuIs about this worker or links to them",
    ]);
    expect(sent(PREVIEW)).toEqual([
      { method: "POST", path: PREVIEW, body: { doNotPublish: true } },
    ]);
  });

  it("says so when one page, or none, will be taken down", async () => {
    previewReply = (body) => ({
      status: 200,
      body: z.object({ level: z.string() }).safeParse(body).success
        ? { count: 0, pages: [] }
        : { count: 1, pages: [page(1)] },
    });

    const dialog = await openRestrict();
    chooseDoNotPublish(dialog);
    await expect(
      dialog.findByText("1 live page will be taken down"),
    ).resolves.toBeTruthy();
    fireEvent.click(dialog.getByRole("radio", { name: "High risk" }));
    await expect(dialog.findByText(NONE)).resolves.toBeTruthy();
    expect(dialog.queryByRole("list", { name: /Live pages/ })).toBeNull();
  });

  it("asks once for an alias that is being typed, with the alias in the body only, and shows no list for an older alias meanwhile", async () => {
    previewReply = () => ({
      status: 200,
      body: { count: 1, pages: [page(1)] },
    });

    const dialog = await openRestrict();

    for (const text of ["T", "The", "The Radio", "The Radio Worker"]) {
      typeAlias(dialog, text);
    }

    expect(dialog.getByText(CHECKING)).toBeTruthy();
    await expect(
      dialog.findByText("1 live page will be taken down"),
    ).resolves.toBeTruthy();
    expect(sent(PREVIEW).map(({ body }) => body)).toEqual([
      { alias: "The Radio Worker" },
    ]);
    typeAlias(dialog, "The Radio Workers");
    expect(dialog.getByText(CHECKING)).toBeTruthy();
    expect(dialog.queryByText("Page 1")).toBeNull();
    expect(JSON.stringify(requests.map(({ path }) => path))).not.toContain(
      "Radio",
    );
  });

  it.each([
    ["is still loading", () => new Promise<Reply>(() => {}), CHECKING],
    [
      "failed",
      (): Reply => ({ status: 500, body: { error: "Unavailable" } }),
      FAILED,
    ],
    [
      "was refused",
      (): Reply => ({ status: 403, body: { error: "No" } }),
      FAILED,
    ],
    [
      "is not the answer expected",
      (): Reply => ({ status: 200, body: { pages: [] } }),
      FAILED,
    ],
  ] as const)(
    "never holds back Restrict: when the list %s, it says so and the restriction is sent",
    async (_case, reply, text) => {
      previewReply = reply;
      const dialog = await openRestrict();
      chooseDoNotPublish(dialog);
      await expect(dialog.findByText(text)).resolves.toBeTruthy();
      expect(dialog.queryByText(NONE)).toBeNull();
      fireEvent.change(dialog.getByLabelText("Reason"), {
        target: { value: "Review" },
      });
      const restrict = dialog.getByRole("button", { name: "Restrict" });

      expect(restrict.hasAttribute("disabled")).toBe(false);
      fireEvent.click(restrict);
      await waitFor(() =>
        expect(sent(`/api/admin/workers/${WORKER}/restrict`)).toEqual([
          {
            method: "POST",
            path: `/api/admin/workers/${WORKER}/restrict`,
            body: { doNotPublish: true, reason: "Review" },
          },
        ]),
      );
    },
  );

  it("loads the list again on request after a failure", async () => {
    previewReply = () => ({ status: 500, body: { error: "Unavailable" } });
    const dialog = await openRestrict();
    chooseDoNotPublish(dialog);
    await dialog.findByText(FAILED);
    previewReply = () => ({
      status: 200,
      body: { count: 1, pages: [page(1)] },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await expect(dialog.findByText("Page 1")).resolves.toBeTruthy();
    expect(dialog.queryByText(FAILED)).toBeNull();
  });

  it("shows five pages of a long list, all of them on request, and says how many the answer left out", async () => {
    previewReply = () => ({
      status: 200,
      body: {
        count: 1200,
        pages: Array.from({ length: 40 }, (_, n) => page(n + 1)),
      },
    });

    const dialog = await openRestrict();
    chooseDoNotPublish(dialog);
    await dialog.findByText("1,200 live pages will be taken down");
    expect(rows(dialog)).toHaveLength(5);

    const toggle = dialog.getByRole("button", { name: "Show 35 more" });

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(rows(dialog)).toHaveLength(40);
    expect(dialog.getByText("And 1,160 more.")).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Show fewer");
    fireEvent.click(toggle);
    expect(rows(dialog)).toHaveLength(5);
  });
});

describe("AL-2671 FR-82: a worker's record lists the pages a restriction took down", () => {
  const SECTION = "Pages this restriction took down";
  const CHECKING_DOWN = "Checking whether a restriction took any pages down…";

  const LIST_FAILED =
    "The pages this restriction took down could not be loaded.";

  it("names each page still down with its address, reason and date, and links to its document", async () => {
    downReply = () => ({
      status: 200,
      body: {
        count: 3,
        pages: [
          down(1),
          down(2, { docKind: "navigation", title: "Main menu", path: null }),
          down(3, { basis: "name", title: null, path: null }),
        ],
      },
    });
    show();

    const section = within(
      await screen.findByRole("region", { name: SECTION }),
    );

    expect(
      section.getByText(
        "They stay down, also after a lift, until someone publishes each one again in Web Studio.",
      ),
    ).toBeTruthy();

    const items = section.getAllByRole("listitem");

    expect(items.map((item) => item.textContent)).toEqual([
      "Page 1/page-1Is about this worker or links to themTaken down Dec 24, 2026Open in Web Studio Page 1",
      "Main menuMenuIs about this worker or links to themTaken down Dec 24, 2026Open in Web Studio Main menu",
      "Page with a withheld titleUses a name this restriction withholdsTaken down Dec 24, 2026Open in Web Studio Page with a withheld title",
    ]);
    expect(
      section
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      [
        "Open in Web Studio Page 1",
        `/web-studio/collections/pages/${pageId(1)}`,
      ],
      [
        "Open in Web Studio Main menu",
        `/web-studio/collections/navigation/${pageId(2)}`,
      ],
      [
        "Open in Web Studio Page with a withheld title",
        `/web-studio/collections/pages/${pageId(3)}`,
      ],
    ]);
  });

  it("offers no Web Studio link to staff who cannot open Web Studio", async () => {
    capabilities = ["safety.restrict_publication"];
    downReply = () => ({ status: 200, body: { count: 1, pages: [down(1)] } });
    show();

    const section = within(
      await screen.findByRole("region", { name: SECTION }),
    );

    expect(section.getByText("Page 1")).toBeTruthy();
    expect(section.queryByRole("link")).toBeNull();
  });

  it("says that it is looking while the list loads, and nothing more once nothing is down", async () => {
    const answer = Promise.withResolvers<Reply>();
    downReply = () => answer.promise;
    show();
    await expect(screen.findByText(CHECKING_DOWN)).resolves.toBeTruthy();
    expect(screen.queryByRole("region", { name: SECTION })).toBeNull();

    answer.resolve({ status: 200, body: { count: 0, pages: [] } });
    await waitFor(() => expect(screen.queryByText(CHECKING_DOWN)).toBeNull());
    expect(screen.queryByRole("region", { name: SECTION })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows no section when nothing is down, and asks for no list without the Restrict publication permission", async () => {
    const view = show();
    await waitFor(() => expect(sent(DOWN)).toHaveLength(1));
    await screen.findByRole("button", { name: /Restrict Worker Kestrel/ });
    expect(screen.queryByRole("region", { name: SECTION })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();
    client.clear();
    requests = [];
    capabilities = ["web_studio.edit"];
    show();
    await screen.findByRole("heading", { name: "Worker Kestrel" });
    expect(sent(DOWN)).toEqual([]);
  });

  it("says that the list could not be loaded, never that nothing is down, and loads it again on request", async () => {
    downReply = () => ({ status: 500, body: { error: "Unavailable" } });
    show();
    const alert = await screen.findByRole("alert");

    expect(within(alert).getByText(LIST_FAILED)).toBeTruthy();
    downReply = () => ({ status: 200, body: { count: 1, pages: [down(1)] } });
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await expect(
      screen.findByRole("region", { name: SECTION }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(LIST_FAILED)).toBeNull();
  });

  it("reads the list again after a restriction, so the pages it took down appear", async () => {
    const dialog = await openRestrict();
    chooseDoNotPublish(dialog);
    fireEvent.change(dialog.getByLabelText("Reason"), {
      target: { value: "Review" },
    });
    downReply = () => ({ status: 200, body: { count: 1, pages: [down(1)] } });
    fireEvent.click(dialog.getByRole("button", { name: "Restrict" }));
    await expect(
      screen.findByRole("region", { name: SECTION }),
    ).resolves.toBeTruthy();
  });

  it("the Lift dialog and the note on restrictions say that the pages stay down until they are published again", async () => {
    worker = { ...worker, securityLevel: "restricted" };
    const dialog = await openDialog(/Lift restriction for Worker Kestrel/);

    expect(
      dialog.getByText(
        "Pages this restriction took down stay down. Publish each one again in Web Studio.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Live pages that name this worker or link to them are taken down too, and stay down after a lift until staff publish each one again.",
    );
  });
});
