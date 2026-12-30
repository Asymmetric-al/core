// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import path from "node:path";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppHeader } from "../../../../apps/missionary/components/app-header";
import { AppSidebar } from "../../../../apps/missionary/components/app-sidebar";
import { SidebarProvider } from "../../../../packages/ui/components/shadcn/sidebar";

function MobileWorkspace() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return (
    <QueryClientProvider client={client}>
      <PathnameContext value="/tasks">
        <SidebarProvider>
          <AppSidebar role="missionary" />
          <AppHeader title="Tasks" />
        </SidebarProvider>
      </PathnameContext>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (route: string) => {
    if (route === "/api/follower-requests?status=pending") {
      return Response.json({ requests: [] });
    }

    if (
      route === "/api/missionary/starting-guide/entry" ||
      route === "/api/missionary/resources/entry"
    ) {
      return Response.json({ state: "not_offered" });
    }

    if (route === "/api/missionary/support") {
      return Response.json({ state: "not_found" });
    }

    if (route === "/api/missionary/portal") {
      return Response.json({ error: "Portal unavailable" }, { status: 503 });
    }

    if (route === "/api/auth/session?profile=1") {
      return Response.json({
        user: { id: "user-jordan", email: "jordan@example.org" },
        profile: {
          id: "profile-jordan",
          user_id: "user-jordan",
          display_name: "Jordan Hale",
          first_name: "Jordan",
          last_name: "Hale",
          email: "jordan@example.org",
          avatar_url: null,
        },
      });
    }

    throw new Error(`Unexpected path ${route}`);
  });

  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("max-width"),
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
});

test("opens the actual missionary mobile sidebar with its named routes and restores focus after Escape", async () => {
  const view = render(<MobileWorkspace />);

  expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
  expect(view.queryByRole("link", { name: "Giving page" })).toBeNull();
  const trigger = view.getByRole("button", { name: "Toggle Sidebar" });
  trigger.focus();
  fireEvent.click(trigger);
  const sidebar = await view.findByRole("dialog", { name: "Sidebar" });
  expect(sidebar.getAttribute("data-mobile")).toBe("true");

  for (const [name, href] of [
    ["Partners", "/donors"],
    ["Tasks", "/tasks"],
    ["Giving page", "/profile"],
  ]) {
    expect(
      within(sidebar).getByRole("link", { name }).getAttribute("href"),
    ).toBe(href);
  }

  expect(
    within(sidebar)
      .getByRole("link", { name: "Tasks" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    within(sidebar)
      .getByRole("link", { name: "Giving page" })
      .hasAttribute("aria-current"),
  ).toBe(false);
  expect(within(sidebar).queryByRole("link", { name: "Wallet" })).toBeNull();
  fireEvent.keyDown(sidebar, { key: "Escape" });
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull(),
  );
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(view.queryByRole("link", { name: "Giving page" })).toBeNull();
});

test("shows the signed-in missionary instead of a placeholder identity", async () => {
  const view = render(<MobileWorkspace />);

  fireEvent.click(view.getByRole("button", { name: "Toggle Sidebar" }));
  const sidebar = await view.findByRole("dialog", { name: "Sidebar" });
  await expect(
    within(sidebar).findByRole("button", {
      name: "Account menu for JH Jordan Hale jordan@example.org",
    }),
  ).resolves.toBeTruthy();
  expect(within(sidebar).queryByText("User Name")).toBeNull();
  expect(
    within(sidebar).getByRole("navigation", { name: "Missionary workspace" }),
  ).toBeTruthy();
});

test("closes the mobile sheet once a destination is chosen", async () => {
  const view = render(<MobileWorkspace />);

  fireEvent.click(view.getByRole("button", { name: "Toggle Sidebar" }));
  const sidebar = await view.findByRole("dialog", { name: "Sidebar" });
  fireEvent.click(within(sidebar).getByRole("link", { name: "Partners" }));
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull(),
  );
});

test("names the organization the same way the donor app does", async () => {
  const { siteConfig } = await import("@asym/config/site-client");

  const view = render(<MobileWorkspace />);

  fireEvent.click(view.getByRole("button", { name: "Toggle Sidebar" }));
  const sidebar = await view.findByRole("dialog", { name: "Sidebar" });
  expect(within(sidebar).getByText(siteConfig.name)).toBeTruthy();
});

test("reads the brand name from the browser-safe site config", async () => {
  const { readFileSync } = await import("node:fs");

  const source = readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../../../apps/missionary/components/app-sidebar.tsx",
    ),
    "utf-8",
  );

  // The sidebar runs in the browser; "@asym/config/site" reads server-only
  // settings and crashes there.
  expect(source).toContain('from "@asym/config/site-client"');
  expect(source).not.toContain('from "@asym/config/site"');
});
