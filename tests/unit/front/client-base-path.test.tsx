// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderView,
  renderHook,
  screen,
} from "@testing-library/react";
import { tmpdir } from "node:os";
import { useContext, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
} from "../../fixtures/quality/launcher.ts";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { QueryProvider } from "@asym/database/providers";

const routerMock = {
  bfcacheId: "studio",
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
};

const pathnameMock = { current: "/web-studio/collections/pages" };
const assign = vi.fn<(href: string) => void>();
const replace = vi.fn<(href: string) => void>();
const unexpected: string[] = [];

function Navigation({ children }: { children: React.ReactNode }) {
  return (
    <AppRouterContext value={routerMock}>
      <PathnameContext value={pathnameMock.current}>
        <PathParamsContext value={{}}>
          <SearchParamsContext value={new URLSearchParams()}>
            {children}
          </SearchParamsContext>
        </PathParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

function render(element: React.ReactNode) {
  return renderView(element, { wrapper: Navigation });
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Next compiles its base path into Link. Exercise both app mounts in one jsdom process while checking the href each component supplies.
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _p,
    replace: _r,
    scroll: _s,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean | null;
    replace?: boolean;
    scroll?: boolean;
  }) => {
    const base = process.env.CORE_APP_BASE_PATH ?? "";

    let resolved = href;

    if (base && href.startsWith("/") && !href.startsWith("//")) {
      resolved = href === "/" ? base : `${base}${href}`;
    }

    return (
      <a href={resolved} {...props}>
        {children}
      </a>
    );
  },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The Studio menu needs Payload account and route context without starting the CMS admin shell or its session fetches. Keep the actual router adapter context.
vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js")
    >()),
    useAuth: () => ({ user: { email: "editor@example.org" } }),
    useConfig: () => ({
      config: {
        admin: { routes: { account: "/account", logout: "/logout" } },
        routes: { admin: "/web-studio" },
      },
    }),
  }),
);

const { RouterAdapterContext } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js");

const { isWebStudioPageAddress, NextRouterAdapter } =
  await import("../../../apps/admin/src/cms/payload-next-router-adapter");

const { ShellNavigationProvider, useStudioDirtyState } =
  await import("../../../apps/admin/components/studio/shell-navigation-guard");

const { StudioTopBar } =
  await import("../../../apps/admin/src/cms-ui/web-studio/shell/studio-top-bar");

const { MissionControlLink } =
  await import("../../../apps/admin/src/cms-ui/web-studio/shell/mission-control-link");

const {
  buildWebStudioAuthenticatedPreviewPath,
  createWebStudioAuthenticatedPreviewURL,
} =
  await import("../../../apps/admin/src/cms-ui/web-studio/adapters/preview-url");

const { OrganizationChooser, OrganizationChooserUnavailable } =
  await import("../../../packages/ui/components/auth/organization-chooser");

const { InvitationDoorway } =
  await import("../../../packages/ui/components/auth/InvitationDoorway");

const { ScopeReloadNotice } =
  await import("../../../packages/database/scope-reload-notice");

const { ScopeReloadNotices } =
  await import("../../../packages/ui/components/scope-reload-notices");

const { ownApiFetch, OwnApiPathError } =
  await import("../../../packages/database/own-api");

const { signOutClientSession } =
  await import("../../../packages/auth/client-session");

const { passwordRecoveryRedirectUrl } =
  await import("../../../packages/auth/password-recovery");

const { signUpConfirmationRedirectUrl } =
  await import("../../../packages/auth/sign-up-confirmation");

const { AppSidebar } =
  await import("../../../apps/missionary/components/app-sidebar");

const { SidebarProvider } =
  await import("../../../packages/ui/components/shadcn/sidebar");

const { default: missionaryManifest } =
  await import("../../../apps/missionary/app/manifest");

const {
  captureAndStripInviteFragment,
  clearPendingInviteFragment,
  consumeInviteFragment,
} = await import("../../../packages/lib/monitoring/sentry-policy");

