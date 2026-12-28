import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

import { isCallable } from "../../../../packages/ui/lib/guards";

const noop = () => undefined;

export function setupDataTableDom() {
  beforeAll(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = noop;
        unobserve = noop;
        disconnect = noop;
      },
    );

    const elementMethods: { scrollIntoView?: unknown } = Element.prototype;

    if (!isCallable(elementMethods.scrollIntoView)) {
      Element.prototype.scrollIntoView = noop;
    }

    if (!isCallable(window.matchMedia)) {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: noop,
        removeEventListener: noop,
        addListener: noop,
        removeListener: noop,
        dispatchEvent: () => true,
      }));
    }
  });

  afterEach(() => {
    cleanup();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });
}
