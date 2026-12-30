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
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import CheckInPage from "../../../../apps/missionary/app/check-in/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import {
  markRouteRefusal,
  retiredScopeResponse,
} from "../../../../packages/database/request-scope-headers";
import { forgetUnconfirmedChange } from "../../../../packages/database/session-hold";
import { RetainedDraftProvider } from "../../../../packages/ui/hooks";
import { sessionEndsAndThePersonReturns } from "../../helpers/session-return";

import type {
  CheckInDraft,
  CheckInSave,
} from "../../../../packages/api/src/check-in/answer";

const ROUTE = "/api/missionary/check-in";
const FIELD = "Your check-in";

const OWNER = {
  userId: "00000000-0000-4000-9000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000a1",
  contextId: "00000000-0000-4000-8000-000000000001",
};

const revision = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const written = (text: string, number: number): CheckInDraft => ({
  text,
  revision: revision(number),
  savedAt: "2026-12-27T09:12:00+00:00",
  keptUntil: "2027-03-27T09:12:00+00:00",
});

const server = {
  offered: true,
  keptDays: 90,
  stored: null as CheckInDraft | null,
  emptyRevision: null as string | null,
  operationId: null as string | null,
  acceptedBase: null as string | null,
  sequence: 100,
  reads: 0,
  readFailure: null as Response | null,
  saves: Array.of<CheckInSave>(),
  before: (_sent: CheckInSave): Promise<Response | null> | Response | null =>
    null,
  after: (): Response | null => null,
};

const FRESH = { ...server };

const storedAnswer = () => ({
  keptDays: server.keptDays,
  draft: server.stored,
  blankRevision: server.emptyRevision ?? undefined,
});

function read() {
  server.reads += 1;

  if (server.readFailure) {
    return server.readFailure.clone();
  }

  return Response.json(
    server.offered || server.stored
      ? { state: "offered", ...storedAnswer(), readOnly: !server.offered }
      : { state: "not_offered" },
  );
}

function applySave(sent: CheckInSave) {
  const replay = server.operationId === sent.operationId;

  if (
    replay &&
    server.acceptedBase === sent.expectedRevision &&
    (server.stored?.text ?? "") === sent.text
  ) {
    return sent.expectedRevision === null
      ? Response.json({ state: "ready", revision: server.emptyRevision })
      : Response.json(storedAnswer());
  }

  if (
    !server.offered &&
    (!server.stored || sent.text !== "" || sent.expectedRevision === null)
  ) {
    return Response.json(
      { code: "not_offered", error: "Check-ins aren’t available." },
      { status: 409 },
    );
  }

  if (
    sent.expectedRevision === null &&
    !server.stored &&
    !server.emptyRevision
  ) {
    server.operationId = sent.operationId;
    server.acceptedBase = null;
    server.emptyRevision ??= revision(++server.sequence);

    return Response.json({ state: "ready", revision: server.emptyRevision });
  }

  const current = server.stored?.revision ?? server.emptyRevision;

  if (replay || sent.expectedRevision !== current) {
    return Response.json(
      {
        code: "conflict",
        error: "Changed",
        ...storedAnswer(),
        operationId: server.operationId,
      },
      { status: 409 },
    );
  }

  server.operationId = sent.operationId;
  server.acceptedBase = sent.expectedRevision;
  server.emptyRevision = sent.text ? null : revision(++server.sequence);
  server.stored = sent.text ? written(sent.text, ++server.sequence) : null;

  return server.after() ?? Response.json(storedAnswer());
}

async function put(sent: CheckInSave) {
  server.saves.push(sent);

  return (await server.before(sent)) ?? applySave(sent);
}

let client: QueryClient;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.assign(server, FRESH, { stored: null, saves: [] });
  client = new QueryClient();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
    if (route === `${ROUTE}/entry`) {
      return Response.json({
        state: server.offered || server.stored ? "offered" : "not_offered",
      });
    }

    if (route === ROUTE) {
      return init?.method === "PUT"
        ? await put(
            checkInSaveSchema.parse(JSON.parse(z.string().parse(init.body))),
          )
        : read();
    }

    if (route.endsWith("/entry")) {
      return Response.json({ state: "not_offered" });
    }

    return Response.json({ error: "Not here" }, { status: 401 });
  });
});

