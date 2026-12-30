// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  held,
  openStudioEditor,
  OPENED,
  pass,
  saved,
  savedTitles,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const KEEP = "Copy anything you want to keep, then reload.";
const MAYBE_SAVED = "An earlier save may have gone through";
const MINUTES = 60_000;
const FAILING = "Your latest changes are not saved. We'll keep trying.";

const PAUSED =
  "Your latest changes are not saved. Fix the marked fields and autosave will continue.";

let network: ReturnType<typeof connectStudio>;

const stale = failed(409, {
  errors: [
    {
      name: "APIError",
      message: "This was saved somewhere else after you opened it",
      data: {
        code: "stale_document",
        collection: "pages",
        id: DOC,
        loadedAt: OPENED,
        savedAt: "2026-12-01T08:03:00.000Z",
      },
    },
  ],
});

const invalid = failed(400, {
  errors: [
    {
      name: "ValidationError",
      message: "The following field is invalid: Title",
      data: { errors: [{ message: "Too long.", path: "title" }] },
    },
  ],
});

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);
const typeAndWait = (title: string) => typeUntilSaved(network, title);

async function goOnline() {
  fireEvent(window, new Event("online"));
  await pass(50);
}

function statusRegion() {
  const regions = document.querySelectorAll(
    "[data-web-studio-save-announcer] [role=status]",
  );

  expect(regions).toHaveLength(1);

  return regions[0];
}

describe("FR-88: an autosave that fails is shown", () => {
  it("says Not saved after a failed autosave that follows a good one, never Saved", async () => {
    await openStudioEditor();
    await typeAndWait("One");
    expect(state()).toMatchObject({ badge: "Autosaved draft" });
    expect(state().autosave[0]).toBe("Saved");

    network.answers.push(failed(503));
    await typeAndWait("Two");

    expect(state().autosave.slice(0, 2)).toEqual([
      "Not saved",
      "The server didn't respond. We'll keep trying. Keep this page open.",
    ]);
    expect(state().badge).toBe("Not saved");
  });

  it.each([
    ["a dropped connection", disconnected],
    ["an answer cut off half way", () => new Response('{"doc":{')],
  ])("names the connection after %s", async (_name, answer) => {
    await openStudioEditor();
    network.answers.push(answer);
    await typeAndWait("One");

    expect(state()).toMatchObject({
      autosave: [
        "Not saved",
        "No connection. We'll keep trying. Keep this page open.",
        "Try now",
      ],
      badge: "Not saved",
    });
  });

  it.each([408, 425, 429, 500, 502, 503, 504])(
    "keeps trying after a %i, and never blames the fields",
    async (status) => {
      await openStudioEditor();
      network.answers.push(failed(status));
      await typeAndWait("One");
      expect(state()).toMatchObject({ badge: "Not saved" });

      await pass(5100);
      expect(titles()).toEqual(["One", "One"]);
      expect(state()).toMatchObject({ badge: "Autosaved draft" });
      expect(state().autosave[0]).toBe("Saved");
    },
  );

  it("says Paused while the server refuses a field, and does not repeat that text", async () => {
    await openStudioEditor();
    network.answers.push(invalid);
    await typeAndWait("Too long a title");
    await pass(10 * MINUTES);

    expect(state()).toEqual({
      autosave: ["Paused", "Fix the marked fields and autosave will continue."],
      badge: "Needs fixes",
    });
    expect(network.saves).toHaveLength(1);

    await typeAndWait("Short");
    expect(state().autosave[0]).toBe("Saved");
  });

  it("says Waiting before the save, and Not started on a page never saved", async () => {
    const view = await openStudioEditor();
    type("title", "One");
    await pass(100);
    expect(state()).toEqual({
      autosave: ["Waiting", "Your latest changes will save in a moment."],
      badge: "Unsaved changes",
    });
    view.unmount();

    await openStudioEditor({ isNew: true });
    expect(state().autosave).toEqual([
      "Not started",
      "Save a draft once to turn on autosave.",
    ]);
  });

  it("raises no toast for a failed autosave, and a plain one for a failed Save Draft", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, failed(500));
    await typeAndWait("One");

    for (let seconds = 0; seconds < 7; seconds += 1) {
      await pass(1000);
      expect(toasts()).toEqual([]);
    }

    expect(network.saves).toHaveLength(2);

    network.answers.push(disconnected);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(500);
    await pass(500);
    expect(toasts()).toEqual([
      "Couldn't save. Check your connection and try again.",
    ]);
    expect(state().badge).toBe("Not saved");
  });
});

