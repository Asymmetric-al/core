// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { shownAlerts } from "../../helpers/shown-alerts";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  held,
  keepFormOpen,
  openStudioEditor,
  PageLink,
  payloadForm,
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

const FAILING =
  "We couldn’t confirm the save. The server is busy. We'll keep trying. Keep this page open.";

const CONNECTION =
  "We couldn’t confirm the save. Check your connection. We'll keep trying. Keep this page open.";

const PAUSED =
  "Your latest changes are not saved. Fix the marked fields and autosave will continue.";

const MENU_CONNECTION =
  "We couldn’t confirm the save. Check your connection and save the menu again.";

const SAVED = "Your changes are saved.";
const LINKED = "22222222-2222-4222-8222-222222222222";
const STARTED = "22222222-2222-4222-8222-222222222223";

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

const fieldError = {
  errors: [
    {
      name: "ValidationError",
      message: "The following field is invalid: Title",
      data: { errors: [{ message: "Too long.", path: "title" }] },
    },
  ],
};

const invalid = failed(400, fieldError);

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);

async function typeAndWait(title: string) {
  await typeUntilSaved(network, title);
  await pass(150);
}

async function goOnline() {
  fireEvent(window, new Event("online"));
  await pass(50);
}

function statusRegion() {
  const regions = document.querySelectorAll('[data-ui-sdk-announcer=""]');

  expect(regions).toHaveLength(1);

  return regions[0];
}

describe("FR-88: an autosave that fails is shown", () => {
  it("says Save unconfirmed after a failed autosave that follows a good one, never Saved", async () => {
    await openStudioEditor();
    await typeAndWait("One");
    expect(state()).toMatchObject({ badge: "Autosaved draft" });
    expect(state().autosave[0]).toBe("Saved");

    network.answers.push(failed(503));
    await typeAndWait("Two");

    expect(state().autosave.slice(0, 2)).toEqual(["Save unconfirmed", FAILING]);
    expect(state().badge).toBe("Save unconfirmed");
  });

  it.each([
    ["a dropped connection", disconnected],
    ["an answer cut off half way", () => new Response('{"doc":{')],
  ])("names the connection after %s", async (_name, answer) => {
    await openStudioEditor();
    network.answers.push(answer);
    await typeAndWait("One");

    expect(state()).toMatchObject({
      autosave: ["Save unconfirmed", CONNECTION, "Try now"],
      badge: "Save unconfirmed",
    });
  });

  it.each([408, 425, 429, 500, 502, 503, 504])(
    "keeps trying after a %i, and never blames the fields",
    async (status) => {
      await openStudioEditor();
      network.answers.push(failed(status));
      await typeAndWait("One");
      expect(state()).toMatchObject({
        badge: status >= 500 ? "Save unconfirmed" : "Not saved",
      });

      for (const message of [
        state().autosave[1],
        statusRegion()?.textContent,
      ]) {
        expect(message).toContain("The server is busy.");
        expect(message?.includes("couldn’t confirm")).toBe(status >= 500);
      }

      await pass(5100);
      expect(titles()).toEqual(["One", "One"]);
      expect(state()).toMatchObject({ badge: "Autosaved draft" });
      expect(state().autosave[0]).toBe("Saved");
    },
  );

  it("does not turn a 503 into a field error even when the body mentions a field", async () => {
    await openStudioEditor();
    network.answers.push(failed(503, fieldError));
    await typeAndWait("One");
    expect(payloadForm().getField("title")?.valid).not.toBe(false);
    expect(statusRegion()?.textContent).toBe(FAILING);
  });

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
    expect(payloadForm().getField("title")?.errorMessage).toBe("Too long.");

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

  it("uses the same feedback for a failed autosave and a failed Save Draft", async () => {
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
    expect(toasts()).toEqual([]);
    expect(statusRegion()?.textContent).toBe(CONNECTION);
    expect(state().badge).toBe("Save unconfirmed");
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
      keepFormOpen();
      await pass(2 * MINUTES);
      await goOnline();
      fireEvent(document, new Event("visibilitychange"));
      await pass(2 * MINUTES);

      expect(network.saves).toHaveLength(1);
      const [label, description] = state().autosave;
      expect(label).toBe("Stopped");
      expect(description).toContain(reason);
      expect(description).toContain(
        _name === "401" ? "Copy your text first, then sign in again." : KEEP,
      );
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
      keepFormOpen();
      await pass(100);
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
    const alert = shownAlerts()[0];
    expect(alert?.textContent).toContain(MAYBE_SAVED);
    expect(alert?.textContent).toContain(KEEP);
    expect(alert?.textContent).not.toContain("saved somewhere else");
  });

  it("keeps the ordinary words when no answer was lost", async () => {
    await openStudioEditor();
    network.answers.push(disconnected, saved, stale);
    await typeAndWait("One");
    await pass(5100);
    await typeAndWait("Two");

    expect(state().autosave[1]).not.toContain(MAYBE_SAVED);
    expect(shownAlerts()[0]?.textContent).toContain("saved somewhere else");
  });
});

