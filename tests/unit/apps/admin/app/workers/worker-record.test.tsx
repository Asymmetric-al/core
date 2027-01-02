// @vitest-environment jsdom
import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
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
import { MCProvider } from "@asym/lib/mission-control/context";
import { z } from "zod";

import {
  NOT_CONFIRMED,
  READ_FAILED_TOO,
} from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const SECRET = "Legal Kestrel";
const PHOTO = "00000000-0000-4000-8000-00000000f0f1";

const NEEDS_ACCESS =
  "You need security clearance or current access to this worker to see their legal name.";

const NOT_PERMITTED =
  "Only staff with the Restrict publication permission can change these settings.";

const CLEARED = {
  clearance: true,
  own: [],
  queue: {
    counts: { requests: 0, live: 0, reviews: 0 },
    requests: [],
    live: [],
    reviews: [],
  },
};

const state = {
  search: "",
  mc: { capabilities: ["safety.restrict_publication"] },
};

function worker(overrides: Partial<Worker> = {}): Worker {
  return {
    assignmentId: WORKER,
    partyId: "00000000-0000-4000-8000-00000000d0d1",
    displayName: "Worker Kestrel",
    publicAlias: null,
    securityLevel: "sensitive",
    securityLevelSource: "unreviewed_default",
    doNotPublish: false,
    hasLegalIdentity: true,
    hasLogin: true,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

type Reply =
  | { status: number; body: unknown }
  | Promise<{ status: number; body: unknown }>;

const fetchMock =
  vi.fn<
    (url: string, init?: RequestInit) => Promise<ReturnType<typeof respond>>
  >();

let current = worker();
let posts: { path: string; body: unknown }[] = [];

let postReply: (path: string) => Reply = () => ({
  status: 200,
  body: { worker: current },
});

let client: QueryClient;

function respond(reply: { status: number; body: unknown }) {
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    json: async () => reply.body,
  };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  current = worker();
  posts = [];
  postReply = () => ({ status: 200, body: { worker: current } });
  state.mc = { capabilities: ["safety.restrict_publication"] };
  state.search = "";
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Promise.resolve(Response.json({ user: null }));
    }

    return url.endsWith("/restrict/preview") || url.endsWith("/withdrawn-pages")
      ? Promise.resolve(Response.json({ count: 0, pages: [] }))
      : fetchMock(url, init);
  });
  fetchMock
    .mockReset()
    .mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({
          path: url,
          body: JSON.parse(z.string().parse(init.body)),
        });

        return respond(await postReply(url));
      }

      if (url.startsWith("/api/admin/worker-clearance/access?")) {
        return respond({ status: 200, body: CLEARED });
      }

      return respond({
        status: 200,
        body: url.endsWith("/alias-warnings")
          ? { warnings: [] }
          : { worker: current },
      });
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
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{
          role: "staff",
          user: null,
          tenant: null,
          capabilities: state.mc.capabilities,
        }}
      >
        <PathParamsContext value={{ assignmentId: WORKER }}>
          <SearchParamsContext value={new URLSearchParams(state.search)}>
            <WorkerRecord />
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

const cache = () =>
  JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  );

function dialogButton(dialog: HTMLElement, name: string) {
  const button = within(dialog).getByRole("button", { name });
  assert.instanceOf(button, HTMLButtonElement);

  return button;
}

function reasonField(dialog: HTMLElement) {
  const field = within(dialog).getByLabelText("Reason");
  assert.instanceOf(field, HTMLTextAreaElement);

  return field;
}

async function openDialog(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));

  return await screen.findByRole("dialog");
}

async function checkAccess() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Check identity access" }),
  );
}

async function openReveal() {
  await checkAccess();

  return await openDialog(/Show legal name for Worker Kestrel/);
}

function fillReason(dialog: HTMLElement, value = "Field security") {
  fireEvent.change(within(dialog).getByLabelText("Reason"), {
    target: { value },
  });
}

