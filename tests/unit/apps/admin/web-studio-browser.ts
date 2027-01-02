import { vi } from "vitest";

const nothing = () => undefined;

export function installStudioBrowser(rowsAreInView: () => boolean) {
  class StudioObserver {
    constructor(
      notify: (entries: { isIntersecting: boolean }[]) => void,
      options?: IntersectionObserverInit,
    ) {
      if (rowsAreInView() && options?.rootMargin) {
        this.observe = () => notify([{ isIntersecting: true }]);
      }
    }

    readonly root = null;
    readonly rootMargin = "";
    readonly scrollMargin = "";
    readonly thresholds = [];
    disconnect = nothing;
    observe: () => void = nothing;
    unobserve = nothing;
    takeRecords() {
      return [];
    }
  }

  vi.stubGlobal("ResizeObserver", StudioObserver);
  vi.stubGlobal("IntersectionObserver", StudioObserver);
  vi.stubGlobal("matchMedia", (media: string) => ({
    addEventListener: nothing,
    addListener: nothing,
    dispatchEvent: () => false,
    matches: false,
    media,
    onchange: null,
    removeEventListener: nothing,
    removeListener: nothing,
  }));
}

export function installPopovers() {
  const methods = ["showPopover", "hidePopover"].filter(
    (method) => !(method in HTMLElement.prototype),
  );

  for (const method of methods) {
    Object.defineProperty(HTMLElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }

  return () => {
    for (const method of methods) {
      Reflect.deleteProperty(HTMLElement.prototype, method);
    }
  };
}
