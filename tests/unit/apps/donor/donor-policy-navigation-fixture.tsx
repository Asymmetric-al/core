import { POLICY_PAGE_PATHS } from "@asym/auth/policy-pages";
import { DocumentPolicyBoundary } from "@asym/auth/tenant-navigation";
import { loadDocument } from "@asym/database/document-reload";
import { fireEvent } from "@testing-library/react";
import { expect, vi } from "vitest";

import type { ReactNode } from "react";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => window.location.pathname,
}));

vi.mock("@asym/database/document-reload", async (original) => ({
  ...(await original<typeof import("@asym/database/document-reload")>()),
  loadDocument: vi.fn(),
}));

export function DonorPolicyBoundary({ children }: { children: ReactNode }) {
  return (
    <DocumentPolicyBoundary pages={POLICY_PAGE_PATHS.donor}>
      {children}
    </DocumentPolicyBoundary>
  );
}

export function expectDocumentClick(link: HTMLElement) {
  expect(link).toBeInstanceOf(HTMLAnchorElement);
  vi.mocked(loadDocument).mockClear();
  expect(fireEvent.click(link)).toBe(false);
  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(
    link.getAttribute("href"),
    {
      replace: false,
    },
  );
}
