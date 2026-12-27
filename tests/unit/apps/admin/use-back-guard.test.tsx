// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { FragmentHistory } from "@asym/ui/components/fragment-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { useBackGuard } from "../../../../apps/admin/components/studio/use-back-guard";

const page = { unsaved: false };
const questions: (() => void)[] = [];
const onAgreedArrival = vi.fn<() => void>();

const hasUnsavedChanges = () => page.unsaved;

const ask = (leave: () => void) => {
  questions.push(leave);
};

function Guard() {
  useBackGuard(hasUnsavedChanges, ask, onAgreedArrival);

  return <FragmentHistory />;
}

let quietTurns = 0;

window.addEventListener(
  "popstate",
  () => {
    quietTurns = 0;
  },
  true,
);

const settle = () =>
  act(async () => {
    for (quietTurns = 0; quietTurns < 40; quietTurns += 1) {
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
  });

async function traverse(steps: number) {
  history.go(steps);
  await settle();
}

async function agree() {
  questions.at(-1)?.();
  await settle();
}

function followSkipLink() {
  History.prototype.pushState.call(history, null, "", "#content");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

const visit = (path: string) => history.pushState({}, "", path);

const shellIndex = () =>
  z.object({ coreShellIndex: z.number() }).parse(history.state).coreShellIndex;

async function typeBetweenListAndNext() {
  render(<Guard />);
  visit("/list");
  visit("/form");
  visit("/next");
  await traverse(-1);
  page.unsaved = true;
}

beforeEach(() => {
  page.unsaved = false;
  questions.length = 0;
  onAgreedArrival.mockClear();
});

function listEntries(addresses: string[]) {
  const navigation = Object.assign(new EventTarget(), {
    entries: () => addresses.map((key) => ({ key })),
  });

  Object.defineProperty(navigation, "currentEntry", {
    get: () => ({ key: location.pathname + location.hash }),
  });
  vi.stubGlobal("navigation", navigation);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FR-179: the question before Back and Forward", () => {
  it("returns over every entry a jump crossed, also those of a page's own places", async () => {
    render(<Guard />);
    visit("/list");
    visit("/other");
    followSkipLink();
    followSkipLink();
    visit("/form");
    page.unsaved = true;

    await traverse(-4);
    expect(questions).toHaveLength(1);
    expect(location.pathname + location.hash).toBe("/form");

    await agree();
    expect(location.pathname + location.hash).toBe("/list");
    expect(questions).toHaveLength(1);
  });

  it("returns to the page's own place and leaves for the chosen one where the browser lists its entries", async () => {
    listEntries(["/", "/list", "/list#content", "/form", "/form#content"]);
    render(<Guard />);
    visit("/list");
    followSkipLink();
    visit("/form");
    followSkipLink();
    page.unsaved = true;

    await traverse(-3);
    expect(questions).toHaveLength(1);
    expect(location.pathname + location.hash).toBe("/form#content");

    await agree();
    expect(questions).toHaveLength(1);
    expect(location.pathname + location.hash).toBe("/list");
  });

  it("keeps the address and asks once when Back is pressed again before the page is back", async () => {
    render(<Guard />);
    visit("/first");
    visit("/list");
    visit("/form");
    visit("/next");
    await traverse(-1);
    page.unsaved = true;
    const go = history.go.bind(history);

    const spy = vi.spyOn(history, "go").mockImplementationOnce((steps) => {
      go(steps);
      go(-1);
    });

    go(-1);
    await settle();
    spy.mockRestore();
    await settle();
    expect(questions).toHaveLength(1);
    expect(location.pathname).toBe("/form");

    page.unsaved = false;
    await traverse(1);
    expect(location.pathname).toBe("/next");
  });

  it("asks once for two quick Backs and then goes back over both", async () => {
    render(<Guard />);
    visit("/first");
    visit("/list");
    visit("/form");
    page.unsaved = true;

    history.go(-1);
    await vi.waitFor(() => expect(location.pathname).toBe("/list"), {
      interval: 1,
    });
    await traverse(-1);
    expect(questions).toHaveLength(1);
    expect(location.pathname).toBe("/form");

    await agree();
    expect(location.pathname).toBe("/first");
    expect(questions).toHaveLength(1);
  });

  it("goes back to the page in one step once no more quick Backs come", async () => {
    await typeBetweenListAndNext();
    const here = shellIndex();
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    vi.useFakeTimers();

    for (const place of [here - 1, here - 2]) {
      fireEvent.popState(window, { state: { coreShellIndex: place } });
      vi.advanceTimersByTime(30);
      expect(go).not.toHaveBeenCalled();
    }

    vi.advanceTimersByTime(100);
    expect(go).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("keeps the open question when the browser lands on the page once more", async () => {
    await typeBetweenListAndNext();
    await traverse(-1);
    fireEvent.popState(window, { state: { coreShellIndex: shellIndex() } });
    await agree();
    expect(questions).toHaveLength(1);
    expect(location.pathname).toBe("/list");
  });

  it("goes where the person agreed to go, and asks again for the next page", async () => {
    await typeBetweenListAndNext();
    await traverse(-1);
    questions.at(-1)?.();
    expect(onAgreedArrival).not.toHaveBeenCalled();
    await settle();
    expect(location.pathname).toBe("/list");
    expect(onAgreedArrival).toHaveBeenCalledOnce();

    await traverse(1);
    expect(questions).toHaveLength(2);
    expect(location.pathname).toBe("/list");
  });

  it.each([
    ["Back", -1, "pushed"],
    ["Forward", 1, "pushed"],
    ["Back", -1, "put in this page's place"],
    ["Forward", 1, "put in this page's place"],
  ])(
    "neither moves nor lets anything pass for an answer about %s (%i) once another page was %s",
    async (_name, steps, way) => {
      await typeBetweenListAndNext();
      await traverse(steps);
      expect(questions).toHaveLength(1);

      if (way === "pushed") {
        visit("/draft");
      } else {
        history.replaceState({}, "", "/draft");
      }

      page.unsaved = false;
      await agree();
      expect(location.pathname).toBe("/draft");
      expect(onAgreedArrival).not.toHaveBeenCalled();

      page.unsaved = true;
      await traverse(-1);
      expect(questions).toHaveLength(2);
      expect(location.pathname).toBe("/draft");
    },
  );

  it("does not come back to a page that another one overtook on the way", async () => {
    await typeBetweenListAndNext();
    const go = history.go.bind(history);

    const spy = vi.spyOn(history, "go").mockImplementation((steps) => {
      go(steps);

      if (steps === 1) {
        visit("/draft");
        page.unsaved = false;
      }
    });

    await traverse(-1);
    spy.mockRestore();
    expect(questions).toHaveLength(0);
    expect(location.pathname).toBe("/draft");

    await traverse(-1);
    expect(location.pathname).toBe("/list");
    await traverse(1);
    expect(location.pathname).toBe("/draft");

    page.unsaved = true;
    await traverse(-1);
    expect(questions).toHaveLength(1);
    expect(location.pathname).toBe("/draft");
  });

  it("asks when a link overtakes the agreed Back", async () => {
    await typeBetweenListAndNext();
    await traverse(-1);

    questions.at(-1)?.();
    visit("/linked");
    await settle();
    expect(location.pathname).toBe("/linked");
    await traverse(-1);
    expect(onAgreedArrival).not.toHaveBeenCalled();
    expect(questions).toHaveLength(2);
    expect(location.pathname).toBe("/linked");
  });

  it("goes on with the agreed Back when only the address of the page is replaced", async () => {
    await typeBetweenListAndNext();
    await traverse(-1);

    questions.at(-1)?.();
    history.replaceState({}, "", "/form?locale=en");
    await settle();
    expect(questions).toHaveLength(1);
    expect(location.pathname).toBe("/list");
  });

  it("asks about another direction when the agreed one led nowhere", async () => {
    await typeBetweenListAndNext();
    await traverse(1);
    vi.spyOn(history, "go").mockImplementationOnce(() => {});
    await agree();
    expect(location.pathname).toBe("/form");

    await traverse(-1);
    expect(questions).toHaveLength(2);
    expect(location.pathname).toBe("/form");
    expect(onAgreedArrival).not.toHaveBeenCalled();
  });

  it("asks again when the browser lands on a place without a number instead of the agreed one", async () => {
    await typeBetweenListAndNext();
    await traverse(-1);
    vi.spyOn(history, "go").mockImplementationOnce(() => {});
    await agree();
    fireEvent.popState(window, { state: null });

    await traverse(-1);
    expect(questions).toHaveLength(2);
    expect(location.pathname).toBe("/form");
    expect(onAgreedArrival).not.toHaveBeenCalled();
  });

  it("asks about the same direction once the agreed traversal has not come in time", async () => {
    await typeBetweenListAndNext();
    const here = shellIndex();
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    vi.useFakeTimers();

    const land = (coreShellIndex: number) => {
      fireEvent.popState(window, { state: { coreShellIndex } });
      vi.advanceTimersByTime(100);
    };

    land(here - 1);
    land(here);
    questions.at(-1)?.();
    expect(go).toHaveBeenLastCalledWith(-1);

    vi.advanceTimersByTime(10_000);
    land(here - 1);
    expect(go).toHaveBeenLastCalledWith(1);
    land(here);
    expect(questions).toHaveLength(2);
  });
});
