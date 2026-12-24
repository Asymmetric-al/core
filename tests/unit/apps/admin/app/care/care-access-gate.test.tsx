// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { adminSurfaceQueryKeys } from "@asym/database/query-keys";
import {
  getNavItemsByRole,
  getNavSectionsByRole,
} from "@asym/config/navigation";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import CareProfilePage from "../../../../../../apps/admin/app/(app)/care/directory/[id]/page-client";
import CareDirectoryPage from "../../../../../../apps/admin/app/(app)/care/directory/page-client";
import MemberCareDashboardPage from "../../../../../../apps/admin/app/(app)/care/page-client";
import CareSettingsPage from "../../../../../../apps/admin/app/(app)/care/settings/page-client";
import { MissionControlNavigationSearch } from "../../../../../../apps/admin/features/mission-control/components/navigation-search";
import { MissionControlHome } from "../../../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";

configure({ asyncUtilTimeout: 10_000 });

const dashboard = {
  personnel: [],
  personnelTotal: 0,
  activities: [],
  requirements: [],
  goals: [],
  lastContacts: {},
};

const careRead = vi.fn<(path: string) => Response>();
let client: QueryClient;

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

const profileParams = { id: "missionary-1" };

function renderWithBootstrap(
  ui: React.ReactNode,
  opts: { role: string; capabilities: string[] },
) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      if (url === "/api/auth/session") {
        return Response.json({
          user: { id: "user-1", email: "staff@example.test" },
        });
      }

      if (url === "/api/admin/workers/unreviewed-count") {
        return Response.json({ count: 0 });
      }

      if (url === "/api/admin/mission-control/needs-attention") {
        return Response.json({ groups: [], items: [] });
      }

      if (
        url === "/api/admin/member-care/dashboard" ||
        url === "/api/admin/member-care/directory/missionary-1"
      ) {
        return careRead(url);
      }

      if (url === "/api/admin/member-care/emergency-access/reviews") {
        return Response.json({ reviews: [] });
      }

      if (
        url === "/api/admin/member-care/directory/missionary-1/sealed-cases"
      ) {
        return Response.json({ cases: [], emergency: null });
      }
    }

    unexpected = new Error(`Unexpected request ${url}`);

    throw unexpected;
  });

  const initialState = createMCBootstrapState({
    userId: "user-1",
    tenantId: "tenant-1",
    email: "staff@example.test",
    firstName: "Staff",
    lastName: "User",
    role: opts.role,
    capabilities: opts.capabilities,
    tenant: { id: "tenant-1", name: "Test Org", slug: "test-org" },
  });

  return render(
    <QueryClientProvider client={client}>
      <AppRouterContext.Provider value={router}>
        <PathParamsContext.Provider value={profileParams}>
          <MCProvider initialState={initialState}>{ui}</MCProvider>
        </PathParamsContext.Provider>
      </AppRouterContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  careRead.mockImplementation((path: string) =>
    path === "/api/admin/member-care/dashboard"
      ? Response.json(dashboard)
      : Response.json(null, { status: 404 }),
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("Member Care capability-aware navigation and Home (W4b-R14)", () => {
  it("hides Care from development admin without care.access and shows Care to non-admin member_care worker", () => {
    const adminIds = getNavItemsByRole("admin", ["admin.dashboard.access"]).map(
      (item) => item.id,
    );

    expect(adminIds).not.toContain("care");

    const careWorkerIds = getNavSectionsByRole("staff", [
      "admin.dashboard.access",
      "care.access",
    ]).flatMap((group) => group.items.map((item) => item.id));

    expect(careWorkerIds).toContain("care");
  });

  it("gates navigation search results on care.access", async () => {
    const adminView = render(
      <MissionControlNavigationSearch
        role="admin"
        capabilities={["admin.dashboard.access"]}
        onNavigate={vi.fn<() => void>()}
      />,
    );

    const entry = adminView.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);

    const adminInput = await adminView.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    fireEvent.change(adminInput, { target: { value: "Member Care" } });
    expect(adminView.queryByRole("option", { name: /Member Care/ })).toBeNull();
    cleanup();

    const careView = render(
      <MissionControlNavigationSearch
        role="staff"
        capabilities={["admin.dashboard.access", "care.access"]}
        onNavigate={vi.fn<() => void>()}
      />,
    );

    const entry1 = careView.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry1);
    fireEvent.click(entry1);

    const careInput = await careView.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    fireEvent.change(careInput, { target: { value: "Member Care" } });
    await expect(
      careView.findByRole("option", { name: "Member Care" }),
    ).resolves.toBeTruthy();
  });

  it("hides Member Care tile and workflow for admin without care.access and shows them for staff with care.access", () => {
    renderWithBootstrap(<MissionControlHome />, {
      role: "admin",
      capabilities: ["admin.dashboard.access"],
    });

    const adminModules = screen.getByRole("list", {
      name: "Workspace modules",
    });

    expect(
      within(adminModules).queryByRole("link", { name: /Member Care/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: /Follow up on member care/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "View care directory" }),
    ).toBeNull();
    cleanup();

    renderWithBootstrap(<MissionControlHome />, {
      role: "staff",
      capabilities: ["admin.dashboard.access", "care.access"],
    });

    const staffModules = screen.getByRole("list", {
      name: "Workspace modules",
    });

    expect(
      within(staffModules).getByRole("link", { name: /Open Member Care/ }),
    ).toBeTruthy();
    const quick = within(screen.getByRole("region", { name: "Quick actions" }));
    expect(
      quick
        .getByRole("link", { name: "Follow up on member care" })
        .getAttribute("href"),
    ).toBe("/care");
    expect(
      quick
        .getByRole("link", { name: "View care directory" })
        .getAttribute("href"),
    ).toBe("/care/directory");
    expect(
      within(screen.getByRole("region", { name: "Common tasks" }))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/support", "/mobilize/locations"]);
  });
});

describe("Member Care pages no-access state (W4b-R14)", () => {
  const pages: [string, () => React.ReactNode][] = [
    ["/care", () => <MemberCareDashboardPage />],
    ["/care/directory", () => <CareDirectoryPage />],
    ["/care/directory/[id]", () => <CareProfilePage />],
    ["/care/settings", () => <CareSettingsPage />],
  ];

  it.each(pages)(
    "renders explicit no-access state on %s without care.access and makes zero care data queries",
    (_route, makePage) => {
      renderWithBootstrap(makePage(), {
        role: "admin",
        capabilities: ["admin.dashboard.access"],
      });

      const note = screen.getByRole("note");
      expect(note.textContent).toMatch(/Member Care/i);
      const homeLink = within(note).getByRole("link", { name: "Go to home" });
      expect(homeLink.getAttribute("href")).toBe("/");
      expect(
        screen.queryByText(/Check your connection and try again/i),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: /Try again/i })).toBeNull();
      expect(
        client.getQueryState(adminSurfaceQueryKeys.memberCareDashboard),
      ).toBeUndefined();
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: adminSurfaceQueryKeys.memberCareDetail }),
      ).toHaveLength(0);
      expect(careRead).not.toHaveBeenCalled();
    },
  );

  it("renders explicit no-access state on mid-session 403 error across dashboard, directory, and profile", async () => {
    const refusal = Response.json({ error: "Forbidden" }, { status: 403 });
    careRead
      .mockReturnValueOnce(refusal.clone())
      .mockReturnValueOnce(refusal.clone())
      .mockReturnValueOnce(refusal);
    renderWithBootstrap(<MemberCareDashboardPage />, {
      role: "staff",
      capabilities: ["admin.dashboard.access", "care.access"],
    });
    expect((await screen.findByRole("note")).textContent).toMatch(
      /Member Care/i,
    );
    expect(careRead).toHaveBeenLastCalledWith(
      "/api/admin/member-care/dashboard",
    );
    expect(
      screen.queryByText(/Check your connection and try again/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Try again/i })).toBeNull();
    cleanup();

    client.clear();
    renderWithBootstrap(<CareDirectoryPage />, {
      role: "staff",
      capabilities: ["admin.dashboard.access", "care.access"],
    });
    expect((await screen.findByRole("note")).textContent).toMatch(
      /Member Care/i,
    );
    expect(careRead).toHaveBeenLastCalledWith(
      "/api/admin/member-care/dashboard",
    );
    expect(
      screen.queryByText(/Check your connection and try again/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Try again/i })).toBeNull();
    cleanup();

    client.clear();
    renderWithBootstrap(<CareProfilePage />, {
      role: "staff",
      capabilities: ["admin.dashboard.access", "care.access"],
    });
    expect((await screen.findByRole("note")).textContent).toMatch(
      /Member Care/i,
    );
    expect(careRead).toHaveBeenLastCalledWith(
      "/api/admin/member-care/directory/missionary-1",
    );
    expect(
      screen.queryByText(/Check your connection and try again/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Try again/i })).toBeNull();
  });
});