const refusals = [
  ["401", failed(401), "Your session has ended."],
  ["403", failed(403), "You don't have access to save this."],
  ["404", failed(404), "This is no longer here."],
  ["409 for a newer save", stale, "a newer version was saved"],
  ["413", failed(413), "This is too large to save."],
  ["423", failed(423), "Someone else is editing this."],
  ["418", failed(418), "The server refused this save."],
] as const;

describe("FR-88: a refused save is never repeated", () => {
  it.each(refusals)(
    "sends nothing more after a %s, past a minute and back online, and says why",
    async (_name, answer, reason) => {
      await openStudioEditor();
      network.answers.push(answer);
      await typeAndWait("One");
      await pass(2 * MINUTES);
      await goOnline();
      fireEvent(document, new Event("visibilitychange"));
      await pass(2 * MINUTES);

      expect(network.saves).toHaveLength(1);
      const [label, description] = state().autosave;
      expect(label).toBe("Stopped");
      expect(description).toContain(reason);
      expect(description).toContain(KEEP);
      expect(state().badge).toBe("Not saved");
      expect(
        screen.queryByRole("button", { name: "Try now", hidden: true }),
      ).toBeNull();
    },
  );

  it.each(refusals)(
    "stays stopped when the person types again after a %s",
    async (_name, answer, reason) => {
      await openStudioEditor();
      network.answers.push(answer);
      await typeAndWait("One");
      const shown = toasts();
      type("title", "Two");
      await pass(5000);

      expect(titles()).toEqual(["One"]);
      expect(state().autosave[0]).toBe("Stopped");
      expect(state().autosave[1]).toContain(reason);
      expect(state().badge).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);
      expect(toasts()).toEqual(shown);
    },
  );

  it("sends a Save Draft the person asks for, and autosaves again once it is accepted", async () => {
    await openStudioEditor();
    network.answers.push(failed(413));
    await typeAndWait("One");
    type("title", "Two");
    await pass(5000);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(1000);

    expect(titles()).toEqual(["One", "Two"]);
    expect(state().autosave[0]).not.toBe("Stopped");

    await typeAndWait("Three");
    expect(titles()).toEqual(["One", "Two", "Three"]);
  });
});

describe("FR-88: a save whose answer was lost", () => {
  it("says an earlier save may have gone through when the next one is refused as stale", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, stale);
    await typeAndWait("One");
    await pass(5100);

    expect(state().autosave[1]).toContain(MAYBE_SAVED);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(MAYBE_SAVED);
    expect(alert.textContent).toContain(KEEP);
    expect(alert.textContent).not.toContain("saved somewhere else");
  });

  it("keeps the ordinary words when no answer was lost", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, saved, stale);
    await typeAndWait("One");
    await pass(5100);
    await typeAndWait("Two");

    expect(state().autosave[1]).not.toContain(MAYBE_SAVED);
    expect(screen.getByRole("alert").textContent).toContain(
      "saved somewhere else",
    );
  });
});