type Editor = Pick<typeof screen, "getByRole">;

async function openLinked(editor: Editor, name: string) {
  fireEvent.click(editor.getByRole("button", { name }));
  await pass(500);

  return within(screen.getByRole("dialog"));
}

async function openIn(
  place: "a drawer" | "the main editor",
  collection: "navigation" | "pages",
) {
  if (place === "the main editor") {
    await openStudioEditor({ collection });

    return screen;
  }

  await openStudioEditor({
    summaryField: (
      <PageLink id={LINKED} name="Open it" collection={collection} />
    ),
  });

  const drawer = await openLinked(screen, "Open it");

  expect(
    document
      .querySelector("[data-web-studio-native-document]")
      ?.closest('[aria-hidden="true"]'),
  ).not.toBeNull();

  return drawer;
}

const titleIn = (editor: Editor) =>
  editor.getByRole("textbox", { name: /^Title/ });

const retitle = (editor: Editor, value: string) =>
  fireEvent.change(titleIn(editor), { target: { value } });

async function saveDraftIn(editor: Editor) {
  fireEvent.click(editor.getByRole("button", { name: "Save Draft" }));
  await pass(1500);
}

describe.each(["the main editor", "a drawer"] as const)(
  "FR-88: what a screen reader hears in %s",
  (place) => {
    it.each([
      ["pages", /^Title/, "Save Draft", CONNECTION],
      ["navigation", /^Label/, "Save", MENU_CONNECTION],
    ] as const)(
      "speaks each failed Save of %s once, then the one that worked",
      async (collection, name, action, failure) => {
        const editor = await openIn(place, collection);
        const save = editor.getByRole("button", { name: action });
        const heard = observeAnnouncements();
        fireEvent.change(editor.getByRole("textbox", { name }), {
          target: { value: "Edited" },
        });
        network.answers.push(disconnected, disconnected, saved);

        for (const expected of [
          [failure],
          [failure, failure],
          [failure, failure, SAVED],
        ]) {
          fireEvent.click(save);
          await pass(1500);
          expect(heard.messages).toEqual(expected);
        }

        heard.disconnect();
        expect(network.saves).toHaveLength(3);
        expect(toasts()).toEqual([]);
      },
    );

    it("speaks a failed autosave once, and once more when a retry works", async () => {
      const editor = await openIn(place, "pages");
      const heard = observeAnnouncements();
      network.answers.push(failed(503), failed(503));
      retitle(editor, "Edited");
      await pass(9000);
      expect(network.saves).toHaveLength(2);
      expect(heard.messages).toEqual([FAILING]);
      await pass(10_000);
      heard.disconnect();
      expect(network.saves).toHaveLength(3);
      expect(heard.messages).toEqual([FAILING, SAVED]);
    });
  },
);

