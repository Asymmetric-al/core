// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POLICY_PAGES } from "../../../scripts/security/headers.mjs";

import type { ReactNode } from "react";

const ROOT = process.cwd();
const TA = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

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

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    replace: _replace,
    ...props
  }: {
    href: string;
    children: ReactNode;
    prefetch?: boolean | null;
    replace?: boolean;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock(
  "../../../packages/database/document-reload",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();

    return { ...actual, reloadDocument, loadDocument };
  },
);

async function documentLoadedAt(pathname: string, timed = true) {
  vi.resetModules();
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "navigation" && timed
      ? ([
          { name: `http://localhost:3000${pathname}`, type: "navigate" },
        ] as unknown as PerformanceEntryList)
      : [],
  );
  nav.pathname = pathname.split("?")[0]!;
  window.history.replaceState(null, "", pathname);
  window.sessionStorage.clear();
  const navigation = await import("../../../packages/auth/tenant-navigation");
  const portal = await import("../../../packages/auth/portal-document");
  const pages = await import("../../../packages/auth/policy-pages.mjs");

  return { ...navigation, ...portal, ...pages };
}

type Loaded = Awaited<ReturnType<typeof documentLoadedAt>>;

function MissionControl({
  mod,
  children,
}: {
  mod: Loaded;
  children: ReactNode;
}) {
  return (
    <mod.TenantSegmentBoundary>
      <mod.DocumentPolicyBoundary pages={mod.POLICY_PAGE_PATHS.admin}>
        {children}
      </mod.DocumentPolicyBoundary>
    </mod.TenantSegmentBoundary>
  );
}

function Website({ mod, children }: { mod: Loaded; children: ReactNode }) {
  return (
    <mod.PortalSegmentBoundary>
      <mod.DocumentPolicyBoundary pages={mod.POLICY_PAGE_PATHS.donor}>
        {children}
      </mod.DocumentPolicyBoundary>
    </mod.PortalSegmentBoundary>
  );
}

