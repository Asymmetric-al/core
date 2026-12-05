// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as FormatUrl from "next/dist/shared/lib/router/utils/format-url";

const nav = vi.hoisted(() => ({
  pathname: "/",
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
}));
const reloadDocument = vi.hoisted(() => vi.fn());
const loadDocument = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({
    push: nav.push,
    replace: nav.replace,
    prefetch: nav.prefetch,
    back: vi.fn(),
    forward: vi.fn(),
    refresh: nav.refresh,
  }),
}));
vi.mock("next/link", async () => {
  const { formatUrl } = await vi.importActual<typeof FormatUrl>(
    "next/dist/shared/lib/router/utils/format-url",
  );
  return {
    default: ({
      href,
      children,
      prefetch: _prefetch,
      replace: _replace,
      ...props
    }: {
      href: string | Parameters<typeof formatUrl>[0];
      children: ReactNode;
      prefetch?: boolean | null;
      replace?: boolean;
    }) => (
      <a href={typeof href === "string" ? href : formatUrl(href)} {...props}>
        {children}
      </a>
    ),
  };
});
vi.mock(
  "../../../packages/database/document-reload",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, reloadDocument, loadDocument };
  },
);

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000a1";
const ROW = "00000000-0000-4000-8000-000000000101";
const financeA = {
  userId: USER,
  tenantId: TA,
  assignmentId: ROW,
  addressPrefix: `/${TA}~finance`,
  generation: 7,
};

async function load() {
  vi.resetModules();
  return import("../../../packages/auth/tenant-navigation");
}

function loadDocumentAt(pathname: string) {
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "navigation"
      ? ([
          { name: `https://one.asymmetric.al/admin${pathname}` },
        ] as PerformanceEntryList)
      : [],
  );
}

class Boundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <p role="alert">{this.state.error.name}</p>
    ) : (
      this.props.children
    );
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  nav.pathname = `/${TA}~finance/contributions`;
  loadDocumentAt(nav.pathname);
  nav.push.mockReset();
  reloadDocument.mockReset();
  loadDocument.mockReset();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("with paths on, pages on Core's name keep the organization in their address (issue 2671 carry item 10)", () => {
  it("renders a page under /<organization>~finance for that scope, never as a scope mismatch", async () => {
    const { TenantDocument } = await load();
    const { container } = render(
      <Boundary>
        <TenantDocument scope={financeA}>
          <p>page</p>
        </TenantDocument>
      </Boundary>,
    );
    expect(screen.getByText("page")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      container
        .querySelector("[data-tenant-scope]")
        ?.getAttribute("data-tenant-scope"),
    ).toBe(`/${TA}~finance`);
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  async function boundaryLoadedAt(pathname: string) {
    const mod = await load();
    nav.pathname = pathname;
    loadDocumentAt(pathname);
    const page = () => (
      <mod.TenantSegmentBoundary>
        <p>app</p>
      </mod.TenantSegmentBoundary>
    );
    const view = render(page());
    return (address: string) => {
      nav.pathname = address;
      view.rerender(page());
    };
  }

  it.each([
    ["to another organization", `/${TA}~finance/x`, `/${TB}~finance/x`],
    ["to another sub-role", `/${TA}~finance/x`, `/${TA}~development/x`],
    ["to the organization without a sub-role", `/${TA}~finance/x`, `/${TA}/x`],
    ["to Web Studio", `/${TA}~finance/x`, "/web-studio"],
  ])("loads a document %s", async (_label, from, to) => {
    const moveTo = await boundaryLoadedAt(from);
    moveTo(to);
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("stays soft within one organization and sub-role", async () => {
    const moveTo = await boundaryLoadedAt(`/${TA}~finance/x`);
    moveTo(`/${TA}~finance/y`);
    expect(screen.getByText("app")).toBeTruthy();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("copies a link with the organization and sub-role, and links into Web Studio name the organization and its row", async () => {
    const { TenantDocument, TenantLink, useCopiedLinkHref } = await load();
    function Page() {
      return (
        <>
          <p data-testid="copied">
            {useCopiedLinkHref()("/contributions/c-1")}
          </p>
          <TenantLink href="/care">Care</TenantLink>
          <TenantLink href="/web-studio">Web Studio</TenantLink>
        </>
      );
    }
    render(
      <TenantDocument scope={financeA}>
        <Page />
      </TenantDocument>,
    );
    expect(screen.getByTestId("copied").textContent).toBe(
      `/${TA}~finance/contributions/c-1`,
    );
    expect(screen.getByText("Care").getAttribute("href")).toBe(
      `/${TA}~finance/care`,
    );
    const studio = new URL(
      screen.getByText("Web Studio").getAttribute("href")!,
      "https://one.asymmetric.al",
    );
    expect(studio.pathname).toBe("/web-studio");
    expect(studio.searchParams.get("organization")).toBe(TA);
    expect(studio.searchParams.get("assignment")).toBe(ROW);
  });
});
