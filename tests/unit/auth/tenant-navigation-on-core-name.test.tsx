// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Component } from "react";
import type { ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type * as DocumentReload from "../../../packages/database/document-reload";
import type * as FormatUrl from "next/dist/shared/lib/router/utils/format-url";
import type { useRouter } from "next/navigation";

const nav = vi.hoisted(() => ({
  pathname: "/",
  push: vi.fn<ReturnType<typeof useRouter>["push"]>(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
}));

const reloadDocument = vi.hoisted(() => vi.fn());

const loadDocument = vi.hoisted(() =>
  vi.fn<typeof DocumentReload.loadDocument>(),
);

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

  return await import("../../../packages/auth/tenant-navigation");
}

function navigationEntry(name: string): PerformanceNavigationTiming {
  return {
    name,
    entryType: "navigation",
    startTime: 0,
    duration: 0,
    initiatorType: "navigation",
    nextHopProtocol: "h2",
    contentType: "text/html",
    deliveryType: "",
    firstInterimResponseStart: 0,
    finalResponseHeadersStart: 0,
    workerStart: 0,
    redirectStart: 0,
    redirectEnd: 0,
    fetchStart: 0,
    domainLookupStart: 0,
    domainLookupEnd: 0,
    connectStart: 0,
    connectEnd: 0,
    secureConnectionStart: 0,
    requestStart: 0,
    responseStart: 0,
    responseEnd: 0,
    responseStatus: 200,
    transferSize: 0,
    encodedBodySize: 0,
    decodedBodySize: 0,
    serverTiming: [],
    unloadEventStart: 0,
    unloadEventEnd: 0,
    domInteractive: 0,
    domContentLoadedEventStart: 0,
    domContentLoadedEventEnd: 0,
    domComplete: 0,
    loadEventStart: 0,
    loadEventEnd: 0,
    type: "navigate",
    redirectCount: 0,
    toJSON: () => ({ name }),
  };
}

function loadDocumentAt(pathname: string) {
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "navigation"
      ? [navigationEntry(`https://one.asymmetric.al/admin${pathname}`)]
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
    expect(reloadDocument).toHaveBeenCalledOnce();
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

function inMode(paths: boolean, pathname: string) {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths ? "1" : "");
  vi.stubEnv("CORE_APP_BASE_PATH", paths ? "/admin" : "");
  nav.pathname = pathname;
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "navigation"
      ? [
          navigationEntry(
            `https://one.asymmetric.al${paths ? "/admin" : ""}${pathname}`,
          ),
        ]
      : [],
  );
}

