// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeStudio,
  connectStudio,
  disconnected,
  failed,
  held,
  openStudioEditor,
  pass,
  saved,
  savedTitles,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const MINUTES = 60_000;

let network: ReturnType<typeof connectStudio>;
let isOnline = true;

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => isOnline);
  isOnline = true;
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);
const typeAndWait = (title: string) => typeUntilSaved(network, title);

async function goOnline() {
  isOnline = true;
  fireEvent(window, new Event("online"));
  await pass(50);
}

const tryNow = () =>
  screen.getAllByRole("button", { name: "Try now", hidden: true }).at(0);

describe("FR-88: when a retry is sent", () => {
  it("waits 5, 10, 20, 40 and then 60 seconds, and starts again from 5 after a save", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    await typeAndWait("One");
    const waits: number[] = [];

    for (const expected of [5, 10, 20, 40, 60, 60]) {
      const before = network.saves.length;
      await pass(expected * 1000 - 400);
      expect(network.saves).toHaveLength(before);
      await pass(400);
      expect(network.saves).toHaveLength(before + 1);
      waits.push(expected);
    }

    network.otherwise = saved;
    await pass(61_000);
    expect(state().autosave[0]).toBe("Saved");

    const before = network.saves.length;
    network.answers.push(failed(503));
    await typeAndWait("Two");
    await pass(4500);
    expect(network.saves).toHaveLength(before + 1);
    await pass(800);
    expect(network.saves).toHaveLength(before + 2);
    expect(waits).toHaveLength(6);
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

  it("carries the newest text, and never sends within 2.5 seconds of typing", async () => {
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
    expect(titles()).toEqual(["One", "Two typed"]);
    await pass(10_100);
    expect(titles()).toEqual(["One", "Two typed", "Two typed"]);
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
    expect(titles()).toEqual(["One", "Two"]);
    expect(state().autosave[0]).toBe("Saved");
  });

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
    expect(state().autosave[0]).toBe("Not saved");
    await pass(5100);
    expect(titles()).toEqual(["One", "One"]);
    expect(state().autosave[0]).toBe("Saved");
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

  it("does not retry a menu, which has no autosave, and says it is not saved", async () => {
    await openStudioEditor({ collection: "navigation" });
    network.answers.push(failed(503));
    type("label", "Main menu");
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(10 * MINUTES);

    expect(network.saves).toHaveLength(1);
    expect(state()).toMatchObject({ badge: "Not saved" });
    expect(state().autosave[0]).toBe("Off");
  });
});

describe("FR-88: text typed while saves overlap is not lost", () => {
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
