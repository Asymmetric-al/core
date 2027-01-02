// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  failed,
  held,
  modifiedSeen,
  openStudioEditor,
  pass,
  payloadForm,
  saved,
  savedAs,
  savedTitles,
  state,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const MINUTES = 60_000;
const OPENED_WITH = "The title";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);
const typeAndWait = (title: string) => typeUntilSaved(network, title);

async function typeAndUndo(title: string, before: string) {
  type("title", title);
  await pass(1000);
  type("title", before);
  await pass(1000);
}

function expectNothingUnsaved(label: string) {
  expect(state().autosave[0]).toBe(label);
  expect(state().badge).not.toBe("Unsaved changes");
  expect(asksBeforeUnload()).toBe(false);
}

function expectWaiting() {
  expect(state()).toEqual({
    autosave: ["Waiting", "Your latest changes will save in a moment."],
    badge: "Unsaved changes",
  });
  expect(asksBeforeUnload()).toBe(true);
}

describe("FR-88: text typed and undone leaves nothing to save", () => {
  it("goes back to On before the first autosave, and still saves the next change", async () => {
    await openStudioEditor();
    await typeAndUndo("One", OPENED_WITH);
    expectNothingUnsaved("On");
    await pass(10 * MINUTES);
    expect(titles()).toEqual([]);
    expectNothingUnsaved("On");

    type("title", "Two");
    await pass(100);
    expectWaiting();
    await pass(5000);
    expect(titles()).toEqual(["Two"]);
    expectNothingUnsaved("Saved");
  });

  it("goes back to Saved after a save, against the text that save holds", async () => {
    await openStudioEditor();
    await typeAndWait("One");
    await typeAndUndo("Two", "One");
    expectNothingUnsaved("Saved");

    type("title", OPENED_WITH);
    await pass(1000);
    expectWaiting();
    await pass(5000);
    expect(titles()).toEqual(["One", OPENED_WITH]);
  });

  it("goes back to Saved when the server stored the text in its own words", async () => {
    await openStudioEditor();
    network.otherwise = savedAs((body) => ({ ...body, summary: "In short" }));
    await typeAndWait("One");
    await pass(1000);
    await typeAndUndo("Two", "One");
    expectNothingUnsaved("Saved");
    expect(titles()).toEqual(["One"]);
  });

  it("settles when the text is typed and undone while a save is in flight", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeAndWait("One");
    await typeAndUndo("Two", "One");
    slow.release(saved);
    await pass(10_000);

    expect(titles().at(-1)).toBe("One");
    expectNothingUnsaved("Saved");
  });

  it("still has something to save when the opened text comes back while a newer one is being saved", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeAndWait("One");
    type("title", OPENED_WITH);
    await pass(1000);
    expect(payloadForm().modified).toBe(true);
    expect(asksBeforeUnload()).toBe(true);
    slow.release(saved);
    await pass(10_000);

    expect(titles()).toEqual(["One", OPENED_WITH]);
    expectNothingUnsaved("Saved");
  });

  it("does not switch between saved and unsaved while typed text waits to be sent", async () => {
    await openStudioEditor();
    const first = held();
    const second = held();
    network.answers.push(first.answer, second.answer);
    await typeAndWait("One");
    type("title", "Two");
    await pass(2500);
    first.release(saved);
    await pass(300);
    expect(titles()).toEqual(["One", "Two"]);
    type("title", "Three");
    await pass(100);
    modifiedSeen.length = 0;
    second.release(saved);
    await pass(1500);

    expect(titles()).toEqual(["One", "Two"]);
    expect(
      modifiedSeen.filter((modified) => !modified).length,
    ).toBeLessThanOrEqual(1);
    expectWaiting();
  });

  it("does not take the text a page was opened with for saved once a save replaced it", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await typeAndWait("One");
    type("title", "Two");
    await pass(500);
    slow.release(saved);
    await pass(300);
    type("title", OPENED_WITH);
    await pass(1000);
    expectWaiting();
    await pass(10_000);

    expect(titles().at(-1)).toBe(OPENED_WITH);
    expectNothingUnsaved("Saved");
  });

  it("asks nothing on a new page whose text was undone", async () => {
    await openStudioEditor({ isNew: true });
    await typeAndUndo("One", "");
    expectNothingUnsaved("Not started");
    type("title", "One");
    await pass(1000);
    expect(asksBeforeUnload()).toBe(true);
  });

  it("keeps waiting while another field still holds a change", async () => {
    await openStudioEditor();
    type("summary", "In short");
    await typeAndUndo("One", OPENED_WITH);
    expectWaiting();
    await pass(2000);
    expect(network.saves.at(-1)?.body.summary).toBe("In short");
  });

  it("keeps trying after a failed save, because that save may have gone through", async () => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeAndWait("One");
    type("title", OPENED_WITH);
    await pass(1500);
    expect(state().autosave[0]).toBe("Save unconfirmed");
    expect(payloadForm().modified).toBe(true);
    await pass(5000);
    expect(titles()).toEqual(["One", "One", OPENED_WITH]);
    expectNothingUnsaved("Saved");
  });

  it("stays stopped after a refusal", async () => {
    await openStudioEditor();
    network.answers.push(failed(403));
    await typeAndWait("One");
    type("title", OPENED_WITH);
    await pass(5000);
    expect(state().autosave[0]).toBe("Stopped");
    expect(payloadForm().modified).toBe(true);
  });

  it("sends the old text again after the server refused a field in the new one", async () => {
    await openStudioEditor();
    network.answers.push(
      failed(400, {
        errors: [
          {
            message: "The following field is invalid: Title",
            data: { errors: [{ message: "Too long.", path: "title" }] },
          },
        ],
      }),
    );
    await typeAndWait("One");
    expect(state().autosave[0]).toBe("Paused");
    type("title", OPENED_WITH);
    await pass(5000);
    expect(titles()).toEqual(["One", OPENED_WITH]);
    expectNothingUnsaved("Saved");
  });
});
