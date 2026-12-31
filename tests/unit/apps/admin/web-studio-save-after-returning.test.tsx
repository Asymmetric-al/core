// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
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
  type,
  typeUntilSaved,
} from "./web-studio-payload-editor";

const LOADED_AT = "x-asym-web-studio-loaded-at";
const FIRST_SAVE = "2026-12-01T08:01:00.000Z";

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

describe("FR-186: an autosave queued after returning to a page with an unanswered save", () => {
  async function queueAfterReturning() {
    const { leave, returnTo } = await openStudioEditor();
    const retry = held();
    network.answers.push(disconnected, retry.answer);
    await typeUntilSaved(network, "One");
    await pass(6500);
    fireEvent.click(screen.getByText("Another page"));
    await pass(300);
    fireEvent.click(
      screen.getByRole("button", { name: "Leave anyway", hidden: true }),
    );
    await pass(300);
    await leave();
    await returnTo({});
    type("title", "Two");

    await pass(3500);
    expect(savedTitles(network)).toEqual(["One", "One"]);

    return retry;
  }

  it.each([401, 403, 404, 409, 410, 413, 423])(
    "stops an autosave queued after returning when the earlier save gets a late %i",
    async (code) => {
      const retry = await queueAfterReturning();
      retry.release(failed(code));
      await pass(8000);
      expect(savedTitles(network)).toEqual(["One", "One"]);
      expect(field("title").value).toBe("Two");
    },
  );

  it.each([
    ["a lost answer", disconnected, 3500, 3000],
    [
      "a busy server",
      failed(503, undefined, { "retry-after": "90" }),
      89_500,
      1000,
    ],
  ] as const)(
    "waits after returning when the earlier save encounters %s",
    async (_cause, answer, wait, remaining) => {
      const retry = await queueAfterReturning();
      retry.release(answer);
      await pass(wait);
      expect(savedTitles(network)).toEqual(["One", "One"]);
      await pass(remaining);
      expect(savedTitles(network)).toEqual(["One", "One", "One", "Two"]);
      expect(network.saves.at(-1)?.headers.get(LOADED_AT)).toBe(FIRST_SAVE);
    },
  );

  it("lets Save Draft through after returning even when the late answer stops autosave", async () => {
    const retry = await queueAfterReturning();

    await act(async () => {
      const manual = window.fetch(`/web-studio/api/pages/${DOC}?draft=true`, {
        method: "PATCH",
        body: JSON.stringify(payloadForm().getData()),
      });

      retry.release(failed(423));
      expect((await manual).ok).toBe(true);
    });

    expect(savedTitles(network)).toEqual(["One", "One", "Two"]);
  });

  it("uses the late success as the base for an autosave queued after returning", async () => {
    const retry = await queueAfterReturning();
    retry.release(saved);
    await pass(500);
    expect(savedTitles(network)).toEqual(["One", "One", "Two"]);
    expect(network.saves.at(-1)?.headers.get(LOADED_AT)).toBe(FIRST_SAVE);
  });
});
