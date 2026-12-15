// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { act, useLayoutEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useResponsive,
  useIsMobile,
  useIsDesktop,
  useMediaQuery,
} from "../../../../packages/lib/hooks/use-mobile";
import { BREAKPOINTS } from "../../../../packages/lib/responsive";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function ResponsiveProbe() {
  const state = useResponsive();

  return <output>{JSON.stringify(state)}</output>;
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

describe("useResponsive", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hydrates from the deterministic server fallback before reading the browser width", async () => {
    const originalWindow = window;
    vi.stubGlobal("window", undefined);
    const serverHtml = renderToString(<ResponsiveProbe />);

    vi.stubGlobal("window", originalWindow);
    setViewportWidth(375);

    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    expect(JSON.parse(container.textContent ?? "")).toEqual({
      isMobile: false,
      isTablet: false,
      isDesktop: true,
      breakpoint: "lg",
      width: BREAKPOINTS.lg,
    });

    const recoverableErrors: unknown[] = [];
    let root: Root | undefined;

    await act(async () => {
      root = hydrateRoot(container, <ResponsiveProbe />, {
        onRecoverableError(error) {
          recoverableErrors.push(error);
        },
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(recoverableErrors).toEqual([]);
    expect(JSON.parse(container.textContent ?? "")).toEqual({
      isMobile: true,
      isTablet: false,
      isDesktop: false,
      breakpoint: "xs",
      width: 375,
    });

    await act(async () => {
      root?.unmount();
    });
  });
});

describe("media query subscriptions", () => {
  it("starts with the server fallback, then follows the viewport and the active query", () => {
    const initial = window.innerWidth;

    const narrow = Object.assign(new EventTarget(), { matches: true });

    const wide = Object.assign(new EventTarget(), { matches: false });

    const stop = vi.spyOn(narrow, "removeEventListener");

    const committed: boolean[][] = [];

    vi.stubGlobal("matchMedia", (query: string) =>
      query === "wide" ? wide : narrow,
    );
    setViewportWidth(BREAKPOINTS.md - 1);

    try {
      const view = renderHook(
        (query: string) => {
          const mobile = useIsMobile();
          const desktop = useIsDesktop();
          const matches = useMediaQuery(query);

          useLayoutEffect(() => {
            committed.push([mobile, desktop, matches]);
          }, [mobile, desktop, matches]);

          return [mobile, desktop, matches];
        },
        { initialProps: "narrow" },
      );

      expect(committed[0]).toEqual([false, false, false]);
      expect(view.result.current).toEqual([true, false, true]);
      view.rerender("wide");
      expect(view.result.current).toEqual([true, false, false]);
      expect(stop).toHaveBeenCalledOnce();

      setViewportWidth(BREAKPOINTS.lg);
      wide.matches = true;
      act(() => {
        narrow.dispatchEvent(new Event("change"));
        wide.dispatchEvent(new Event("change"));
      });

      expect(view.result.current).toEqual([false, true, true]);
      view.unmount();
      expect(stop).toHaveBeenCalledTimes(3);
    } finally {
      setViewportWidth(initial);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
