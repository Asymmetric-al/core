// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { shownAlerts } from "../../helpers/shown-alerts";
import {
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  OPENED,
  field,
  asksBeforeUnload,
  failed,
  formStatePace,
  held,
  keepFormOpen,
  openStudioEditor,
  payloadForm,
  pass,
  saved,
  savedTitles,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const KEY = "x-asym-web-studio-save-key";
const BASE = "x-asym-web-studio-loaded-at";
const MINUTES = 60_000;

const PAUSED =
  "We couldn’t confirm your save. Autosave is paused. Keep this page open.";

let network: ReturnType<typeof connectStudio>;
let isOnline = true;

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => isOnline);
  isOnline = true;
  network = connectStudio();
});

afterEach(closeStudio);

const stale = (more?: {
  acknowledgedAt?: string;
  collection?: string;
  loadedAt?: string;
}) =>
  failed(409, {
    errors: [
      {
        message: "Stale",
        data: {
          code: "stale_document",
          collection: "pages",
          id: DOC,
          loadedAt: OPENED,
          savedAt: "2026-12-01T08:02:00.000Z",
          ...more,
        },
      },
    ],
  });

const invalid = failed(400, {
  errors: [
    {
      message: "Too long.",
      data: { errors: [{ message: "", path: "title" }] },
    },
  ],
});

function previewLink() {
  const link = document.createElement("a");
  link.href = `/web-studio/preview/pages/${DOC}`;
  link.target = "_blank";
  screen.getByText("Another page").after(link);

  return link;
}

const titles = () => savedTitles(network);
const typeAndWait = (title: string) => typeUntilSaved(network, title);

async function goOnline() {
  isOnline = true;
  fireEvent(window, new Event("online"));
  await pass(50);
}

async function saveFromRetry(button: HTMLElement) {
  formStatePace.ms = 1500;
  network.otherwise = saved;
  fireEvent.keyDown(button, { key: "s", code: "KeyS", ctrlKey: true });
  fireEvent.keyUp(button, { key: "s", code: "KeyS" });
  await pass(500);
  expect(button.isConnected).toBe(false);
  expect(field("title").disabled).toBe(true);
  expect(document.activeElement).toBe(document.body);
}

const tryNow = () =>
  screen.queryAllByRole("button", { name: "Try now", hidden: true }).at(0);

