// @vitest-environment jsdom

import { QueryProvider } from "@asym/database/providers";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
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

import { renderToString } from "react-dom/server";

import { MCShell } from "../../../../apps/admin/app/mc-shell";

import { useRef } from "react";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { useStudioFullscreen } from "../../../../apps/admin/components/studio/shell-navigation-guard";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

import type {
  StaffPersona,
  StaffPersonaName,
} from "../../../fixtures/staff-personas";

interface ShellState {
  persona: StaffPersona;
  pathname: string;
  tenantName: string;
}

const shellState: ShellState = {
  persona: STAFF_PERSONAS.tenant_admin,
  pathname: "/feed",
  tenantName: "Give Hope",
};

function initialState() {
  return createMCBootstrapState({
    role: shellState.persona.role,
    capabilities: shellState.persona.capabilities,
    tenant: { id: "t1", name: shellState.tenantName, slug: "give-hope" },
  });
}

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "mission-control",
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <AppRouterContext value={router}>
        <PathnameContext value={shellState.pathname}>
          <MCShell initialState={initialState()}>{children}</MCShell>
        </PathnameContext>
      </AppRouterContext>
    </QueryProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/admin/member-care/emergency-access/reviews") {
      return Response.json({ reviews: [] });
    }

    if (url !== "/api/auth/session") {
      throw new Error(`Unexpected request ${url}`);
    }

    return Response.json({
      user: { id: "staff", email: "staff@example.test" },
    });
  });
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  shellState.persona = STAFF_PERSONAS.tenant_admin;
  shellState.pathname = "/feed";
  shellState.tenantName = "Give Hope";
});

