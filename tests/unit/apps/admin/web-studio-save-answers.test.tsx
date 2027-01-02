// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import {
  closeStudio,
  connectStudio,
  DOC,
  failed,
  held,
  openStudioEditor,
  pass,
  payloadForm,
  refuseField,
  saved,
  savedTitles,
  state,
  toasts,
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);

const versions = () => [
  ...new Set(
    screen
      .getAllByText("Versions including autosaves", { selector: "dt" })
      .map((term) => term.nextElementSibling?.textContent),
  ),
];

async function saveDraft() {
  type("title", "One");
  await pass(100);
  fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
  await pass(1000);
}

describe("FR-88: what a Save Draft the person asked for is told", () => {
  it.each([
    ["with a message", { errors: [{ message: "This site is being moved." }] }],
    ["without a message", { errors: [] }],
  ])("uses one announcement after a 500 %s", async (_name, body) => {
    await openStudioEditor();
    network.answers.push(failed(500, body));
    const heard = observeAnnouncements();
    await saveDraft();
    await pass(150);
    heard.disconnect();
    expect(heard.messages).toEqual([
      "We couldn’t confirm the save. The server is busy. We'll keep trying. Keep this page open.",
    ]);
    expect(state().badge).toBe("Save unconfirmed");
    expect(toasts()).toEqual([]);
  });

  it("is not cut off by the time limit of an autosave", async () => {
    await openStudioEditor();
    const slow = held();
    network.answers.push(slow.answer);
    await saveDraft();
    await pass(45_000);
    expect(network.saves[0]?.signal?.aborted ?? false).toBe(false);
    expect(state().badge).toBe("Saving");

    slow.release(saved);
    await pass(1000);
    expect(toasts()).toEqual([]);
    expect(state().badge).toBe("Draft saved");
    expect(titles()).toEqual(["One"]);
  });
});

describe("FR-88: what a save keeps of the request it was given", () => {
  it.each([
    ["an autosave", "?autosave=true"],
    ["a Save Draft", ""],
  ])("still lets the caller abort %s", async (_name, query) => {
    await openStudioEditor();
    network.answers.push(held().answer);
    const caller = new AbortController();

    const answer = window.fetch(`/web-studio/api/pages/${DOC}${query}`, {
      method: "PATCH",
      signal: caller.signal,
    });

    await pass(100);
    expect(network.saves[0]?.signal?.aborted).toBe(false);
    caller.abort();
    await pass(100);
    expect(network.saves[0]?.signal?.aborted).toBe(true);
    await expect(answer).resolves.toMatchObject({ ok: false });
  });
});

describe("FR-88: what a retry leaves behind", () => {
  it("says Saving until the save that waited for the retry is answered too", async () => {
    await openStudioEditor();
    const retry = held();
    const next = held();
    network.answers.push(failed(503), retry.answer, next.answer);
    await typeUntilSaved(network, "One");
    await pass(5100);
    type("title", "Two");
    await pass(2500);
    retry.release(saved);
    await pass(500);
    expect(titles()).toEqual(["One", "One", "Two"]);
    expect(state().autosave[0]).toBe("Saving");

    next.release(saved);
    await pass(500);
    expect(state().autosave[0]).toBe("Saved");
  });

  it("counts the version an accepted retry adds, once", async () => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeUntilSaved(network, "One");
    expect(versions()).toEqual(["1"]);
    await pass(5100);
    expect(versions()).toEqual(["2"]);

    network.answers.push(failed(503));
    await typeUntilSaved(network, "Two");
    await pass(5100);
    expect(titles()).toEqual(["One", "One", "Two", "Two"]);
    expect(versions()).toEqual(["2"]);
  });

  it("tells the bar of a published page that a draft is newer now", async () => {
    await openStudioEditor({ isPublished: true });
    network.answers.push(failed(503));
    await typeUntilSaved(network, "One");
    expect(screen.queryByText("Revert unavailable")).toBeNull();
    await pass(5100);
    expect(titles()).toEqual(["One", "One"]);
    expect(screen.getByText("Revert unavailable")).toBeTruthy();
  });

  it.each([
    ["waits for an invalid field the person can see", true, 1],
    ["goes on past an invalid field a condition hides", false, 2],
  ])("%s", async (_name, passesCondition, sent) => {
    await openStudioEditor();
    network.answers.push(failed(503));
    await typeUntilSaved(network, "One");
    refuseField("summary", passesCondition);
    await pass(1000);
    expect(payloadForm().getField("summary")?.valid).toBe(false);
    await pass(5000);
    expect(network.saves).toHaveLength(sent);
  });
});
