"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

export type ScrollExtent = {
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
};

export function overflows(extent: ScrollExtent) {
  return (
    extent.scrollHeight > extent.clientHeight ||
    extent.scrollWidth > extent.clientWidth
  );
}

function observeChildren(observer: ResizeObserver, element: HTMLElement) {
  for (const child of element.children) {
    observer.observe(child);
  }
}

function watchContent(element: HTMLElement, notify: () => void) {
  let sizes: ResizeObserver | null = null;

  if ("ResizeObserver" in globalThis) {
    sizes = new ResizeObserver(() => {
      notify();
    });
    sizes.observe(element);
    observeChildren(sizes, element);
  }

  const changes = new MutationObserver((records) => {
    if (
      sizes !== null &&
      records.some(
        (record) => record.type === "childList" && record.target === element,
      )
    ) {
      sizes.disconnect();
      sizes.observe(element);
      observeChildren(sizes, element);
    }

    notify();
  });

  changes.observe(element, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  window.addEventListener("resize", notify);

  return () => {
    sizes?.disconnect();
    changes.disconnect();
    window.removeEventListener("resize", notify);
  };
}

function ignoreChanges() {
  return () => undefined;
}

export function useScrollFocus() {
  const [element, setElement] = useState<HTMLElement | null>(null);

  const subscribe = useCallback(
    (notify: () => void) =>
      element === null ? ignoreChanges() : watchContent(element, notify),
    [element],
  );

  const scrollable = useSyncExternalStore(
    subscribe,
    () => element !== null && overflows(element),
    () => false,
  );

  return { ref: setElement, tabIndex: scrollable ? 0 : -1 };
}