describe("FR-88: when a retry is sent", () => {
  it("pauses after five retries, tries once when the connection returns or the person asks, and starts again from 5 after a save", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");

    for (const expected of [5, 10, 20, 40, 60]) {
      const before = network.saves.length;
      await pass(expected * 1000 - 400);
      expect(network.saves).toHaveLength(before);
      await pass(400);
      expect(network.saves).toHaveLength(before + 1);
    }

    fireEvent(document, new Event("visibilitychange"));
    await pass(5 * MINUTES);
    expect(network.saves).toHaveLength(6);
    expect(asksBeforeUnload()).toBe(true);

    await goOnline();
    expect(network.saves).toHaveLength(7);
    await pass(5 * MINUTES);
    expect(network.saves).toHaveLength(7);

    network.otherwise = saved;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(1000);
    expect(network.saves).toHaveLength(8);
    expect(state().autosave[0]).toBe("Saved");

    network.answers.push(failed(503));
    await typeAndWait("Two");
    await pass(4500);
    expect(network.saves).toHaveLength(9);
    await pass(800);
    expect(network.saves).toHaveLength(10);
  });

  it("keeps the words and the unanswered save, and repeats it only five times, while every save meets a server error", async () => {
    await openStudioEditor();
    network.otherwise = failed(500);
    await typeAndWait("My words");
    await pass(30 * MINUTES);

    const [first, ...repeats] = network.saves;
    expect(repeats).toHaveLength(5);

    for (const repeat of repeats) {
      expect(repeat.headers.get(KEY)).toBe(first?.headers.get(KEY));
      expect(repeat.bytes).toBe(first?.bytes);
    }

    expect(field("title").value).toBe("My words");
    expect(asksBeforeUnload()).toBe(true);

    network.otherwise = saved;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(1000);
    expect(titles().at(-1)).toBe("My words");
    expect(state().autosave[0]).toBe("Saved");
    expect(asksBeforeUnload()).toBe(false);
  });

  it("keeps the keyboard on Try again while it tries, and gives it back once the text is saved", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    await pass(3 * MINUTES);
    const button = screen.getByRole("button", { name: "Try again" });
    expect(tryNow()).toBeUndefined();
    const slow = held();
    network.answers.push(slow.answer);
    field("title").focus();
    button.focus();
    fireEvent.click(button);
    await pass(300);
    expect(network.saves).toHaveLength(7);
    expect(document.activeElement).toBe(button);

    slow.release(failed(503));
    await pass(300);
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Try again");

    network.otherwise = saved;
    fireEvent.click(button);
    await pass(300);
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(field("title"));
  });

  it.each(["still present", "gone"])(
    "returns focus after a shortcut save from Try again with the original field %s",
    async (origin) => {
      await openStudioEditor();
      network.otherwise = failed(503);
      await typeAndWait("One");
      await pass(3 * MINUTES);
      const button = screen.getByRole("button", { name: "Try again" });
      const title = field("title");
      title.focus();
      button.focus();
      await saveFromRetry(button);

      if (origin === "gone") {
        title.remove();
      }

      await pass(3000);
      expect(asksBeforeUnload()).toBe(false);
      expect(document.activeElement).toBe(
        origin === "gone" ? screen.getByRole("heading", { level: 1 }) : title,
      );
    },
  );

  it("keeps focus on Try again through repeated failures and respects a move during recovery", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    await pass(3 * MINUTES);
    const button = screen.getByRole("button", { name: "Try again" });
    field("title").focus();
    button.focus();

    for (const saves of [7, 8]) {
      const words = screen.getByText(PAUSED, { selector: '[role="alert"] *' });
      const heard = observeAnnouncements();
      fireEvent.keyDown(button, { key: "s", code: "KeyS", ctrlKey: true });
      fireEvent.keyUp(button, { key: "s", code: "KeyS" });
      await pass(300);
      heard.disconnect();
      expect(network.saves).toHaveLength(saves);
      expect(document.activeElement).toBe(button);
      expect(words.isConnected).toBe(false);
      expect(heard.messages).toEqual([
        `${PAUSED}Trying…`,
        `${PAUSED}Try again`,
      ]);
    }

    await saveFromRetry(button);
    const next = screen.getByRole("link", { name: "Another page" });
    next.focus();
    await pass(3000);
    expect(field("title").disabled).toBe(false);
    expect(document.activeElement).toBe(next);
  });

  it("tries once after the last marked field is corrected during a pause, then pauses again on failure", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    await pass(3 * MINUTES);
    type("title", "");
    await pass(5000);
    expect(state().autosave[0]).toBe("Paused");
    expect(titles()).toHaveLength(6);
    type("title", "Two");
    await pass(2300);
    expect(titles()).toHaveLength(6);
    await pass(500);
    expect(titles().slice(6)).toEqual(["One"]);
    await pass(3 * MINUTES);
    expect(titles()).toHaveLength(7);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("saves the corrected field after the server's delay during a pause", async () => {
    await openStudioEditor();
    network.otherwise = failed(503, undefined, { "retry-after": "90" });
    await typeAndWait("One");
    await pass(8 * MINUTES);
    type("title", "");
    await pass(5000);
    expect(state().autosave[0]).toBe("Paused");
    network.otherwise = saved;
    type("title", "Two");
    await pass(54_000);
    expect(titles()).toHaveLength(6);
    await pass(2000);
    expect(titles().slice(6)).toEqual(["One", "Two"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("gives a busy server the time it asks for in the pause too, unless the person asks", async () => {
    await openStudioEditor();
    network.otherwise = failed(503, undefined, { "retry-after": "90" });
    await typeAndWait("One");
    await pass(8 * MINUTES);
    expect(network.saves).toHaveLength(6);
    await goOnline();
    type("title", "Two");
    await pass(30_000);
    expect(network.saves).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await pass(300);
    expect(network.saves).toHaveLength(7);
    await goOnline();
    await pass(80_000);
    expect(network.saves).toHaveLength(7);
    await pass(10_000);
    expect(network.saves).toHaveLength(8);
  });

  it.each([
    ["seconds", () => "30"],
    ["a date", () => new Date(Date.now() + 30_000).toUTCString()],
  ])(
    "waits as long as Retry-After asks in %s, whatever comes back online, and Try now still sends",
    async (_name, retryAfter) => {
      await openStudioEditor();

      const busy = () =>
        failed(503, undefined, { "retry-after": retryAfter() });

      network.answers.push((save) => busy()(save));
      await typeAndWait("One");
      await goOnline();
      await pass(20_000);
      expect(network.saves).toHaveLength(1);
      await pass(12_000);
      expect(network.saves).toHaveLength(2);

      network.answers.push((save) => busy()(save));
      await typeAndWait("Two");
      await pass(3000);
      const button = tryNow();
      expect(button).toBeDefined();

      if (button) {
        fireEvent.click(button);
      }

      await pass(50);
      expect(titles()).toEqual(["One", "One", "Two", "Two"]);
    },
  );

  it("holds its timers while offline, and sends at once when the connection returns", async () => {
    await openStudioEditor();
    isOnline = false;
    network.answers.push(disconnected);
    await typeAndWait("One");
    await pass(10 * MINUTES);
    expect(network.saves).toHaveLength(1);

    await goOnline();
    expect(titles()).toEqual(["One", "One"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("lets Try now send while the browser says it is offline", async () => {
    await openStudioEditor();
    isOnline = false;
    network.answers.push(disconnected);
    await typeAndWait("One");
    await pass(3000);
    const button = tryNow();
    expect(button).toBeDefined();

    if (button) {
      fireEvent.click(button);
    }

    await pass(50);
    expect(titles()).toEqual(["One", "One"]);
  });

  it.each([
    [
      "the page becomes visible again",
      () => fireEvent(document, new Event("visibilitychange")),
    ],
    [
      "the browser reports a connection",
      () => fireEvent(window, new Event("online")),
    ],
  ])("cuts a longer wait short when %s", async (_name, signal) => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    await pass(16_000);
    expect(network.saves).toHaveLength(3);

    network.otherwise = saved;
    signal();
    await pass(50);
    expect(network.saves).toHaveLength(4);
  });

  it("confirms the exact unanswered request before sending newer typing after 2.5 quiet seconds", async () => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeAndWait("One");
    type("title", "Two");

    for (const more of [
      "Two t",
      "Two ty",
      "Two typ",
      "Two type",
      "Two typed",
    ]) {
      await pass(1500);
      type("title", more);
      await goOnline();
    }

    expect(titles()).toEqual(["One"]);
    network.answers.push(failed(503));
    await pass(2800);
    expect(titles()).toEqual(["One", "One"]);
    await pass(10_100);
    expect(titles()).toEqual(["One", "One", "One", "Two typed"]);
    const [first, retry, confirmed, next] = network.saves;
    const key = first?.headers.get(KEY);
    expect(key).toMatch(/^[a-f0-9-]{36}$/);

    for (const repeat of [retry, confirmed]) {
      expect(repeat?.headers.get(KEY)).toBe(key);
      expect(repeat?.headers.get(BASE)).toBe(OPENED);
      expect(repeat?.bytes).toBe(first?.bytes);
    }

    expect(next?.headers.get(KEY)).toBeTruthy();
    expect(next?.headers.get(KEY)).not.toBe(key);
    expect(next?.headers.get(BASE)).toBe("2026-12-01T08:01:00.000Z");
    expect(field("title").value).toBe("Two typed");
  });

  it("holds while a field is invalid, without a toast for each try, and goes on once it is fixed", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    type("title", "");
    await pass(20_000);

    for (let seconds = 0; seconds < 60; seconds += 2) {
      await pass(2000);
      expect(toasts()).toEqual([]);
    }

    expect(titles()).toEqual(["One"]);
    network.otherwise = saved;
    await typeAndWait("Two");
    expect(titles()).toEqual(["One", "One", "Two"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it.each(["{", "{}", '{"doc":{"updatedAt":"yesterday"}}'])(
    "waits for a real save time after a success containing %s",
    async (reply) => {
      await openStudioEditor();
      network.answers.push(() => new Response(reply));
      await typeAndWait("One");
      expect(state().badge).toBe("Save unconfirmed");
      expect(asksBeforeUnload()).toBe(true);
      await pass(5500);
      expect(titles()).toEqual(["One", "One"]);
      expect(network.saves[1]?.headers.get(KEY)).toBeTruthy();
      expect(network.saves[1]?.headers.get(KEY)).toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(state().autosave[0]).toBe("Saved");
    },
  );

  it("repeats an autosave before a deliberate save even when the words match", async () => {
    await openStudioEditor();
    network.answers.push(disconnected);
    await typeAndWait("One");
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(1000);
    expect(titles()).toEqual(["One", "One", "One"]);

    expect(
      network.saves.map(({ url }) => url.includes("autosave=true")),
    ).toEqual([true, true, false]);

    expect(network.saves[2]?.headers.get(KEY)).not.toBe(
      network.saves[0]?.headers.get(KEY),
    );
    expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
  });

  it("keeps the sent bytes even if a late answer arrives after the next save", async () => {
    await openStudioEditor();
    const slow = Promise.withResolvers<Response>();
    network.answers.push(() => slow.promise);
    await typeAndWait("One");
    type("title", "Two");
    await pass(38_000);
    expect(titles()).toEqual(["One", "One", "Two"]);
    slow.resolve(Response.json({ doc: { id: DOC, updatedAt: OPENED } }));
    await pass(200);
    await typeAndWait("Three");
    expect(network.saves.at(-1)?.headers.get(BASE)).toBe(
      "2026-12-01T08:02:00.000Z",
    );
    expect(field("title").value).toBe("Three");
  });

  it("checks a lost answer before releasing the words kept by a hidden editor", async () => {
    const { leave, returnTo } = await openStudioEditor();
    const waiting = held();
    network.answers.push(waiting.answer);
    await typeAndWait("One");
    type("title", "Two");
    await pass(3000);
    await leave();
    waiting.release(failed(503));
    await pass(1000);
    await returnTo({});
    expect(field("title").value).toBe("Two");
    await pass(10_000);
    expect(titles()).toEqual(["One", "One", "Two"]);
    const [first, retry, next] = network.saves;
    expect(retry?.bytes).toBe(first?.bytes);
    expect(retry?.headers.get(KEY)).toBe(first?.headers.get(KEY));
    expect(next?.headers.get(BASE)).toBe("2026-12-01T08:01:00.000Z");
  });

  it("forgets a lost request when another editor opens the same page", async () => {
    const view = await openStudioEditor();
    network.answers.push(disconnected);
    await typeAndWait("One");
    view.unmount();
    await openStudioEditor();
    await typeAndWait("Two");
    expect(titles()).toEqual(["One", "Two"]);
    expect(network.saves[1]?.headers.get(KEY)).not.toBe(
      network.saves[0]?.headers.get(KEY),
    );
  });

  it("checks the save before a restore requested from the editor", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, disconnected);
    await typeAndWait("One");

    const restore = () =>
      window.fetch(
        "/web-studio/api/pages/versions/77777777-7777-4777-8777-777777777777?draft=true",
        { method: "POST" },
      );

    await act(async () => {
      expect((await restore()).ok).toBe(false);
    });
    expect(network.saves.map(({ method }) => method)).toEqual([
      "PATCH",
      "PATCH",
    ]);
    expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);

    await act(async () => {
      expect((await restore()).ok).toBe(true);
    });
    expect(network.saves.map(({ method }) => method)).toEqual([
      "PATCH",
      "PATCH",
      "PATCH",
      "POST",
    ]);
    expect(network.saves.at(-1)?.headers.get(KEY)).toBeTruthy();
    expect(network.saves.at(-1)?.headers.get(BASE)).toBe(
      "2026-12-01T08:01:00.000Z",
    );
  });

  it("guards an unanswered save with no newer typing and blocks preview and publication", async () => {
    network.canPublish = true;
    await openStudioEditor();
    network.answers.push(disconnected);

    await act(async () => {
      await window.fetch(`/web-studio/api/pages/${DOC}?draft=true`, {
        method: "PATCH",
        body: "{}",
      });
    });

    expect(asksBeforeUnload()).toBe(true);
    const link = previewLink();
    expect(fireEvent.click(link)).toBe(false);
    await pass(100);
    expect(toasts()).toEqual([
      "We need to confirm the save before previewing this page.",
    ]);
    link.href = `/web-studio/collections/pages/${DOC}/versions`;
    expect(fireEvent.click(link)).toBe(false);
    await pass(100);
    expect(toasts()).toEqual([
      "We need to confirm the save before restoring this page.",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await pass(500);
    expect(
      screen.getByText(/confirm the save before publishing/i),
    ).toBeTruthy();
  });

  it("opens the preview during an ordinary save, and holds it while an answer is missing", async () => {
    await openStudioEditor();
    const link = previewLink();
    const slow = held();
    const again = held();
    network.answers.push(slow.answer, again.answer);
    await typeAndWait("One");
    expect(state().autosave[0]).toBe("Saving");
    expect(fireEvent.click(link)).toBe(true);
    expect(toasts()).toEqual([]);

    slow.release(disconnected);
    await pass(300);
    expect(fireEvent.click(link)).toBe(false);
    await pass(5100);
    expect(network.saves).toHaveLength(2);
    expect(fireEvent.click(link)).toBe(false);

    again.release(saved);
    await pass(300);
    expect(fireEvent.click(link)).toBe(true);
  });

  it.each([
    [401, "Your session has ended"],
    [403, "You don't have access"],
    [404, "no longer here"],
    [400, "refused"],
  ] as const)(
    "checks the same page save after a %i before receipt lookup",
    async (status, reason) => {
      await openStudioEditor();
      network.answers.push(disconnected, failed(status));
      await typeAndWait("One");
      await pass(5100);
      expect(state().badge).toBe("Save unconfirmed");
      expect(fireEvent.click(previewLink())).toBe(false);

      const advice = [...shownAlerts(), ...screen.queryAllByRole("alertdialog")]
        .map((alert) => alert.textContent)
        .join(" ");

      keepFormOpen();
      await pass(100);

      expect(advice).toContain("We couldn’t confirm the save.");
      expect(advice).toContain(reason);
      expect(advice).not.toMatch(/not saved/i);
      type("title", "Two");
      await pass(30_000);
      expect(titles()).toEqual(["One", "One"]);
      fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
      await pass(1500);
      expect(titles()).toEqual(["One", "One", "One", "Two"]);
      expect(network.saves[2]?.bytes).toEqual(network.saves[0]?.bytes);
      expect(network.saves[2]?.headers.get(KEY)).toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(network.saves[3]?.headers.get(KEY)).not.toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(fireEvent.click(previewLink())).toBe(true);
    },
  );

  it.each([
    ["pages", "title", "Save Draft"],
    ["navigation", "label", "Save"],
  ] as const)(
    "sends shorter words after a 413 on the same %s bytes",
    async (collection, fieldName, button) => {
      await openStudioEditor({ collection });
      const long = "a".repeat(4096);
      network.answers.push(disconnected);
      network.otherwise = (save) =>
        save.bytes.length > 2048 ? failed(413)(save) : saved(save);

      const send = async () => {
        fireEvent.click(screen.getByRole("button", { name: button }));
        await pass(1000);
      };

      type(fieldName, long);
      await send();
      await send();
      expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
      expect(network.saves[1]?.headers.get(KEY)).toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(state().badge).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);
      type(fieldName, "Short");
      await send();
      expect(network.saves).toHaveLength(3);
      expect(network.saves[2]?.body[fieldName]).toBe("Short");
      expect(network.saves[2]?.headers.get(KEY)).not.toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(network.saves[2]?.headers.get(BASE)).toBe(OPENED);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each([
    ["pages", "title", "Save Draft"],
    ["navigation", "label", "Save"],
  ] as const)(
    "goes on with the shorter %s words once the earlier ones turn out too large",
    async (collection, fieldName, button) => {
      await openStudioEditor({ collection });
      network.answers.push(disconnected);
      network.otherwise = (save) =>
        save.bytes.length > 2048 ? failed(413)(save) : saved(save);

      const send = async () => {
        fireEvent.click(screen.getByRole("button", { name: button }));
        await pass(1000);
      };

      type(fieldName, "a".repeat(4096));
      await send();
      const heard = observeAnnouncements();
      type(fieldName, "Short");
      await send();
      heard.disconnect();
      expect(network.saves).toHaveLength(3);
      expect(network.saves[1]?.bytes).toBe(network.saves[0]?.bytes);
      expect(network.saves[2]?.body[fieldName]).toBe("Short");
      expect(network.saves[2]?.headers.get(KEY)).not.toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(heard.messages).toEqual(["Your changes are saved."]);
      expect(shownAlerts()).toEqual([]);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it("autosaves shorter words once the earlier ones turn out too large", async () => {
    await openStudioEditor();
    network.answers.push(disconnected);
    network.otherwise = (save) =>
      save.bytes.length > 2048 ? failed(413)(save) : saved(save);
    await typeAndWait("a".repeat(4096));
    type("title", "Short");
    await pass(5100);
    expect(titles().map((title) => title?.length)).toEqual([4096, 4096, 5]);
    expect(shownAlerts()).toEqual([]);
    expect(asksBeforeUnload()).toBe(false);
  });

  it.each([
    ["pages", "title", "Save Draft"],
    ["navigation", "label", "Save"],
  ] as const)(
    "clears the old refusal as soon as the earlier %s save is accepted",
    async (collection, name, button) => {
      await openStudioEditor({ collection });
      network.answers.push(disconnected, failed(403));
      type(name, "One");
      const save = screen.getByRole("button", { name: button });
      const heard = observeAnnouncements();
      fireEvent.click(save);
      await pass(1500);
      fireEvent.click(save);
      await pass(1500);

      expect(state().badge).toBe("Save unconfirmed");
      expect(heard.messages.at(-1)).toContain(
        "We couldn’t confirm the save. You don't have access",
      );
      expect(heard.messages.join(" ")).not.toMatch(/not saved/i);
      const next = held();
      network.answers.push(saved, next.answer);
      const before = heard.messages.length;
      type(name, "Two");
      fireEvent.click(save);
      await pass(1500);
      expect(state().badge).toBe("Saving");
      expect(state().autosave.join(" ")).not.toContain("access");
      next.release(saved);
      await pass(1500);
      heard.disconnect();
      expect(heard.messages.slice(before)).toEqual(["Your changes are saved."]);
      expect(network.saves.map(({ body }) => body[name])).toEqual([
        "One",
        "One",
        "One",
        "Two",
      ]);
      expect(network.saves[2]?.headers.get(KEY)).toBe(
        network.saves[0]?.headers.get(KEY),
      );
      expect(network.saves[3]?.headers.get(KEY)).not.toBe(
        network.saves[0]?.headers.get(KEY),
      );
    },
  );

  it.each([
    ["a 400 that names a field", invalid],
    [
      "a 400 after lookup",
      failed(400, undefined, { "x-asym-web-studio-receipt-checked": "1" }),
    ],
    [
      "a 403 after lookup",
      failed(403, undefined, { "x-asym-web-studio-receipt-checked": "1" }),
    ],
    [
      "a 404 after lookup",
      failed(404, undefined, { "x-asym-web-studio-receipt-checked": "1" }),
    ],
    ["a 409 for a newer save", stale()],
    [
      "a 410",
      failed(410, {
        errors: [{ message: "Gone", data: { code: "saved_document_gone" } }],
      }),
    ],
    ["a size refusal", failed(413)],
    [
      "a 423 after lookup",
      failed(423, undefined, { "x-asym-web-studio-receipt-checked": "1" }),
    ],
  ])(
    "holds nothing back once the missing answer turned out to be %s",
    async (_name, answer) => {
      await openStudioEditor();
      network.answers.push(disconnected, answer);
      await typeAndWait("One");
      await pass(5100);
      expect(titles()).toEqual(["One", "One"]);
      expect(fireEvent.click(previewLink())).toBe(true);
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each(["while open", "on return"])(
    "starts the comparison from the newer page accepted %s",
    async (when) => {
      const editor = await openStudioEditor();
      const updatedAt = "2026-12-01T08:01:00.000Z";
      const newer = { updatedAt, values: { title: "Colleague text" } };

      if (when === "on return") {
        await editor.leave();
        await editor.returnTo(newer);
      } else {
        await editor.pageDataArrives(newer);
      }

      expect(field("title").value).toBe("Colleague text");
      network.answers.push(stale({ loadedAt: updatedAt }));
      await typeAndWait("My edit");
      expect(network.saves.at(-1)?.headers.get(BASE)).toBe(updatedAt);

      network.session = (path) =>
        path.endsWith("/web-studio/page-history")
          ? Response.json({ current: { title: "Newest draft" } })
          : null;

      fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
      await pass(100);
      const start = screen.getByRole("heading", { name: "Started from" });

      expect(start.closest("section")?.textContent).toContain("Colleague text");
    },
  );

  it("compares the confirmed starting text, the newly read draft and newer local words without sending them", async () => {
    await openStudioEditor();
    await typeAndWait("Started here");
    network.answers.push(stale());
    await typeAndWait("Local draft");
    type("title", "Still typing");

    network.session = (path) =>
      path.endsWith("/web-studio/page-history")
        ? Response.json({ current: { title: "Another editor" } })
        : null;

    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
    await pass(100);
    const dialog = screen.getByRole("dialog", { name: "Compare changes" });
    expect(dialog.textContent).toContain("Started from");
    expect(dialog.textContent).toContain("Started here");
    expect(dialog.textContent).toContain("Another editor");
    expect(dialog.textContent).toContain("Still typing");
    expect(titles()).toEqual(["Started here", "Local draft"]);
  });

  it("credits a confirmed save when a later edit makes the receipt stale", async () => {
    await openStudioEditor();
    network.answers.push(
      disconnected,
      stale({ acknowledgedAt: "2026-12-01T08:01:00.000Z" }),
    );
    await typeAndWait("One");
    type("title", "Two");
    await pass(12_000);
    expect(titles()).toEqual(["One", "One"]);
    expect(shownAlerts().map((alert) => alert.textContent)).toEqual([
      expect.stringContaining(
        "Your last change was saved. After that, somebody else saved this page.",
      ),
    ]);
    expect(state().autosave[1]).not.toContain("may have gone through");
    expect(field("title").value).toBe("Two");
  });

  it.each([
    { collection: "navigation", name: "label", word: "menu" },
    { collection: "forms", name: "title", word: "form" },
  ] as const)(
    "names the $word somebody else saved after a confirmed save",
    async ({ collection, name, word }) => {
      await openStudioEditor({ collection });
      network.answers.push(
        disconnected,
        stale({ acknowledgedAt: "2026-12-01T08:01:00.000Z", collection }),
      );
      type(name, "One");

      for (const _press of ["first", "second"]) {
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await pass(1000);
      }

      expect(network.saves).toHaveLength(2);
      expect(shownAlerts().map((alert) => alert.textContent)).toEqual([
        expect.stringContaining(
          `After that, somebody else saved this ${word}.`,
        ),
      ]);
    },
  );

  it.each([
    { collection: "navigation", name: "label" },
    { collection: "forms", name: "title" },
  ] as const)(
    "keeps a new document in $collection open and puts the keyboard on Try again when no answer came",
    async ({ collection, name }) => {
      await openStudioEditor({ collection, isNew: true });
      network.otherwise = disconnected;
      type(name, "One");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await pass(30_000);
      expect(shownAlerts().map((alert) => alert.textContent)).toEqual([
        expect.stringContaining("We couldn't confirm that this was created."),
      ]);
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Try again" }),
      );
      expect(field(name).value).toBe("One");
    },
  );

  it("counts the tries for newer words from the start once the earlier save is confirmed", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    await pass(76_000);
    expect(network.saves).toHaveLength(5);

    network.answers.push(saved, failed(503));
    network.otherwise = saved;
    type("title", "Two");
    await pass(61_000);
    expect(titles().slice(5)).toEqual(["One", "Two"]);
    await pass(5100);
    expect(titles().slice(5)).toEqual(["One", "Two", "Two"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("speaks of no lost answer when only the newer words are refused", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, saved, stale());
    await typeAndWait("One");
    type("title", "Two");
    await pass(12_000);
    expect(titles()).toEqual(["One", "One", "Two"]);
    const alerts = shownAlerts().map((alert) => alert.textContent);
    expect(alerts).toEqual([expect.stringContaining("saved somewhere else")]);
    expect(alerts.join(" ")).not.toContain("may have gone through");
  });

  it("sends the corrected words once the server refuses the unanswered ones for a field", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, invalid);
    await typeAndWait("One too long");
    type("title", "One");
    await pass(12_000);
    expect(titles()).toEqual(["One too long", "One too long", "One"]);
    expect(network.saves[2]?.headers.get(BASE)).toBe(OPENED);
    expect(network.saves[2]?.headers.get(KEY)).not.toBe(
      network.saves[0]?.headers.get(KEY),
    );
    expect(state().autosave[0]).toBe("Saved");
  });

  it.each([403, 409, 410])(
    "stops after a definite %i during replay and gives a later correction a new key",
    async (status) => {
      await openStudioEditor();
      network.answers.push(
        disconnected,
        status === 403
          ? failed(403, undefined, { "x-asym-web-studio-receipt-checked": "1" })
          : failed(status, {
              errors: [
                {
                  message: "Refused",
                  data: {
                    code:
                      status === 410 ? "saved_document_gone" : "save_key_used",
                  },
                },
              ],
            }),
      );
      await typeAndWait("One");
      type("title", "Two");
      await pass(30_000);
      expect(titles()).toEqual(["One", "One"]);
      expect(state().autosave[0]).toBe("Stopped");
      expect(field("title").value).toBe("Two");
      fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
      await pass(1000);
      expect(titles()).toEqual(["One", "One", "Two"]);
      expect(network.saves[2]?.headers.get(KEY)).not.toBe(
        network.saves[0]?.headers.get(KEY),
      );
    },
  );

  it("sends nothing while a save is in flight", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(failed(503), slow.answer);
    await typeAndWait("One");
    await pass(5100);
    expect(network.saves).toHaveLength(2);

    await goOnline();
    await pass(20_000);
    expect(network.saves).toHaveLength(2);

    slow.release(saved);
    await pass(10 * MINUTES);
    expect(network.saves).toHaveLength(2);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("gives up on an autosave after 30 seconds, so a hung request never blocks the next save", async () => {
    await openStudioEditor();
    network.answers.push(held().answer);
    await typeAndWait("One");
    await pass(29_000);
    expect(state().autosave[0]).toBe("Saving");
    await pass(1500);
    expect(state().autosave[0]).toBe("Save unconfirmed");
    await pass(5100);
    expect(titles()).toEqual(["One", "One"]);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("waits for a Save Draft as long as it takes, and gives each repeat of it 30 seconds", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer, held().answer);
    type("title", "One");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(MINUTES);
    expect(network.saves).toHaveLength(1);

    slow.release(disconnected);
    await pass(5600);
    expect(network.saves).toHaveLength(2);
    await pass(30_500);
    expect(state().badge).toBe("Save unconfirmed");
    await pass(10_500);
    expect(state().autosave[0]).toBe("Saved");
    expect(new Set(titles())).toEqual(new Set(["One"]));
  });

  it("repeats the request Payload's own Autosave sends: same method, address, language and text", async () => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeAndWait("One");
    await pass(5100);
    const [autosave, retry] = network.saves;

    expect(autosave?.url).toContain("autosave=true");
    expect(retry).toMatchObject({
      body: autosave?.body,
      method: autosave?.method,
      url: autosave?.url,
    });
    expect([...(retry?.headers ?? [])]).toEqual([...(autosave?.headers ?? [])]);
  });

  it("holds the menu preview while a menu save is unconfirmed", async () => {
    await openStudioEditor({ collection: "navigation" });
    const link = previewLink();
    link.href = `/web-studio/preview/navigation/${DOC}`;
    expect(fireEvent.click(link)).toBe(true);
    network.answers.push(disconnected);
    type("label", "Main menu");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(500);
    expect(fireEvent.click(link)).toBe(false);
    await pass(100);
    expect(toasts()).toContain(
      "We need to confirm the save before previewing this menu.",
    );
    network.answers.push(saved);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(500);
    expect(fireEvent.click(link)).toBe(true);
  });

  it("does not retry a menu, which has no autosave, and says the save is unconfirmed", async () => {
    await openStudioEditor({ collection: "navigation" });
    network.answers.push(failed(503));
    type("label", "Main menu");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(10 * MINUTES);

    expect(network.saves).toHaveLength(1);
    expect(state()).toMatchObject({ badge: "Save unconfirmed" });
    expect(state().autosave[0]).toBe("Off");
  });

  it("keeps saying that a menu save is unconfirmed, however often Save fails", async () => {
    await openStudioEditor({ collection: "navigation" });
    network.otherwise = failed(503);
    type("label", "Main menu");
    await pass(100);

    for (let tries = 1; tries <= 7; tries += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await pass(1000);
      expect(network.saves).toHaveLength(tries);
      expect(state().badge).toBe("Save unconfirmed");
    }
  });
});

describe("FR-88: text typed while saves overlap is not lost", () => {
  it("uses one save when the browser and the retry timer send the same newer typing together", async () => {
    await openStudioEditor();
    const repeat = held();
    network.answers.push(disconnected, repeat.answer);
    await typeAndWait("One");
    type("title", "Two");
    await pass(3500);
    expect(titles()).toEqual(["One"]);
    await pass(1600);
    expect(titles()).toEqual(["One", "One"]);

    await act(async () => {
      const body = new FormData();
      body.set(
        "_payload",
        JSON.stringify({ ...payloadForm().getData(), _status: "draft" }),
      );

      const browser = window.fetch(
        `/web-studio/api/pages/${DOC}?draft=true&autosave=true`,
        { method: "PATCH", body },
      );

      repeat.release(saved);
      expect((await browser).ok).toBe(true);
    });

    await pass(500);
    expect(titles()).toEqual(["One", "One", "Two"]);
  });

  it("still sends the last text when Payload's own Autosave starts during a retry", async () => {
    await openStudioEditor();
    const retry = held();
    network.answers.push(failed(503), retry.answer);
    await typeAndWait("One");
    await pass(5100);
    expect(network.saves).toHaveLength(2);

    await typeAndWait("Two");
    type("title", "Three");
    await pass(100);
    retry.release(saved);
    await pass(100);
    expect(titles()).toEqual(["One", "One", "Two"]);

    await pass(10_000);
    expect(titles()).toEqual(["One", "One", "Two", "Three"]);
    expect(state().autosave[0]).toBe("Saved");
    await pass(5 * MINUTES);
    expect(network.saves).toHaveLength(4);
  });

  it("keeps two fields typed during a retry, although its answer holds the older text", async () => {
    await openStudioEditor();
    const retry = held();
    network.answers.push(failed(503), retry.answer);
    await typeAndWait("One");
    await pass(5100);

    type("title", "Newer title");
    await pass(100);
    type("summary", "Newer summary");
    await pass(100);
    retry.release(saved);
    await pass(10_000);

    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "Newer summary",
      title: "Newer title",
    });
  });
});
