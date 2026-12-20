// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  calendarStart,
  useCalendarNow,
} from "../../../../packages/lib/hooks/use-calendar-now";
import type { CalendarGrain } from "../../../../packages/lib/hooks/use-calendar-now";

function CalendarProbe({ grain }: { grain: CalendarGrain }) {
  const key = useCalendarNow(grain);

  return <output aria-label={grain}>{key ?? "unknown"}</output>;
}

const machineZone =
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

const shown = (grain: CalendarGrain) =>
  screen.getByLabelText(grain).textContent;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.stubEnv("TZ", machineZone);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("useCalendarNow", () => {
  it.each([
    {
      grain: "day" as const,
      before: new Date(2026, 4, 31, 23, 59, 59, 998),
      oldKey: "2026-05-31",
      newKey: "2026-06-01",
    },
    {
      grain: "month" as const,
      before: new Date(2026, 4, 31, 23, 59, 59, 998),
      oldKey: "2026-05",
      newKey: "2026-06",
    },
    {
      grain: "year" as const,
      before: new Date(2026, 11, 31, 23, 59, 59, 998),
      oldKey: "2026",
      newKey: "2027",
    },
  ])(
    "changes the $grain key exactly at the local boundary, without a remount",
    async ({ grain, before, oldKey, newKey }) => {
      vi.useFakeTimers({ now: before });
      render(<CalendarProbe grain={grain} />);
      expect(shown(grain)).toBe(oldKey);

      await advance(1);
      expect(shown(grain)).toBe(oldKey);

      await advance(1);
      expect(shown(grain)).toBe(newKey);
    },
  );

  it("uses the New York day while UTC is already tomorrow", async () => {
    vi.stubEnv("TZ", "America/New_York");
    vi.useFakeTimers({ now: new Date("2026-11-02T04:59:59.999Z") });
    render(<CalendarProbe grain="day" />);
    expect(shown("day")).toBe("2026-11-01");

    await advance(1);
    expect(shown("day")).toBe("2026-11-02");
  });

  it("waits out a boundary more than a timer can hold at once and keeps one timer", async () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 1, 0, 0, 0, 1) });
    render(<CalendarProbe grain="year" />);
    expect(vi.getTimerCount()).toBe(1);

    await advance(new Date(2026, 11, 31).getTime() - Date.now());
    expect(shown("year")).toBe("2026");
    expect(vi.getTimerCount()).toBe(1);

    await advance(new Date(2027, 0, 1).getTime() - Date.now());
    expect(shown("year")).toBe("2027");
  });

  it.each([
    { event: "visibilitychange", target: () => document },
    { event: "focus", target: () => globalThis },
  ])(
    "catches up on $event after a boundary passed while timers were asleep",
    ({ event, target }) => {
      vi.useFakeTimers({ now: new Date(2026, 11, 31, 22) });
      render(<CalendarProbe grain="day" />);
      expect(shown("day")).toBe("2026-12-31");

      vi.setSystemTime(new Date(2027, 0, 1, 8));
      expect(shown("day")).toBe("2026-12-31");

      act(() => {
        target().dispatchEvent(new Event(event));
      });
      expect(shown("day")).toBe("2027-01-01");
    },
  );

  it("shares one timer per grain and clears it when the last view unmounts", () => {
    vi.useFakeTimers({ now: new Date(2026, 6, 4, 12) });
    const first = render(<CalendarProbe grain="day" />);
    const second = render(<CalendarProbe grain="day" />);
    expect(vi.getTimerCount()).toBe(1);

    first.unmount();
    expect(vi.getTimerCount()).toBe(1);

    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops listening for the tab's return once the last view unmounts", () => {
    vi.useFakeTimers({ now: new Date(2026, 6, 4, 12) });
    const addToDocument = vi.spyOn(document, "addEventListener");
    const addToWindow = vi.spyOn(globalThis, "addEventListener");
    const removeFromDocument = vi.spyOn(document, "removeEventListener");
    const removeFromWindow = vi.spyOn(globalThis, "removeEventListener");
    const view = render(<CalendarProbe grain="month" />);

    view.unmount();

    const documentCalls = addToDocument.mock.calls.filter(
      ([event]) => event === "visibilitychange",
    );

    const windowCalls = addToWindow.mock.calls.filter(
      ([event]) => event === "focus",
    );

    expect(documentCalls).toHaveLength(1);
    expect(windowCalls).toHaveLength(1);
    expect(
      removeFromDocument.mock.calls.filter(
        ([event]) => event === "visibilitychange",
      ),
    ).toEqual(documentCalls);
    expect(
      removeFromWindow.mock.calls.filter(([event]) => event === "focus"),
    ).toEqual(windowCalls);
  });

  it("renders no key on the server, so the server never reads its own clock into the page", () => {
    const html = renderToString(<CalendarProbe grain="day" />);
    expect(html).toContain("unknown");
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("hydrates without a mismatch when the browser's day differs from the server's, then shows the browser's day", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 23, 30), toFake: ["Date"] });
    const container = document.createElement("div");
    container.innerHTML = renderToString(<CalendarProbe grain="day" />);
    document.body.append(container);
    const recoverable = vi.fn<(error: unknown) => void>();
    let root: ReturnType<typeof hydrateRoot> | undefined;

    try {
      vi.setSystemTime(new Date(2027, 0, 1, 0, 30));
      await act(async () => {
        root = hydrateRoot(container, <CalendarProbe grain="day" />, {
          onRecoverableError: recoverable,
        });
      });
      expect(recoverable).not.toHaveBeenCalled();
      expect(container.textContent).toBe("2027-01-01");
    } finally {
      await act(async () => root?.unmount());
      container.remove();
    }
  });
});

describe("calendarStart", () => {
  it.each([
    ["2027", new Date(2027, 0, 1)],
    ["2026-06", new Date(2026, 5, 1)],
    ["2026-12-31", new Date(2026, 11, 31)],
  ])("turns %s into the local start of that period", (key, start) => {
    expect(calendarStart(key)).toEqual(start);
  });

  it.each(["", "2026-6", "26-06-01", "2026-06-01T00:00"])(
    "refuses %j, which no calendar clock produces",
    (key) => {
      expect(() => calendarStart(key)).toThrow(/calendar key/);
    },
  );
});