function RouterButton({ mod, to }: { mod: Loaded; to: string }) {
  const router = mod.useTenantRouter();

  return (
    <button type="button" onClick={() => router.push(to)}>
      go {to}
    </button>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();

  for (const fn of [nav.push, nav.replace, nav.prefetch, nav.refresh]) {
    fn.mockReset();
  }

  reloadDocument.mockReset();
  loadDocument.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

describe("a page with a content policy of its own is loaded as its own document", () => {
  it("Mission Control loads PDF Studio and the locations map as new documents from a link, at every tenant address", async () => {
    const mod = await documentLoadedAt(`/${TA}/crm`);
    render(
      <MissionControl mod={mod}>
        <mod.TenantLink href={`/${TA}/pdf`}>PDF Studio</mod.TenantLink>
        <mod.TenantLink href={`/${TA}~finance/pdf?template=t1`}>
          Finance PDF
        </mod.TenantLink>
        <mod.TenantLink href={`/${TA}/mobilize/locations`}>Map</mod.TenantLink>
        <mod.TenantLink href={`/${TA}/mobilize`}>Mobilize</mod.TenantLink>
        <mod.TenantLink href={`/${TA}/pdf-archive`}>Archive</mod.TenantLink>
      </MissionControl>,
    );
    act(() => screen.getByText("PDF Studio").click());
    expect(loadDocument).toHaveBeenLastCalledWith(`/${TA}/pdf`, {
      replace: false,
    });
    act(() => screen.getByText("Finance PDF").click());
    expect(loadDocument).toHaveBeenLastCalledWith(
      `/${TA}~finance/pdf?template=t1`,
      { replace: false },
    );
    act(() => screen.getByText("Map").click());
    expect(loadDocument).toHaveBeenLastCalledWith(`/${TA}/mobilize/locations`, {
      replace: false,
    });
    expect(loadDocument).toHaveBeenCalledTimes(3);
    act(() => screen.getByText("Mobilize").click());
    act(() => screen.getByText("Archive").click());
    expect(loadDocument).toHaveBeenCalledTimes(3);
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("leaving a policy page by a link or the router loads the next page as a new document, and staying inside it does not", async () => {
    const mod = await documentLoadedAt(`/${TA}/pdf`);
    render(
      <MissionControl mod={mod}>
        <mod.TenantLink href={`/${TA}/crm`}>CRM</mod.TenantLink>
        <mod.TenantLink href={`/${TA}/pdf/templates`}>Templates</mod.TenantLink>
        <RouterButton mod={mod} to={`/${TA}/mobilize/locations`} />
        <RouterButton mod={mod} to={`/${TA}/pdf/history`} />
      </MissionControl>,
    );
    act(() => screen.getByText("CRM").click());
    expect(loadDocument).toHaveBeenLastCalledWith(`/${TA}/crm`, {
      replace: false,
    });
    act(() => screen.getByText(`go /${TA}/mobilize/locations`).click());
    expect(loadDocument).toHaveBeenLastCalledWith(`/${TA}/mobilize/locations`, {
      replace: false,
    });
    expect(loadDocument).toHaveBeenCalledTimes(2);
    act(() => screen.getByText("Templates").click());
    act(() => screen.getByText(`go /${TA}/pdf/history`).click());
    expect(loadDocument).toHaveBeenCalledTimes(2);
    expect(nav.push).toHaveBeenCalledWith(`/${TA}/pdf/history`);
  });

  it("reloads a policy page reached without a load, in place of its content, once", async () => {
    const mod = await documentLoadedAt(`/${TA}/crm`);

    const view = render(
      <MissionControl mod={mod}>
        <p>page content</p>
      </MissionControl>,
    );

    expect(screen.getByText("page content")).toBeTruthy();
    nav.pathname = `/${TA}/pdf`;
    window.history.replaceState(null, "", nav.pathname);
    view.rerender(
      <MissionControl mod={mod}>
        <p>page content</p>
      </MissionControl>,
    );
    await act(async () => {});
    expect(screen.queryByText("page content")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("reloads a page left from a policy page without a load", async () => {
    const mod = await documentLoadedAt(`/${TA}/mobilize/locations`);

    const view = render(
      <MissionControl mod={mod}>
        <p>map</p>
      </MissionControl>,
    );

    expect(screen.getByText("map")).toBeTruthy();
    nav.pathname = `/${TA}/mobilize`;
    window.history.replaceState(null, "", nav.pathname);
    view.rerender(
      <MissionControl mod={mod}>
        <p>map</p>
      </MissionControl>,
    );
    await act(async () => {});
    expect(screen.queryByText("map")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("on an organization's name with routing on, the sub-role address is the same page", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    const mod = await documentLoadedAt("/~finance/crm");
    render(
      <MissionControl mod={mod}>
        <mod.TenantLink href="/~finance/pdf">PDF Studio</mod.TenantLink>
        <mod.TenantLink href="/~finance/reports">Reports</mod.TenantLink>
      </MissionControl>,
    );
    act(() => screen.getByText("PDF Studio").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/~finance/pdf", {
      replace: false,
    });
    act(() => screen.getByText("Reports").click());
    expect(loadDocument).toHaveBeenCalledTimes(1);
  });

  it("the donor app loads checkout as its own document, from the public site and from the portal, and back", async () => {
    let mod = await documentLoadedAt("/about-us");
    render(
      <Website mod={mod}>
        <mod.TenantLink href="/checkout?fund_id=f1">Give</mod.TenantLink>
        <mod.TenantLink href="/missionaries">Missionaries</mod.TenantLink>
      </Website>,
    );
    act(() => screen.getByText("Give").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/checkout?fund_id=f1", {
      replace: false,
    });
    act(() => screen.getByText("Missionaries").click());
    expect(loadDocument).toHaveBeenCalledTimes(1);
    cleanup();
    loadDocument.mockReset();

    mod = await documentLoadedAt("/checkout?fund_id=f1");
    render(
      <Website mod={mod}>
        <mod.TenantLink href="/">Home</mod.TenantLink>
        <mod.TenantLink href="/donor-dashboard">Portal</mod.TenantLink>
        <mod.TenantLink href="/checkout?missionary_id=m1">Again</mod.TenantLink>
      </Website>,
    );
    act(() => screen.getByText("Home").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/", { replace: false });
    act(() => screen.getByText("Portal").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/donor-dashboard", {
      replace: false,
    });
    act(() => screen.getByText("Again").click());
    expect(loadDocument).toHaveBeenCalledTimes(2);
  });

  it("a plain link into checkout reloads it in place of the page", async () => {
    const mod = await documentLoadedAt("/");

    const view = render(
      <Website mod={mod}>
        <p>home</p>
      </Website>,
    );

    nav.pathname = "/checkout";
    window.history.replaceState(null, "", "/checkout?fund_id=f1");
    view.rerender(
      <Website mod={mod}>
        <p>home</p>
      </Website>,
    );
    await act(async () => {});
    expect(screen.queryByText("home")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("without a Navigation Timing entry, TenantLink and useTenantRouter still detect policy-page crossings independently of the outer segment (AL-2671 N6 part 3d)", async () => {
    let mod = await documentLoadedAt("/", false);
    render(
      <Website mod={mod}>
        <mod.TenantLink href="/checkout?fund_id=f1">Give</mod.TenantLink>
        <mod.TenantLink href="/missionaries">Missionaries</mod.TenantLink>
        <RouterButton mod={mod} to="/checkout" />
      </Website>,
    );
    act(() => screen.getByText("Give").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/checkout?fund_id=f1", {
      replace: false,
    });
    act(() => screen.getByText("go /checkout").click());
    expect(loadDocument).toHaveBeenLastCalledWith("/checkout", {
      replace: false,
    });
    act(() => screen.getByText("Missionaries").click());
    expect(loadDocument).toHaveBeenCalledTimes(2);
    cleanup();
    loadDocument.mockReset();

    mod = await documentLoadedAt(`/${TA}/crm`, false);
    render(
      <MissionControl mod={mod}>
        <mod.TenantLink href={`/${TA}/pdf`}>PDF Studio</mod.TenantLink>
        <mod.TenantLink href={`/${TA}/reports`}>Reports</mod.TenantLink>
      </MissionControl>,
    );
    act(() => screen.getByText("PDF Studio").click());
    expect(loadDocument).toHaveBeenLastCalledWith(`/${TA}/pdf`, {
      replace: false,
    });
    act(() => screen.getByText("Reports").click());
    expect(loadDocument).toHaveBeenCalledTimes(1);
  });

  it("without a Navigation Timing entry, takes the page it was loaded at from its own address, and still reloads checkout reached by a plain link (AL-2671 N6 part 3b, fix round)", async () => {
    const mod = await documentLoadedAt("/", false);

    const view = render(
      <Website mod={mod}>
        <p>home</p>
      </Website>,
    );

    nav.pathname = "/checkout";
    window.history.replaceState(null, "", "/checkout?fund_id=f1");
    view.rerender(
      <Website mod={mod}>
        <p>home</p>
      </Website>,
    );
    await act(async () => {});
    expect(screen.queryByText("home")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });
});

describe("the policy pages are one list", () => {
  it("the headers scope their hosts to exactly the pages the apps load as their own documents", async () => {
    const { POLICY_PAGE_PATHS } =
      await import("../../../packages/auth/policy-pages.mjs");

    for (const app of ["admin", "donor", "missionary"] as const) {
      expect(
        POLICY_PAGES[app].map((page: { path: string }) => page.path),
      ).toEqual(POLICY_PAGE_PATHS[app]);
    }

    expect(POLICY_PAGE_PATHS).toEqual({
      admin: ["/pdf", "/mobilize/locations"],
      donor: ["/checkout"],
      missionary: [],
    });
  });

  it.each([
    ["admin", "apps/admin/app/layout.tsx"],
    ["donor", "apps/donor/app/layout.tsx"],
  ])(
    "the %s layout wraps every page in the boundary with its list",
    (app, file) => {
      const source = readFileSync(path.join(ROOT, file), "utf-8");

      const opening = source.match(
        /<DocumentPolicyBoundary\s+pages=\{POLICY_PAGE_PATHS\.(\w+)\}\s*>/g,
      );

      expect(opening).toHaveLength(1);
      expect(opening?.[0]).toContain(`POLICY_PAGE_PATHS.${app}}`);
      expect(source).toContain(
        'import { POLICY_PAGE_PATHS } from "@asym/auth/policy-pages";',
      );
    },
  );
});
