// @vitest-environment jsdom

import { DEMO_TENANT_ID } from "@asym/auth/constants";
import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import ReportsLoading from "../../../../../../../apps/admin/app/(app)/support/reports/loading";
import {
  supportPageLabel,
  SupportSettingsSideNav,
  SupportSubNav,
} from "../../../../../../../apps/admin/features/support-hub/components/workspace/SupportSubNav";

const route = { pathname: "/support/settings/inbox" };

function renderNav(nav: React.ReactElement) {
  return render(
    <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
      <PathnameContext value={route.pathname}>{nav}</PathnameContext>
    </AppRouterContext>,
  );
}

afterEach(() => {
  cleanup();
  route.pathname = "/support/settings/inbox";
});

describe("Support settings navigation", () => {
  it("names inbox rules without changing the automations URL", () => {
    route.pathname = "/support/settings/automations";
    renderNav(<SupportSettingsSideNav />);
    const rules = screen.getByRole("link", { name: "Inbox rules" });
    expect(rules.getAttribute("href")).toBe("/support/settings/automations");
    expect(rules.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("link", { name: "Automations" })).toBeNull();
  });

  it("links tickets and keeps nested tickets active without selecting Inbox", () => {
    route.pathname = "/support/tickets/new";
    renderNav(<SupportSubNav section="tickets" />);
    const tickets = screen.getByRole("link", { name: "Tickets" });
    expect(tickets.getAttribute("href")).toBe("/support/tickets");
    expect(tickets.getAttribute("aria-current")).toBe("page");
    expect(
      screen.getByRole("link", { name: "Inbox" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("keeps the selected report and filter placeholder without assuming a totals or chart grid", () => {
    route.pathname = "/support/reports/agents";
    renderNav(<ReportsLoading />);
    const reports = screen.getByRole("navigation", { name: "Reports" });
    expect(
      within(reports)
        .getByRole("link", { name: "Agents" })
        .getAttribute("aria-current"),
    ).toBe("page");
    const loading = screen.getByRole("status", { name: "Loading report" });
    expect(loading.querySelector('[data-slot="skeleton"]')).toBeTruthy();
    expect(loading.querySelector(".grid")).toBeNull();
  });

  it("keeps Reports active on every report and names Assignment rules", () => {
    route.pathname = "/support/reports/agents";
    renderNav(<SupportSubNav section="reports" />);
    expect(
      screen
        .getByRole("link", { name: "Reports" })
        .getAttribute("aria-current"),
    ).toBe("page");
    cleanup();
    renderNav(<SupportSettingsSideNav />);
    expect(screen.getByRole("link", { name: "Assignment rules" })).toBeTruthy();
  });

  it("names each page once: the inbox page by its title, under Routing", () => {
    renderNav(<SupportSettingsSideNav />);
    // "Inbox" stays the name of the top tab only.
    expect(screen.queryByText("Inbox", { exact: true })).toBeNull();
    expect(screen.getByText("Routing")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Inbox identity" }).getAttribute("href"),
    ).toBe("/support/settings/inbox");
  });

  it("names the SLA page as its page heading and card name it: SLA policies", () => {
    renderNav(<SupportSettingsSideNav />);
    expect(
      screen.getByRole("link", { name: "SLA policies" }).getAttribute("href"),
    ).toBe("/support/settings/sla");
    expect(screen.queryByRole("link", { name: "SLA" })).toBeNull();
  });

  it("names the message report by what it shows, not after the Inbox tab", () => {
    renderNav(<SupportSubNav section="reports" />);
    // "Inbox" is the top tab only, not also a report.
    expect(screen.getAllByText("Inbox", { exact: true })).toHaveLength(1);
    expect(
      screen.getAllByText("Messages", { exact: true }).length,
    ).toBeGreaterThan(0);
  });

  it.each([
    ["reports", "Support report"],
    ["settings", "Support settings page"],
  ] as const)(
    "names the mobile %s picker when Labels is selected",
    (section, name) => {
      route.pathname = `/support/${section}/labels`;
      renderNav(<SupportSubNav section={section} />);
      const picker = screen.getByRole("combobox", { name });
      expect(within(picker).getByText("Labels")).toBeTruthy();
    },
  );

  it.each([
    ["", "Set up your Support email"],
    ["/00000000-0000-4000-8000-00000000a001", "Set up your Support email"],
    ["/00000000-0000-4000-8000-00000000a001/settings", "Email settings"],
  ])(
    "titles the address page%s and keeps Inbox identity marked",
    (part, title) => {
      route.pathname = `/support/settings/inbox/address${part}`;
      expect(supportPageLabel(route.pathname)).toBe(title);

      renderNav(<SupportSettingsSideNav />);
      expect(
        screen
          .getByRole("link", { name: "Inbox identity" })
          .getAttribute("aria-current"),
      ).toBe("true");
      expect(
        screen
          .getAllByRole("link")
          .filter((link) => link.hasAttribute("aria-current")),
      ).toHaveLength(1);

      cleanup();
      renderNav(<SupportSubNav section="settings" />);

      const picker = screen.getByRole("combobox", {
        name: "Support settings page",
      });

      expect(within(picker).getByText("Inbox identity")).toBeTruthy();
    },
  );

  it("draws the report tabs lighter than the section strip: muted until current", () => {
    route.pathname = "/support/reports/overview";
    renderNav(<SupportSubNav section="reports" />);
    const reports = screen.getByRole("navigation", { name: "Reports" });
    const overview = within(reports).getByRole("link", { name: "Overview" });
    const agents = within(reports).getByRole("link", { name: "Agents" });
    expect(overview.getAttribute("aria-current")).toBe("page");
    expect(overview.className).not.toContain("text-muted-foreground");
    expect(agents.className.split(" ")).toEqual(
      expect.arrayContaining([
        "text-muted-foreground",
        "hover:text-foreground",
      ]),
    );
  });

  it.each([
    ["overview", "Reports overview"],
    ["inbox", "Messages"],
    ["agents", "Agents"],
    ["labels", "Labels"],
    ["teams", "Teams"],
  ])("keeps the %s report heading while the page loads", (leaf, title) => {
    route.pathname = `/${DEMO_TENANT_ID}/support/reports/${leaf}`;
    renderNav(<ReportsLoading />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(title);
  });

  it("draws the section strip as the shared line tabs, current section marked", () => {
    renderNav(<SupportSubNav section="settings" />);
    const nav = screen.getByRole("navigation", { name: "Support Hub section" });
    expect(nav.getAttribute("data-slot")).toBe("nav-tabs");
    const settings = within(nav).getByRole("link", { name: "Settings" });
    expect(settings.getAttribute("aria-current")).toBe("page");
    expect(settings.getAttribute("data-slot")).toBe("nav-tabs-link");
    expect(
      within(nav)
        .getByRole("link", { name: "Inbox" })
        .hasAttribute("aria-current"),
    ).toBe(false);
  });
});