describe("FR-88: what a screen reader hears", () => {
  it("is told by the editor in front, into a second drawer and back to the page", async () => {
    await openStudioEditor({
      id: STARTED,
      summaryField: <PageLink id={LINKED} name="Open it" />,
    });

    const first = await openLinked(screen, "Open it");
    const second = await openLinked(first, "Back to the first page");
    const heard = observeAnnouncements();
    const told: string[] = [];

    const saveTwice = async (editor: Editor) => {
      network.answers.push(disconnected, saved);
      retitle(editor, "Edited");
      await saveDraftIn(editor);
      await saveDraftIn(editor);
      told.push(CONNECTION, SAVED);
      expect(heard.messages).toEqual(told);
    };

    const closeFront = async (editor: Editor) => {
      fireEvent.keyDown(titleIn(editor), { key: "Escape", keyCode: 27 });
      await pass(1500);
    };

    await saveTwice(second);
    await closeFront(second);
    await saveTwice(first);
    await closeFront(first);
    expect(document.querySelector("dialog[open]")).toBeNull();
    await saveTwice(screen);
    heard.disconnect();
    expect(statusRegion()?.parentElement).toBe(document.body);
  });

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

  it.each([
    ["navigation", "label", "Save"],
    ["pages", "title", "Save Draft"],
  ] as const)(
    "confirms one explicit save of %s and clears it on the next edit",
    async (collection, field, label) => {
      await openStudioEditor({ collection });
      type(field, "Edited");
      const heard = observeAnnouncements();
      fireEvent.click(screen.getByRole("button", { name: label }));
      await pass(1000);
      await pass(150);
      heard.disconnect();
      expect(network.saves).toHaveLength(1);
      expect(heard.messages).toEqual(["Your changes are saved."]);
      type(field, "Edited again");
      expect(statusRegion()?.textContent).toBe("");
    },
  );

  it.each(["shortcut", "submit"])(
    "a menu %s also uses only the shared save message",
    async (how) => {
      await openStudioEditor({ collection: "navigation" });
      type("label", "Footer");
      const field = screen.getByRole("textbox", { name: /^Label/ });
      field.focus();
      network.answers.push(failed(503));
      const heard = observeAnnouncements();

      if (how === "submit") {
        const form = field.closest("form");

        if (!form) {
          throw new Error("Missing editor form");
        }

        fireEvent.submit(form);
      } else {
        fireEvent.keyDown(field, { key: "s", code: "KeyS", ctrlKey: true });
        fireEvent.keyUp(field, { key: "s", code: "KeyS" });
      }

      await pass(1500);
      heard.disconnect();
      expect(network.saves).toHaveLength(1);
      expect(heard.messages).toEqual([
        "We couldn’t confirm the save. The server is busy. Save the menu again in a moment.",
      ]);
      expect(document.activeElement).toBe(field);
    },
  );

  it.each([
    [
      "offline",
      disconnected,
      "We couldn’t confirm the save. Check your connection and save the menu again.",
    ],
    [
      "locked",
      failed(423),
      `Your latest changes are not saved. Someone else is editing this. ${KEEP}`,
    ],
    [
      "denied",
      failed(403),
      `Your latest changes are not saved. You don't have access to save this. ${KEEP}`,
    ],
  ] as const)(
    "answers both explicit menu saves when %s",
    async (_case, answer, message) => {
      await openStudioEditor({ collection: "navigation" });
      type("label", "Footer");
      const save = screen.getByRole("button", { name: "Save" });
      const heard = observeAnnouncements();
      network.otherwise = answer;
      fireEvent.click(save);
      await pass(1500);
      fireEvent.click(save);
      await pass(1500);
      heard.disconnect();
      expect(network.saves).toHaveLength(2);
      expect(heard.messages).toEqual([message, message]);

      const advice = save
        .closest(".doc-controls")
        ?.querySelector("[data-web-studio-save-announcer]");

      expect(advice?.textContent).toBe(message);
      expect(advice?.closest(".sr-only")).toBeNull();
      expect(toasts()).toEqual([]);
    },
  );

  it("answers an explicit page save during retries without repeating the background advice", async () => {
    await openStudioEditor();
    network.otherwise = failed(503);
    const heard = observeAnnouncements();
    await typeAndWait("One");
    await pass(10_000);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(30_000);
    heard.disconnect();
    expect(network.saves.length).toBeGreaterThan(3);
    expect(heard.messages).toEqual([FAILING, FAILING]);
  });

  it.each([200, 3000])(
    "speaks one menu failure and one recovery across a %i ms retry, including Payload",
    async (delay) => {
      await openStudioEditor({ collection: "navigation" });
      type("label", "Offline menu");
      const save = screen.getByRole("button", { name: "Save" });
      network.answers.push(disconnected, saved);
      const heard = observeAnnouncements();
      fireEvent.click(save);
      await pass(delay);
      fireEvent.click(save);
      await pass(3000);
      heard.disconnect();
      expect(network.saves).toHaveLength(2);
      expect(heard.messages).toEqual([
        "We couldn’t confirm the save. Check your connection and save the menu again.",
        "Your changes are saved.",
      ]);
      expect(toasts()).toEqual([]);
      expect(statusRegion()?.textContent).toBe("Your changes are saved.");
      type("label", "Editing again");
      expect(statusRegion()?.textContent).toBe("");
    },
  );

  it("announces the last of three quick menu failures and then the recovery", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Updated menu");
    const save = screen.getByRole("button", { name: "Save" });
    network.answers.push(disconnected, disconnected, failed(503), saved);
    const heard = observeAnnouncements();

    for (const delay of [300, 300, 2200]) {
      fireEvent.click(save);
      await pass(delay);
    }

    expect(network.saves).toHaveLength(3);

    const lastFailure =
      "We couldn’t confirm the save. The server is busy. Save the menu again in a moment.";

    expect(heard.messages.at(-1)).toBe(lastFailure);
    expect(statusRegion()?.textContent).toBe(lastFailure);
    const before = heard.messages.length;
    fireEvent.click(save);
    await pass(2500);
    heard.disconnect();
    expect(network.saves).toHaveLength(4);
    expect(heard.messages.slice(before)).toEqual([SAVED]);
    expect(statusRegion()?.textContent).toBe(SAVED);
  });

  it("cancels menu advice when a website refusal arrives before it can be read", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Footer");
    const save = screen.getByRole("button", { name: "Save" });

    network.answers.push(
      disconnected,
      failed(409, undefined, { "x-asym-web-studio-refusal": "site_mismatch" }),
    );

    const heard = observeAnnouncements();
    fireEvent.click(save);
    await pass(40);
    fireEvent.click(save);
    await pass(2000);
    heard.disconnect();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep form open" }));
    await pass(100);
    expect(heard.messages).toEqual([
      expect.stringContaining("a website that isn't open now"),
    ]);
    expect(toasts()).toEqual([]);
  });

  it.each([
    [
      "a dropped success reply",
      async (request: Parameters<typeof saved>[0]) => {
        await saved(request);

        return await disconnected(request);
      },
      CONNECTION,
    ],
    ["a 503", failed(503), FAILING],
  ] as const)(
    "speaks only what is known after %s",
    async (_case, answer, message) => {
      await openStudioEditor();
      network.answers.push(answer);
      const heard = observeAnnouncements();
      await typeAndWait("Keep me");
      await pass(1000);
      heard.disconnect();
      expect(heard.messages).toEqual([message]);
      expect(state().badge).toBe("Save unconfirmed");
    },
  );

  it("does not speak a background page failure in a drawer", async () => {
    await openStudioEditor({ summaryField: <PageLink name="Add a page" /> });
    network.answers.push(disconnected);
    type("title", "Behind");
    fireEvent.click(screen.getByRole("button", { name: "Add a page" }));
    await pass(500);
    const heard = observeAnnouncements();
    await pass(3000);
    heard.disconnect();
    expect(network.saves).toHaveLength(1);
    expect(heard.messages).toEqual([]);
  });

  it("speaks once on failure and once on recovery, and is silent for each retry and each ordinary save", async () => {
    await openStudioEditor();
    const observer = observeAnnouncements();
    await typeAndWait("One");
    expect(observer.messages).toEqual([]);

    network.otherwise = failed(503);
    await typeAndWait("Two");
    await pass(2 * MINUTES);
    expect(network.saves.length).toBeGreaterThan(5);
    expect(observer.messages).toEqual([FAILING]);

    network.otherwise = saved;
    await pass(2 * MINUTES);
    await typeAndWait("Three");
    await typeAndWait("Four");
    expect(observer.messages).toEqual([FAILING, "Your changes are saved."]);
    observer.disconnect();
    expect(statusRegion()?.textContent).toBe("");
  });

  it.each([
    [
      "the server refuses a field on a later try",
      [invalid, invalid],
      "Two",
      PAUSED,
      "Needs fixes",
    ],
    [
      "a required field is emptied between tries",
      [],
      "",
      "We couldn’t confirm the save. Fix the marked fields so we can check it.",
      "Save unconfirmed",
    ],
  ] as const)(
    "explains why autosave is paused when %s",
    async (_name, answers, title, message, badge) => {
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
      expect(statusRegion()?.textContent).toBe(message);
      expect(state().badge).toBe(badge);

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
    await pass(150);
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

    const alerts = [...shownAlerts(), ...screen.queryAllByRole("alertdialog")];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toMatch(/reload/i);
    keepFormOpen();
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
