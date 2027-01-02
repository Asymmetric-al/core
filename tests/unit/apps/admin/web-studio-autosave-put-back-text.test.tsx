// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  after,
  asksBeforeUnload,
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
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const MINUTES = 60_000;

let network: ReturnType<typeof connectStudio>;
let isOnline = true;

const refusedTitle = failed(400, {
  errors: [
    {
      data: { errors: [{ message: "Already in use.", path: "title" }] },
      message: "The following field is invalid: Title",
      name: "ValidationError",
    },
  ],
});

beforeEach(() => {
  isOnline = true;
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => isOnline);
});

afterEach(closeStudio);

const titles = () => savedTitles(network);

function expectSaved() {
  expect(state().autosave[0]).toBe("Saved");
  expect(state().badge).toBe("Autosaved draft");
  expect(asksBeforeUnload()).toBe(false);
}

function expectWaiting() {
  expect(state()).toEqual({
    autosave: ["Waiting", "Your latest changes will save in a moment."],
    badge: "Unsaved changes",
  });
  expect(asksBeforeUnload()).toBe(true);
}

async function saveThreeAfterTwoWasLookedAt(answer = saved) {
  const first = held();
  network.answers.push(first.answer, answer);
  await typeUntilSaved(network, "One");
  type("title", "Two");
  await pass(2300);
  type("title", "Three");
  await pass(300);
  first.release(saved);
  await pass(500);
  expect(titles()).toEqual(["One", "Three"]);
}

describe("FR-169: text put back to an earlier wording is sent like any other change", () => {
  it("sends it once the newer wording was saved, and then says Saved", async () => {
    await openStudioEditor();
    await saveThreeAfterTwoWasLookedAt();
    type("title", "Two");
    await pass(300);
    expectWaiting();

    await pass(5000);
    expect(titles()).toEqual(["One", "Three", "Two"]);
    expectSaved();
    await pass(10 * MINUTES);
    expect(network.saves).toHaveLength(3);
  });

  it("sends it when Save Draft stored the newer wording", async () => {
    await openStudioEditor();
    await typeUntilSaved(network, "Two");
    await pass(3000);
    type("title", "Three");
    await pass(300);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(300);
    expect(titles()).toEqual(["Two", "Three"]);
    type("title", "Two");
    await pass(5000);

    expect(titles()).toEqual(["Two", "Three", "Two"]);
    expectSaved();
  });

  it("sends nothing by itself on a page that was only opened", async () => {
    await openStudioEditor();
    fireEvent.keyDown(document.body, { key: "a" });
    await pass(10 * MINUTES);

    expect(network.saves).toEqual([]);
    expect(asksBeforeUnload()).toBe(false);
  });

  it("sends it when the server refused the newer wording", async () => {
    await openStudioEditor();
    await saveThreeAfterTwoWasLookedAt(refusedTitle);
    expect(state().autosave[0]).toBe("Paused");
    type("title", "Two");
    await pass(5000);

    expect(titles()).toEqual(["One", "Three", "Two"]);
    expectSaved();
    await pass(10 * MINUTES);
    expect(network.saves).toHaveLength(3);
  });

  it("does not send a refused wording again by itself", async () => {
    await openStudioEditor();
    await saveThreeAfterTwoWasLookedAt(refusedTitle);
    await pass(10 * MINUTES);

    expect(titles()).toEqual(["One", "Three"]);
    expect(state().autosave[0]).toBe("Paused");
    expect(asksBeforeUnload()).toBe(true);
  });

  it("leaves an ordinary change to Payload's own Autosave, which sends it once", async () => {
    await openStudioEditor();
    network.otherwise = after(3000, saved);

    for (const title of ["One", "Two", "Three"]) {
      await typeUntilSaved(network, title);
      await pass(10_000);
    }

    expect(titles()).toEqual(["One", "Two", "Three"]);
    expectSaved();
  });

  it("says that the save is unconfirmed when the connection is gone by then, and sends it when it is back", async () => {
    await openStudioEditor();
    await saveThreeAfterTwoWasLookedAt();
    isOnline = false;
    network.otherwise = disconnected;
    type("title", "Two");
    await pass(5000);
    expect(state().autosave).toEqual([
      "Save unconfirmed",
      "We couldn’t confirm the save. Check your connection. We'll keep trying. Keep this page open.",
      expect.anything(),
    ]);
    expect(asksBeforeUnload()).toBe(true);

    isOnline = true;
    network.otherwise = saved;
    window.dispatchEvent(new Event("online"));
    await pass(3000);
    expect(titles().at(-1)).toBe("Two");
    expectSaved();
  });
});
