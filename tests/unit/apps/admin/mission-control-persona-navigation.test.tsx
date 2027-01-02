// @vitest-environment jsdom

import {
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
  UNREVIEWED_WORKERS_COUNT_QUERY_KEY,
} from "@asym/database/hooks";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { MCShell } from "../../../../apps/admin/app/mc-shell";
import { MissionControlHome } from "../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

import type { StaffPersonaName } from "../../../fixtures/staff-personas";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "mission-control",
};

const NO_FUNDS = {
  completeness: { complete: true, donationLimit: 50_000, includedGiftCount: 0 },
  filters: { dateFrom: null, dateTo: null },
  funds: [],
};

function sessionState(name: StaffPersonaName) {
  const { role, capabilities, tenantId } = STAFF_PERSONAS[name];

  return createMCBootstrapState({
    role,
    capabilities,
    userId: "staff",
    tenantId,
    tenant: { id: tenantId, name: "Give Hope", slug: "give-hope" },
  });
}

function mount(name: StaffPersonaName, ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { enabled: false, retry: false } },
  });

  client.setQueryData(UNREVIEWED_WORKERS_COUNT_QUERY_KEY, 0);
  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    groups: [],
    items: [],
  });

  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <AppRouterContext value={router}>
          <PathnameContext value={location.pathname}>
            {children}
          </PathnameContext>
        </AppRouterContext>
      </QueryClientProvider>
    ),
  });
}

const mountShell = (name: StaffPersonaName) =>
  mount(
    name,
    <MCShell initialState={sessionState(name)}>
      <h1>Content</h1>
    </MCShell>,
  );

const mountHome = (name: StaffPersonaName) =>
  mount(
    name,
    <MCProvider initialState={sessionState(name)}>
      <MissionControlHome />
    </MCProvider>,
  );

const hrefsIn = (root: ParentNode) =>
  [...root.querySelectorAll("a")].map((link) => link.getAttribute("href"));

