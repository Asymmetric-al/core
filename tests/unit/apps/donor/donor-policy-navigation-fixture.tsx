import { POLICY_PAGE_PATHS } from "@asym/auth/policy-pages";
import { DocumentPolicyBoundary } from "@asym/auth/tenant-navigation";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { fireEvent } from "@testing-library/react";
import { expect, vi } from "vitest";

import type { ReactNode } from "react";

export function observeDocumentLoads() {
  const loadDocument =
    vi.fn<(href: string, options: { replace: boolean }) => void>();

  const reload = vi.fn();
  const browser = window;
  vi.stubGlobal(
    "window",
    Object.create(browser, {
      location: {
        get: () =>
          Object.assign(new URL(browser.location.href), {
            assign: (href: string) => loadDocument(href, { replace: false }),
            replace: (href: string) => loadDocument(href, { replace: true }),
            reload,
          }),
      },
    }),
  );

  return { loadDocument, reload };
}

export function DonorPolicyBoundary({ children }: { children: ReactNode }) {
  return (
    <PathnameContext value={window.location.pathname}>
      <DocumentPolicyBoundary pages={POLICY_PAGE_PATHS.donor}>
        {children}
      </DocumentPolicyBoundary>
    </PathnameContext>
  );
}

export function expectDocumentClick(link: HTMLElement) {
  expect(link).toBeInstanceOf(HTMLAnchorElement);
  const { loadDocument } = observeDocumentLoads();
  expect(fireEvent.click(link)).toBe(false);
  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(
    link.getAttribute("href"),
    {
      replace: false,
    },
  );
}
