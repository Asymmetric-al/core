// @vitest-environment jsdom

import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runDetached } from "../../../../apps/admin/lib/detached";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  failed,
  held,
  openStudioEditor,
  pass,
  payloadForm,
  saved,
  toasts,
  type,
} from "./web-studio-payload-editor";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => network.saves.map(({ body }) => body.title);
const quiet = failed(503, { errors: [] });

function submitAgain(acceptValues: false | { overrideLocalChanges: false }) {
  const form = payloadForm();
  form.setBackgroundProcessing(true);
  runDetached(
    form.submit({
      acceptValues,
      action: network.saves[0]?.url,
      context: { getDocPermissions: false, incrementVersionCount: false },
      disableFormWhileProcessing: false,
      disableSuccessStatus: true,
      method: "PATCH",
      overrides: { _status: "draft" },
      skipValidation: false,
    }),
  );
}

describe("FR-88: what Payload's own editor does, on which the retry and the leave guard rest", () => {
  it("never sends the same text again after a failed autosave", async () => {
    await openStudioEditor({ payloadOnly: true });
    network.answers.push(quiet);
    type("title", "One");
    await pass(10 * 60_000);

    expect(titles()).toEqual(["One"]);
  });

  it("shows nothing for a failed answer with an empty error list, and keeps the form modified but invalid", async () => {
    await openStudioEditor({ payloadOnly: true });
    network.answers.push(quiet);
    type("title", "One");
    await pass(3000);
    await pass(1000);

    expect(toasts()).toEqual([]);
    expect(payloadForm()).toMatchObject({ isValid: false, modified: true });
  });

  it("shows the raw message of a rejected request", async () => {
    await openStudioEditor({ payloadOnly: true });
    network.answers.push(disconnected);
    type("title", "One");
    await pass(3000);
    await pass(1000);

    expect(toasts()).toEqual(["Failed to fetch"]);
  });

  it("asks before leaving an autosaved page only while the form counts as invalid", async () => {
    await openStudioEditor({ payloadOnly: true });
    type("title", "One");
    await pass(100);
    expect(asksBeforeUnload()).toBe(false);

    network.answers.push(quiet);
    await pass(3000);
    expect(asksBeforeUnload()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks the form saved, and drops the newest text, when a second submit starts before the first is answered", async () => {
    await openStudioEditor({ payloadOnly: true });
    const first = held();
    network.answers.push(quiet, first.answer);
    type("title", "One");
    await pass(3000);
    act(() => submitAgain(false));
    await pass(100);

    type("title", "Two");
    await pass(2100);
    type("title", "Three");
    await pass(100);
    first.release(saved);
    await pass(10 * 60_000);

    expect(titles()).toEqual(["One", "One", "Two"]);
    expect(payloadForm().modified).toBe(false);
  });

  it.each([
    [
      "the older text, when the answer may replace unedited fields",
      { overrideLocalChanges: false as const },
      "One",
    ],
    ["the newer text, when it may not", false as const, "Newer title"],
  ])(
    "keeps in the first of two fields typed during a save %s",
    async (_name, acceptValues, kept) => {
      await openStudioEditor({ payloadOnly: true });
      const slow = held();
      network.answers.push(quiet, slow.answer);
      type("title", "One");
      await pass(3000);
      act(() => submitAgain(acceptValues));
      await pass(100);

      type("title", "Newer title");
      await pass(100);
      type("summary", "Newer summary");
      await pass(100);
      slow.release(saved);
      await pass(1000);

      expect(payloadForm().getData()).toMatchObject({
        summary: "Newer summary",
        title: kept,
      });
    },
  );
});