function FullscreenEditor({ active }: { active: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useStudioFullscreen(active, root);

  return (
    <div ref={root}>
      <h1>Studio editor</h1>
    </div>
  );
}

describe("Mission Control composed navigation names", () => {
  it("shows the signed-in address while retaining the profile email for staff operations", async () => {
    const state = createMCBootstrapState({
      userId: "staff",
      tenantId: "t1",
      firstName: "Jordan",
      email: "profile@example.test",
      signInEmail: "staff@example.test",
    });

    const view = render(
      <AppRouterContext value={router}>
        <PathnameContext value={shellState.pathname}>
          <MCShell initialState={state}>Home</MCShell>
        </PathnameContext>
      </AppRouterContext>,
    );

    fireEvent.click(view.getByRole("button", { name: "J Open profile menu" }));
    const menu = await view.findByRole("menu");
    expect(menu.textContent).toContain("staff@example.test");
    expect(menu.textContent).not.toContain("profile@example.test");
    expect(state.user?.email).toBe("profile@example.test");
  });

  it("lets staff skip repeated navigation and reach the main route content", () => {
    const view = render(
      <Shell>
        <h1>CRM records</h1>
      </Shell>,
    );

    const main = view.getByRole("main", { name: "Mission Control workspace" });
    const skip = view.getByRole("link", { name: "Skip to main content" });
    expect(skip.getAttribute("href")).toBe(`#${main.id}`);
    expect(main.tabIndex).toBe(-1);
    expect(
      within(main).getByRole("heading", { name: "CRM records" }),
    ).toBeTruthy();
    expect(
      within(main).queryByRole("button", { name: "Toggle Sidebar" }),
    ).toBeNull();
  });

  it("FR-95: names the profile button with the initials it shows, and with its purpose alone while it shows none", () => {
    const view = render(
      <AppRouterContext value={router}>
        <PathnameContext value={shellState.pathname}>
          <MCShell
            initialState={createMCBootstrapState({
              role: "admin",
              userId: "staff",
              tenantId: "t1",
              email: "erin@example.test",
              firstName: "Erin",
              lastName: "Ellis",
              tenant: { id: "t1", name: "Give Hope", slug: "give-hope" },
            })}
          >
            <h1>Content</h1>
          </MCShell>
        </PathnameContext>
      </AppRouterContext>,
    );

    expect(
      view
        .getByRole("button", { name: "EE Open profile menu" })
        .hasAttribute("aria-label"),
    ).toBe(false);
    cleanup();
    render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );
    expect(
      screen.getByRole("button", { name: "Open profile menu" }),
    ).toBeTruthy();
  });

  it("renders header controls and a stable shortcut before hydration", () => {
    const html = renderToString(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(html).toContain("Search pages in Mission Control");
    expect(html).toContain("Open profile menu");
    expect(html).toContain("Ctrl+K");
  });

  it("removes shell controls and their portals during fullscreen editing", async () => {
    const view = render(
      <Shell>
        <FullscreenEditor active={false} />
      </Shell>,
    );

    const entry = view.getAllByRole("button", { name: "Toggle Sidebar" })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);
    fireEvent.click(
      view.getByRole("button", { name: "Ministry Updates pages" }),
    );
    await view.findByRole("menu");
    view.rerender(
      <Shell>
        <FullscreenEditor active />
      </Shell>,
    );
    expect(view.queryByRole("menu")).toBeNull();
    expect(
      view.queryByRole("button", { name: "Open profile menu" }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: "Search pages in Mission Control" }),
    ).toBeNull();
    expect(view.getByRole("heading", { name: "Studio editor" })).toBeTruthy();
    view.rerender(
      <Shell>
        <FullscreenEditor active={false} />
      </Shell>,
    );
    expect(
      view.getByRole("button", { name: "Open profile menu" }),
    ).toBeTruthy();
  });

  it("opens a collapsed module's permitted pages in a flyout", async () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const entry1 = view.getAllByRole("button", { name: "Toggle Sidebar" })[0];

    assert.isDefined(entry1);
    fireEvent.click(entry1);
    fireEvent.click(
      view.getByRole("button", { name: "Ministry Updates pages" }),
    );
    const menu = await view.findByRole("menu");
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Org updates" })
        .getAttribute("href"),
    ).toBe("/feed/org-updates");
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Ministry Updates" })
        .getAttribute("href"),
    ).toBe("/feed");
  });

  it("opens newly active groups and names manual collapse truthfully", () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    shellState.pathname = "/crm/notes";
    view.rerender(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );
    const toggle = view.getByRole("button", { name: "Hide CRM pages" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(
      view
        .getByRole("button", { name: "Show CRM pages" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it.each(["Contributions", "CRM", "Moderation", /Give Hope/])(
    "closes the mobile sheet after navigating through %s",
    async (name) => {
      vi.stubGlobal("innerWidth", 390);

      const view = render(
        <Shell>
          <h1>Content</h1>
        </Shell>,
      );

      fireEvent.click(view.getByRole("button", { name: "Toggle Sidebar" }));
      const sheet = await view.findByRole("dialog", { name: "Sidebar" });
      fireEvent.click(
        within(sheet).getByRole("link", {
          name,
        }),
      );
      await waitFor(() =>
        expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull(),
      );
    },
  );

  it("uses the product name when the tenant name is empty or whitespace", () => {
    shellState.tenantName = "   ";

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    // One line, not "Mission Control / Mission Control".
    expect(view.getAllByText("Mission Control")).toHaveLength(1);
  });

  it("keeps the rendered submenu links named by their parent content", () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(
      view.getByRole("link", { name: "Moderation" }).getAttribute("href"),
    ).toBe("/feed");
    expect(
      view.getByRole("link", { name: "Org updates" }).getAttribute("href"),
    ).toBe("/feed/org-updates");
  });

  it("keeps sidebar menus valid lists, including collapsible groups", () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const menus = view.container.querySelectorAll(
      '[data-sidebar="menu"], [data-sidebar="menu-sub"]',
    );

    expect(menus.length).toBeGreaterThan(0);

    for (const menu of menus) {
      for (const child of menu.children) {
        // axe "list"/"listitem": a ul may only contain li (or script/template).
        expect(child.tagName).toBe("LI");
      }
    }
  });

  it("offers only working header controls", () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    // The language, activity and notification menus were demo content
    // (ADR-0027: the bell was hard-coded presentation, not notifications).
    for (const name of [
      "Change language",
      "Open activity",
      "Open notifications",
    ]) {
      expect(view.queryByRole("button", { name })).toBeNull();
    }

    expect(
      view.getByRole("button", { name: "Open profile menu" }),
    ).toBeTruthy();
    expect(view.queryByText("User Name")).toBeNull();
    expect(view.container.querySelector('img[src*="shadcnstudio"]')).toBeNull();
  });

  it.each<[StaffPersonaName, string[]]>([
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
    ["finance", ["Account", "Worker identity access", "About"]],
    ["mobilizer", ["Account", "Worker identity access", "About"]],
  ])(
    "offers %s only the profile shortcuts their sidebar shows",
    async (name, expected) => {
      shellState.persona = STAFF_PERSONAS[name];

      const view = render(
        <Shell>
          <h1>Content</h1>
        </Shell>,
      );

      fireEvent.click(view.getByRole("button", { name: "Open profile menu" }));
      await view.findByRole("menuitem", { name: "About" });

      const names = view
        .getAllByRole("menuitem")
        .filter((item) => item.hasAttribute("href"))
        .map((item) => item.textContent?.trim());

      expect(names).toEqual(expected);
    },
  );

  it.each(["tenant_admin", "finance", "mobilizer"] as const)(
    "offers %s their own account, outside the administration pages (N4)",
    async (name) => {
      shellState.persona = STAFF_PERSONAS[name];

      const view = render(
        <Shell>
          <h1>Content</h1>
        </Shell>,
      );

      fireEvent.click(view.getByRole("button", { name: "Open profile menu" }));
      const account = await view.findByRole("menuitem", { name: "Account" });
      expect(account.getAttribute("href")).toBe("/account");
    },
  );

  it.each(["tenant_admin", "member_care_tenant_admin"] as const)(
    "points %s profile menu shortcuts at /settings and /settings/teams",
    async (name) => {
      shellState.persona = STAFF_PERSONAS[name];

      const view = render(
        <Shell>
          <h1>Content</h1>
        </Shell>,
      );

      fireEvent.click(view.getByRole("button", { name: "Open profile menu" }));

      const administration = await view.findByRole("menuitem", {
        name: "Administration",
      });

      const members = view.getByRole("menuitem", { name: "Members" });
      expect(administration.getAttribute("href")).toBe("/settings");
      expect(members.getAttribute("href")).toBe("/settings/teams");

      const hrefs = view
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("href"))
        .filter((href): href is string => href !== null);

      expect(
        hrefs.filter((href) => href === "/admin" || href.startsWith("/admin/")),
      ).toEqual([]);
    },
  );

  it("opens the keyboard shortcuts from the profile menu, after About", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const trigger = view.getByRole("button", { name: "Open profile menu" });
    trigger.focus();
    fireEvent.click(trigger);

    const item = await view.findByRole("menuitem", {
      name: "Keyboard shortcuts",
    });

    const items = view.getAllByRole("menuitem");
    expect(items[items.indexOf(item) - 1]?.textContent).toBe("About");
    expect(item.getAttribute("aria-keyshortcuts")).toBe("Shift+?");
    expect(item.querySelector("kbd")?.textContent).toContain("Shift+?");

    fireEvent.click(item);

    const help = await view.findByRole("dialog", {
      name: "Keyboard shortcuts",
    });

    expect(within(help).getByText("Show keyboard shortcuts")).toBeTruthy();
    fireEvent.keyDown(help, { key: "Escape" });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("shows where the page sits with breadcrumbs", () => {
    shellState.pathname = "/crm/notes";

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const trail = view.getByRole("navigation", { name: /breadcrumb/i });
    expect(
      within(trail).getByRole("link", { name: "CRM" }).getAttribute("href"),
    ).toBe("/crm");
    expect(
      within(trail)
        .getByText("Notes")
        .closest("[aria-current]")
        ?.getAttribute("aria-current"),
    ).toBe("page");
  });

  it("names pages outside the sidebar in the breadcrumb", () => {
    shellState.pathname = "/help/about";

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const trail = view.getByRole("navigation", { name: /breadcrumb/i });
    expect(within(trail).getByText("About")).toBeTruthy();
  });

  it("names the account page in the breadcrumb (N4)", () => {
    shellState.pathname = "/account";

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const trail = view.getByRole("navigation", { name: /breadcrumb/i });
    expect(within(trail).getByText("Your account")).toBeTruthy();
  });

  it("marks the current page in the sidebar", () => {
    shellState.pathname = "/crm/notes";

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    const notes = view
      .getAllByRole("link", { name: "Notes" })
      .find((link) => link.closest('[data-sidebar="menu-sub"]'));

    expect(notes?.getAttribute("aria-current")).toBe("page");
  });

  it("lists only the destinations the viewer's role works in", () => {
    shellState.persona = STAFF_PERSONAS.finance;

    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(view.getByRole("link", { name: "Contributions" })).toBeTruthy();
    expect(view.getByRole("link", { name: "CRM" })).toBeTruthy();
    expect(view.queryByRole("link", { name: "Member Care" })).toBeNull();
    expect(view.queryByRole("link", { name: "Administration" })).toBeNull();
  });

  it("lists Member Care in the sidebar only when the signed-in context carries care.access", () => {
    const withoutCare = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(
      withoutCare.queryAllByRole("link", { name: "Member Care" }),
    ).toHaveLength(0);
    cleanup();

    shellState.persona = STAFF_PERSONAS.member_care_tenant_admin;

    const withCare = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(
      withCare.getAllByRole("link", { name: "Member Care" }).length,
    ).toBeGreaterThan(0);
  });

  it("names the organization from the tenant", () => {
    const view = render(
      <Shell>
        <h1>Content</h1>
      </Shell>,
    );

    expect(view.getAllByText("Give Hope").length).toBeGreaterThan(0);
    // The product name stays as the subtitle under a real tenant name.
    expect(view.getAllByText("Mission Control").length).toBeGreaterThan(0);
  });
});