describe("FR-88: what a screen reader hears", () => {
  it("asks for a correction instead of blaming the connection for a rejected menu field", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Bad menu");
    network.answers.push(invalid);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(1000);
    expect(statusRegion()?.textContent).toBe(
      "Fix the marked fields and save the menu again.",
    );
  });

  it("asks the editor to save the menu again, without promising automatic retries", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Offline menu");
    const save = screen.getByRole("button", { name: "Save" });
    network.answers.push(disconnected, saved);
    fireEvent.click(save);
    await pass(1000);
    const region = statusRegion();
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toBe(
      "We couldn’t confirm your changes. Check your connection and save the menu again.",
    );
    fireEvent.click(save);
    await pass(1000);
    expect(region?.textContent).toBe("Your changes are saved.");
  });

  it("speaks once on failure and once on recovery, and is silent for each retry and each ordinary save", async () => {
    await openStudioEditor();
    const region = statusRegion();
    expect(region?.getAttribute("aria-live")).toBe("polite");
    const spoken: string[] = [];

    const observer = new MutationObserver(() => {
      spoken.push(region?.textContent ?? "");
    });

    observer.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    const heard = () =>
      spoken.filter((text, index) => text !== "" && text !== spoken[index - 1]);

    expect(region?.textContent).toBe("");
    await typeAndWait("One");
    expect(heard()).toEqual([]);

    network.otherwise = failed(503);
    await typeAndWait("Two");
    await pass(2 * MINUTES);
    expect(network.saves.length).toBeGreaterThan(5);
    expect(heard()).toEqual([FAILING]);

    network.otherwise = saved;
    await pass(2 * MINUTES);
    await typeAndWait("Three");
    await typeAndWait("Four");
    expect(heard()).toEqual([FAILING, "Your changes are saved."]);
    observer.disconnect();
    expect(statusRegion()).toBe(region);
  });

  it.each([
    ["the server refuses a field on a later try", [invalid, invalid], "Two"],
    ["a required field is emptied between tries", [], ""],
  ])(
    "says what the row says, Paused, when %s",
    async (_name, answers, title) => {
      await openStudioEditor();
      network.answers.push(failed(503), ...answers);
      await typeAndWait("One");
      expect(statusRegion()?.textContent).toBe(FAILING);
      type("title", title);
      await pass(6000);
      expect(state().autosave).toEqual([
        "Paused",
        "Fix the marked fields and autosave will continue.",
      ]);
      expect(statusRegion()?.textContent).toBe(PAUSED);

      await typeAndWait("Three");
      expect(state().autosave[0]).toBe("Saved");
      expect(statusRegion()?.textContent).toBe("Your changes are saved.");
    },
  );

  it("speaks of a refused field that follows a good save", async () => {
    await openStudioEditor();
    network.answers.push(saved, invalid);
    await typeAndWait("One");
    expect(statusRegion()?.textContent).toBe("");
    await typeAndWait("Two");
    expect(statusRegion()?.textContent).toBe(PAUSED);
  });

  it("does not say the changes are saved while a newer save is still in flight", async () => {
    await openStudioEditor();
    const retry = held();
    const next = held();
    network.answers.push(failed(503), retry.answer, next.answer);
    await typeAndWait("One");
    await pass(5100);
    type("title", "Two");
    await pass(2500);
    retry.release(saved);
    await pass(300);
    expect(titles()).toEqual(["One", "One", "Two"]);
    expect(state().autosave[0]).toBe("Saving");
    expect(statusRegion()?.textContent).toBe(FAILING);

    next.release(saved);
    await pass(300);
    expect(state().autosave[0]).toBe("Saved");
    expect(statusRegion()?.textContent).toBe("Your changes are saved.");
  });

  it("does not say the changes are saved while newer text still waits", async () => {
    await openStudioEditor();
    const retry = held();
    network.answers.push(failed(503), retry.answer);
    await typeAndWait("One");
    await pass(5100);
    type("title", "Two");
    await pass(500);
    retry.release(saved);
    await pass(300);
    expect(state().autosave[0]).toBe("Waiting");
    expect(statusRegion()?.textContent).toBe(FAILING);

    await pass(5000);
    expect(titles()).toEqual(["One", "One", "Two"]);
    expect(statusRegion()?.textContent).toBe("Your changes are saved.");
  });

  it.each([
    ["401", failed(401)],
    ["403", failed(403)],
    ["413", failed(413)],
    ["409 for a newer save", stale],
  ])("raises one alert after a %s", async (_name, answer) => {
    await openStudioEditor();
    network.answers.push(answer);
    await typeAndWait("One");

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toMatch(/reload/i);
    expect(statusRegion()?.textContent).toBe("");
  });
});

describe("FR-88: typed text stays in the page", () => {
  it("writes nothing typed to storage, a cookie, the address or a log while it fails and retries", async () => {
    const stored = vi.spyOn(Storage.prototype, "setItem");

    const logs = (["error", "info", "log", "warn"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );

    await openStudioEditor();
    network.answers.push(disconnected, failed(500), failed(413));
    await typeAndWait("Private words");
    await pass(MINUTES);

    expect(network.saves).toHaveLength(3);

    const written = JSON.stringify([
      stored.mock.calls,
      logs.map((log) => log.mock.calls.map((call) => call.map(String))),
      document.cookie,
      window.location.href,
      network.saves.map(({ url }) => url),
    ]);

    expect(written).not.toContain("Private words");
  });
});

test("shows Try now in both copies of the document state, and only while a retry is due", async () => {
  await openStudioEditor();
  expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();
  network.answers.push(failed(503));
  await typeAndWait("One");

  for (const region of screen.getAllByRole("region", {
    name: "Document state",
    hidden: true,
  })) {
    expect(
      within(region).getByRole("button", { name: "Try now", hidden: true }),
    ).toBeTruthy();
  }

  await pass(5600);
  expect(
    screen.queryByRole("button", { name: "Try now", hidden: true }),
  ).toBeNull();
});