describe("AL-2678 r2b1: a worker's record in Mission Control", () => {
  it("returns staff to their review queue and keeps a direct record link rooted in Workers", async () => {
    state.search = "review=unreviewed";
    const view = show();

    const queue = await screen.findByRole("link", {
      name: "Unreviewed workers",
    });

    expect(queue.getAttribute("href")).toBe("/workers?review=unreviewed");
    view.unmount();
    state.search = "";
    show();
    expect(
      (await screen.findByRole("link", { name: "Workers" })).getAttribute(
        "href",
      ),
    ).toBe("/workers");
  });

  it.each([
    ["alias", "Workers who need a different alias"],
    ["funds", "Funds that show a worker’s withheld name"],
  ])(
    "names the %s review list only to staff who may open it",
    async (review, name) => {
      state.search = `review=${review}`;
      const allowed = show();
      const queue = await screen.findByRole("link", { name });
      expect(queue.getAttribute("href")).toBe(`/workers?review=${review}`);
      allowed.unmount();
      client.clear();

      state.mc.capabilities = [];
      show();
      const plain = await screen.findByRole("link", { name: "Workers" });
      expect(plain.getAttribute("href")).toBe("/workers");
      expect(screen.queryByText(name)).toBeNull();
    },
  );

  it("with safety.restrict_publication shows the fields, the Legal name row, every control that applies and gate (e)'s text (AL-2680, WP7 pull request 1 and its fix round C5: a restriction or do-not-publish takes the worker's updates out of every feed but their own and a reviewer's, and off the public site)", async () => {
    current = worker({ doNotPublish: true });
    show();
    await expect(
      screen.findByRole("heading", { name: "Worker Kestrel" }),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Recorded, hidden")).toBeTruthy();
    expect(screen.getByText("Legal name")).toBeTruthy();

    for (const name of [
      "Confirm level for Worker Kestrel",
      "Restrict Worker Kestrel",
      "Lift restriction for Worker Kestrel",
      "Check identity access",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }

    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();

    expect(screen.getByText("What a restriction changes.")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Their ministry updates leave every feed but their own and a reviewer’s, and the public site, at once, and return when the restriction is lifted, except that an update published without review then waits for review unless staff have confirmed the level as Standard.",
    );
    expect(document.body.textContent).toContain(
      "Their public profile is withdrawn. Their story and photo need fresh approval after a lift.",
    );
    expect(document.body.textContent).not.toContain(
      "login photo on gift rows still shows",
    );
    expect(screen.queryByText(NOT_PERMITTED)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("shows Not linked instead of None on the Login row when no login is linked to the worker", async () => {
    current = worker({ hasLogin: false });
    const view = show();
    await screen.findByRole("heading", { name: "Worker Kestrel" });
    const login = screen.getByText("Login", { selector: "dt" });
    expect(login.nextElementSibling?.textContent).toBe("Not linked");
    view.unmount();
    client.clear();
    current = worker({ hasLogin: true });
    show();
    await screen.findByRole("heading", { name: "Worker Kestrel" });
    expect(
      screen.getByText("Login", { selector: "dt" }).nextElementSibling
        ?.textContent,
    ).toBe("Linked");
  });

  it("hides Confirm once reviewed, Lift at standard without do-not-publish, and Show legal name when none is recorded", async () => {
    current = worker({
      securityLevel: "standard",
      securityLevelSource: "manual",
      hasLegalIdentity: false,
    });
    show();
    await screen.findByRole("heading", { name: "Worker Kestrel" });
    expect(screen.getByText("Not recorded")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Confirm level/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Lift restriction/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Restrict Worker Kestrel" }),
    ).toBeTruthy();
  });

  it.each([
    ["an empty capability list", { capabilities: [] }],
    ["only an unrelated capability", { capabilities: ["care.access"] }],
  ])(
    "without the capability (%s) the safety settings are read-only and checking identity access is separate",
    async (_label, mc) => {
      state.mc = mc;
      current = worker({ hasLegalIdentity: null });
      show();
      await screen.findByRole("heading", { name: "Worker Kestrel" });
      expect(screen.getByText(NOT_PERMITTED)).toBeTruthy();
      expect(screen.queryByText("Legal name")).toBeNull();
      expect(screen.queryAllByRole("button")).toEqual([
        screen.getByRole("button", { name: "Check identity access" }),
      ]);
      expect(screen.getByText("Security level unreviewed")).toBeTruthy();
      expect(posts).toEqual([]);
    },
  );

  it("Confirm says what follows only when it does: a Standard worker not marked do not publish can then publish without review if their policy allows it (AL-2911)", async () => {
    const consequence =
      "Their updates and profile revisions may then publish without review, if their publication policy allows it.";

    for (const [stored, said] of [
      [{ securityLevel: "standard" }, true],
      [{ securityLevel: "sensitive" }, false],
      [{ securityLevel: "standard", doNotPublish: true }, false],
    ] satisfies [Partial<Worker>, boolean][]) {
      current = worker(stored);
      client.clear();
      const view = show();
      const dialog = await openDialog(/Confirm level for Worker Kestrel/);

      expect(dialog.textContent).toContain("Confirming marks it reviewed.");
      expect(dialog.textContent?.includes(consequence)).toBe(said);
      view.unmount();
    }
  });

  it("Lift says when updates can publish without review afterwards (AL-2911)", async () => {
    current = worker({ securityLevel: "restricted", publicAlias: "Kite" });
    show();
    const dialog = await openDialog(/Lift restriction for Worker Kestrel/);

    expect(
      within(dialog).getByText(
        "Once a missionary is confirmed as Standard and not marked do not publish, their updates can publish without review if their publication policy allows it.",
      ),
    ).toBeTruthy();
  });

  it("a 403 on the read shows the same line", async () => {
    fetchMock.mockImplementation(async () =>
      respond({
        status: 403,
        body: { error: "Forbidden: requires a staff membership" },
      }),
    );
    show();
    await expect(screen.findByText(NOT_PERMITTED)).resolves.toBeTruthy();
  });

  it("a dialog stays open with its button disabled while pending, sends one POST for a double click and for a double submit, and closes only on success", async () => {
    let release: (reply: { status: number; body: unknown }) => void = () => {};

    postReply = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Restricted" }));
    fireEvent.change(within(dialog).getByLabelText("Public alias"), {
      target: { value: "Heron" },
    });
    const submit = within(dialog).getByRole("button", { name: "Restrict" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    const form = submit.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      path: `/api/admin/workers/${WORKER}/restrict`,
      body: { level: "restricted", alias: "Heron", reason: "Field security" },
    });
    expect(dialogButton(dialog, "Saving…").disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    current = worker({ securityLevel: "restricted", publicAlias: "Heron" });
    await act(async () => release({ status: 200, body: { worker: current } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts).toHaveLength(1);
  });

  it("a refusal shows inside the open dialog as an alert with the server's fixed text, and a 403 shows the permission line", async () => {
    postReply = () => ({
      status: 409,
      body: {
        error: "This worker's level has changed. Reload to see it.",
        code: "LEVEL_CHANGED",
      },
    });
    show();
    let dialog = await openDialog(/Confirm level for Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm level" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "This worker's level has changed. Reload to see it.",
    );
    expect(posts[0]?.body).toEqual({
      level: "sensitive",
      reason: "Field security",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    postReply = () => ({
      status: 403,
      body: { error: NOT_PERMITTED, code: "NOT_PERMITTED" },
    });
    dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      NOT_PERMITTED,
    );
    expect(posts[1]?.body).toEqual({
      doNotPublish: true,
      reason: "Field security",
    });
  });

  it.each([
    [401, "SESSION_EXPIRED", "Sign in again."],
    [403, "FRESH_PROOF_REQUIRED", "Confirm your identity to continue."],
  ])(
    "a %i %s refusal shows inside the open dialog in the server's words, not as a failure or the permission line",
    async (status, code, words) => {
      postReply = () => ({ status, body: { code, error: words } });
      show();
      const dialog = await openDialog(/Confirm level for Worker Kestrel/);
      fillReason(dialog);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Confirm level" }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        words,
      );
      expect(posts).toHaveLength(1);
    },
  );

  it("the reveal shows the three values in a block Sentry Replay never records, never in the query cache, and gone from the page and the cache once hidden, closed or unmounted", async () => {
    postReply = (path) =>
      path.endsWith("/reveal?includePhoto=1")
        ? {
            status: 200,
            body: {
              party_id: current.partyId,
              legal_name: SECRET,
              real_country: "Country Kestrel",
              precise_location: "Place Kestrel",
              real_photo_asset_id: PHOTO,
            },
          }
        : { status: 500, body: {} };
    const view = show();
    let dialog = await openReveal();
    fillReason(dialog, "Visa paperwork");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show legal name" }),
    );
    const value = await within(dialog).findByText(SECRET);
    expect(value.closest("[data-sentry-block]")).not.toBeNull();

    const photo = within(dialog).getByRole("img", {
      name: "Likeness of Worker Kestrel",
    });

    expect(photo.getAttribute("src")).toBe(`/api/media/${PHOTO}`);
    expect(photo.closest("[data-sentry-block]")).not.toBeNull();

    fireEvent.error(photo);
    expect(within(dialog).queryByRole("img")).toBeNull();
    expect(
      within(dialog).getByText("The real photo could not be opened."),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("This view is recorded in the audit log."),
    ).toBeTruthy();
    expect(cache()).not.toContain(SECRET);
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(SECRET);
    expect(cache()).not.toContain(SECRET);

    expect(document.body.innerHTML).not.toContain(PHOTO);
    expect(cache()).not.toContain(PHOTO);

    dialog = await openDialog(/Show legal name for Worker Kestrel/);
    expect(within(dialog).queryByText(SECRET)).toBeNull();
    fillReason(dialog, "Again");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show legal name" }),
    );
    await within(dialog).findByText(SECRET);
    view.unmount();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(cache()).not.toContain(SECRET);
    expect(posts.map((post) => post.body)).toEqual([
      { reason: "Visa paperwork" },
      { reason: "Again" },
    ]);
  });

  it("keeps an open dialog and its typed reason by the worker's id when a refetch returns a new object", async () => {
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog, "Still typing");
    current = worker({ displayName: "Worker Kestrel", publicAlias: "Kite" });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByText("Leave empty to keep Kite.")).toBeTruthy(),
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(reasonField(dialog).value).toBe("Still typing");
  });

  it.each([
    ["Cancel", /Restrict Worker Kestrel/],
    ["Escape", /Confirm level for Worker Kestrel/],
    ["Close", /Show legal name for Worker Kestrel/],
  ])(
    "a dialog dismissed with %s forgets the reason typed into it, so reopening starts empty and nothing is sent (review fix)",
    async (how, opener) => {
      show();

      if (how === "Close") {
        await checkAccess();
      }

      let dialog = await openDialog(opener);
      fillReason(dialog, "Half-written reason");

      if (how === "Escape") {
        fireEvent.keyDown(dialog, { key: "Escape" });
      } else {
        fireEvent.click(within(dialog).getByRole("button", { name: how }));
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      dialog = await openDialog(opener);
      expect(reasonField(dialog).value).toBe("");
      expect(posts).toEqual([]);
    },
  );

  it("shows that a reason alone selects no change and that an alias at Standard leaves publication alone (UI-059)", async () => {
    current = worker({ securityLevel: "standard" });
    postReply = () => ({
      status: 400,
      body: { code: "NOTHING_TO_CHANGE", error: "Choose what to change." },
    });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    const form = within(dialog);
    fillReason(dialog);
    expect(
      form.getByRole("radio", { name: "Standard", checked: true }),
    ).toBeTruthy();
    expect(
      form.getByRole("radiogroup", { name: "Level (currently Standard)" }),
    ).toBeTruthy();
    expect(form.getByRole("status").textContent).toContain(
      "No change selected",
    );
    expect(form.getByText("What a restriction changes.")).toBeTruthy();
    fireEvent.change(form.getByLabelText("Public alias"), {
      target: { value: "\u200B\u2060 " },
    });
    expect(form.getByRole("status").textContent).toContain(
      "No change selected",
    );
    fireEvent.click(dialogButton(dialog, "Restrict"));
    expect((await form.findByRole("alert")).textContent).toBe(
      "Choose what to change.",
    );
    expect(posts[0]?.body).toEqual({ reason: "Field security" });
    postReply = () => ({ status: 200, body: { worker: current } });
    fireEvent.change(form.getByLabelText("Public alias"), {
      target: { value: "Heron" },
    });
    expect(form.queryByRole("alert")).toBeNull();
    expect(form.getByRole("status").textContent).toBe(
      "The level stays Standard. Save the public alias. This won’t withdraw the public profile or updates.",
    );
    fireEvent.click(dialogButton(dialog, "Restrict"));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({
      path: `/api/admin/workers/${WORKER}/restrict`,
      body: { alias: "Heron", reason: "Field security" },
    });
  });

  it("shows the effect of a higher level or Do not publish before submitting at the current level (UI-059)", async () => {
    current = worker({ securityLevel: "standard", publicAlias: "Kite" });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    const form = within(dialog);
    const preview = () => form.getByRole("status").textContent;
    fireEvent.click(form.getByRole("radio", { name: "Sensitive" }));
    expect(preview()).toBe(
      "Raise the level to Sensitive. This won’t withdraw the public profile or updates.",
    );
    fireEvent.click(form.getByRole("radio", { name: "Restricted" }));
    expect(preview()).toBe("Raise the level to Restricted.");
    fireEvent.click(form.getByRole("radio", { name: "Standard" }));
    expect(preview()).toContain("No change selected");
    fireEvent.click(form.getByRole("checkbox", { name: "Do not publish" }));
    expect(preview()).toBe("The level stays Standard. Turn on Do not publish.");
    fillReason(dialog);
    fireEvent.click(dialogButton(dialog, "Restrict"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      doNotPublish: true,
      reason: "Field security",
    });
  });

  it("keeps alias edits available on a Restricted worker without implying a level change (UI-059)", async () => {
    current = worker({
      securityLevel: "restricted",
      securityLevelSource: "manual",
      publicAlias: "Kite",
    });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    const form = within(dialog);
    expect(
      form.getByRole("radio", { name: "Restricted", checked: true }),
    ).toBeTruthy();
    expect(form.getAllByRole("radio")).toHaveLength(2);
    fireEvent.change(form.getByLabelText("Public alias"), {
      target: { value: "Heron" },
    });
    expect(form.getByRole("status").textContent).toBe(
      "The level stays Restricted. Save the public alias.",
    );
    fillReason(dialog);
    fireEvent.click(dialogButton(dialog, "Restrict"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      alias: "Heron",
      reason: "Field security",
    });
  });

  it("Restrict judges the alias as the database does: an invisible-only alias is no alias, so a restricted level without a stored alias cannot be sent, and with a stored alias it is not sent (review fix)", async () => {
    current = worker({ securityLevel: "standard", publicAlias: null });
    show();
    let dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Restricted" }));
    fireEvent.change(within(dialog).getByLabelText("Public alias"), {
      target: { value: "\u200B\u2060 " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    await expect(
      within(dialog).findByText(
        "A restricted or high-risk worker needs a public alias.",
      ),
    ).resolves.toBeTruthy();
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    current = worker({ securityLevel: "standard", publicAlias: "Kite" });
    await act(async () => {
      await client.invalidateQueries();
    });
    dialog = await openDialog(/Restrict Worker Kestrel/);
    await waitFor(() =>
      expect(
        within(dialog).getByText("Leave empty to keep Kite."),
      ).toBeTruthy(),
    );
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.change(within(dialog).getByLabelText("Public alias"), {
      target: { value: "\uFEFF\u00A0" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      doNotPublish: true,
      reason: "Field security",
    });
  });

  it("once the legal name is shown, the dialog offers one action, Hide, which clears it and closes; no Cancel and no spent Show button remain (review fix)", async () => {
    postReply = () => ({
      status: 200,
      body: {
        party_id: current.partyId,
        legal_name: SECRET,
        real_country: null,
        precise_location: null,
        real_photo_asset_id: null,
      },
    });
    show();
    const dialog = await openReveal();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent?.trim()),
    ).toEqual(["Cancel", "Show legal name", "Close"]);
    fillReason(dialog, "Visa paperwork");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show legal name" }),
    );
    await within(dialog).findByText(SECRET);
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent?.trim()),
    ).toEqual(["Hide", "Close"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(SECRET);
  });

  const checked = (dialog: HTMLElement) =>
    within(dialog)
      .queryAllByRole("radio")
      .filter((radio) => radio.getAttribute("aria-checked") === "true")
      .map((radio) => radio.getAttribute("aria-label") ?? radio.id);

  const levelUnder = async (overrides: Partial<Worker>) => {
    current = worker(overrides);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          {
            standard: "Standard",
            sensitive: "Sensitive",
            restricted: "Restricted",
            high_risk: "High risk",
          }[current.securityLevel],
          { selector: "dd *, dd" },
        ),
      ).toBeTruthy(),
    );
  };

  it("B3 (bot round): Restrict, when the worker's level rises under the open dialog past the chosen level, selects the current level and sends no level; the reason and alias stay", async () => {
    current = worker({ securityLevel: "sensitive" });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Restricted" }));
    fireEvent.change(within(dialog).getByLabelText("Public alias"), {
      target: { value: "Heron" },
    });
    fillReason(dialog);
    await levelUnder({
      securityLevel: "high_risk",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
    expect(
      within(dialog)
        .getByRole("radio", { name: "High risk" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    const aliasField = within(dialog).getByLabelText("Public alias");
    assert.instanceOf(aliasField, HTMLInputElement);
    expect(aliasField.value).toBe("Heron");
    expect(reasonField(dialog).value).toBe("Field security");
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      alias: "Heron",
      reason: "Field security",
    });
  });

  it("B3 (bot round): Restrict, when the worker's level falls under the open dialog, selects the new current level instead of the one chosen against the old options", async () => {
    current = worker({
      securityLevel: "restricted",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fireEvent.click(within(dialog).getByRole("radio", { name: "High risk" }));
    fillReason(dialog);
    await levelUnder({
      securityLevel: "sensitive",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    expect(
      within(dialog)
        .getByRole("radio", { name: "Sensitive" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(dialog)
        .getByRole("radio", { name: "High risk" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      doNotPublish: true,
      reason: "Field security",
    });
  });

  it("B3 (bot round): Lift, when the worker's level falls under the open dialog below the chosen level, selects nothing and sends nothing until a level shown is chosen; the reason stays", async () => {
    current = worker({
      securityLevel: "high_risk",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    show();
    const dialog = await openDialog(/Lift restriction for Worker Kestrel/);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Restricted" }));
    fillReason(dialog);
    await levelUnder({
      securityLevel: "sensitive",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
    expect(
      within(dialog).getByRole("radio", { name: "Standard" }),
    ).toBeTruthy();
    expect(checked(dialog)).toEqual([]);

    const submit = within(dialog).getByRole("button", {
      name: "Lift restriction",
    });

    assert.instanceOf(submit, HTMLButtonElement);

    expect(submit.disabled).toBe(false);
    const form = submit.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    await expect(
      within(dialog).findByText("Choose what to change."),
    ).resolves.toBeTruthy();
    expect(posts).toEqual([]);
    expect(reasonField(dialog).value).toBe("Field security");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Standard" }));
    fireEvent.click(submit);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({
      level: "standard",
      reason: "Field security",
    });
  });

  it("B2 (bot round): an answer that the change may have been saved shows its text in the open dialog and reads the worker again", async () => {
    const text =
      "The change may have been saved. Reload this worker before trying again.";

    postReply = () => ({
      status: 500,
      body: { error: text, code: "OUTCOME_UNKNOWN", requestId: "r" },
    });
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );

    const reads = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === `/api/admin/workers/${WORKER}` && init?.method !== "POST",
      ).length;

    const before = reads();
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    const alert = await within(dialog).findByRole("alert");
    expect(within(alert).getByText("Change may have been saved")).toBeTruthy();
    expect(within(alert).getByText(text)).toBeTruthy();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(document.body.textContent).not.toContain(
      "Something went wrong. Nothing was changed.",
    );
  });

  it("while a security change is not confirmed, the header's alias and the dialogs say so instead of stating the stored values as current (AL-2674 note 13)", async () => {
    current = worker({ publicAlias: "Kite" });
    let readsFail = false;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({
          path: url,
          body: JSON.parse(z.string().parse(init.body)),
        });
        readsFail = true;

        return respond({
          status: 500,
          body: { error: "Lost", code: "OUTCOME_UNKNOWN", requestId: "r" },
        });
      }

      return respond(
        readsFail
          ? { status: 500, body: { error: "Unavailable" } }
          : { status: 200, body: { worker: current } },
      );
    });
    show();
    await expect(screen.findByText("Public alias: Kite")).resolves.toBeTruthy();
    const restrict = await openDialog(/Restrict Worker Kestrel/);
    expect(
      within(restrict).getByText("Leave empty to keep Kite."),
    ).toBeTruthy();
    fillReason(restrict);
    fireEvent.click(
      within(restrict).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.click(within(restrict).getByRole("button", { name: "Restrict" }));
    await expect(
      within(restrict).findByText(READ_FAILED_TOO),
    ).resolves.toBeTruthy();

    expect(screen.queryByText("Public alias: Kite")).toBeNull();
    expect(screen.getByText(`Public alias: ${NOT_CONFIRMED}`)).toBeTruthy();
    expect(within(restrict).queryByText(/keep Kite/)).toBeNull();
    expect(within(restrict).queryByText(/currently Sensitive/)).toBeNull();
    expect(within(restrict).queryByText(/The level stays/)).toBeNull();

    fireEvent.click(within(restrict).getByRole("button", { name: "Cancel" }));
    const confirm = await openDialog(/Confirm level for Worker Kestrel/);
    expect(within(confirm).queryByText(/The level stays/)).toBeNull();
    expect(
      within(confirm).getByText(/The current level is not confirmed/),
    ).toBeTruthy();
  });

  it("validates on submit: Confirm, Restrict, Lift and Reveal keep their button enabled, and a submit without a reason marks Reason invalid with its text, moves focus to it and sends nothing (WP5 rest 2b, issue 2835 item 1; red: the button is disabled and nothing says why)", async () => {
    show();
    await checkAccess();

    for (const [trigger, submitName] of [
      [/Confirm level for Worker Kestrel/, "Confirm level"],
      [/Restrict Worker Kestrel/, "Restrict"],
      [/Lift restriction for Worker Kestrel/, "Lift restriction"],
      [/Show legal name for Worker Kestrel/, "Show legal name"],
    ] as const) {
      const dialog = await openDialog(trigger);

      if (submitName === "Lift restriction") {
        fireEvent.click(
          within(dialog).getByRole("radio", { name: "Standard" }),
        );
      }

      const submit = within(dialog).getByRole("button", {
        name: submitName,
      });

      assert.instanceOf(submit, HTMLButtonElement);

      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      const reason = within(dialog).getByLabelText("Reason");
      await waitFor(() =>
        expect(reason.getAttribute("aria-invalid")).toBe("true"),
      );
      expect(document.activeElement).toBe(reason);
      expect(within(dialog).getByText("Give a reason.")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }

    expect(posts).toEqual([]);
  });

  it("W6 (fix round of 2869): a reason made only of invisible characters (a zero-width space and a word joiner) is no reason: the submit marks Reason invalid with its text and sends nothing (red: it is sent and the database refuses it)", async () => {
    show();
    const dialog = await openDialog(/Confirm level for Worker Kestrel/);
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "​⁠" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm level" }),
    );
    const reason = within(dialog).getByLabelText("Reason");
    await waitFor(() =>
      expect(reason.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(within(dialog).getByText("Give a reason.")).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it("validates on submit: Restrict to a restricted level with no stored alias and an alias of invisible characters marks the alias invalid and focuses it; Lift with nothing chosen marks the level choice and focuses its first level; nothing is sent (WP5 rest 2b, issue 2835 item 1; red: the button is disabled)", async () => {
    current = worker({ securityLevel: "standard", publicAlias: null });
    show();
    let dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Restricted" }));
    fireEvent.change(within(dialog).getByLabelText("Public alias"), {
      target: { value: "​ " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    const alias = within(dialog).getByLabelText("Public alias");
    await waitFor(() =>
      expect(alias.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement).toBe(alias);
    expect(
      within(dialog).getByText(
        "A restricted or high-risk worker needs a public alias.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    current = worker({
      securityLevel: "restricted",
      securityLevelSource: "manual",
      publicAlias: "Birch",
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    dialog = await openDialog(/Lift restriction for Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Lift restriction" }),
    );
    await waitFor(() =>
      expect(within(dialog).getByText("Choose what to change.")).toBeTruthy(),
    );
    expect(document.activeElement).toBe(
      within(dialog).getAllByRole("radio")[0],
    );
    expect(posts).toEqual([]);
  });

  const MAY_HAVE_SAVED =
    "The change may have been saved. Reload this worker before trying again.";

  const recordReads = () =>
    fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === `/api/admin/workers/${WORKER}` && init?.method !== "POST",
    ).length;

  it("a command whose answer is lost, or is a 2xx that is not the worker envelope, shows that the change may have been saved and reads the worker again (WP5 rest 2b, issue 2835: the lost answer and item 2; red: nothing was changed, or the body taken as the worker)", async () => {
    for (const reply of [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => ({ status: 200, body: { worker: { assignmentId: WORKER } } }),
      () => ({ status: 200, body: { ok: true } }),
    ]) {
      postReply = reply;
      const view = show();
      const dialog = await openDialog(/Restrict Worker Kestrel/);
      fillReason(dialog);
      fireEvent.click(
        within(dialog).getByRole("checkbox", { name: "Do not publish" }),
      );
      const before = recordReads();
      fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
      const alert = await within(dialog).findByRole("alert");
      expect(
        within(alert).getByText("Change may have been saved"),
      ).toBeTruthy();
      expect(within(alert).getByText(MAY_HAVE_SAVED)).toBeTruthy();
      await waitFor(() => expect(recordReads()).toBeGreaterThan(before));
      view.unmount();
      client.clear();
    }
  });

  it("a reveal whose answer is lost or malformed says the change may have been saved, shows no value, and sends one request with no retry of its own (WP5 rest 2b, issue 2835: the malformed reveal and the lost answer; red: nothing was changed, or a partial value drawn)", async () => {
    for (const reply of [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => ({ status: 200, body: { legalName: SECRET } }),
    ]) {
      posts = [];
      postReply = reply;
      const view = show();
      const dialog = await openReveal();
      fillReason(dialog, "Visa paperwork");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Show legal name" }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        MAY_HAVE_SAVED,
      );
      expect(document.body.textContent).not.toContain(SECRET);
      expect(posts).toHaveLength(1);
      view.unmount();
      client.clear();
    }
  });

  it("a read whose 2xx is not the worker envelope shows that workers could not be loaded and draws no worker (WP5 rest 2b, issue 2835 item 2; red: the body drawn as the worker)", async () => {
    fetchMock.mockImplementation(async () =>
      respond({
        status: 200,
        body: { worker: { assignmentId: WORKER, displayName: "Half Kestrel" } },
      }),
    );
    show();
    await expect(
      screen.findByText("Workers could not be loaded."),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain("Half Kestrel");
  });

  it("with people.manage_members and safety.restrict_publication, a worker with no login offers Invite to sign in: the form validates on submit (address and reason marked, focus on the first), sends the address and reason to the worker's invite route, then says the invitation was emailed, with no link and no Copy, with the switch off as with it on; a worker with a login, or a caller without people.manage_members, has no Invite (WP5 rest 2b, worker invitations; red: no Invite)", async () => {
    state.mc = {
      capabilities: ["safety.restrict_publication", "people.manage_members"],
    };
    current = worker({ hasLogin: false });
    postReply = (path) =>
      path.endsWith("/invite")
        ? {
            status: 201,
            body: {
              invitation: {
                invitationId: "00000000-0000-4000-8000-00000000e0e1",
                email: "heron@example.org",
                expiresAt: "2026-12-05T09:00:00+00:00",
              },
              delivery: "mailed",
            },
          }
        : { status: 200, body: { worker: current } };
    const view = show();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create invitation" }),
    );
    const address = within(dialog).getByLabelText("E-mail address");
    await waitFor(() =>
      expect(address.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement).toBe(address);
    expect(
      within(dialog).getByLabelText("Reason").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(posts).toEqual([]);
    fireEvent.change(address, { target: { value: "heron@example.org" } });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Sign in to your record" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create invitation" }),
    );
    await expect(
      within(dialog).findByText("Invitation sent"),
    ).resolves.toBeTruthy();
    expect(
      within(dialog).queryByRole("textbox", { name: /invitation/i }),
    ).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Copy" })).toBeNull();
    expect(dialog.textContent).not.toContain("/invite/");
    expect(posts).toEqual([
      {
        path: `/api/admin/workers/${WORKER}/invite`,
        body: { email: "heron@example.org", reason: "Sign in to your record" },
      },
    ]);
    view.unmount();
    client.clear();
    current = worker({ hasLogin: true });
    const linked = show();
    await expect(screen.findByText("Linked")).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    ).toBeNull();
    linked.unmount();
    client.clear();
    current = worker({ hasLogin: false });
    state.mc = { capabilities: ["safety.restrict_publication"] };
    show();
    await expect(screen.findByText("Not linked")).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    ).toBeNull();
  });

  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "with the switch %s, the invitation is emailed from the organization: the dialog says so and shows no link or Copy (AL-2671 N4 2b)",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        state.mc = {
          capabilities: [
            "safety.restrict_publication",
            "people.manage_members",
          ],
        };
        current = worker({ hasLogin: false });
        postReply = (path) =>
          path.endsWith("/invite")
            ? {
                status: 201,
                body: {
                  invitation: {
                    invitationId: "00000000-0000-4000-8000-00000000e0e1",
                    email: "heron@example.org",
                    expiresAt: "2026-12-05T09:00:00+00:00",
                  },
                  delivery: "mailed",
                },
              }
            : { status: 200, body: { worker: current } };
        show();
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Invite to sign in: Worker Kestrel",
          }),
        );
        const dialog = await screen.findByRole("dialog");
        fireEvent.change(within(dialog).getByLabelText("E-mail address"), {
          target: { value: "heron@example.org" },
        });
        fireEvent.change(within(dialog).getByLabelText("Reason"), {
          target: { value: "Sign in to your record" },
        });
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Create invitation" }),
        );
        await expect(
          within(dialog).findByText("Invitation sent"),
        ).resolves.toBeTruthy();
        expect(
          within(dialog).getByText(
            "We’ve emailed heron@example.org a link to accept the invitation. It works once, until the invitation expires.",
          ),
        ).toBeTruthy();
        expect(within(dialog).queryByRole("textbox")).toBeNull();
        expect(
          within(dialog).queryByRole("button", { name: "Copy" }),
        ).toBeNull();
        expect(dialog.textContent).not.toContain("/invite/");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "with the switch %s, says the invitation was emailed only when it was, gives the failure guidance when it was not, and announces a sent invitation in a status region mounted empty before the submit (items 34, 35)",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        state.mc = {
          capabilities: [
            "safety.restrict_publication",
            "people.manage_members",
          ],
        };
        let delivery: "mailed" | "not-mailed" = "mailed";
        current = worker({ hasLogin: false });
        postReply = (path) =>
          path.endsWith("/invite")
            ? {
                status: 201,
                body: {
                  invitation: {
                    invitationId: "00000000-0000-4000-8000-00000000e0e2",
                    email: "heron@example.org",
                    expiresAt: "2026-12-05T09:00:00+00:00",
                  },
                  delivery,
                },
              }
            : { status: 200, body: { worker: current } };
        show();

        const ask = async () => {
          fireEvent.click(
            await screen.findByRole("button", {
              name: "Invite to sign in: Worker Kestrel",
            }),
          );
          const dialog = await screen.findByRole("dialog");

          return dialog;
        };

        const send = (dialog: HTMLElement) => {
          fireEvent.change(within(dialog).getByLabelText("E-mail address"), {
            target: { value: "heron@example.org" },
          });
          fireEvent.change(within(dialog).getByLabelText("Reason"), {
            target: { value: "Sign in to your record" },
          });
          fireEvent.click(
            within(dialog).getByRole("button", { name: "Create invitation" }),
          );
        };

        const dialog = await ask();
        const region = dialog.querySelector('[role="status"]');
        assert.isNotNull(region, "mounted before the submit");
        expect(region.textContent).toBe("");
        send(dialog);
        await waitFor(() =>
          expect(region.textContent).toBe(
            "We’ve emailed heron@example.org a link to accept the invitation. It works once, until the invitation expires.",
          ),
        );
        expect(region.isConnected).toBe(true);
        fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));

        delivery = "not-mailed";
        const again = await ask();
        send(again);
        await expect(
          within(again).findByText("Invitation created"),
        ).resolves.toBeTruthy();
        expect(again.textContent).not.toContain("accept from the email");
        expect(again.textContent).toContain(
          "We couldn’t confirm its email was sent.",
        );
        expect(again.textContent).not.toMatch(/not sent|No email was sent/);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    [
      "suppressed",
      "Invitation not sent",
      "No email was sent.",
      "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
    ],
    [
      "do_not_contact",
      "Invitation not sent",
      "No email was sent.",
      "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
    ],
    [
      "unavailable",
      "Invitation created",
      "We couldn’t confirm its email was sent.",
      "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
    ],
  ] as const)(
    "announces why the invitation was not mailed (%s) in the alert where not mailed is announced, in words about the organization's own records (AL-2681 P3b-2a)",
    async (reason, title, line, sentence) => {
      state.mc = {
        capabilities: ["safety.restrict_publication", "people.manage_members"],
      };
      current = worker({ hasLogin: false });
      postReply = (path) =>
        path.endsWith("/invite")
          ? {
              status: 201,
              body: {
                invitation: {
                  invitationId: "00000000-0000-4000-8000-00000000e0e3",
                  email: "heron@example.org",
                  expiresAt: "2026-12-05T09:00:00+00:00",
                },
                delivery: "not-mailed",
                reason,
              },
            }
          : { status: 200, body: { worker: current } };
      show();
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Invite to sign in: Worker Kestrel",
        }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("E-mail address"), {
        target: { value: "heron@example.org" },
      });
      fireEvent.change(within(dialog).getByLabelText("Reason"), {
        target: { value: "Sign in to your record" },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Create invitation" }),
      );
      await expect(within(dialog).findByText(title)).resolves.toBeTruthy();
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        sentence,
      );
      expect(dialog.textContent).toContain(line);
      expect(dialog.textContent.includes("No email was sent.")).toBe(
        reason !== "unavailable",
      );
    },
  );

  it("W5 (fix round of 2869): an invite refused 403 shows the route's own sentence, which names the missing permission, not the Restrict publication line (red: every 403 reads as the Restrict publication line)", async () => {
    state.mc = {
      capabilities: ["safety.restrict_publication", "people.manage_members"],
    };
    current = worker({ hasLogin: false });
    postReply = (path) =>
      path.endsWith("/invite")
        ? {
            status: 403,
            body: {
              error:
                "Inviting a worker to sign in needs the Manage members permission.",
              code: "NOT_PERMITTED",
            },
          }
        : { status: 200, body: { worker: current } };
    show();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("E-mail address"), {
      target: { value: "heron@example.org" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Sign in to your record" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create invitation" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Inviting a worker to sign in needs the Manage members permission.",
    );
  });

  async function issueInvitation() {
    state.mc = {
      capabilities: ["safety.restrict_publication", "people.manage_members"],
    };
    current = worker({ hasLogin: false });
    postReply = (path) =>
      path.endsWith("/invite")
        ? {
            status: 201,
            body: {
              invitation: {
                invitationId: "00000000-0000-4000-8000-00000000e0e1",
                email: "heron@example.org",
                expiresAt: "2026-12-05T09:00:00+00:00",
              },
              delivery: "mailed",
            },
          }
        : { status: 200, body: { worker: current } };
    show();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("E-mail address"), {
      target: { value: "heron@example.org" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Sign in to your record" },
    });

    return dialog;
  }

  it("issue 2835 item 5 (28 November): an issued invitation's outcome stays on screen when the read of the worker after it fails (red: the record turns into its error line and the outcome is gone)", async () => {
    const dialog = await issueInvitation();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({
          path: url,
          body: JSON.parse(z.string().parse(init.body)),
        });

        return respond(await postReply(url));
      }

      return respond({ status: 500, body: { error: "down" } });
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create invitation" }),
    );
    await within(dialog).findByText("Invitation sent");
    await waitFor(() =>
      expect(client.getQueryState(["admin", "workers", WORKER])?.status).toBe(
        "error",
      ),
    );
    const open = screen.getByRole("dialog");
    expect(within(open).getByText("Invitation sent")).toBeTruthy();
  });

  describe("an invitation whose outcome is unknown stays held: neither the worker's record nor the organization's invitations, which cannot show whose an invitation is, release it (AL-2674 note 12)", () => {
    const INVITATIONS = "/api/admin/members/invitations";

    const pending = {
      id: "00000000-0000-4000-8000-00000000e0e1",
      tenant_id: "00000000-0000-4000-8000-00000000a0a1",
      email: "heron@example.org",
      role: "missionary",
      staff_role: null,
      is_tenant_admin: false,
      purpose: "member_invite",
      delivery_mode: "email",
      status: "issued",
      expires_at: "2099-12-05T09:00:00+00:00",
      created_at: "2026-11-28T09:00:00+00:00",
    };

    async function inviteWithUnknownOutcome(
      invitations: unknown[],
      before: unknown[] = [],
      readFails = () => false,
    ) {
      const dialog = await issueInvitation();
      let sent = false;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          sent = true;
          posts.push({
            path: url,
            body: JSON.parse(z.string().parse(init.body)),
          });

          return respond({ status: 502, body: null });
        }

        if (url.startsWith(INVITATIONS)) {
          if (readFails()) {
            return respond({ status: 503, body: null });
          }

          return respond({
            status: 200,
            body: { invitations: sent ? invitations : before },
          });
        }

        return respond({ status: 200, body: { worker: current } });
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Create invitation" }),
      );

      return dialog;
    }

    const invitationReads = () =>
      fetchMock.mock.calls.filter(([url]) => url.startsWith(INVITATIONS))
        .length;

    async function expectStillHeld(dialog: HTMLElement) {
      await waitFor(() => expect(invitationReads()).toBeGreaterThan(0));
      await expect(
        within(dialog).findByText(/invitation list cannot show which worker/i),
      ).resolves.toBeTruthy();
      expect(
        within(dialog).queryByRole("button", { name: "Reload invitations" }),
      ).toBeNull();
      expect(within(dialog).queryByText(/couldn’t be read either/i)).toBeNull();
      expect(
        within(dialog).getByText("Invitation may have been created"),
      ).toBeTruthy();
      expect(
        within(dialog).queryByText(/is already waiting to be accepted/i),
      ).toBeNull();
      expect(posts.filter(({ path }) => path.endsWith("/invite"))).toHaveLength(
        1,
      );
    }

    it("reloads invitations without creating another when the list cannot identify the worker", async () => {
      let fails = true;
      const dialog = await inviteWithUnknownOutcome([], [], () => fails);

      const retry = await within(dialog).findByRole("button", {
        name: "Reload invitations",
      });

      expect(within(dialog).getByText(/couldn’t be read either/i)).toBeTruthy();
      expect(
        within(dialog).getByText(
          "Don’t send another invitation until you know whether this one was created.",
        ),
      ).toBeTruthy();
      expect(within(dialog).queryByText(/reload this worker/i)).toBeNull();
      const readsBeforeReload = invitationReads();
      fails = false;
      fireEvent.click(retry);
      await expectStillHeld(dialog);
      expect(invitationReads()).toBeGreaterThan(readsBeforeReload);
      expect(dialogButton(dialog, "Create invitation").disabled).toBe(true);
    });

    it("a live invitation for that address that appears after Create, as another worker's invitation sent at the same time would, keeps the hold through Cancel and reopening (red: released as waiting, and Create offered again once Done)", async () => {
      const dialog = await inviteWithUnknownOutcome([pending]);
      await expectStillHeld(dialog);
      expect(dialogButton(dialog, "Create invitation").disabled).toBe(true);

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(
        screen.getByRole("button", {
          name: "Invite to sign in: Worker Kestrel",
        }),
      );
      const reopened = await screen.findByRole("dialog");
      expect(
        within(reopened).getByText("Invitation may have been created"),
      ).toBeTruthy();
      expect(dialogButton(reopened, "Create invitation").disabled).toBe(true);
      expect(
        within(reopened).queryByText(/is already waiting to be accepted/i),
      ).toBeNull();
      expect(posts.filter(({ path }) => path.endsWith("/invite"))).toHaveLength(
        1,
      );
    });

    it("an expired invitation for that address, whose stored status still says issued, keeps the hold (red: released as waiting, and Create offered again once Done)", async () => {
      const dialog = await inviteWithUnknownOutcome([
        { ...pending, expires_at: "2020-01-01T00:00:00+00:00" },
      ]);

      await expectStillHeld(dialog);
      expect(dialogButton(dialog, "Create invitation").disabled).toBe(true);
    });

    it("a live invitation for that address that was already waiting before Create, as for another worker sharing it, keeps the hold (red: released as this worker's invitation)", async () => {
      const dialog = await inviteWithUnknownOutcome([pending], [pending]);
      await expectStillHeld(dialog);
      expect(dialogButton(dialog, "Create invitation").disabled).toBe(true);
    });

    it("a read that shows only another address's invitation keeps the hold: Create stays unavailable and the invitation is still said to be unconfirmed (red: released, and Create offered again)", async () => {
      const dialog = await inviteWithUnknownOutcome([
        { ...pending, email: "other@example.org" },
      ]);

      await waitFor(() => expect(invitationReads()).toBeGreaterThan(0));
      await expect(
        within(dialog).findByText(/invitation list cannot show which worker/i),
      ).resolves.toBeTruthy();
      expect(
        within(dialog).queryByRole("button", { name: "Reload invitations" }),
      ).toBeNull();
      expect(within(dialog).queryByText(/couldn’t be read either/i)).toBeNull();
      expect(
        within(dialog).getByText("Invitation may have been created"),
      ).toBeTruthy();
      expect(dialogButton(dialog, "Create invitation").disabled).toBe(true);
      expect(
        within(dialog).queryByText(/is already waiting to be accepted/i),
      ).toBeNull();
      expect(posts.filter(({ path }) => path.endsWith("/invite"))).toHaveLength(
        1,
      );
    });
  });

  it("fix round C4: the invitation's e-mail address is a required input (red: not required)", async () => {
    const dialog = await issueInvitation();
    const emailField = within(dialog).getByLabelText("E-mail address");
    assert.instanceOf(emailField, HTMLInputElement);
    expect(emailField.required).toBe(true);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create invitation" }),
    );
    await expect(
      within(dialog).findByText("Invitation sent"),
    ).resolves.toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("issue 2835 item 7: Lift's message on Clear do not publish is tied to the checkbox by aria-describedby (red: the checkbox is marked invalid with no description)", async () => {
    current = worker({
      securityLevel: "standard",
      securityLevelSource: "manual",
      doNotPublish: true,
    });
    show();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Lift restriction for Worker Kestrel",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Back home" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Lift restriction" }),
    );

    const box = within(dialog).getByRole("checkbox", {
      name: "Clear do not publish",
    });

    await waitFor(() => expect(box.getAttribute("aria-invalid")).toBe("true"));
    const described = (box.getAttribute("aria-describedby") ?? "").split(" ");
    expect(
      described.map(
        (idref) => document.querySelector(`[id="${idref}"]`)?.textContent,
      ),
    ).toContain("Choose what to change.");
  });
});

describe("AL-2674: a worker's command reads its route's answer through the routes' schema", () => {
  const UNKNOWN =
    "The change may have been saved. Reload this worker before trying again.";

  const FAILURE = "Something went wrong. Nothing was changed.";

  function answerPostsWith(
    reply: { status: number; body: unknown },
    { gateReads = true } = {},
  ) {
    let release = () => {};
    let gate = Promise.resolve();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({
          path: url,
          body: JSON.parse(z.string().parse(init.body)),
        });

        if (gateReads) {
          gate = new Promise<void>((resolve) => {
            release = resolve;
          });
        }

        return respond(reply);
      }

      await gate;

      return respond({ status: 200, body: { worker: current } });
    });

    return { release: () => release() };
  }

  async function restrict() {
    show();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));

    return dialog;
  }

  const restrictButton = (dialog: HTMLElement) =>
    dialogButton(dialog, "Restrict");

  it.each([
    [
      "the route's own unknown answer",
      {
        status: 500,
        body: { error: UNKNOWN, code: "OUTCOME_UNKNOWN", requestId: "r" },
      },
    ],
    ["a 500 the screen cannot read", { status: 500, body: { message: "x" } }],
    ["a 502 with no body", { status: 502, body: null }],
    [
      "a 500 with a code the screen does not know",
      { status: 500, body: { error: "Detail", code: "MYSTERY" } },
    ],
    [
      "a 2xx naming another worker",
      {
        status: 200,
        body: {
          worker: worker({
            assignmentId: "00000000-0000-4000-8000-00000000c0c2",
          }),
        },
      },
    ],
  ])(
    "after %s, says the change may have been saved in title and body and holds Restrict until the worker is read again, even when the dialog is reopened",
    async (_case, reply) => {
      const read = answerPostsWith(reply);
      const dialog = await restrict();
      const alert = await within(dialog).findByRole("alert");
      expect(
        within(alert).getByText("Change may have been saved"),
      ).toBeTruthy();
      expect(within(alert).getByText(UNKNOWN)).toBeTruthy();
      expect(document.body.textContent).not.toContain(FAILURE);
      expect(document.body.textContent).not.toContain("Detail");
      await waitFor(() => expect(restrictButton(dialog).disabled).toBe(true));

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const reopened = await openDialog(/Restrict Worker Kestrel/);
      expect(restrictButton(reopened).disabled).toBe(true);
      expect(
        within(within(reopened).getByRole("alert")).getByText(UNKNOWN),
      ).toBeTruthy();

      read.release();
      await waitFor(() =>
        expect(restrictButton(reopened).disabled).toBe(false),
      );
      expect(posts).toHaveLength(1);
    },
  );

  it("keeps Restrict unavailable after an unknown outcome until worker details reload", async () => {
    let readable = true;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({
          path: url,
          body: JSON.parse(z.string().parse(init.body)),
        });
        readable = false;

        return respond({ status: 502, body: null });
      }

      return respond(
        readable
          ? { status: 200, body: { worker: current } }
          : { status: 500, body: { error: "down" } },
      );
    });
    const dialog = await restrict();

    await expect(
      within(dialog).findByText(READ_FAILED_TOO),
    ).resolves.toBeTruthy();
    const alert = within(dialog).getByRole("alert");
    expect(within(alert).getByText("Change may have been saved")).toBeTruthy();
    expect(within(alert).getByText(UNKNOWN)).toBeTruthy();
    expect(restrictButton(dialog).disabled).toBe(true);

    readable = true;
    fireEvent.click(
      within(alert).getByRole("button", { name: "Reload worker details" }),
    );

    await waitFor(() => expect(restrictButton(dialog).disabled).toBe(false));
    expect(within(dialog).queryByText(READ_FAILED_TOO)).toBeNull();
    expect(posts).toHaveLength(1);
  });

  it("while a security change's outcome is unknown, the record says Not confirmed for its level, alias, Do not publish and badges instead of the old values, until the worker is read again (red: the old level shown as current)", async () => {
    const valueOf = (label: string) =>
      screen.getByText(label, { selector: "dt" }).nextElementSibling
        ?.textContent;

    const read = answerPostsWith({ status: 502, body: null });
    show();
    await screen.findByText("Level", { selector: "dt" });
    const level = valueOf("Level");
    expect(level).toBe("Sensitive");
    expect(screen.getByText("Security level unreviewed")).toBeTruthy();
    const dialog = await openDialog(/Restrict Worker Kestrel/);
    fillReason(dialog);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Do not publish" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
    await within(dialog).findByText("Change may have been saved");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(valueOf("Level")).toBe(NOT_CONFIRMED);
    expect(valueOf("Public alias")).toBe(NOT_CONFIRMED);
    expect(valueOf("Do not publish")).toBe(NOT_CONFIRMED);
    expect(screen.queryByText("Security level unreviewed")).toBeNull();
    expect(valueOf("Login")).toBe("Linked");

    read.release();
    await waitFor(() => expect(valueOf("Level")).toBe(level));
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
    expect(screen.getByText("Security level unreviewed")).toBeTruthy();
  });

  it("an invitation whose outcome is unknown holds Create invitation only: Restrict stays available while the worker is read again (red: the invitation's hold held every change to the worker)", async () => {
    state.mc = {
      capabilities: ["safety.restrict_publication", "people.manage_members"],
    };
    current = worker({ hasLogin: false });
    const read = answerPostsWith({ status: 502, body: null });
    show();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Invite to sign in: Worker Kestrel",
      }),
    );
    const invite = await screen.findByRole("dialog");
    fireEvent.change(within(invite).getByLabelText("E-mail address"), {
      target: { value: "heron@example.org" },
    });
    fillReason(invite, "Sign in to your record");

    const create = within(invite).getByRole("button", {
      name: "Create invitation",
    });

    assert.instanceOf(create, HTMLButtonElement);

    fireEvent.click(create);
    await expect(
      within(invite).findByText("Invitation may have been created"),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(create.disabled).toBe(true));
    fireEvent.click(within(invite).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const restricting = await openDialog(/Restrict Worker Kestrel/);
    expect(restrictButton(restricting).disabled).toBe(false);
    expect(within(restricting).queryByRole("alert")).toBeNull();
    read.release();
  });

  it.each([
    [
      "a busy refusal",
      {
        status: 503,
        body: { error: "Mission Control is busy. Try again.", code: "RETRY" },
      },
      "Mission Control is busy. Try again.",
    ],
    [
      "the route saying nothing was changed",
      { status: 500, body: { error: FAILURE } },
      FAILURE,
    ],
    [
      "a refusal whose code the screen does not know",
      { status: 400, body: { error: "Private detail", code: "MYSTERY" } },
      FAILURE,
    ],
  ])(
    "after %s, says what the route refused and leaves Restrict available",
    async (_case, reply, words) => {
      answerPostsWith(reply, { gateReads: false });
      const dialog = await restrict();
      const alert = await within(dialog).findByRole("alert");
      expect(alert.textContent).toBe(words);
      expect(document.body.textContent).not.toContain("Private detail");
      expect(restrictButton(dialog).disabled).toBe(false);
    },
  );
});

