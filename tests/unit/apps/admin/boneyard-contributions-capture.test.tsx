// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PageShell } from "@asym/ui/components/primitives/page-shell";

import BoneyardContributionsCapturePage from "../../../../apps/admin/app/(auth)/boneyard/contributions/page-client";
import { CONTRIBUTIONS_PAGE_META } from "../../../../apps/admin/components/table-page-meta";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function headerOf(container: HTMLElement) {
  return container.querySelector('[data-slot="page-shell-header"]');
}

test("the contributions capture route opens with the hub's own header, not a marketing subtitle", () => {
  const capture = render(<BoneyardContributionsCapturePage />);
  const captureHeader = headerOf(capture.container);
  const captureFrame = capture.container.firstElementChild?.className;

  expect(captureHeader?.textContent).not.toContain(
    "Track and manage all donations and contributions.",
  );
  cleanup();

  const hub = render(
    <PageShell
      title={CONTRIBUTIONS_PAGE_META.title}
      description={CONTRIBUTIONS_PAGE_META.description}
      density={CONTRIBUTIONS_PAGE_META.density}
    >
      {null}
    </PageShell>,
  );

  expect(captureHeader?.outerHTML).toBe(headerOf(hub.container)?.outerHTML);
  expect(captureFrame).toBe(hub.container.firstElementChild?.className);
});