beforeEach(() => {
  history.replaceState(null, "", "/account");
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(
      url === "/api/admin/organization-funds/summary"
        ? NO_FUNDS
        : { user: { id: "staff", email: "staff@example.test" } },
    ),
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

const STAFF_SIDEBAR = [
  "Home",
  "CRM",
  "Workers",
  "Contributions",
  "Reports",
  "Ministry Updates",
  "Mobilize",
  "Web Studio",
  "Tasks",
  "Support Hub",
  "Events",
  "Workflow runs",
];

const ADMIN_SIDEBAR = [
  "Home",
  "CRM",
  "Workers",
  "Contributions",
  "Reports",
  "Ministry Updates",
  "Mobilize",
  "Web Studio",
  "Email Studio",
  "PDF Studio",
  "Tasks",
  "Support Hub",
  "Events",
  "Automations",
  "Administration",
];

const withAccounting = (titles: string[]) =>
  titles.toSpliced(
    titles.indexOf("Contributions") + 1,
    0,
    "Accounting",
    "Field Accounts",
  );

const withCare = (titles: string[]) =>
  titles.toSpliced(titles.indexOf("Ministry Updates") + 1, 0, "Member Care");

const SIDEBARS: [StaffPersonaName, string[]][] = [
  ["finance", withAccounting(STAFF_SIDEBAR)],
  ["mobilizer", STAFF_SIDEBAR],
  ["development", STAFF_SIDEBAR],
  ["hr", STAFF_SIDEBAR],
  ["member_care", withCare(STAFF_SIDEBAR)],
  ["tenant_admin", withAccounting(ADMIN_SIDEBAR)],
  ["member_care_tenant_admin", withCare(withAccounting(ADMIN_SIDEBAR))],
];

describe("Mission Control sidebar for each staff session", () => {
  it.each(SIDEBARS)("shows %s the modules it can open", (name, expected) => {
    const view = mountShell(name);

    const titles = [
      ...view.container.querySelectorAll(
        'ul[data-sidebar="menu"][aria-label] > li > a',
      ),
    ].map((link) => link.textContent);

    expect(titles).toEqual(expected);
  });

  it("never leads finance to an administrator's page or to Member Care", () => {
    const hrefs = hrefsIn(mountShell("finance").container);

    for (const href of [
      "/automations",
      "/care",
      "/email",
      "/pdf",
      "/crm/imports",
      "/settings",
      "/settings/teams",
      "/settings/payments",
      "/settings/funds",
      "/settings/approval-policy",
      "/settings/sites",
      "/settings/integrations/resend",
    ]) {
      expect(hrefs, href).not.toContain(href);
    }
  });

  it("links staff straight to Workflow runs, marked current there, with no way into the administrator's rules", () => {
    history.replaceState(null, "", "/workflows");
    const view = mountShell("mobilizer");

    const runs = within(view.getByRole("list", { name: "Tools" })).getByRole(
      "link",
      { name: "Workflow runs" },
    );

    expect(runs.getAttribute("href")).toBe("/workflows");
    expect(runs.getAttribute("aria-current")).toBe("page");

    const trail = view.getByRole("navigation", { name: /breadcrumb/i });
    expect(trail.textContent).toContain("Automations");
    expect(hrefsIn(view.container)).not.toContain("/automations");
  });

  it("keeps the Automations breadcrumb a link for an administrator", () => {
    history.replaceState(null, "", "/workflows");
    const view = mountShell("tenant_admin");
    const trail = view.getByRole("navigation", { name: /breadcrumb/i });

    expect(
      within(trail)
        .getByRole("link", { name: "Automations" })
        .getAttribute("href"),
    ).toBe("/automations");
  });
});

describe("Mission Control search for each staff session", () => {
  async function results(name: StaffPersonaName) {
    const view = mountShell(name);

    const trigger = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(trigger);
    fireEvent.click(trigger);
    await view.findByRole("combobox");

    return view.getAllByRole("option").map((option) => option.textContent);
  }

  it("finds finance its giving pages and none it would be refused", async () => {
    await expect(results("finance")).resolves.toEqual([
      "Home",
      "CRM",
      "CRM › People",
      "CRM › Churches",
      "CRM › Organizations",
      "CRM › Households",
      "CRM › Tasks",
      "CRM › Notes",
      "CRM › Relationships",
      "CRM › Duplicates",
      "Workers",
      "Contributions",
      "Accounting",
      "Field Accounts",
      "Reports",
      "Ministry Updates",
      "Ministry Updates › Org updates",
      "Mobilize",
      "Mobilize › Locations",
      "Web Studio",
      "Tasks",
      "Support Hub",
      "Support Hub › Tickets",
      "Support Hub › Reports",
      "Support Hub › Settings",
      "Events",
      "Workflow runs",
    ]);
  });

  it("finds member care its care pages too", async () => {
    const found = await results("member_care");
    expect(found).toEqual(
      expect.arrayContaining([
        "Member Care",
        "Member Care › Directory",
        "Member Care › Rules",
        "Support Hub",
        "Contributions",
        "Reports",
      ]),
    );
    expect(found.filter((title) => title?.startsWith("Admin"))).toEqual([]);
  });
});

describe("Mission Control profile menu for each staff session", () => {
  it.each([
    ["finance", ["Account", "Worker identity access", "About"]],
    ["member_care", ["Account", "Worker identity access", "About"]],
    [
      "tenant_admin",
      [
        "Account",
        "Worker identity access",
        "Administration",
        "Members",
        "About",
      ],
    ],
  ] as const)("offers %s its own shortcuts", async (name, expected) => {
    const view = mountShell(name);
    fireEvent.click(view.getByRole("button", { name: "Open profile menu" }));
    await view.findByRole("menuitem", { name: "About" });
    expect(
      view
        .getByRole("menuitem", { name: "Worker identity access" })
        .getAttribute("href"),
    ).toBe("/settings/security");

    expect(
      view
        .getAllByRole("menuitem")
        .filter((item) => item.hasAttribute("href"))
        .map((item) => item.textContent?.trim()),
    ).toEqual(expected);
  });
});

const STAFF_MODULES = [
  "CRM",
  "Contributions",
  "Reports",
  "Ministry Updates",
  "Mobilize",
  "Web Studio",
  "Tasks",
  "Support Hub",
];

const ADMIN_MODULES = [
  "CRM",
  "Contributions",
  "Reports",
  "Ministry Updates",
  "Mobilize",
  "Web Studio",
  "Email Studio",
  "PDF Studio",
  "Tasks",
  "Support Hub",
  "Automations",
  "Administration",
];

describe("Home for each staff session", () => {
  it.each<[StaffPersonaName, string[], string]>([
    [
      "finance",
      STAFF_MODULES,
      "You can open 8 of 15 modules. 2 are not set up yet. 5 are not part of your role.",
    ],
    [
      "mobilizer",
      STAFF_MODULES,
      "You can open 8 of 15 modules. 2 are not set up yet. 5 are not part of your role.",
    ],
    [
      "development",
      STAFF_MODULES,
      "You can open 8 of 15 modules. 2 are not set up yet. 5 are not part of your role.",
    ],
    [
      "hr",
      STAFF_MODULES,
      "You can open 8 of 15 modules. 2 are not set up yet. 5 are not part of your role.",
    ],
    [
      "member_care",
      withCare(STAFF_MODULES),
      "You can open 9 of 15 modules. 2 are not set up yet. 4 are not part of your role.",
    ],
    [
      "tenant_admin",
      ADMIN_MODULES,
      "You can open 12 of 15 modules. 2 are not set up yet. 1 is not part of your role.",
    ],
    [
      "member_care_tenant_admin",
      withCare(ADMIN_MODULES),
      "You can open 13 of 15 modules. 2 are not set up yet.",
    ],
  ])("lists and counts the modules %s can open", (name, modules, count) => {
    const view = mountHome(name);

    const listed = within(view.getByRole("list", { name: "Workspace modules" }))
      .getAllByRole("link", { name: /^Open / })
      .map((link) => link.getAttribute("aria-label")?.replace("Open ", ""));

    expect(listed).toEqual(modules);
    expect(view.getByText(/^You can open/).textContent).toBe(count);
  });

  it.each<[StaffPersonaName, string[]]>([
    ["finance", ["/contributions", "/reports", "/crm", "/crm/notes"]],
    ["member_care", ["/care", "/care/directory", "/crm", "/crm/notes"]],
    ["mobilizer", ["/crm", "/crm/notes", "/crm/relationships", "/web-studio"]],
    ["tenant_admin", ["/crm", "/contributions", "/reports", "/settings"]],
  ])("starts %s with the work its capabilities single out", (name, hrefs) => {
    const view = mountHome(name);

    expect(
      hrefsIn(view.getByRole("region", { name: "Quick actions" })),
    ).toEqual(hrefs);
  });
});
