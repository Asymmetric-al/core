// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  after,
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  failed,
  field,
  formStatePace,
  held,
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

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  network = connectStudio();
});

afterEach(closeStudio);

const titles = () => savedTitles(network);
const typeAndWait = (title: string) => typeUntilSaved(network, title);

async function waitForSaves(count: number) {
  for (
    let waited = 0;
    network.saves.length < count && waited < 20_000;
    waited += 50
  ) {
    await pass(50);
  }

  expect(network.saves).toHaveLength(count);
}

const normalised = savedAs(({ summary, title, ...body }) => ({
  ...body,
  summary: String(summary).trim().toUpperCase(),
  title: String(title).trim().toUpperCase(),
}));

const leaveButtons = () =>
  screen.queryAllByRole("button", { name: "Leave anyway", hidden: true });

function expectSaved() {
  expect(state()).toMatchObject({ badge: "Autosaved draft" });
  expect(state().autosave[0]).toBe("Saved");
  expect(asksBeforeUnload()).toBe(false);
}

describe("FR-88: Saved is never said over text that was not sent", () => {
  it.each([
    ["2.6 seconds, then 0.6", 2600, saved, 600],
    ["4 seconds, then 1", 4000, saved, 1000],
    ["a 503 after 2.6 seconds, then 0.6", 2600, failed(503), 600],
  ])(
    "sends what is typed during a save that waited for the one before it: %s",
    async (_name, firstMs, firstAnswer, secondMs) => {
      await openStudioEditor();
      network.answers.push(after(firstMs, firstAnswer), after(secondMs, saved));
      await typeAndWait("One");
      type("title", "One two");
      await waitForSaves(2);
      type("title", "One two three");
      await pass(secondMs + 300);

      const sent =
        firstAnswer === saved ? ["One", "One two"] : ["One", "One", "One two"];

      expect(titles()).toEqual(sent);
      expect(state()).toEqual({
        autosave: ["Waiting", "Your latest changes will save in a moment."],
        badge: "Unsaved changes",
      });
      expect(asksBeforeUnload()).toBe(true);
      fireEvent.click(screen.getByText("Another page"));
      await pass(300);
      expect(leaveButtons()).toHaveLength(1);
      fireEvent.click(
        screen.getByRole("button", { name: "Stay on this page", hidden: true }),
      );

      await pass(5000);
      expect(titles()).toEqual([...sent, "One two three"]);
      expectSaved();
      await pass(10 * MINUTES);
      expect(network.saves).toHaveLength(sent.length + 1);
    },
  );

  it("does not say Saved, even for a moment, before the last text is sent", async () => {
    await openStudioEditor();
    network.answers.push(after(2600, saved), after(600, saved));
    await typeAndWait("One");
    type("title", "One two");
    await waitForSaves(2);
    type("title", "One two three");
    const shown = new Set<string>();

    const observer = new MutationObserver(() => {
      if (network.saves.length < 3) {
        const { autosave, badge } = state();
        shown.add(`${autosave[0]}, ${badge}`);
      }
    });

    observer.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    await pass(5000);
    observer.disconnect();

    expect(titles().at(-1)).toBe("One two three");
    expect([...shown].join("; ")).toContain("Waiting");
    expect([...shown].join("; ")).not.toContain("Saved");
    expect([...shown].join("; ")).not.toContain("Autosaved draft");
    expectSaved();
  });

  it("does the same when the first of the two saves is a retry", async () => {
    await openStudioEditor();
    const retry = held();
    const next = held();
    const third = held();
    network.answers.push(failed(503), retry.answer, next.answer, third.answer);
    await typeAndWait("One");
    await pass(5100);
    type("title", "Two");
    await pass(2500);
    retry.release(saved);
    await waitForSaves(3);
    type("title", "Three");
    await pass(2500);
    next.release(saved);
    await waitForSaves(4);
    type("title", "Four");
    await pass(300);
    third.release(saved);
    await pass(10_000);

    expect(titles()).toEqual(["One", "One", "Two", "Three", "Four"]);
    expectSaved();
  });

  it("sends the last words of a person who types through many slow saves", async () => {
    await openStudioEditor();
    network.otherwise = after(3500, saved);
    await typeAndWait("0");

    for (let round = 1; round < 7; round += 1) {
      type("title", `${round} early`);
      await pass(2800);
      type("title", `${round} late`);
      await waitForSaves(round + 1);
    }

    await pass(2500);
    type("title", "The last words");
    await pass(500);
    expect(titles()).not.toContain("The last words");
    expect(asksBeforeUnload()).toBe(true);
    await pass(10_000);
    expect(titles().at(-1)).toBe("The last words");
    expectSaved();
  });

  it.each([
    ["accepted after 5 seconds", 0, 5000, saved],
    ["refused with a 503 after 5 seconds", 0, 5000, failed(503)],
    ["lost after 20 seconds", 0, 20_000, disconnected],
    ["accepted, with slow form state", 200, 5000, saved],
  ])(
    "asks before leaving until the third of three saves in a row is answered: %s",
    async (_name, formStateMs, thirdMs, thirdAnswer) => {
      await openStudioEditor();
      formStatePace.ms = formStateMs;
      let isAnswered = false;
      network.answers.push(
        after(5000, saved),
        after(2600, saved),
        after(thirdMs, (save) => {
          isAnswered = true;

          return thirdAnswer(save);
        }),
      );
      await typeAndWait("One");
      await pass(1500);
      type("title", "One two");
      await waitForSaves(2);
      await pass(200);
      type("title", "One two three");
      const wrong: string[] = [];

      for (let waited = 0; waited < thirdMs + 6000; waited += 100) {
        await pass(100);
        const { autosave, badge } = state();

        if (
          !isAnswered &&
          (!asksBeforeUnload() ||
            autosave[0] === "Saved" ||
            badge === "Autosaved draft")
        ) {
          wrong.push(`${waited} ms: ${autosave[0]}, ${badge}`);
        }
      }

      expect(isAnswered).toBe(true);
      expect(titles()).toContain("One two three");
      expect(wrong).toEqual([]);
    },
  );

  it.each([
    ["a 429 that asks for 60 seconds", 429, { "retry-after": "60" }, 60_000],
    ["a 503 that asks for 60 seconds", 503, { "retry-after": "60" }, 60_000],
    ["a 503 that names no wait", 503, {}, 5000],
  ])(
    "waits before the next try when a save with newer text than an accepted retry gets %s",
    async (_name, status, headers, waitMs) => {
      await openStudioEditor();
      const refused = failed(status, undefined, headers);
      let refusedAt = 0;
      network.answers.push(
        failed(503),
        after(5000, saved),
        after(100, (save) => {
          refusedAt = Date.now();

          return refused(save);
        }),
      );
      await typeAndWait("One");
      await waitForSaves(2);
      await pass(500);
      type("title", "One two");
      await waitForSaves(3);
      await pass(200);
      expect(refusedAt).toBeGreaterThan(0);
      expect(titles().at(-1)).toBe("One two");
      await pass(waitMs - 1000);
      expect(network.saves).toHaveLength(3);
      expect(asksBeforeUnload()).toBe(true);
      await pass(3000);
      expect(network.saves).toHaveLength(4);
      expectSaved();
    },
  );
});

