// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { overflows, useScrollFocus } from "../src/components/scroll-focus";

const fits = {
  scrollWidth: 320,
  clientWidth: 320,
  scrollHeight: 160,
  clientHeight: 160,
};

function setExtent(
  element: HTMLElement,
  extent: {
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
  },
) {
  Object.defineProperty(element, "scrollWidth", {
    configurable: true,
    value: extent.scrollWidth,
  });
  Object.defineProperty(element, "clientWidth", {
    configurable: true,
    value: extent.clientWidth,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: extent.scrollHeight,
  });
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    value: extent.clientHeight,
  });
}

describe("scroll region focus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is not a tab stop while its content fits", () => {
    expect(overflows(fits)).toBe(false);
  });

  it("is a tab stop once its content overflows vertically", () => {
    expect(overflows({ ...fits, scrollHeight: 161 })).toBe(true);
  });

  it("is a tab stop once its content overflows horizontally", () => {
    expect(overflows({ ...fits, scrollWidth: 321 })).toBe(true);
  });

  it("becomes focusable when a hidden kept-mounted region becomes visible via ResizeObserver", () => {
    const listeners: (() => void)[] = [];
    const observed = new Set<Element>();

    const disconnected = vi.fn(() => {
      observed.clear();
    });

    class FakeResizeObserver {
      constructor(listener: () => void) {
        listeners.push(listener);
      }

      observe(target: Element) {
        observed.add(target);
      }

      unobserve(target: Element) {
        observed.delete(target);
      }

      disconnect() {
        disconnected();
      }
    }

    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const container = document.createElement("div");
    const content = document.createElement("div");
    container.append(content);
    setExtent(container, {
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
    });

    const { result, unmount } = renderHook(() => useScrollFocus());

    act(() => {
      result.current.ref(container);
    });

    expect(result.current.tabIndex).toBe(-1);
    expect(observed.has(container)).toBe(true);
    expect(observed.has(content)).toBe(true);

    setExtent(container, {
      scrollWidth: 320,
      clientWidth: 320,
      scrollHeight: 1396,
      clientHeight: 160,
    });

    act(() => {
      for (const listener of listeners) {
        listener();
      }
    });

    expect(result.current.tabIndex).toBe(0);

    setExtent(container, fits);

    act(() => {
      for (const listener of listeners) {
        listener();
      }
    });

    expect(result.current.tabIndex).toBe(-1);

    unmount();
    expect(disconnected).toHaveBeenCalledWith();
  });
});