describe("Access to a worker’s protected identity", () => {
  const access = "/api/admin/worker-clearance/access";
  const grantId = "00000000-0000-4000-8000-00000000d100";
  const person = "00000000-0000-4000-8000-00000000d101";
  const requestedAt = "2027-01-01T08:00:00Z";

  function setup(own: boolean, cleared = false, restricts = false) {
    state.mc = {
      capabilities: restricts ? ["safety.restrict_publication"] : [],
    };
    current = worker({ hasLegalIdentity: restricts ? true : null });

    let asked = false;

    const item = {
      id: grantId,
      party_id: current.partyId,
      user_id: person,
      person_name: "Requester",
      grant_type: "requested",
      state: "requested",
      requested_at: requestedAt,
      expires_at: null,
    };

    const request = {
      id: item.id,
      party_id: item.party_id,
      assignment_id: current.assignmentId,
      worker_label: current.displayName,
      user_id: item.user_id,
      person_name: item.person_name,
      own,
      grant_type: item.grant_type,
      reason: "Arrange a visa",
      requested_days: 2,
      requested_at: requestedAt,
      granted_at: null,
      expires_at: null,
      ended_at: null,
      live: false,
      reads: 0,
    };

    fetchMock.mockImplementation(async (path, init) => {
      if (init?.method === "POST") {
        posts.push({ path, body: JSON.parse(z.string().parse(init.body)) });
        asked = true;

        if (path.endsWith("/decision")) {
          return respond({ status: 200, body: { changed: true } });
        }

        return respond({
          status: 200,
          body: path.endsWith("/emergency")
            ? { id: grantId, expires_at: "2099-02-01T12:00:00Z" }
            : { id: grantId },
        });
      }

      if (path === `${access}?partyId=${current.partyId}`) {
        return respond({
          status: 200,
          body: {
            clearance: cleared,
            own:
              asked && !cleared
                ? [
                    {
                      id: grantId,
                      party_id: current.partyId,
                      state: "requested",
                      grant_type: "requested",
                      requested_at: requestedAt,
                      expires_at: null,
                    },
                  ]
                : [],
            queue: cleared
              ? {
                  counts: { requests: 1, live: 0, reviews: 0 },
                  requests: [
                    request,
                    {
                      ...request,
                      id: person,
                      party_id: person,
                      reason: "Other worker's reason",
                    },
                  ],
                  live: [],
                  reviews: [],
                }
              : null,
          },
        });
      }

      return respond({ status: 200, body: { worker: current } });
    });

    show();
  }

  it("shows no legal name control to somebody who can restrict publication but has neither clearance nor a grant", async () => {
    setup(false, false, true);
    await screen.findByRole("button", { name: "Restrict Worker Kestrel" });
    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();

    await checkAccess();
    await screen.findByLabelText("Why you need access");
    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();
  });

  it.each([
    [
      "the clearance refusal in the route's words",
      {
        error: "This needs Security Clearance.",
        code: "SECURITY_CLEARANCE_REQUIRED",
      },
      "This needs Security Clearance.",
    ],
    [
      "what gives access when a refusal has no code",
      { error: "Forbidden" },
      NEEDS_ACCESS,
    ],
    [
      "the request to confirm a password",
      {
        error: "Confirm your password to continue.",
        code: "FRESH_PROOF_REQUIRED",
      },
      "Confirm your password to continue.",
    ],
  ])("a refused reveal shows %s", async (_what, body, message) => {
    postReply = (path) =>
      path.endsWith("/reveal?includePhoto=1")
        ? { status: 403, body }
        : { status: 500, body: {} };
    show();
    const dialog = await openReveal();
    fillReason(dialog, "Visa paperwork");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show legal name" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(message);
    expect(posts).toHaveLength(1);
  });

  it("a reveal refused because no legal name is recorded says so", async () => {
    postReply = () => ({
      status: 404,
      body: {
        error: "No legal name is recorded for this worker.",
        code: "NO_IDENTITY",
      },
    });
    show();
    const dialog = await openReveal();
    fillReason(dialog, "Visa paperwork");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Show legal name" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "No legal name is recorded for this worker.",
    );
  });

  it("accepts a reason and a limited duration without giving publication or care rights", async () => {
    setup(false);
    await checkAccess();

    fireEvent.change(await screen.findByLabelText("Why you need access"), {
      target: { value: "Travel papers" },
    });
    fireEvent.change(screen.getByLabelText("Days of access"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Request access" }));

    await expect(screen.findByText("Waiting for review")).resolves.toBeTruthy();

    const { requestId } = z
      .object({ requestId: z.uuid() })
      .parse(posts[0]?.body);

    expect(posts).toEqual([
      {
        path: `/api/admin/worker-clearance/workers/${current.partyId}/request`,
        body: {
          requestId,
          reason: "Travel papers",
          days: 2,
        },
      },
    ]);
    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();
    expect(cache()).not.toContain("Travel papers");
  });

  it("shows only the current worker’s requests and cannot approve the viewer's own request", async () => {
    setup(true, true);
    await checkAccess();

    await expect(screen.findByText("Arrange a visa")).resolves.toBeTruthy();
    expect(screen.queryByText("Other worker's reason")).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(cache()).not.toContain("Arrange a visa");
  });

  it("a second reviewer can approve only the named request for the requested period", async () => {
    setup(false, true);
    await checkAccess();

    fireEvent.click(
      await screen.findByRole("button", { name: "Approve for 2 days" }),
    );

    await waitFor(() =>
      expect(posts).toEqual([
        {
          path: `${access}/${grantId}/decision`,
          body: { allow: true, days: 2 },
        },
      ]),
    );
  });

  it("opens only a matching identity for a staff member who has a grant without safety controls", async () => {
    state.mc = { capabilities: [] };
    current = worker({ hasLegalIdentity: null });

    let opened = 0;
    let granted = true;

    fetchMock.mockImplementation(async (path, init) => {
      if (path === `${access}?partyId=${current.partyId}`) {
        return respond({
          status: 200,
          body: {
            clearance: false,
            queue: null,
            own: [
              {
                id: grantId,
                party_id: current.partyId,
                state: granted ? "granted" : "expired",
                grant_type: "requested",
                requested_at: requestedAt,
                expires_at: granted ? null : requestedAt,
              },
            ],
          },
        });
      }

      if (
        init?.method === "POST" &&
        path ===
          `/api/admin/worker-clearance/workers/${current.partyId}/reveal?includePhoto=1`
      ) {
        opened += 1;

        return respond({
          status: 200,
          body: {
            party_id: opened === 1 ? person : current.partyId,
            legal_name: SECRET,
            real_country: null,
            precise_location: null,
          },
        });
      }

      return respond({ status: 200, body: { worker: current } });
    });

    show();
    await checkAccess();
    await screen.findByText("You have access until revoked.");

    const reveal = async () => {
      const dialog = await openDialog(/Show legal name for Worker Kestrel/);

      fillReason(dialog, "Travel papers");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Show legal name" }),
      );

      return dialog;
    };

    const wrong = await reveal();

    await waitFor(() => expect(opened).toBe(1));
    await within(wrong).findByRole("alert");
    expect(document.body.textContent).not.toContain(SECRET);
    fireEvent.click(within(wrong).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const correct = await reveal();
    const name = await within(correct).findByText(SECRET);

    expect(name.closest("[data-sentry-block]")).not.toBeNull();
    expect(within(correct).queryByRole("img")).toBeNull();
    expect(cache()).not.toContain(SECRET);
    fireEvent.click(within(correct).getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    granted = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh access" }));
    await screen.findByLabelText("Why you need access");
    expect(
      screen.queryByRole("button", { name: /Show legal name/ }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("requests emergency access only with a full reason and never submits twice", async () => {
    setup(false);
    await checkAccess();
    fireEvent.click(
      await screen.findByRole("button", { name: "I need emergency access" }),
    );

    const start = screen.getByRole("button", {
      name: "Start 24-hour emergency access",
    });

    fireEvent.click(start);
    expect(posts).toHaveLength(0);

    const reason =
      "The family needs an emergency medical evacuation and I am arranging travel.";

    fireEvent.change(screen.getByLabelText("Why you need access"), {
      target: { value: reason },
    });
    fireEvent.click(start);
    fireEvent.click(start);
    await screen.findByText("Emergency access started.");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      path: `/api/admin/worker-clearance/workers/${current.partyId}/emergency`,
      body: { reason },
    });
    expect(cache()).not.toContain(reason);
  });
});
