// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import {
  FIELD,
  OFFLINE,
  OWNER,
  delayEntryRefresh,
  field,
  press,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
  written,
} from "./check-in-harness";

function delayReads() {
  const pending = Promise.withResolvers<null>();
  const original = globalThis.fetch;

  vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
    if (init?.method === "GET") {
      await pending.promise;
    }

    return await original(route, init);
  });

  return async () => await act(async () => pending.resolve(null));
}

describe("AL-2141: check-in saves across navigation", () => {
  const { delayAnswer, getClient, openPage, page, refresh, server } =
    setupCheckIn();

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

  it("recovers over-limit writing when a late save arrives during the first read back on the page", async () => {
    server.emptyRevision = revision(1);
    const view = await openPage();
    const releaseSave = delayAnswer();
    write("First");
    await wait(3000);
    expect(server.stored?.text).toBe("First");
    const local = "x".repeat(4001);
    write(local);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(50);

    const releaseRead = delayReads();
    view.rerender(page());
    await wait(50);
    expect(getClient().isFetching()).toBe(1);
    await releaseSave();
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    await releaseRead();
    await screen.findByLabelText(FIELD);
    expect(field().value).toBe(local);
    await says(/1 character over the limit/);
    expect(server.saves).toHaveLength(1);
  });

  it("waits for the returning read before offering a conflict that another device has cleared", async () => {
    server.stored = written("Original", 1);
    const view = await openPage();
    const releaseConflict = delayAnswer();
    server.stored = written("Removed elsewhere", 2);
    write("Keep mine here");
    await wait(3000);
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(50);
    server.stored = null;
    server.emptyRevision = revision(3);
    const releaseRead = delayReads();
    view.rerender(page());
    await wait(50);
    expect(getClient().isFetching()).toBe(1);
    await releaseConflict();
    await wait(50);
    expect(document.body.textContent).not.toContain("Removed elsewhere");
    await releaseRead();
    await screen.findByRole("button", { name: "Discard my text" });
    expect(field().value).toBe("Keep mine here");
    expect(server.saves).toHaveLength(1);
  });

  it("waits for the focus refresh when a delayed conflict contains deleted text", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseConflict = delayAnswer();
    server.stored = written("Removed elsewhere", 2);
    write("Mine");
    await wait(3000);
    write("Mine, still writing");
    server.stored = null;
    server.emptyRevision = revision(3);
    const releaseRead = delayReads();
    fireEvent(window, new Event("visibilitychange"));
    await wait(50);
    expect(getClient().isFetching()).toBe(1);
    await releaseConflict();
    await wait(50);
    expect(document.body.textContent).not.toContain("Removed elsewhere");
    expect(
      screen.queryByRole("button", { name: "Use the other text" }),
    ).toBeNull();
    expect(field().value).toBe("Mine, still writing");
    await releaseRead();
    await screen.findByRole("button", { name: "Discard my text" });
    expect(field().value).toBe("Mine, still writing");
    expect(server.saves).toHaveLength(1);
    press("Save my text");
    await says(/Draft saved/);
    expect(server.saves.at(-1)).toMatchObject({
      text: "Mine, still writing",
      expectedRevision: revision(3),
    });
  });

  it("saves a replacement while away even if the menu read after the clear has stalled", async () => {
    server.stored = written("Original", 1);
    const view = await openPage();
    const releaseEntry = delayEntryRefresh();
    const releaseClear = delayAnswer();
    write("");
    await wait(3000);
    const blank = server.emptyRevision;
    expect(blank).not.toBeNull();
    write("Replacement");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await releaseClear();
    await wait(5000);
    expect(server.saves).toMatchObject([
      { text: "", expectedRevision: revision(1) },
      { text: "Replacement", expectedRevision: blank },
    ]);
    await releaseEntry();
    expect(server.stored?.text).toBe("Replacement");
  });

  it("hides expired writing immediately when deletion is refused and the draft read stalls", async () => {
    server.offered = false;
    server.stored = written("Now expired", 1);
    await openPage();
    const releaseRead = delayReads();
    server.stored = null;
    press("Delete saved check-in");
    await wait(3500);
    expect(server.saves).toHaveLength(1);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
    await releaseRead();
    await screen.findByText("Check-ins aren’t available");
  });

  it.each(["on the page", "after returning"])(
    "never restores expired writing when discarding a refused edit %s during a stalled read",
    async (where) => {
      server.stored = written("Expired", 1);
      const view = await openPage();
      const reply = Promise.withResolvers<null>();
      server.before = () => reply.promise;
      write("Only here");
      await wait(3000);

      if (where === "after returning") {
        view.rerender(page(OWNER, <p>Elsewhere</p>));
        await wait(50);
        view.rerender(page());
        await screen.findByLabelText(FIELD);
      }

      const releaseRead = delayReads();
      server.offered = false;
      server.stored = null;
      await act(async () => reply.resolve(null));
      await says(/Not saved\. Check-ins aren’t available any more/);
      expect(field().value).toBe("Only here");
      expect(field().readOnly).toBe(true);
      press("Discard my text");
      expect(screen.queryByLabelText(FIELD)).toBeNull();
      expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
      await releaseRead();
      await screen.findByText("Check-ins aren’t available");
      expect(server.saves).toHaveLength(1);
    },
  );

  it("keeps a newer read-only revision when an earlier refusal arrives", async () => {
    server.stored = written("Original", 1);
    await openPage();
    const releaseRefusal = delayAnswer();
    server.offered = false;
    write("Only here");
    await wait(3000);
    server.stored = written("Newer retained copy", 2);
    await refresh();
    const releaseRead = delayReads();
    await releaseRefusal();
    await says(/Not saved\. Check-ins aren’t available any more/);
    press("Discard my text");
    expect(field().value).toBe("Newer retained copy");
    expect(field().readOnly).toBe(true);
    await releaseRead();
    expect(server.saves).toHaveLength(1);
  });

  it("hides the older cached draft when a rebased clear is refused during a stalled read", async () => {
    server.stored = written("Older copy", 1);
    await openPage();
    const releaseSave = delayAnswer();
    write("Saved then removed");
    await wait(3000);
    expect(server.stored.text).toBe("Saved then removed");
    write("");
    const releaseRead = delayReads();
    server.stored = null;
    server.offered = false;
    await releaseSave();
    await wait(3500);
    expect(server.saves).toMatchObject([
      { text: "Saved then removed", expectedRevision: revision(1) },
      { text: "", expectedRevision: revision(101) },
    ]);
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByRole("main").textContent).not.toMatch(/Draft saved/);
    await releaseRead();
    await screen.findByText("Check-ins aren’t available");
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

  it("retries the same operation while away when the PUT never answers", async () => {
    server.emptyRevision = revision(1);
    const stalled = Promise.withResolvers<Response>();
    server.before = () => stalled.promise;
    const view = await openPage();
    write("On the way out");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(100);
    const first = checkInSaveSchema.parse(server.saves[0]);
    server.before = () => null;
    await wait(44_000);
    expect(server.saves).toEqual([first]);
    await wait(1000);
    expect(server.saves).toEqual([first, first]);
    expect(server.stored?.text).toBe("On the way out");
    stalled.reject(new TypeError("Late connection failure"));
    await wait(60_000);
    expect(server.saves).toHaveLength(2);
    view.rerender(page());
    await says(/Draft saved/);
  });

  it("keeps newer writing after returning to a save with a stalled response body", async () => {
    server.emptyRevision = revision(1);
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    server.after = () => new Response(stream.readable);
    const view = await openPage();
    write("First");
    await wait(3000);
    expect(server.stored?.text).toBe("First");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    view.rerender(page());
    await waitFor(() => expect(field().value).toBe("First"));
    write("First and more");
    server.after = () => null;
    await wait(30_000);
    await says(/Not saved\. Keep this tab open/);
    expect(field().value).toBe("First and more");
    expect(server.saves).toHaveLength(1);
    press("Try again");
    await says(/Draft saved/);
    expect(server.stored?.text).toBe("First and more");
    await writer.abort(new TypeError("Late body failure"));
    await wait(60_000);
    expect(server.saves).toMatchObject([
      { text: "First", expectedRevision: revision(1) },
      { text: "First and more", expectedRevision: revision(1) },
      { text: "First and more", expectedRevision: revision(101) },
    ]);
    expect(field().value).toBe("First and more");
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

  it("leaves nothing in the cache when a save ends after the person has left", async () => {
    const view = await openPage();
    write("Gone from memory");
    view.rerender(page(OWNER, <p>Elsewhere</p>));
    await wait(5000);
    expect(server.stored?.text).toBe("Gone from memory");
    expect(
      getClient().getQueryState(["missionary", "check-in", "draft"]),
    ).toBeUndefined();
  });
});
