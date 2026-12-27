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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import CheckInPage from "../../../../apps/missionary/app/check-in/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import { RetainedDraftProvider } from "../../../../packages/ui/hooks";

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
  readStatus: 200,
  saves: Array.of<CheckInSave>(),
  before: (): Promise<Response | null> | Response | null => null,
  after: (): Response | null => null,
};

const FRESH = { ...server };

function read() {
  if (server.readStatus !== 200) {
    return Response.json({ error: "No" }, { status: server.readStatus });
  }

  return Response.json(
    server.offered
      ? {
          state: "offered",
          keptDays: server.keptDays,
          draft: server.stored,
        }
      : { state: "not_offered" },
  );
}

async function put(sent: CheckInSave) {
  server.saves.push(sent);
  const early = await server.before();

  if (early) {
    return early;
  }

  const same = (server.stored?.text ?? "") === sent.text;

  if (!same && (server.stored?.revision ?? null) !== sent.expectedRevision) {
    return Response.json(
      {
        code: "conflict",
        error: "Changed",
        keptDays: server.keptDays,
        draft: server.stored,
      },
      { status: 409 },
    );
  }

  const number = 100 + server.saves.length;

  if (!same) {
    server.stored = sent.text ? written(sent.text, number) : null;
  } else if (server.stored?.revision === sent.expectedRevision) {
    server.stored = { ...server.stored, revision: revision(number) };
  }

  return (
    server.after() ??
    Response.json({ keptDays: server.keptDays, draft: server.stored })
  );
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
        state: server.offered ? "offered" : "not_offered",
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
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const page = (owner: typeof OWNER | null = OWNER, body = <CheckInPage />) => (
  <PathnameContext value="/check-in">
    <QueryClientProvider client={client}>
      <RetainedDraftProvider owner={owner}>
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

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const says = async (text: RegExp) =>
  await waitFor(() => expect(document.body.textContent).toMatch(text));

const notice = async () =>
  await within(screen.getByRole("main")).findByRole("alert");

const noNotice = () =>
  expect(within(screen.getByRole("main")).queryByRole("alert")).toBeNull();

const OFFLINE = () => Promise.reject(new TypeError("Failed to fetch"));

describe("AL-2141: a missionary's private check-in", () => {
  it("opens empty, saves what is written and says so only once Core has it (AC28-C30-01, AC28-C30-02)", async () => {
    let answer: (value: null) => void = () => undefined;

    server.before = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await openPage();
    expect(field().value).toBe("");
    await says(/Nothing is saved\./);

    write("Tired.\nBut glad.");
    await says(/Saving…/);
    expect(server.saves).toEqual([]);
    await wait(3000);
    expect(server.saves).toEqual([
      { text: "Tired.\nBut glad.", expectedRevision: null },
    ]);
    expect(document.body.textContent).toMatch(/Saving…/);
    expect(document.body.textContent).not.toMatch(/Draft saved/);

    await act(async () => answer(null));
    await says(/Draft saved Dec 27, 2026/);
    await says(/it’s deleted on March 27, 2027/);
    expect(field().value).toBe("Tired.\nBut glad.");
    await wait(20_000);
    expect(server.saves).toHaveLength(1);
  });

  it("shows the stored text, saves changes on its revision, and deletes it once it is cleared", async () => {
    server.stored = written("Earlier", 1);
    await openPage();
    expect(field().value).toBe("Earlier");
    write("Earlier and later");
    fireEvent.blur(field());
    await waitFor(() => expect(server.stored?.text).toBe("Earlier and later"));
    expect(server.saves).toEqual([
      { text: "Earlier and later", expectedRevision: revision(1) },
    ]);
    await says(/Draft saved/);

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.stored).toBeNull();
  });

  it("keeps one save under way, and then sends what was written meanwhile on the new revision", async () => {
    let answer: (value: null) => void = () => undefined;

    server.before = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await openPage();
    write("One");
    await wait(3000);
    write("One two");
    fireEvent.blur(field());
    await wait(6000);
    expect(server.saves).toHaveLength(1);

    server.before = () => null;
    await act(async () => answer(null));
    await says(/Saving…/);
    expect(field().value).toBe("One two");
    await wait(3000);
    await says(/Draft saved/);
    expect(server.saves).toEqual([
      { text: "One", expectedRevision: null },
      { text: "One two", expectedRevision: revision(101) },
    ]);
  });

  it("says Not saved when Core can't be reached, keeps the text and tries again (AC28-C30-02, AC28-C30-04)", async () => {
    server.before = OFFLINE;
    await openPage();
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
  });

  it("knows its own text again when only the answer was lost", async () => {
    let lost = true;

    server.after = () => {
      if (lost) {
        lost = false;

        throw new TypeError("Failed to fetch");
      }

      return null;
    };

    await openPage();
    write("Sent once");
    await wait(3000);
    await says(/Not saved\./);
    write("Sent once, then more");
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("Sent once, then more");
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
    expect(server.saves.at(-1)).toEqual({
      text: "Mine, still",
      expectedRevision: revision(2),
    });
    noNotice();
  });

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

  it("says that the saved text is gone rather than bringing it back unasked", async () => {
    server.stored = written("First", 1);
    await openPage();
    write("First, more");
    server.stored = null;
    await wait(3000);

    expect((await notice()).textContent).toMatch(/Your saved check-in is gone/);
    press("Save my text");
    await waitFor(() => expect(server.stored?.text).toBe("First, more"));
  });

  it("counts like Core, never cuts the text and says how much is too much (AC28-C33-03)", async () => {
    await openPage();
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
    expect(server.saves).toEqual([{ text: "日本", expectedRevision: null }]);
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

    expect(server.saves).toHaveLength(2);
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
    let answer: (value: null) => void = () => undefined;

    server.before = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const view = await openPage();
    write("One");
    await wait(3000);
    write("One, and the rest");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    server.before = () => null;
    await act(async () => answer(null));
    await wait(100);
    expect(server.saves).toEqual([
      { text: "One", expectedRevision: null },
      { text: "One, and the rest", expectedRevision: revision(101) },
    ]);
    await wait(60_000);
    expect(server.saves).toHaveLength(2);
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
    expect(server.saves).toHaveLength(3);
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

  it("knows its own deletion again when only the answer was lost", async () => {
    server.stored = written("Earlier", 1);
    let lost = true;

    server.after = () => {
      if (lost) {
        lost = false;

        throw new TypeError("Failed to fetch");
      }

      return null;
    };

    await openPage();
    write("");
    await wait(3000);
    await says(/Not saved\./);
    expect(server.stored).toBeNull();
    write("New");
    await wait(15_000);
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("New");
    expect(document.body.textContent).not.toMatch(/somewhere else/);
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
    server.before = () =>
      Response.json({ code: "not_permitted_or_not_found" }, { status: 404 });
    write("Earlier, more");
    await wait(3000);

    expect((await notice()).textContent).toMatch(
      /can’t open check-ins with this account/,
    );
    expect(document.body.innerHTML).not.toContain("Earlier");
  });

  it("speaks the first save, a failure and the recovery, and stays quiet in between (AC28-C33-06)", async () => {
    await openPage();
    const spoken = Array.of<string>();

    const listener = new MutationObserver(() => {
      const heard = document.querySelector(
        "[data-ui-sdk-announcer]:not([data-ui-sdk-announcer=assertive])",
      )?.textContent;

      if (heard && spoken.at(-1) !== heard) {
        spoken.push(heard);
      }
    });

    listener.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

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
    listener.disconnect();

    expect(spoken).toEqual([
      "Draft saved.",
      "Not saved. Keep this tab open. Your text is only here until it’s saved.",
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
          `Core deletes a check-in ${spoken} after you last change it`,
        ),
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
    server.readStatus = 503;
    render(page());
    await screen.findByText("We couldn’t load this");
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    server.readStatus = 200;
    press("Try again");
    await screen.findByLabelText(FIELD);
  });

  it("keeps a stored text open to its writer once check-ins are off: new text is refused, and clearing it deletes it", async () => {
    server.stored = written("From before", 1);
    server.before = () =>
      server.saves.at(-1)?.text === ""
        ? null
        : Response.json(
            { code: "not_offered", error: "Check-ins aren’t available." },
            { status: 409 },
          );
    await openPage();
    expect(field().value).toBe("From before");

    write("From before, and more");
    await wait(3000);
    await says(/Not saved\. Check-ins aren’t available any more/);
    expect(server.stored.text).toBe("From before");
    await wait(20_000);
    expect(server.saves).toHaveLength(1);

    write("");
    await wait(3000);
    await says(/Nothing is saved\./);
    expect(server.saves.at(-1)).toEqual({
      text: "",
      expectedRevision: revision(1),
    });
    expect(server.stored).toBeNull();
  });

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
});