const TA = "00000000-0000-0000-0000-000000000001";
const ORIGINAL_FETCH = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  const { location } = window;
  vi.stubGlobal(
    "window",
    Object.create(window, {
      location: {
        value: {
          get pathname() {
            return location.pathname;
          },
          get href() {
            return location.href;
          },
          get search() {
            return location.search;
          },
          get hash() {
            return location.hash;
          },
          origin: location.origin,
          assign,
          replace,
        },
      },
    }),
  );
  clearPendingInviteFragment();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  window.history.replaceState(null, "", "/admin/web-studio/collections/pages");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  global.fetch = ORIGINAL_FETCH;
  const attempts = unexpected.splice(0);

  if (attempts.length > 0) {
    throw new AggregateError(attempts, "Unexpected sidebar request");
  }

  clearPendingInviteFragment();
});

describe("Item 6c & 6d: invitation fragment, doorway, chooser, reload notices, and Studio links", () => {
  it("strips verifier on /admin/invite/<s>#<v>, enables Accept, keeps next app-relative, and prefixes loadDocument", async () => {
    window.history.replaceState(null, "", "/admin/invite/sel123#secret-token");

    const fetchSpy = vi.fn(async () =>
      Response.json({ tenant_id: TA, redirectPath: `/${TA}` }),
    );

    global.fetch = fetchSpy;

    render(
      <InvitationDoorway selector="sel123" surfaceName="Mission Control" />,
    );

    expect(window.location.hash).toBe("");
    const signIn = screen.getByRole("link", { name: /Need to sign in/i });
    expect(signIn.getAttribute("href")).toBe(
      "/admin/login?next=%2Finvite%2Fsel123",
    );

    const acceptBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: /Accept invitation/i,
    });

    expect(acceptBtn.disabled).toBe(false);
    fireEvent.click(acceptBtn);

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/admin/${TA}`));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/admin/api/invitations/accept",
      expect.anything(),
    );

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    cleanup();
    window.history.replaceState(null, "", "/invite/sel456#tok2");
    render(
      <InvitationDoorway selector="sel456" surfaceName="Mission Control" />,
    );
    expect(
      screen
        .getByRole("link", { name: /Need to sign in/i })
        .getAttribute("href"),
    ).toBe("/login?next=%2Finvite%2Fsel456");
  });

  it("reads invite fragments through appPathname directly in sentry-policy", () => {
    window.history.replaceState(null, "", "/missionary/invite/abc#v999");
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    expect(captureAndStripInviteFragment()).toBe("v999");
    expect(window.location.hash).toBe("");
    expect(consumeInviteFragment("/missionary/invite/abc")).toBe("v999");
  });

  it("prefixes OrganizationChooser links, retryHref, StudioTopBar switchHref, MissionControlLink, preview URLs, and ScopeReloadNotice", () => {
    render(
      <>
        <OrganizationChooser
          organizations={[
            {
              tenantId: TA,
              name: "Alpha",
              options: [{ subRole: null, href: `/${TA}/donors` }],
            },
          ]}
        />
        <OrganizationChooserUnavailable retryHref="/choose-organization?next=%2Fdonors" />
        <MissionControlLink>Go MC</MissionControlLink>
        <ScopeReloadNotices>
          <ScopeReloadNotice requestReload={false} />
        </ScopeReloadNotices>
      </>,
    );

    expect(
      screen.getByRole("link", { name: /Open Alpha/i }).getAttribute("href"),
    ).toBe(`/admin/${TA}/donors`);
    expect(
      screen.getByRole("link", { name: /Try again/i }).getAttribute("href"),
    ).toBe("/admin/choose-organization?next=%2Fdonors");
    expect(
      screen.getByRole("link", { name: "Go MC" }).getAttribute("href"),
    ).toBe("/admin");

    expect(
      buildWebStudioAuthenticatedPreviewPath({
        collectionSlug: "pages",
        id: "7",
      }),
    ).toBe("/admin/web-studio/preview/pages/7");
    const previewFn = createWebStudioAuthenticatedPreviewURL("pages");
    // @ts-expect-error AL-2728: The missing-ID fallback must work without Payload request options.
    expect(previewFn({}, {})).toBe("/admin/web-studio/collections/pages");

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    expect(
      buildWebStudioAuthenticatedPreviewPath({
        collectionSlug: "pages",
        id: "7",
      }),
    ).toBe("/web-studio/preview/pages/7");
  });

  it("prefixes signOutClientSession default redirect when on and keeps /login when off", async () => {
    await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
    });
    expect(assign).toHaveBeenCalledWith("/admin/login");

    assign.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    await signOutClientSession({
      signOutOnServer: async () => ({ ok: true }),
    });
    expect(assign).toHaveBeenCalledWith("/login");
  });
});

describe("Item 6d: Payload router adapter and ShellNavigationProvider under /admin", () => {
  it("requires url.pathname under appBasePath() in isWebStudioPageAddress and never double-prefixes", () => {
    const here = "http://one.example.test/admin/web-studio/collections/pages";
    expect(
      isWebStudioPageAddress(
        "http://one.example.test/admin/web-studio/collections/pages/8",
        here,
      ),
    ).toBe(true);
    expect(isWebStudioPageAddress("?page=2", here)).toBe(true);
    expect(
      isWebStudioPageAddress(
        "http://one.example.test/web-studio/collections/pages/8",
        here,
      ),
    ).toBe(false);
    expect(
      isWebStudioPageAddress("/web-studio/collections/pages/8", here),
    ).toBe(false);

    const { result } = renderHook(() => useContext(RouterAdapterContext), {
      wrapper: ({ children }) => (
        <Navigation>
          <NextRouterAdapter>{children}</NextRouterAdapter>
        </Navigation>
      ),
    });

    const { Link, router } = result.current;

    render(<Link href="/admin/web-studio/collections/pages/8">Prefixed</Link>);
    expect(
      screen.getByRole("link", { name: "Prefixed" }).getAttribute("href"),
    ).toBe("/admin/web-studio/collections/pages/8");

    router.push("/admin/web-studio/collections/pages/8");
    expect(routerMock.push).toHaveBeenLastCalledWith(
      "/web-studio/collections/pages/8",
      undefined,
    );

    router.push("/web-studio/collections/pages/9");
    expect(routerMock.push).toHaveBeenLastCalledWith(
      "/web-studio/collections/pages/9",
      undefined,
    );

    router.push("?page=2");
    expect(routerMock.push).toHaveBeenLastCalledWith("?page=2", undefined);

    router.push("/web-studio/organization?next=%2Fweb-studio");
    expect(assign).toHaveBeenLastCalledWith(
      "/admin/web-studio/organization?next=%2Fweb-studio",
    );

    router.push("/admin/web-studio/organization?next=%2Fweb-studio");
    expect(assign).toHaveBeenLastCalledWith(
      "/admin/web-studio/organization?next=%2Fweb-studio",
    );

    router.push("/settings/teams");
    expect(assign).toHaveBeenLastCalledWith("/admin/settings/teams");

    router.push("/admin/example");
    expect(assign).toHaveBeenLastCalledWith("/admin/admin/example");

    router.push("../../../people");
    expect(assign).toHaveBeenLastCalledWith("../../../people");

    router.push("https://elsewhere.example/web-studio");
    expect(replace).not.toHaveBeenCalled();
    expect(assign).toHaveBeenLastCalledWith(
      "https://elsewhere.example/web-studio",
    );
  });

  it("pushes appPathname for own-app links and loads cross-app links in ShellNavigationProvider", () => {
    window.history.replaceState(null, "", "/admin/email");

    function DirtyEditor() {
      useStudioDirtyState(true);
      const ref = useRef<HTMLDivElement>(null);

      return (
        <div ref={ref}>
          <a href="/admin/crm?view=all">CRM</a>
          <a href="/donor-dashboard">Donor</a>
        </div>
      );
    }

    const firstView = render(
      <ShellNavigationProvider>
        <DirtyEditor />
      </ShellNavigationProvider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "CRM" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(routerMock.push).toHaveBeenCalledWith("/crm?view=all");
    firstView.unmount();

    render(
      <ShellNavigationProvider>
        <DirtyEditor />
      </ShellNavigationProvider>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Donor" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(assign).toHaveBeenCalledWith("/donor-dashboard");
  });
});

describe("Item 6e, 6f, 6g, 6i: ownApiFetch, lint rule, cross-app links, mail redirects, manifest", () => {
  it("sends ownApiFetch under basePath while refusing prefixed arguments, and lint flags prefixed literals", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    global.fetch = fetchSpy;

    await ownApiFetch("/api/missionary/tasks");
    expect(fetchSpy).toHaveBeenCalledWith(
      "/missionary/api/missionary/tasks",
      expect.anything(),
    );
    expect(() => ownApiFetch("/missionary/api/missionary/tasks")).toThrow(
      OwnApiPathError,
    );
    expect(() => ownApiFetch("/admin/api/admin/funds")).toThrow(
      OwnApiPathError,
    );

    const directory = policyFixture();

    try {
      const findings = lintSamples(
        directory,
        new Map([
          [
            "apps/admin/app/probe.ts",
            'export function f() { return fetch("/admin/api/x"); }',
          ],
          [
            "apps/missionary/app/probe.ts",
            'export function f() { return fetch("/missionary/api/x"); }',
          ],
        ]),
        1,
      );

      expect(
        findings.some(
          (row) =>
            row.filename === "apps/admin/app/probe.ts" &&
            row.code === "own-api(no-direct-call)",
        ),
      ).toBe(true);
      expect(
        findings.some(
          (row) =>
            row.filename === "apps/missionary/app/probe.ts" &&
            row.code === "own-api(no-direct-call)",
        ),
      ).toBe(true);
    } finally {
      removeFixture(tmpdir(), directory);
    }
  });

  it("renders donor items in missionary AppSidebar as plain <a> to /donor-dashboard/* (never prefixed)", () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    pathnameMock.current = "/";
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = input instanceof Request ? input.url : String(input);

        if (
          path === "/missionary/api/auth/session?profile=1" &&
          (init?.method ?? "GET") === "GET"
        ) {
          return Response.json({ user: null, profile: null });
        }

        if (
          path === "/missionary/api/missionary/portal" &&
          init?.method === "GET"
        ) {
          return Response.json({ portal: null });
        }

        unexpected.push(path);
        throw new Error("Unexpected sidebar request");
      },
    );
    render(
      <QueryProvider>
        <SidebarProvider>
          <AppSidebar role="donor" />
        </SidebarProvider>
      </QueryProvider>,
    );

    const dashboard = screen.getByRole("link", { name: "Dashboard" });
    expect(dashboard.getAttribute("href")).toBe("/donor-dashboard");
    const pledges = screen.getByRole("link", { name: "My Giving" });
    expect(pledges.getAttribute("href")).toBe("/donor-dashboard/pledges");
  });

  it("prefixes mail redirect URLs and missionary manifest when on, and leaves them unprefixed when off", () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    expect(passwordRecoveryRedirectUrl("https://one.example.test")).toBe(
      "https://one.example.test/admin/forgot-password/callback",
    );
    expect(signUpConfirmationRedirectUrl("https://one.example.test")).toBe(
      "https://one.example.test/admin/auth/callback",
    );

    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    const onManifest = missionaryManifest();
    expect(onManifest.start_url).toBe("/missionary");
    expect(onManifest.scope).toBe("/missionary");
    expect(onManifest.icons?.map((i) => i.src)).toEqual([
      "/missionary/icon.svg",
      "/missionary/apple-icon",
    ]);

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    expect(passwordRecoveryRedirectUrl("https://one.example.test")).toBe(
      "https://one.example.test/forgot-password/callback",
    );
    expect(signUpConfirmationRedirectUrl("https://one.example.test")).toBe(
      "https://one.example.test/auth/callback",
    );
    const offManifest = missionaryManifest();
    expect(offManifest.start_url).toBe("/");
    expect(offManifest.scope).toBe("/");
    expect(offManifest.icons?.map((i) => i.src)).toEqual([
      "/icon.svg",
      "/apple-icon",
    ]);
  });

  it("renders StudioTopBar without crashing and prefixes switchHref when on", async () => {
    const { WebStudioDocument } =
      await import("../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document");

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    pathnameMock.current = "/web-studio/collections/pages";
    window.history.replaceState(
      null,
      "",
      "/admin/web-studio/collections/pages",
    );

    render(
      <NextRouterAdapter>
        <WebStudioDocument
          scope={{
            userId: "00000000-0000-4000-8000-0000000000c1",
            tenantId: TA,
            assignmentId: "00000000-0000-4000-8000-0000000000a1",
            addressPrefix: "",
          }}
          organization={{
            name: "Alpha",
            canSwitch: true,
            missionControlHref: `/${TA}`,
          }}
        >
          <StudioTopBar sectionLabel="Pages" />
        </WebStudioDocument>
      </NextRouterAdapter>,
    );

    expect(
      screen
        .getByRole("link", { name: "Mission Control" })
        .getAttribute("href"),
    ).toBe(`/admin/${TA}`);
    fireEvent.click(screen.getByRole("button", { name: /account menu/ }));

    const switchItem = await screen.findByRole("menuitem", {
      name: /Switch organization/,
    });

    expect(switchItem.getAttribute("href")).toBe(
      "/admin/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages",
    );
  });
});
