// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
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

let network: ReturnType<typeof connectStudio>;

const invalid = failed(400, {
  errors: [
    {
      name: "ValidationError",
      message: "The following field is invalid: Title",
      data: { errors: [{ message: "Too long.", path: "title" }] },
    },
  ],
});

const stale = failed(409, {
  errors: [
    {
      message: "Stale",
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

const refusals = [
  ["401", failed(401), "Your session has ended."],
  ["403", failed(403), "You don't have access to save this."],
  ["404", failed(404), "This is no longer here."],
  ["410", failed(410), "This is no longer here."],
  ["413", failed(413), "This is too large to save."],
  ["423", failed(423), "Someone else is editing this."],
] as const;

const draftAnswers = [
  ["no connection", disconnected],
  ["a 503", failed(503)],
  ["a 429", failed(429)],
  ["a 400 that names a field", invalid],
] as const;

const matrix = refusals.flatMap(([refusal, refused, reason]) =>
  draftAnswers.map(
    ([draft, answer]) => [refusal, draft, refused, answer, reason] as const,
  ),
);

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);

const autosaves = () =>
  network.saves.filter(({ url }) => url.includes("autosave=true"));

async function stopWith(refused: (typeof refusals)[number][1]) {
  await openStudioEditor();
  network.answers.push(refused);
  await typeUntilSaved(network, "One");
  type("title", "Two");
  await pass(3000);
  expect(titles()).toEqual(["One"]);
}

async function saveDraft() {
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
  await pass(1000);
}

function expectStopped(reason: string, unknown = false) {
  const { autosave, badge } = state();

  const retry =
    reason === "Your session has ended."
      ? "Sign in again, then save again."
      : "Keep this page open and save again when you can.";

  expect(autosave).toEqual([
    "Stopped",
    unknown
      ? `We couldn’t confirm the save. ${reason} ${retry}`
      : `${reason} Copy anything you want to keep, then reload.`,
  ]);
  expect(badge).toBe(unknown ? "Save unconfirmed" : "Not saved");
  expect(asksBeforeUnload()).toBe(true);
  expect(
    document.querySelector('[data-ui-sdk-announcer=""]')?.textContent,
  ).not.toContain("keep trying");
}

describe("FR-88: only an accepted save or a reload starts autosave again", () => {
  it.each(matrix)(
    "stays stopped after a %s when Save Draft gets %s",
    async (_refusal, draft, refused, answer, reason) => {
      await stopWith(refused);
      network.answers.push(answer);
      await saveDraft();
      const isOpen = draft === "no connection" || draft === "a 503";
      const sent = ["One", "Two", ...(isOpen ? ["Two"] : []), "Three"];
      expect(titles()).toEqual(["One", "Two"]);
      expect(toasts()).toEqual([]);
      expectStopped(reason, isOpen);

      fireEvent(window, new Event("online"));
      fireEvent(document, new Event("visibilitychange"));
      await pass(30_000);
      type("title", "Three");
      await pass(5000);
      expect(autosaves()).toHaveLength(1);
      expectStopped(reason, isOpen);

      await saveDraft();
      expect(titles()).toEqual(sent);
      expect(state().autosave[0]).not.toBe("Stopped");
      await typeUntilSaved(network, "Four");
      expect(titles()).toEqual([...sent, "Four"]);
      expect(state().autosave[0]).toBe("Saved");
    },
  );

  it("gives the newest reason when Save Draft is refused for another one", async () => {
    await stopWith(failed(423));
    network.answers.push(failed(403));
    await saveDraft();
    expectStopped("You don't have access to save this.");
    await pass(30_000);
    expect(autosaves()).toHaveLength(1);
  });

  it("remembers that a Save Draft without an answer may have gone through", async () => {
    await stopWith(failed(403));
    network.answers.push(disconnected, stale);
    await saveDraft();
    expectStopped("You don't have access to save this.", true);
    await saveDraft();
    expect(state().autosave[1]).toContain(
      "An earlier save may have gone through",
    );
  });

  it("starts clean in an editor opened again", async () => {
    const view = await openStudioEditor();
    network.answers.push(failed(403));
    await typeUntilSaved(network, "One");
    expect(state().autosave[0]).toBe("Stopped");
    view.unmount();

    await openStudioEditor();
    expect(state().autosave[0]).toBe("On");
    await typeUntilSaved(network, "Again");
    expect(state().autosave[0]).toBe("Saved");
  });

  it("retries a failure that comes after an autosave it held and a draft that was accepted", async () => {
    await stopWith(failed(403));
    await saveDraft();
    expect(titles()).toEqual(["One", "Two"]);

    network.answers.push(failed(503), saved);
    await typeUntilSaved(network, "Three");
    expect(state().autosave[0]).toBe("Save unconfirmed");
    await pass(5200);
    expect(titles()).toEqual(["One", "Two", "Three", "Three"]);
    expect(state().autosave[0]).toBe("Saved");
  });
});