describe("FR-88: the check for unsent text cannot send again and again", () => {
  const typeDuringTheSecondSave = async () => {
    await typeAndWait("one");
    type("title", "one two");
    await waitForSaves(2);
    type("title", "one two three ");
    await pass(10 * MINUTES);
  };

  it("sends one typed text once when the server stores it differently", async () => {
    await openStudioEditor();
    network.otherwise = normalised;
    type("summary", "in short ");
    await typeAndWait("one ");
    await pass(10 * MINUTES);

    expect(titles()).toEqual(["one "]);
    expect(field("summary").value).toBe("IN SHORT");
    expectSaved();
  });

  it.each([0, 3000, 6000])(
    "stops after the last typed text when every answer is normalised and the form is filled in %i ms later",
    async (formStateMs) => {
      await openStudioEditor();
      formStatePace.ms = formStateMs;
      network.otherwise = after(2600, normalised);
      type("summary", "in short ");
      await typeDuringTheSecondSave();

      const sent = network.saves.length;
      expect(titles().at(-1)).toBe("one two three ");
      expect(field("summary").value).toBe("IN SHORT");
      expect(sent).toBeLessThanOrEqual(6);
      expectSaved();
      await pass(10 * MINUTES);
      expect(network.saves).toHaveLength(sent);
    },
  );

  it.each([0, 3000, 6000])(
    "stops when a hook changes another field on every save and the form is filled in %i ms later",
    async (formStateMs) => {
      await openStudioEditor();
      formStatePace.ms = formStateMs;
      let revision = 0;
      network.otherwise = after(
        2600,
        savedAs((body) => {
          revision += 1;

          return { ...body, summary: `Revision ${revision}` };
        }),
      );
      await typeDuringTheSecondSave();

      const sent = network.saves.length;
      expect(titles().at(-1)).toBe("one two three ");
      expect(sent).toBeLessThanOrEqual(6);
      expectSaved();
      await pass(10 * MINUTES);
      expect(network.saves).toHaveLength(sent);
    },
  );

  it("stops when a field rewrites itself during every save, and still sends the next thing a person types", async () => {
    await openStudioEditor();
    let rewrites = 0;
    network.otherwise = async (save) => {
      rewrites += 1;
      act(() => {
        payloadForm().dispatchFields({
          type: "UPDATE",
          path: "summary",
          value: `Rewritten ${rewrites}`,
        });
      });

      return await after(500, saved)(save);
    };

    await typeAndWait("One");
    await pass(10 * MINUTES);

    const sent = network.saves.length;
    expect(sent).toBeLessThanOrEqual(4);
    expectSaved();
    await pass(10 * MINUTES);
    expect(network.saves).toHaveLength(sent);

    network.otherwise = saved;
    await typeAndWait("Two");
    await pass(MINUTES);
    expect(titles().at(-1)).toBe("Two");
    expectSaved();
  });

  it.each([
    ["is accepted after 3 s", 200, 3000, 1500, after(3000, saved)],
    ["takes 25 s", 200, 3000, 1500, after(25_000, saved)],
    ["fails with 503 after 3 s", 200, 3000, 1500, after(3000, failed(503))],
    ["overlaps a quick form state", 50, 2700, 1000, after(1000, saved)],
  ])(
    "never says Saved over unsent text when a copy of an earlier save %s",
    async (_name, formStateMs, first, second, copy) => {
      await openStudioEditor();
      formStatePace.ms = formStateMs;
      network.answers.push(after(first, saved), after(second, saved), copy);
      await typeAndWait("One");
      type("title", "One two");
      await waitForSaves(2);
      await pass(500);
      type("title", "One two three");

      const unsaid: number[] = [];

      for (let waited = 0; waited < 40_000; waited += 100) {
        await pass(100);

        const isSaidToBeSaved =
          !asksBeforeUnload() || state().badge === "Autosaved draft";

        if (isSaidToBeSaved && !titles().includes("One two three")) {
          unsaid.push(waited);
        }
      }

      expect(unsaid).toEqual([]);
      expect(titles().at(-1)).toBe("One two three");
      expectSaved();
    },
  );

  it("asks before leaving while the newest text is only on its way", async () => {
    await openStudioEditor();
    formStatePace.ms = 1500;
    network.answers.push(
      after(3000, saved),
      after(3000, saved),
      after(6000, failed(503)),
    );
    await typeAndWait("One");
    type("title", "One two");
    await waitForSaves(2);
    type("title", "One two three");
    await waitForSaves(3);

    const unasked: number[] = [];

    for (let waited = 0; waited < 8000; waited += 100) {
      await pass(100);

      if (network.saves.length === 3 && !asksBeforeUnload()) {
        unasked.push(waited);
      }
    }

    expect(unasked).toEqual([]);
  });
});