describe("each branch of the document's address prefix, a link's segment and a copied link, in both modes (issue 2671 carry item 10)", () => {
  it.each([
    ["an ID address, paths on", true, `/${TA}~finance/x`, `/${TA}~finance`],
    ["an ID address, paths off", false, `/${TA}~finance/x`, `/${TA}~finance`],
    ["a sub-role address, paths on", true, "/~finance/x", "/~finance"],
  ])(
    "the document's address prefix of %s is the scope's: the page renders",
    async (_label, paths, pathname, prefix) => {
      inMode(paths, pathname);
      const { TenantDocument } = await load();
      render(
        <Boundary>
          <TenantDocument scope={{ ...financeA, addressPrefix: prefix }}>
            <p>page</p>
          </TenantDocument>
        </Boundary>,
      );
      expect(screen.getByText("page")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(reloadDocument).not.toHaveBeenCalled();
    },
  );

  it("with paths off a sub-role address names no prefix, so a scope of that sub-role is a mismatch at the loaded address", async () => {
    inMode(false, "/~finance/x");
    const { TenantDocument } = await load();
    render(
      <Boundary>
        <TenantDocument scope={{ ...financeA, addressPrefix: "/~finance" }}>
          <p>page</p>
        </TenantDocument>
      </Boundary>,
    );
    expect(screen.queryByText("page")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "TenantScopeMismatchError",
    );
  });

  async function pushFrom(paths: boolean, loaded: string, target: string) {
    inMode(paths, loaded);
    const mod = await load();

    function Push() {
      const router = mod.useTenantRouter();

      return (
        <button type="button" onClick={() => router.push(target)}>
          go
        </button>
      );
    }

    render(
      <mod.TenantSegmentBoundary>
        <Push />
      </mod.TenantSegmentBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: "go" }));
    const loads = loadDocument.mock.calls;
    const soft = nav.push.mock.calls;

    if (loads.length === 1 && soft.length === 0) {
      const load1 = loads[0];
      assert.isDefined(load1);
      const [address, options] = load1;

      return `load ${address}${options?.replace ? " replacing" : ""}`;
    }

    if (loads.length === 0 && soft.length === 1) {
      const soft1 = soft[0];
      assert.isDefined(soft1);

      return `soft ${soft1.slice(0, 1).join(" ")}${soft[0]!.length > 1 ? " with options" : ""}`;
    }

    return `loads ${loads.length}, soft ${soft.length}`;
  }

  it.each([
    [
      "Web Studio from an organization",
      true,
      `/${TA}~finance/x`,
      "/web-studio",
      "load /admin/web-studio",
    ],
    [
      "Web Studio within Web Studio",
      true,
      "/web-studio",
      "/web-studio",
      "soft /web-studio",
    ],
    [
      "an ID address of the same scope",
      false,
      `/${TA}~finance/x`,
      `/${TA}~finance/y`,
      `soft /${TA}~finance/y`,
    ],
    [
      "an ID address of another organization",
      false,
      `/${TA}~finance/x`,
      `/${TB}~finance/y`,
      `load /${TB}~finance/y`,
    ],
    [
      "a sub-role address of the same sub-role, paths on",
      true,
      "/~finance/x",
      "/~finance/y",
      "soft /~finance/y",
    ],
    [
      "a sub-role address of another sub-role, paths on",
      true,
      "/~finance/x",
      "/~development/y",
      "load /admin/~development/y",
    ],
    [
      "a plain address beside a plain address, paths on",
      true,
      "/donors",
      "/care",
      "soft /care",
    ],
    [
      "a plain address beside a plain address, paths off",
      false,
      "/donors",
      "/care",
      "load /care",
    ],
    [
      "a page outside the organization from another, paths off",
      false,
      "/login",
      "/forgot-password",
      "soft /forgot-password",
    ],
    [
      "an organization page from outside it, paths off",
      false,
      "/login",
      "/donors",
      "load /donors",
    ],
  ])(
    "a push to %s goes as: %s",
    async (_label, paths, loaded, target, expected) => {
      await expect(pushFrom(paths, loaded, target)).resolves.toBe(expected);
    },
  );

  it.each([
    [
      "a scope that carries the organization ID, paths on",
      true,
      `/${TA}~finance`,
      `/${TA}~finance/contributions/c-1`,
    ],
    [
      "a scope without the ID, paths on",
      true,
      "/~finance",
      "/contributions/c-1",
    ],
    [
      "a scope without the ID, paths off",
      false,
      "/~finance",
      "/~finance/contributions/c-1",
    ],
  ])("a copied link under %s is %s", async (_label, paths, prefix, copied) => {
    inMode(paths, "/");
    const { useCopiedLinkHref } = await load();

    const { DocumentScopeProvider } =
      await import("../../../packages/database/document-scope");

    function Copy() {
      return (
        <p data-testid="copied">{useCopiedLinkHref()("/contributions/c-1")}</p>
      );
    }

    render(
      <DocumentScopeProvider scope={{ ...financeA, addressPrefix: prefix }}>
        <Copy />
      </DocumentScopeProvider>,
    );
    expect(screen.getByTestId("copied").textContent).toBe(copied);
  });
});
