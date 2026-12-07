import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-2678: Exercise the real claim page at its route boundary.
import AccountClaimPage from "../../../../apps/donor/app/auth/claim/page";

import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  state: vi.fn(),
  auth: vi.fn(),
  scope: vi.fn(),
  destination: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("@asym/api/auth/account-claim", () => ({
  readClaimPageState: h.state,
}));
vi.mock("@asym/api/auth/donor-portal-admission", () => ({
  donorPortalLinkRedirect: h.destination,
}));
vi.mock("@asym/auth/context", () => ({ getAuthContext: h.auth }));
vi.mock("@asym/auth/tenant-server", () => ({
  readPortalDocumentScope: h.scope,
}));
vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={`/selected${href}`}>{children}</a>
  ),
}));
vi.mock("@asym/ui/components/auth/SwitchAccountButton", () => ({
  SwitchAccountButton: () => <button>Switch account</button>,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));

async function renderPage() {
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(<AccountClaimPage />, {
    onError: (error) => {
      errors.push(error);
    },
  });
  await stream.allReady;
  const markup = await new Response(stream).text();
  return { errors, markup };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.mockResolvedValue("linked");
  h.auth.mockResolvedValue({ userId: "giver" });
  h.scope.mockResolvedValue({ tenantId: "organization" });
});

it("offers account switching when the entry site is missing", async () => {
  h.state.mockResolvedValue("no_site");
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("Switch account");
  expect(h.destination).not.toHaveBeenCalled();
});

it("shows the scoped giving link after portal admission", async () => {
  h.destination.mockResolvedValue(null);
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(h.destination).toHaveBeenCalledWith({ tenantId: "organization" });
  expect(markup).toContain('href="/selected/donor-dashboard"');
  expect(markup).toContain("Go to your giving");
  expect(h.redirect).not.toHaveBeenCalled();
});

it.each(["/auth/claim", "/no-access"])(
  "refuses the linked page when admission returns %s",
  async (path) => {
    h.destination.mockResolvedValue(path);
    const { errors, markup } = await renderPage();
    expect(h.destination).toHaveBeenCalledWith({ tenantId: "organization" });
    expect(h.redirect).toHaveBeenCalledWith("/no-access");
    expect(errors).toEqual([new Error("redirect:/no-access")]);
    expect(markup).not.toContain("Go to your giving");
  },
);