afterEach(async () => {
  cleanup();
  client.clear();
  await vi.advanceTimersByTimeAsync(60_000);
  forgetUnconfirmedChange();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const page = (
  owner: typeof OWNER | null = OWNER,
  body = <CheckInPage />,
  writable = true,
) => (
  <PathnameContext value="/check-in">
    <QueryClientProvider client={client}>
      <RetainedDraftProvider owner={owner} writable={writable}>
        <main>{body}</main>
      </RetainedDraftProvider>
    </QueryClientProvider>
  </PathnameContext>
);

async function openPage() {
  const view = render(page());
  await screen.findByLabelText(FIELD);

  return view;
}

const field = () => screen.getByLabelText<HTMLTextAreaElement>(FIELD);

const write = (text: string) =>
  fireEvent.change(field(), { target: { value: text } });

const wait = async (ms: number) =>
  await act(async () => await vi.advanceTimersByTimeAsync(ms));

async function refresh() {
  await act(async () => {
    await client.refetchQueries();
  });
  await wait(50);
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const says = async (text: RegExp) =>
  await waitFor(() =>
    expect(screen.getByRole("main").textContent).toMatch(text),
  );

const notice = async () =>
  await within(screen.getByRole("main")).findByRole("alert");

const noNotice = () =>
  expect(within(screen.getByRole("main")).queryByRole("alert")).toBeNull();

const OFFLINE = () => Promise.reject(new TypeError("Failed to fetch"));

const denied = () =>
  markRouteRefusal(
    Response.json({ code: "not_permitted_or_not_found" }, { status: 404 }),
  );

function loseReply(): never {
  throw new TypeError("Lost reply");
}

function loseReservationReply(sent: CheckInSave): never {
  applySave(sent);

  return loseReply();
}

function delayAnswer() {
  const reply = Promise.withResolvers<null>();

  server.before = async (sent) => {
    const response = applySave(sent);
    await reply.promise;

    return response;
  };

  return async () => {
    server.before = () => null;
    await act(async () => reply.resolve(null));
  };
}

function delayEntryRefresh() {
  const original = globalThis.fetch;
  const reply = Promise.withResolvers<Response>();
  let requested = false;
  vi.stubGlobal("fetch", (route: string, init?: RequestInit) => {
    if (route === `${ROUTE}/entry`) {
      requested = true;

      return reply.promise;
    }

    return original(route, init);
  });

  return async (state: "offered" | "not_offered" | "offline" = "offered") => {
    expect(requested).toBe(true);
    vi.stubGlobal("fetch", original);
    await act(async () => {
      if (state === "offline") {
        reply.reject(new TypeError("Failed to fetch"));
      } else {
        reply.resolve(Response.json({ state }));
      }
    });
  };
}

function listenToStatus() {
  const spoken = Array.of<string>();
  const region = screen.getByRole("status");

  const listener = new MutationObserver(() => {
    const heard = region.textContent;

    if (heard) {
      spoken.push(heard);
    }
  });

  listener.observe(region, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  onTestFinished(() => listener.disconnect());

  return spoken;
}

describe("AL-2141: a missionary's private check-in", () => {
  it("hydrates the loading page without replacing it when the session has ended", () => {
    const errors: unknown[] = [];
    const container = document.createElement("div");
    container.innerHTML = renderToString(page());
    document.body.append(container);

    const loading = screen.getByRole("status", {
      name: "Loading your check-in",
    });

    render(page(null), {
      container,
      hydrate: true,
      onRecoverableError(error) {
        errors.push(error);
      },
    });

    expect(errors).toEqual([]);
    expect(loading.isConnected).toBe(false);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.reads).toBe(0);
  });

  it("withholds the previous writer’s cached text while the next session is checked and refused", async () => {
    server.stored = written("Only for the previous writer", 1);
    const view = await openPage();
    expect(field().value).toBe("Only for the previous writer");

    server.readFailure = denied();
    view.rerender(page({ ...OWNER, userId: revision(2) }));
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect((await notice()).textContent).toMatch(/can’t open check-ins/);
    expect(document.body.innerHTML).not.toContain(
      "Only for the previous writer",
    );
  });

  it("opens without a write, reserves on the first edit and announces only acknowledged text (AC28-C30-01, AC28-C30-02)", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    const spoken = listenToStatus();
    expect(field().value).toBe("");
    await says(/Nothing is saved\./);
    await wait(5000);
    expect(server.saves).toEqual([]);

    write("Tired.\nBut glad.");
    await says(/Saving…/);
    expect(server.saves).toEqual([]);
    await wait(3000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(server.saves[0]?.operationId).toBeTypeOf("string");
    expect(document.body.textContent).toMatch(/Saving…/);
    expect(document.body.textContent).not.toMatch(/Draft saved/);

    const saved = Promise.withResolvers<null>();
    server.before = () => saved.promise;
    await act(async () => reply.resolve(null));
    await wait(1500);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Tired.\nBut glad.",
      expectedRevision: revision(101),
    });
    expect(server.saves[1]?.operationId).not.toBe(server.saves[0]?.operationId);
    expect(spoken).toEqual([]);
    await says(/Saving…/);
    await act(async () => saved.resolve(null));
    await says(/Draft saved Dec 27, 2026/);
    await says(/your access ends on Mar 27, 2027.*\d:\d\d/);
    await says(/Core deletes it during a later cleanup/);
    expect(field().value).toBe("Tired.\nBut glad.");
    await wait(20_000);
    expect(server.saves).toHaveLength(2);
    expect(spoken).toEqual(["Draft saved."]);
  });

  it("shows the stored text, saves changes on its revision, and deletes it once it is cleared", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    expect(field().value).toBe("Earlier");
    write("Earlier and later");
    fireEvent.blur(field());
    await waitFor(() => expect(server.stored?.text).toBe("Earlier and later"));
    expect(server.saves).toMatchObject([
      { text: "Earlier and later", expectedRevision: revision(1) },
    ]);
    await says(/Draft saved/);

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.stored).toBeNull();
  });

  it("uses the blank revision from a read and then from an acknowledged clear without reserving again", async () => {
    server.emptyRevision = revision(1);
    await openPage();
    write("New writing");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "New writing", expectedRevision: revision(1) },
    ]);
    await says(/Draft saved/);
    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    write("After clearing");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "New writing", expectedRevision: revision(1) },
      { text: "", expectedRevision: revision(101) },
      { text: "After clearing", expectedRevision: revision(102) },
    ]);
    await says(/Draft saved/);
  });

  it("retries a lost reservation only on its own operation and requires a choice after another device saves and clears", async () => {
    await openPage();
    const spoken = listenToStatus();
    server.before = loseReservationReply;
    write("Only on this device");
    await wait(3000);
    await says(/Not saved\./);
    expect(server.emptyRevision).toBe(revision(101));
    server.before = () => null;
    applySave({
      text: "Elsewhere",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(102),
      operationId: other,
    });
    press("Try again");
    await wait(30_000);
    expect(server.saves).toHaveLength(2);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.operationId).toBe(other);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("Only on this device");
    expect(spoken).not.toContain("Draft saved.");
    await notice();
    press("Save my text");
    await wait(3000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Only on this device",
      expectedRevision: revision(103),
    });
    await says(/Draft saved/);
  });

  it("asks before writing on another device’s reservation without claiming a saved check-in was lost", async () => {
    await openPage();
    write("First local edit");
    const other = crypto.randomUUID();
    applySave({ text: "", expectedRevision: null, operationId: other });
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect(server.saves).toHaveLength(1);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("First local edit");
    expect((await notice()).textContent).not.toMatch(/is gone|was deleted/);
    press("Discard my text");
    expect(field().value).toBe("");
    write("Fresh choice");
    await wait(3000);
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Fresh choice",
      expectedRevision: revision(101),
    });
  });

  it("recovers the same reservation after losing only its acknowledgment", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("No other edits");
    await wait(3000);
    await says(/Not saved\./);
    server.before = () => null;
    press("Try again");
    await says(/Draft saved/);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      text: "No other edits",
      expectedRevision: revision(101),
    });
  });

  it.each(["pending reservation", "missing text"])(
    "keeps writing local on a mismatched acknowledgment (%s)",
    async (answer) => {
      server.before = (sent) => {
        if (answer === "pending reservation") {
          return Response.json(
            { state: "ready", revision: revision(1) },
            { status: 202 },
          );
        }

        return sent.expectedRevision === null
          ? null
          : Response.json({ keptDays: 90, draft: null });
      };

      await openPage();
      const spoken = listenToStatus();
      write("Still here");
      await wait(3000);
      expect(field().value).toBe("Still here");
      await says(/Not saved\./);
      expect(server.saves).toHaveLength(
        answer === "pending reservation" ? 1 : 2,
      );
      expect(spoken).not.toContain("Your check-in is deleted.");
      expect(spoken).not.toContain("Draft saved.");
    },
  );

  it.each([
    ["different text", "Mine", { draft: written("Unrelated", 2) }],
    [
      "both revisions",
      "Mine",
      { draft: written("Mine", 2), blankRevision: revision(3) },
    ],
    ["missing clear revision", "", { draft: null }],
    [
      "unchanged clear revision",
      "",
      { draft: null, blankRevision: revision(1) },
    ],
  ] as const)(
    "does not acknowledge a mismatched save receipt with %s",
    async (_case, text, receipt) => {
      server.stored = written("First", 1);
      server.before = () => Response.json({ keptDays: 90, ...receipt });
      await openPage();
      const spoken = listenToStatus();
      write(text);
      await wait(3000);
      expect(field().value).toBe(text);
      expect(screen.getByRole("main").textContent).toMatch(/couldn’t confirm/);
      expect(spoken).not.toContain("Draft saved.");
      expect(spoken).not.toContain("Your check-in is deleted.");
    },
  );

  it("keeps one save under way, and then sends what was written meanwhile on the new revision", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    await openPage();
    write("One");
    await wait(3000);
    write("One two");
    fireEvent.blur(field());
    await wait(6000);
    expect(server.saves).toHaveLength(2);

    server.before = () => null;
    await act(async () => reply.resolve(null));
    await says(/Saving…/);
    expect(field().value).toBe("One two");
    await wait(3000);
    await says(/Draft saved/);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "One", expectedRevision: revision(101) },
      { text: "One two", expectedRevision: revision(102) },
    ]);
    expect(new Set(server.saves.map((save) => save.operationId)).size).toBe(3);
  });

  it("says Not saved when Core can't be reached, keeps the text and tries again (AC28-C30-02, AC28-C30-04)", async () => {
    server.before = OFFLINE;
    const view = await openPage();
    write("Still here");
    await wait(3000);
    await says(/Not saved\. Keep this tab open/);
    expect(document.body.textContent).not.toMatch(/Draft saved/);
    expect(field().value).toBe("Still here");

    await wait(15_000);
    expect(server.saves).toHaveLength(2);
    server.before = () => null;
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Still here");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.stored).toBeNull();
    client.clear();
    view.rerender(
      page({ ...OWNER, tenantId: "00000000-0000-4000-8000-0000000000b2" }),
    );
    await says(/Nothing is saved\./);
  });

  it("never transmits cleared text when a reservation arrives late, even after leaving and returning", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    const spoken = listenToStatus();
    write("Delayed");
    await wait(3000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    write("");
    await says(/Nothing is saved\./);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    view.rerender(page());
    await says(/Nothing is saved\./);
    expect(field().value).toBe("");
    expect(server.saves).toHaveLength(1);
    expect(spoken).toEqual([]);
    expect(server.stored).toBeNull();
  });

  it("does not send text if the write grant ends during a reservation", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    const spoken = listenToStatus();
    write("Still private");
    await wait(3000);
    view.rerender(page(OWNER, <CheckInPage />, false));
    expect(field().readOnly).toBe(true);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    view.rerender(page());
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(server.stored).toBeNull();
    expect(spoken).toEqual([]);
    await says(/Not saved\./);
  });

  it("does not flush a pending edit when Core withdraws read access", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    write("Private change");
    server.readFailure = denied();
    await act(async () => {
      await client.invalidateQueries();
    });
    expect((await notice()).textContent).toMatch(/can’t open check-ins/);
    await wait(30_000);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toEqual([]);
    expect(server.stored.text).toBe("Earlier");
  });

  it("rejects a late reservation after switching tenants", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    const view = await openPage();
    write("Only mine");
    await wait(3000);
    client.clear();
    view.rerender(page({ ...OWNER, tenantId: revision(42) }));
    await says(/Nothing is saved\./);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    expect(field().value).toBe("");
    expect(server.stored).toBeNull();
  });

  it("requires a deliberate retry when a reservation crosses a session end", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("Only mine");
    await wait(3000);
    sessionEndsAndThePersonReturns();
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(server.saves).toMatchObject([{ text: "", expectedRevision: null }]);
    await says(/Not saved\./);
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Only mine");
  });

  it.each(["session", "grant"])(
    "never resumes an away retry after a %s interruption without a new edit or explicit retry",
    async (interruption) => {
      server.before = OFFLINE;
      const view = await openPage();
      write("Not for a new session");
      view.rerender(page(OWNER, <p>Elsewhere</p>));
      await wait(1000);
      expect(server.saves).toHaveLength(1);
      server.before = () => null;

      if (interruption === "session") {
        sessionEndsAndThePersonReturns();
      } else {
        view.rerender(page(OWNER, <p>Elsewhere</p>, false));
        view.rerender(page(OWNER, <p>Elsewhere</p>));
      }

      await wait(30_000);
      view.rerender(page());
      await screen.findByLabelText(FIELD);
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(server.stored).toBeNull();
      press("Try again");
      await says(/Draft saved/);
      expect(server.stored?.text).toBe("Not for a new session");
    },
  );

  it("asks before deleting an unacknowledged draft and only deletes the revision the writer chose", async () => {
    server.after = loseReply;

    const view = await openPage();
    write("Delayed");
    await wait(3000);
    await says(/Not saved\./);
    server.after = () => null;
    write("");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(30_000);
    expect(server.stored?.text).toBe("Delayed");
    expect(server.saves).toHaveLength(3);

    view.rerender(page());
    await notice();
    expect(field().value).toBe("");
    await says(/Choose whether to keep or delete the saved check-in/);
    expect(
      screen.getByRole("region", { name: /The other text/ }).textContent,
    ).toContain("Delayed");
    applySave({
      text: "Newer",
      expectedRevision: revision(102),
      operationId: crypto.randomUUID(),
    });
    press("Delete saved check-in");
    await wait(30_000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored?.text).toBe("Newer");
    await notice();
    press("Keep saved check-in");
    await waitFor(() => expect(field().value).toBe("Newer"));
    expect(server.saves).toHaveLength(4);
  });

  it("waits for an in-flight first save before clearing on its revision and only announces the clear", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    await openPage();
    const spoken = listenToStatus();
    write("Still sending");
    await wait(3000);
    write("");
    await wait(3000);
    expect(server.saves).toHaveLength(2);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(5000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored).toBeNull();
    expect(spoken).toEqual(["Your check-in is deleted."]);
    await says(/Nothing is saved\./);
  });

  it.each(["before", "after"])(
    "does not restore cached text when a second edit is cleared %s the original clear reply",
    async (when) => {
      server.stored = written("Earlier", 1);
      const reply = Promise.withResolvers<null>();
      server.before = () => reply.promise;
      await openPage();
      write("");
      await wait(3000);
      write("Temporary");

      if (when === "before") {
        write("");
      }

      server.before = () => null;
      await act(async () => reply.resolve(null));

      if (when === "after") {
        write("");
      }

      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(server.stored).toBeNull();
      expect(field().value).toBe("");
      await says(/Nothing is saved\./);
    },
  );

  it("fences delayed first text with a clear on the reserved revision, even after a lost reply and navigation", async () => {
    server.before = (sent) => (sent.expectedRevision ? OFFLINE() : null);
    const view = await openPage();
    const spoken = listenToStatus();
    write("Delayed");
    await wait(3000);
    await says(/Not saved\./);
    const delayed = checkInSaveSchema.parse(server.saves[1]);
    expect(delayed).toMatchObject({
      text: "Delayed",
      expectedRevision: revision(101),
    });
    write("");
    await wait(15_000);
    await says(/We couldn’t confirm deletion/);
    expect(server.saves[2]).toMatchObject({
      text: "",
      expectedRevision: revision(101),
    });
    expect(server.saves[2]?.operationId).not.toBe(delayed.operationId);
    server.before = () => null;
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(30_000);
    expect(server.saves).toHaveLength(4);
    expect(server.saves[3]).toEqual(server.saves[2]);
    expect(applySave(delayed).status).toBe(409);
    expect(server.stored).toBeNull();
    view.rerender(page());
    await says(/Nothing is saved\./);
    expect(field().value).toBe("");
    expect(spoken).not.toContain("Draft saved.");
  });

  it("retries exactly the same operation after a lost reply and accepts its receipt without writing twice", async () => {
    server.after = loseReply;
    await openPage();
    const spoken = listenToStatus();
    write("Sent once");
    await wait(3000);
    await says(/Not saved\./);
    const accepted = server.stored;
    expect(accepted?.text).toBe("Sent once");
    server.after = () => null;
    press("Try again");
    await says(/Draft saved/);
    await wait(30_000);
    expect(server.saves).toHaveLength(3);
    expect(server.saves[2]).toEqual(server.saves[1]);
    expect(server.stored).toEqual(accepted);
    expect(spoken.at(-1)).toBe("Draft saved.");
  });

  it("does not report success when Core rejects a reused operation ID", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    const spoken = listenToStatus();
    server.before = (sent) => {
      applySave({ ...sent, text: "Another draft" });

      return null;
    };

    write("Still local");
    await wait(3000);
    expect(field().value).toBe("Still local");
    expect((await notice()).textContent).toMatch(/Changed somewhere else/);
    expect(spoken).not.toContain("Draft saved.");
  });

  it.each(["Same", "Same, then more"])(
    "requires a choice before saving %s when another device wrote identical text after a lost reply",
    async (current) => {
      server.after = loseReply;
      await openPage();
      const spoken = listenToStatus();
      write("Same");
      await wait(3000);
      await says(/Not saved\./);
      server.after = () => null;
      const other = crypto.randomUUID();
      applySave({
        text: "Same",
        expectedRevision: revision(102),
        operationId: other,
      });
      write(current);
      press("Try again");
      await wait(30_000);
      expect(server.operationId).toBe(other);
      expect(server.saves).toHaveLength(3);
      expect((await notice()).textContent).toMatch(/Changed somewhere else/);
      expect(field().value).toBe(current);
      expect(spoken).not.toContain("Draft saved.");
      press("Use the other text");
      await waitFor(() => expect(field().value).toBe("Same"));
    },
  );

  it("knows its own operation again when only the answer was lost and newer writing is waiting", async () => {
    server.after = loseReply;

    await openPage();
    write("Sent once");
    await wait(3000);
    await says(/Not saved\./);
    server.after = () => null;
    write("Sent once, then more");
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Sent once, then more");
    expect(server.saves.at(-1)?.expectedRevision).toBe(revision(102));
    expect(server.saves.at(-1)?.operationId).not.toBe(
      server.saves[1]?.operationId,
    );
    expect(document.body.textContent).not.toMatch(/somewhere else/);
  });

  it("shows both texts on a conflict, as plain text, and replaces the other only when told to (AC28-C30-03, AC28-C33-04)", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("<b>Theirs</b>\nhttps://example.org", 2);
    await wait(3000);
    const alert = await notice();
    expect(alert.textContent).toMatch(/Changed somewhere else/);
    expect(alert.textContent).not.toMatch(/Theirs/);
    const other = screen.getByRole("region", { name: /The other text/ });
    expect(within(other).getByText(/<b>Theirs<\/b>/).tagName).toBe("P");
    expect(within(other).queryByRole("link")).toBeNull();
    expect(field().value).toBe("Mine");
    await says(/Not saved\./);

    write("Mine, still");
    await wait(60_000);
    expect(server.saves).toHaveLength(1);
    expect(server.stored.text).toMatch(/Theirs/);

    press("Save my text");
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Mine, still",
      expectedRevision: revision(2),
    });
    noNotice();
  });

  it.each([
    ["save", "Mine", "", "Discard my text"],
    ["save", "Mine", "Latest", "Use the other text"],
    ["clear", "", "Latest", "Keep saved check-in"],
    ["conflict", "Mine", "", "Discard my text"],
  ])(
    "keeps local input when a late %s response disagrees with a newer read (%s → %s)",
    async (outcome, mine, latest, choice) => {
      const release = delayAnswer();
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();

      if (outcome === "conflict") {
        server.stored = written("Obsolete conflict", 2);
      }

      write(mine);
      await wait(3000);
      expect(server.saves).toHaveLength(1);

      const newer = applySave({
        text: latest,
        expectedRevision: revision(outcome === "conflict" ? 2 : 101),
        operationId: crypto.randomUUID(),
      });

      expect(newer.status).toBe(200);
      await refresh();
      await release();
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      expect(field().value).toBe(mine);
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      expect(document.body.innerHTML).not.toContain("Obsolete conflict");
      expect(spoken).not.toContain("Draft saved.");
      expect(spoken).not.toContain("Your check-in is deleted.");
      press(choice);
      await waitFor(() => expect(field().value).toBe(latest));
    },
  );

  it.each(["save", "conflict"])(
    "keeps a late %s receipt from replacing a failed refresh with stale content",
    async (outcome) => {
      const release = delayAnswer();
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();

      if (outcome === "conflict") {
        server.stored = written("Obsolete conflict", 2);
      }

      write("Mine");
      await wait(3000);
      server.readFailure = new Response(null, { status: 503 });
      await refresh();
      await screen.findByText("We couldn’t load this");
      await release();
      await wait(100);
      expect(field().value).toBe("Mine");
      expect(screen.getByRole("main").textContent).toMatch(
        /couldn’t load this/,
      );
      expect(document.body.innerHTML).not.toContain("Obsolete conflict");
      expect(spoken).not.toContain("Draft saved.");
      server.readFailure = null;
      server.stored = written("Now current", 3);
      press("Try again");
      await screen.findByText("Now current");
      expect(field().value).toBe("Mine");
    },
  );

  it.each(["before", "after"])(
    "accepts a current save when a refresh reads the revision %s it commits",
    async (order) => {
      const reply = Promise.withResolvers<null>();
      server.stored = written("First", 1);
      await openPage();
      server.before = async (sent) => {
        const answer = order === "after" ? applySave(sent) : null;
        await reply.promise;

        return answer;
      };

      write("Mine");
      await wait(3000);
      await refresh();
      await act(async () => reply.resolve(null));
      await says(/Draft saved/);
      expect(field().value).toBe("Mine");
      expect(server.saves).toHaveLength(1);
      noNotice();
    },
  );

  it("takes the other text when the person chooses it", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("Theirs", 2);
    await wait(3000);
    await notice();
    press("Use the other text");
    await waitFor(() => expect(field().value).toBe("Theirs"));
    await wait(20_000);
    expect(server.saves).toHaveLength(1);
    await says(/Draft saved/);
  });

  it.each([
    ["A newer draft", "Use the other text"],
    ["", "Discard my text"],
  ])(
    "resolves a conflict against the latest read when the choice is %s (%s)",
    async (latest, choice) => {
      server.stored = written("First", 1);
      await openPage();
      write("Mine");
      server.stored = written("Obsolete version", 2);
      await wait(3000);
      await screen.findByText("Obsolete version");
      applySave({
        text: latest,
        expectedRevision: revision(2),
        operationId: crypto.randomUUID(),
      });
      await refresh();
      expect(field().value).toBe("Mine");
      expect(document.body.innerHTML).not.toContain("Obsolete version");
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      press(choice);
      await waitFor(() => expect(field().value).toBe(latest));
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
    },
  );

  it("withholds the other text on a failed read and restores the choice only after a fresh read", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("Mine");
    server.stored = written("Obsolete version", 2);
    await wait(3000);
    await screen.findByText("Obsolete version");
    server.readFailure = new Response(null, { status: 503 });
    await refresh();
    expect(document.body.innerHTML).not.toContain("Obsolete version");
    expect(field().value).toBe("Mine");
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Use the other text" }),
    ).toBeNull();
    server.stored = written("Latest version", 3);
    server.readFailure = null;
    press("Try again");
    await screen.findByText("Latest version");
    press("Save my text");
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Mine",
      expectedRevision: revision(3),
    });
  });

  it("says that the saved text is gone rather than bringing it back unasked", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("First, more");
    server.stored = null;
    await wait(3000);

    expect((await notice()).textContent).toMatch(/There’s no saved check-in/);
    press("Save my text");
    await waitFor(() => expect(server.stored?.text).toBe("First, more"));
  });

  it("counts like Core, never cuts the text and says how much is too much (AC28-C33-03)", async () => {
    await openPage();
    expect(
      screen.getByRole("textbox", {
        name: "Your check-in",
        description: /Write up to 4,000 characters/,
      }),
    ).toBe(field());
    expect(field().hasAttribute("maxlength")).toBe(false);
    write("🙂".repeat(3599));
    expect(document.body.textContent).not.toMatch(/of 4,000 characters/);
    write("🙂".repeat(3600));
    await says(/3,600 of 4,000 characters/);

    const long = "🙂".repeat(4002);
    write(long);
    await says(/Not saved\. This is 2 characters over the limit of 4,000/);
    expect(field().value).toBe(long);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByRole("textbox", {
        name: "Your check-in",
        description: /2 characters over the limit of 4,000/,
      }),
    ).toBe(field());
    await wait(20_000);
    fireEvent.blur(field());
    expect(server.saves).toEqual([]);

    write("🙂".repeat(4000));
    await wait(3000);
    await says(/Draft saved/);
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("saves while an input method is composing, and says so (AC28-C30-02, AC28-C33-03)", async () => {
    await openPage();
    fireEvent.compositionStart(field());
    write("日本");
    await wait(3000);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "日本", expectedRevision: revision(101) },
    ]);
    await says(/Draft saved/);

    for (const text of [
      "日本ご",
      "日本語",
      "日本語を",
      "日本語をか",
      "日本語を書",
    ]) {
      fireEvent.compositionStart(field());
      write(text);
      await wait(1000);
      fireEvent.compositionEnd(field());
    }

    expect(server.saves).toHaveLength(3);
    await wait(3000);
    expect(server.stored?.text).toBe("日本語を書");
    await says(/Draft saved/);
  });

  it("clears the text when the organization or the person changes, and sends it nowhere (AC28-C30-04)", async () => {
    const view = await openPage();
    write("Only mine");
    server.stored = null;
    client.clear();
    view.rerender(
      page({ ...OWNER, tenantId: "00000000-0000-4000-8000-0000000000b2" }),
    );
    await waitFor(() => expect(field().value).toBe(""));
    await wait(30_000);
    expect(server.saves).toEqual([]);
    expect(document.body.innerHTML).not.toContain("Only mine");
  });

  it("keeps unsaved text while the person looks at another page", async () => {
    server.before = OFFLINE;
    const view = await openPage();
    write("On the way");
    await wait(3000);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    expect(document.body.innerHTML).not.toContain("On the way");
    server.before = () => null;
    view.rerender(page());
    await waitFor(() => expect(field().value).toBe("On the way"));
    press("Try again");
    await says(/Draft saved/);
  });

  it("sends what was written during a save when the person leaves the page", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    const view = await openPage();
    write("One");
    await wait(3000);
    write("One, and the rest");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(100);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "One", expectedRevision: revision(101) },
      { text: "One, and the rest", expectedRevision: revision(102) },
    ]);
    await wait(60_000);
    expect(server.saves).toHaveLength(3);
  });

  it("keeps one pending save across repeated navigation and clears only its acknowledged revision", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = (sent) => (sent.expectedRevision ? reply.promise : null);
    const view = await openPage();
    write("Only once");
    await wait(3000);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    view.rerender(page());
    await waitFor(() => expect(field().value).toBe("Only once"));
    write("");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(5000);
    expect(server.saves).toHaveLength(2);
    server.before = () => null;
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "Only once", expectedRevision: revision(101) },
      { text: "", expectedRevision: revision(102) },
    ]);
    expect(server.stored).toBeNull();
  });

  it("goes on trying after the person has left, until Core has the text", async () => {
    server.before = OFFLINE;
    const view = await openPage();
    write("On the way out");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(16_000);
    expect(server.saves).toHaveLength(2);
    expect(server.stored).toBeNull();
    server.before = () => null;
    await wait(15_000);
    expect(server.stored?.text).toBe("On the way out");
    await wait(60_000);
    expect(server.saves).toHaveLength(4);
    view.rerender(page());
    await waitFor(() => expect(field().value).toBe("On the way out"));
    await says(/Draft saved/);
  });

  it("sends what was written during a save as soon as that save ends in a hidden tab", async () => {
    let answer: (value: null) => void = () => undefined;

    server.before = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await openPage();
    write("One");
    await wait(3000);
    write("One two");

    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");

    fireEvent(document, new Event("visibilitychange"));
    server.before = () => null;
    await act(async () => answer(null));
    await wait(100);
    expect(server.stored?.text).toBe("One two");
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: null },
      { text: "One two", expectedRevision: revision(101) },
    ]);
    hidden.mockRestore();
  });

  it("keeps the text when something other than Core refuses the save", async () => {
    server.before = () =>
      new Response("<h1>Blocked</h1>", {
        status: 403,
        headers: { "content-type": "text/html" },
      });
    await openPage();
    write("Still mine");
    await wait(3000);
    await says(/Not saved\. Keep this tab open/);
    expect(field().value).toBe("Still mine");
    noNotice();
  });

  it.each(["GET", "PUT"])(
    "keeps permitted input when a proxy returns an unmarked JSON 403 on %s",
    async (method) => {
      const proxy = () =>
        Response.json({ error: "Blocked by proxy" }, { status: 403 });

      server.stored = written("Earlier", 1);
      await openPage();
      write("Only in this tab");

      if (method === "GET") {
        server.readFailure = proxy();
        await act(async () => {
          await client.invalidateQueries();
        });
        await wait(100);
        server.readFailure = null;
      } else {
        server.before = proxy;
        await wait(3000);
      }

      expect(field().value).toBe("Only in this tab");
      expect(document.body.textContent).not.toMatch(/can’t open check-ins/);
      server.before = () => null;
      await wait(15_000);
      await says(/Draft saved/);
      expect(server.stored.text).toBe("Only in this tab");
    },
  );

  it("clears pending input when the document scope is retired", async () => {
    server.before = () => retiredScopeResponse({ error: "Unauthorized" });
    await openPage();
    write("Retired scope");
    await wait(30_000);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(document.body.innerHTML).not.toContain("Retired scope");
    expect(server.saves).toHaveLength(1);
  });

  it.each([
    ["Try saving again", "Still mine", /Draft saved/],
    ["Try deleting again", "", /Nothing is saved\./],
  ] as const)(
    "distinguishes retrying a read from %s when both fail",
    async (action, text, confirmation) => {
      server.stored = written("First", 1);
      await openPage();
      server.before = OFFLINE;
      write(text);
      await wait(3000);
      await says(/couldn’t confirm/);
      server.readFailure = new Response(null, { status: 503 });
      await refresh();
      expect(field().value).toBe(text);
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(
        1,
      );
      server.before = () => null;
      press(action);
      await says(confirmation);
      expect(server.stored?.text ?? "").toBe(text);
      noNotice();
    },
  );

  it("knows its own deletion again when only the answer was lost", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;

    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    expect(server.stored).toBeNull();
    server.after = () => null;
    write("New");
    await wait(15_000);
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("New");
    expect(document.body.textContent).not.toMatch(/somewhere else/);
  });

  it("does not restore the old copy when new writing on a recovered clear revision is then cleared too", async () => {
    server.stored = written("Removed", 1);
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    const reply = Promise.withResolvers<null>();
    server.after = () => null;
    server.before = (sent) =>
      sent.expectedRevision === revision(101) ? reply.promise : null;
    write("Temporary");
    press("Try again");
    await wait(1000);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Temporary",
      expectedRevision: revision(101),
    });
    write("");
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("");
    expect(server.stored).toBeNull();
    expect(server.saves).toHaveLength(4);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    await says(/Nothing is saved\./);
  });

  it("never reserves an empty edit after the first of two clears loses its reply", async () => {
    server.stored = written("Removed", 1);
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    write("Temporary");
    write("");
    await act(async () => reply.resolve(null));
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    press("Try again");
    await wait(30_000);
    expect(server.saves).toHaveLength(2);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("");
    await says(/Nothing is saved\./);
  });

  it("reports another device’s clear without claiming it or offering a new save of empty text", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;
    await openPage();
    const spoken = listenToStatus();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(101),
      operationId: other,
    });
    press("Try again");
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect((await notice()).textContent).toMatch(/nothing left to delete/i);
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(spoken).not.toContain("Your check-in is deleted.");
    press("Dismiss");
    await says(/Nothing is saved\./);
    expect(server.saves).toHaveLength(2);
  });

  it("keeps new writing local if someone else also cleared a draft after this device lost its clear reply", async () => {
    server.stored = written("Earlier", 1);
    server.after = loseReply;
    await openPage();
    write("");
    await wait(3000);
    await says(/We couldn’t confirm deletion/);
    server.after = () => null;
    applySave({
      text: "",
      expectedRevision: null,
      operationId: crypto.randomUUID(),
    });
    applySave({
      text: "Other",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    const other = crypto.randomUUID();
    applySave({
      text: "",
      expectedRevision: revision(102),
      operationId: other,
    });
    write("New");
    press("Try again");
    await wait(30_000);
    expect(server.operationId).toBe(other);
    expect(server.stored).toBeNull();
    expect(field().value).toBe("New");
    expect((await notice()).textContent).toMatch(/There’s no saved check-in/);
    press("Save my text");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("New");
  });

  it("leaves nothing in the cache when a save ends after the person has left", async () => {
    const view = await openPage();
    write("Gone from memory");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(5000);
    expect(server.stored?.text).toBe("Gone from memory");
    expect(
      client.getQueryState(["missionary", "check-in", "draft"]),
    ).toBeUndefined();
  });

  it("clears the text and says why once access has ended (AC28-C33-06)", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    server.before = denied;
    write("Earlier, more");
    await wait(3000);

    expect((await notice()).textContent).toMatch(
      /can’t open check-ins with this account/,
    );
    expect(document.body.innerHTML).not.toContain("Earlier");
  });

  it("speaks the first save, a failure and the recovery, and stays quiet in between (AC28-C33-06)", async () => {
    await openPage();
    const spoken = listenToStatus();

    for (const text of ["One", "One two", "One two three"]) {
      write(text);
      await wait(5000);
    }

    expect(spoken).toEqual(["Draft saved."]);
    server.before = OFFLINE;
    write("One two three four");
    await wait(40_000);
    server.before = () => null;
    await wait(20_000);
    write("x".repeat(3601));
    write("x".repeat(3602));
    fireEvent.compositionStart(field());
    write("x".repeat(4001));
    fireEvent.compositionEnd(field());
    await wait(5000);
    expect(spoken).toEqual([
      "Draft saved.",
      "Not saved. Keep this tab open. We couldn’t confirm the save.",
      "Draft saved.",
      "400 or fewer characters left.",
      "Not saved. This is over the limit of 4,000 characters.",
    ]);
  });

  it.each([
    [90, "90 days"],
    [1, "1 day"],
  ])(
    "explains privacy and that a check-in is kept for %i days before anything is written (AC28-C30-05, AC28-C33-05)",
    async (days, spoken) => {
      server.keptDays = days;
      await openPage();
      const guidance = screen.getByRole("region", { name: "Before you write" });

      for (const text of [
        /Only you can open your check-in in Core/,
        /Private doesn’t mean secret/,
        /Leave out medical and counseling matters/,
        /Core doesn’t check your text for these/,
        new RegExp(
          `You lose access to your check-in ${spoken} after you last change it`,
        ),
        /Core deletes it during a later cleanup/,
      ]) {
        expect(guidance.textContent).toMatch(text);
      }
    },
  );

  it("offers no field while check-ins are off, and a retry when they can't be read (AC28-C33-05, AC28-C33-06)", async () => {
    server.offered = false;
    const view = render(page());
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    view.unmount();
    client.clear();

    server.offered = true;
    server.readFailure = new Response(null, { status: 503 });
    render(page());
    await screen.findByText("We couldn’t load this");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    server.readFailure = null;
    press("Try again");
    await screen.findByLabelText(FIELD);
  });

  it.each(["saved", "unsaved"])(
    "hides stale private data on a failed focus refresh with %s writing (AC28-Q08-03)",
    async (state) => {
      server.stored = written("Private saved text", 1);
      await openPage();
      const spoken = listenToStatus();

      if (state === "unsaved") {
        write("Pending changes");
      }

      server.readFailure = new Response(null, { status: 503 });
      fireEvent(window, new Event("visibilitychange"));
      await screen.findByText("We couldn’t load this");
      expect(document.body.innerHTML).not.toContain("Private saved text");
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      expect(spoken).not.toContain("Draft saved.");

      expect(screen.queryByLabelText<HTMLTextAreaElement>(FIELD)?.value).toBe(
        state === "unsaved" ? "Pending changes" : undefined,
      );

      server.readFailure = null;
      server.stored = written("Fresh from Core", 2);
      press("Try again");
      await waitFor(noNotice);
      expect(field().value).toBe(
        state === "unsaved" ? "Pending changes" : "Fresh from Core",
      );
    },
  );

  it("retires the page and menu after the writer deletes the last retained check-in", async () => {
    server.stored = written("From before", 1);
    server.offered = false;
    render(
      page(
        OWNER,
        <AppShell role="missionary">
          <CheckInPage />
        </AppShell>,
      ),
    );
    await screen.findByRole("link", { name: "Check-in" });
    await screen.findByLabelText(FIELD);
    expect(field().value).toBe("From before");
    expect(field().readOnly).toBe(true);
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.queryByRole("link", { name: "Check-in" })).toBeNull();
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: revision(1) },
    ]);
    expect(server.stored).toBeNull();
  });

  it("keeps local writing available to copy when a reservation meets a withdrawn blank", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("Only here");
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    server.offered = false;
    server.emptyRevision = revision(3);
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("Only here");
    expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    press("Discard my text");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toHaveLength(1);
  });

  it("recovers a lost reservation exactly after withdrawal without claiming the pending text was saved", async () => {
    server.before = loseReservationReply;
    await openPage();
    write("Local only");
    await wait(3000);
    await says(/couldn’t confirm/);
    server.offered = false;
    server.before = () => null;
    press("Try again");
    await wait(1000);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      expectedRevision: server.emptyRevision,
      text: "Local only",
    });
    expect(server.stored).toBeNull();
    expect(field().value).toBe("Local only");
    await says(/Not saved/);
    press("Discard my text");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
  });

  it("keeps a confirmed deletion closed if the menu refresh fails", async () => {
    server.stored = written("Old", 1);
    server.offered = false;
    await openPage();
    const releaseEntry = delayEntryRefresh();
    press("Delete saved check-in");
    await wait(3000);
    expect(server.stored).toBeNull();
    expect(field().readOnly).toBe(true);
    expect(field().value).toBe("");
    await releaseEntry("offline");
    await screen.findByText("Check-ins aren’t available");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toHaveLength(1);
  });

  it("allows copying or discarding over-limit local text when a fresh read withdraws writing", async () => {
    await openPage();
    const local = "x".repeat(4001);
    write(local);
    server.offered = false;
    await refresh();
    expect(field().value).toBe(local);
    expect(field().readOnly).toBe(true);
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(server.saves).toEqual([]);
  });

  it("honors a newer read closing writing while a successful save reply is delayed", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const release = delayAnswer();
    write("Changed");
    await wait(3000);
    server.offered = false;
    await refresh();
    expect(field().readOnly).toBe(true);
    await release();
    await wait(1000);
    expect(field().value).toBe("Changed");
    expect(field().readOnly).toBe(true);
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
  });

  it("keeps a read-only check-in closed throughout a delayed menu refresh", async () => {
    server.stored = written("Original", 1);
    server.offered = false;
    await openPage();
    const releaseEntry = delayEntryRefresh();
    press("Delete saved check-in");
    await wait(3500);
    expect(server.stored).toBeNull();
    expect(field().readOnly).toBe(true);
    await releaseEntry("not_offered");
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves).toHaveLength(1);
  });

  it("keeps a second deletion queued while the first menu refresh finishes", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseEntry = delayEntryRefresh();
    write("");
    await wait(3000);
    expect(server.stored).toBeNull();

    const releaseSave = delayAnswer();
    write("Delete this too");
    fireEvent.blur(field());
    await wait(50);
    expect(server.stored?.text).toBe("Delete this too");
    const replacement = server.stored?.revision;
    write("");
    await releaseEntry();
    await releaseSave();
    await wait(3000);
    expect(server.saves).toHaveLength(3);
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: replacement,
    });
    expect(server.stored).toBeNull();
    await refresh();
    await says(/Nothing is saved\./);
  });

  it("autosaves new writing even when the first menu refresh outlasts the timer", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseEntry = delayEntryRefresh();
    const releaseClear = delayAnswer();
    write("");
    await wait(3000);
    const blank = server.emptyRevision;
    expect(blank).not.toBeNull();
    write("My next check-in");
    await releaseClear();
    await wait(3500);
    await releaseEntry();
    await wait(3000);
    expect(server.saves).toHaveLength(2);
    expect(server.saves.at(-1)).toMatchObject({
      text: "My next check-in",
      expectedRevision: blank,
    });
    expect(server.stored?.text).toBe("My next check-in");
    await says(/Draft saved/);
  });

  it("keeps a replacement local when a delayed clear succeeds after withdrawal", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const spoken = listenToStatus();
    const release = delayAnswer();
    server.offered = false;
    write("");
    await wait(3000);
    write("Keep this in the tab");
    await release();
    await wait(30_000);
    expect(field().value).toBe("Keep this in the tab");
    expect(server.stored).toBeNull();
    expect(server.saves).toHaveLength(1);
    expect(spoken).not.toContain("Draft saved.");
    expect(spoken).not.toContain("Your check-in is deleted.");
    press("Discard my text");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
  });

  it("retires a delayed clear even if the writer typed and erased a replacement", async () => {
    server.stored = written("From before", 1);
    await openPage();
    const release = delayAnswer();
    server.offered = false;
    write("");
    await wait(3000);
    write("Temporary");
    write("");
    await release();
    await wait(3000);
    expect(server.saves).toHaveLength(1);
    expect(server.stored).toBeNull();
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    await screen.findByText("Check-ins aren’t available");
  });

  it("lets the writer discard a refused edit, view the retained copy and delete it", async () => {
    server.stored = written("From before", 1);
    await openPage();
    server.offered = false;

    write("From before, and more");
    await wait(3000);
    await says(/Not saved\. Check-ins aren’t available any more/);
    expect(server.stored.text).toBe("From before");
    await wait(20_000);
    expect(server.saves).toHaveLength(1);

    press("Discard my text");
    expect(field().value).toBe("From before");
    press("Delete saved check-in");
    await wait(3000);
    await screen.findByText("Check-ins aren’t available");
    expect(server.saves.at(-1)).toMatchObject({
      text: "",
      expectedRevision: revision(1),
    });
    expect(server.stored).toBeNull();
  });

  it.each(["on the page", "away"])(
    "still clears retained writing %s when an earlier edit was refused after withdrawal",
    async (where) => {
      const reply = Promise.withResolvers<null>();
      server.stored = written("From before", 1);
      server.before = () => reply.promise;
      const view = await openPage();
      write("From before, and more");
      await wait(3000);
      expect(server.saves).toHaveLength(1);
      server.offered = false;
      write("");

      if (where === "away") {
        view.rerender(page(OWNER, <p>Elsewhere</p>));
      }

      server.before = () => null;
      await act(async () => reply.resolve(null));
      await wait(30_000);
      expect(server.saves).toMatchObject([
        { text: "From before, and more", expectedRevision: revision(1) },
        { text: "", expectedRevision: revision(1) },
      ]);
      expect(server.stored).toBeNull();
    },
  );

  it("is in the menu only while it is offered", async () => {
    const shell = (
      <AppShell role="missionary">
        <p>Page</p>
      </AppShell>
    );

    const view = render(page(OWNER, shell));
    const link = await screen.findByRole("link", { name: "Check-in" });
    expect(link.getAttribute("href")).toBe("/check-in");
    view.unmount();
    client.clear();

    server.offered = false;
    render(page(OWNER, shell));
    await screen.findByRole("link", { name: "Home" });
    await wait(1000);
    expect(screen.queryByRole("link", { name: "Check-in" })).toBeNull();
  });

  it.each(["first attempt", "exact retry"])(
    "clears the acknowledged draft when a slow focus read is canceled during the %s",
    async (attempt) => {
      const reply = Promise.withResolvers<null>();
      await openPage();
      const spoken = listenToStatus();
      write("Still sending");

      if (attempt === "exact retry") {
        server.after = loseReply;
        await wait(3000);
        await says(/Not saved\./);
        server.after = () => null;
      }

      server.before = (sent) => (sent.expectedRevision ? reply.promise : null);

      if (attempt === "exact retry") {
        press("Try again");
        await wait(50);
      } else {
        await wait(3000);
      }

      const first = checkInSaveSchema.parse(server.saves[1]);
      expect(first.text).toBe("Still sending");
      expect(server.saves.slice(1)).toEqual(
        attempt === "exact retry" ? [first, first] : [first],
      );
      write("");
      const pending = Promise.withResolvers<Response>();
      const original = globalThis.fetch;
      vi.stubGlobal("fetch", () => pending.promise);
      fireEvent(window, new Event("visibilitychange"));
      await wait(50);
      expect(client.isFetching()).toBe(1);
      vi.stubGlobal("fetch", original);
      server.before = () => null;
      await act(async () => reply.resolve(null));
      expect(client.isFetching()).toBe(0);
      await act(async () => pending.resolve(read()));
      await wait(5000);
      expect(server.saves.at(-1)).toMatchObject({
        text: "",
        expectedRevision: revision(102),
      });
      expect(server.stored).toBeNull();
      expect(field().value).toBe("");
      expect(spoken.at(-1)).toBe("Your check-in is deleted.");
      expect(spoken).not.toContain("Draft saved.");
      noNotice();
      await says(/Nothing is saved\./);
    },
  );

  it.each(["immediately", "after another edit"])(
    "asks before deleting a save from a blank revision interrupted by reauthentication when cleared %s",
    async (when) => {
      server.emptyRevision = revision(1);
      const release = delayAnswer();
      await openPage();
      const spoken = listenToStatus();
      write("In flight");
      await wait(3000);
      expect(server.stored?.text).toBe("In flight");
      sessionEndsAndThePersonReturns();
      await release();
      await wait(30_000);
      expect(server.saves).toHaveLength(1);
      await says(/Not saved\./);

      if (when === "after another edit") {
        write("An edit after signing back in");
      }

      write("");
      await wait(3000);
      expect(server.saves).toMatchObject([
        { text: "In flight", expectedRevision: revision(1) },
        { text: "", expectedRevision: revision(1) },
      ]);
      expect(server.stored?.text).toBe("In flight");
      await says(/Choose whether to keep or delete/);
      expect(spoken).toEqual([]);
      press("Delete saved check-in");
      await says(/Nothing is saved\./);
      expect(server.saves.at(-1)).toMatchObject({
        text: "",
        expectedRevision: revision(101),
      });
      expect(server.stored).toBeNull();
    },
  );

  it("fences a delayed write from a blank revision after a session interruption", async () => {
    server.emptyRevision = revision(1);
    const reply = Promise.withResolvers<null>();
    server.before = () => reply.promise;
    await openPage();
    write("In flight");
    await wait(3000);
    const delayed = checkInSaveSchema.parse(server.saves[0]);
    sessionEndsAndThePersonReturns();
    await act(async () => reply.reject(new TypeError("Lost reply")));
    server.before = () => null;
    await says(/Not saved\./);
    write("");
    await wait(3000);
    expect(server.saves[1]).toMatchObject({
      text: "",
      expectedRevision: revision(1),
    });
    expect(applySave(delayed).status).toBe(409);
    expect(server.stored).toBeNull();
    await says(/Nothing is saved\./);
  });

  it.each(["before", "after"])(
    "saves only the replacement typed %s a cleared reservation returns",
    async (when) => {
      const release = delayAnswer();
      await openPage();
      const spoken = listenToStatus();
      write("Never send this");
      await wait(3000);
      expect(server.emptyRevision).toBe(revision(101));
      write("");
      await says(/Nothing is saved\./);

      if (when === "before") {
        write("Replacement");
        await wait(5000);
      }

      expect(server.saves).toHaveLength(1);
      await release();

      if (when === "after") {
        await wait(30_000);
        write("Replacement");
      }

      await wait(5000);
      expect(server.stored?.text).toBe("Replacement");
      expect(server.saves.filter((save) => save.text)).toMatchObject([
        { text: "Replacement", expectedRevision: revision(101) },
      ]);
      expect(spoken).toEqual(["Draft saved."]);
      noNotice();
    },
  );

  it("keeps the reservation identity after clearing a lost reply without retrying an empty edit", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("Never send this");
    await wait(3000);
    await says(/Not saved\./);
    expect(server.emptyRevision).toBe(revision(101));
    write("");
    server.before = () => null;
    await wait(30_000);
    await says(/Nothing is saved\./);
    expect(server.saves).toHaveLength(1);
    write("Replacement");
    await wait(3000);
    expect(server.saves[1]).toEqual(server.saves[0]);
    expect(server.saves[2]).toMatchObject({
      text: "Replacement",
      expectedRevision: revision(101),
    });
    expect(server.stored?.text).toBe("Replacement");
    await says(/Draft saved/);
    noNotice();
  });

  it.each([
    ["Discard my text", "before", "Mine"],
    ["Dismiss", "before", ""],
    ["Discard my text", "after", "Mine"],
    ["Dismiss", "after", ""],
  ])(
    "offers %s when a conflict arrives %s another device clears and check-ins turn off",
    async (action, when, mine) => {
      server.stored = written("First", 1);
      await openPage();
      const spoken = listenToStatus();
      const release = when === "after" ? delayAnswer() : null;
      write(mine);
      server.stored = written("Other device", 2);
      await wait(3000);

      if (!release) {
        await screen.findByText("Other device");
      }

      server.offered = false;
      expect(
        applySave({
          text: "",
          expectedRevision: revision(2),
          operationId: crypto.randomUUID(),
        }).status,
      ).toBe(200);
      await refresh();
      await release?.();
      await wait(30_000);
      expect(field().value).toBe(mine);
      expect(document.body.innerHTML).not.toContain("Other device");
      expect(screen.queryByRole("button", { name: "Save my text" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      press(action);
      await screen.findByText("Check-ins aren’t available");
      expect(screen.queryByLabelText(FIELD)).toBeNull();
      expect(server.saves).toHaveLength(1);
      expect(spoken).not.toContain("Your check-in is deleted.");
    },
  );

  it("respects a completed refresh that finds the original empty state again before the first save returns", async () => {
    const reply = Promise.withResolvers<null>();
    server.before = async (sent) => {
      const response = applySave(sent);

      if (sent.expectedRevision) {
        await reply.promise;
      }

      return response;
    };

    await openPage();
    const spoken = listenToStatus();
    write("Late receipt");
    await wait(3000);
    expect(server.stored?.text).toBe("Late receipt");
    server.stored = null;
    server.operationId = null;
    server.acceptedBase = null;
    await refresh();
    await act(async () => reply.resolve(null));
    await wait(30_000);
    expect(field().value).toBe("Late receipt");
    expect(server.saves).toHaveLength(2);
    expect(spoken).not.toContain("Draft saved.");
    press("Discard my text");
    expect(field().value).toBe("");
  });

  it("shows and clears a freshly read draft after abandoning a reservation with a lost reply", async () => {
    await openPage();
    server.before = loseReservationReply;
    write("Abandoned");
    await wait(3000);
    write("");
    server.before = () => null;
    applySave({
      text: "From elsewhere",
      expectedRevision: revision(101),
      operationId: crypto.randomUUID(),
    });
    await refresh();
    expect(field().value).toBe("From elsewhere");
    expect(server.saves).toHaveLength(1);
    write("");
    await wait(3000);
    expect(server.saves[1]).toMatchObject({
      text: "",
      expectedRevision: revision(102),
    });
    expect(server.stored).toBeNull();
    await says(/Nothing is saved\./);
  });
});
