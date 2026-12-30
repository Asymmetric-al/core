// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { checkInSaveSchema } from "../../../../packages/api/src/check-in/answer";
import {
  FIELD,
  OFFLINE,
  OWNER,
  field,
  press,
  revision,
  says,
  setupCheckIn,
  wait,
  write,
} from "./check-in-harness";

describe("AL-2141: check-in saves across navigation", () => {
  const { delayAnswer, getClient, openPage, page, server } = setupCheckIn();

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

    const pending = Promise.withResolvers<null>();
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        await pending.promise;
      }

      return await original(route, init);
    });
    view.rerender(page());
    await wait(50);
    expect(getClient().isFetching()).toBe(1);
    await releaseSave();
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    await act(async () => pending.resolve(null));
    await screen.findByLabelText(FIELD);
    expect(field().value).toBe(local);
    await says(/1 character over the limit/);
    expect(server.saves).toHaveLength(1);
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
