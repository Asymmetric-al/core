// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSaveStatus } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field,
  held,
  openStudioEditor,
  pass,
  payloadForm,
  saved,
  savedTitles,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

let network: ReturnType<typeof connectStudio>;

const refusedTitle = failed(400, {
  errors: [
    {
      data: { errors: [{ message: "Already in use.", path: "title" }] },
      message: "The following field is invalid: Title",
      name: "ValidationError",
    },
  ],
});

function pressTryNow() {
  const [button] = screen.getAllByRole("button", { name: "Try now" });

  if (button) {
    fireEvent.click(button);
  }
}

function pressSaveDraft() {
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
}

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

describe("FR-143: an answer never replaces what was typed while the save was on its way", () => {
  it("keeps the first of two fields typed during one autosave, and stores both", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeUntilSaved(network, "Older title");

    type("title", "Newer title");
    await pass(100);
    type("summary", "Newer summary");
    await pass(100);
    slow.release(saved);
    await pass(500);

    expect(field("title").value).toBe("Newer title");
    expect(payloadForm().getData()).toMatchObject({
      summary: "Newer summary",
      title: "Newer title",
    });
    expect(asksBeforeUnload()).toBe(true);
    expect(state().autosave[0]).not.toBe("Saved");

    await pass(10_000);
    expect(network.saves.at(-1)?.body).toMatchObject({
      summary: "Newer summary",
      title: "Newer title",
    });
    expect(state().autosave[0]).toBe("Saved");
    expect(asksBeforeUnload()).toBe(false);
  });
});

describe("FR-154: one wait after a refusal applies to every automatic save", () => {
  it.each([
    ["Retry-After: 20", { "retry-after": "20" }, 20_000],
    ["no Retry-After", undefined, 5000],
  ])(
    "holds the copy Payload queued while the refused save was on its way (%s)",
    async (_name, headers, wait) => {
      await openStudioEditor();
      const slow = held();
      network.answers.push(slow.answer);
      await typeUntilSaved(network, "One");
      type("title", "One two");
      await pass(3000);
      expect(network.saves).toHaveLength(1);

      slow.release(failed(429, undefined, headers));
      await pass(wait * 0.8 - 500);
      expect(savedTitles(network)).toEqual(["One"]);
      expect(state().autosave[0]).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);
      expect(toasts()).toEqual([]);

      await pass(wait * 0.4 + 1000);
      expect(savedTitles(network)).toEqual(["One", "One two"]);
      expect(state().autosave[0]).toBe("Saved");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it("holds text typed after the refusal until the wait is over", async () => {
    await openStudioEditor();
    network.answers.push(failed(429, undefined, { "retry-after": "30" }));
    await typeUntilSaved(network, "One");
    type("title", "One two");
    await pass(28_000);
    expect(savedTitles(network)).toEqual(["One"]);

    await pass(4000);
    expect(savedTitles(network)).toEqual(["One", "One two"]);
  });

  it.each([
    ["the person presses Try now", pressTryNow],
    ["the person saves a draft", pressSaveDraft],
  ])("does not wait when %s", async (_name, ask) => {
    await openStudioEditor();
    network.answers.push(failed(429, undefined, { "retry-after": "30" }));
    await typeUntilSaved(network, "One");
    type("title", "One two");
    await pass(5000);
    expect(savedTitles(network)).toEqual(["One"]);

    ask();
    await pass(3000);
    expect(savedTitles(network)).toEqual(["One", "One two"]);
    expect(state().autosave[0]).not.toBe("Not saved");
    expect(asksBeforeUnload()).toBe(false);
  });
});

describe("FR-154: a held save is not started again and again", () => {
  const startedSaves = () => readSaveStatus(`pages/${DOC}`)?.attempt ?? 0;

  it.each([
    ["503", 503, undefined, 3000],
    ["429 with Retry-After: 60", 429, { "retry-after": "60" }, 45_000],
  ])(
    "when Core's own save of words put back is refused with %s while the next words wait behind it",
    async (_name, status, headers, wait) => {
      await openStudioEditor();
      const first = held();
      const second = held();
      const ownSave = held();
      network.answers.push(first.answer, second.answer, ownSave.answer);
      await typeUntilSaved(network, "One");
      type("title", "Two");
      await pass(2300);
      type("title", "Three");
      await pass(300);
      first.release(saved);
      await pass(500);
      type("title", "Two");
      await pass(300);
      second.release(saved);
      await pass(3200);
      expect(savedTitles(network)).toEqual(["One", "Three", "Two"]);

      type("title", "Four");
      await pass(2600);
      const started = startedSaves();
      ownSave.release(failed(status, undefined, headers));
      await pass(wait);
      expect(savedTitles(network)).toEqual(["One", "Three", "Two"]);
      expect(startedSaves() - started).toBeLessThanOrEqual(1);
      expect(state().autosave[0]).toBe(
        status === 503 ? "Save unconfirmed" : "Not saved",
      );
      expect(asksBeforeUnload()).toBe(true);

      await pass(30_000);
      expect(savedTitles(network)).toEqual(
        status === 503
          ? ["One", "Three", "Two", "Two", "Four"]
          : ["One", "Three", "Two", "Four"],
      );
      expect(state().autosave[0]).toBe("Saved");
      expect(asksBeforeUnload()).toBe(false);
    },
  );
});

describe("FR-154: a Save Draft that fails during the wait", () => {
  it("does not shorten the wait the server asked for", async () => {
    await openStudioEditor();
    network.answers.push(
      failed(429, undefined, { "retry-after": "60" }),
      disconnected,
    );
    await typeUntilSaved(network, "One");
    type("title", "One two");
    await pass(5000);
    pressSaveDraft();
    await pass(50_000);
    expect(savedTitles(network)).toEqual(["One", "One two"]);

    await pass(10_000);
    expect(savedTitles(network)).toEqual([
      "One",
      "One two",
      "One two",
      "One two",
    ]);
    expect(network.saves[2]?.url).toBe(network.saves[1]?.url);
    expect(network.saves[3]?.url).toContain("autosave=true");
    expect(state().autosave[0]).toBe("Saved");
  });
});

describe("FR-154: a page whose text is all stored does not ask before leaving", () => {
  it("does not ask once a newer save made good a refused one", async () => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeUntilSaved(network, "One");
    const slow = held();
    network.answers.push(slow.answer);
    await pass(6500);
    expect(savedTitles(network)).toEqual(["One", "One"]);

    type("title", "One two");
    await pass(3000);
    slow.release(refusedTitle);
    await pass(4000);

    expect(savedTitles(network)).toEqual(["One", "One", "One two"]);
    expect(state().autosave[0]).toBe("Saved");
    expect(asksBeforeUnload()).toBe(false);
  });

  it("still asks while the server refuses what was typed", async () => {
    await openStudioEditor();
    network.answers.push(saved, refusedTitle);
    await typeUntilSaved(network, "One");
    await typeUntilSaved(network, "Two");
    await pass(4000);
    expect(state().autosave[0]).toBe("Paused");
    expect(asksBeforeUnload()).toBe(true);
  });
});
