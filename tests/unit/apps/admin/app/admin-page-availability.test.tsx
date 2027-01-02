// @vitest-environment jsdom

import { existsSync } from "node:fs";
import path from "node:path";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { ComponentType } from "react";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { STAFF_PERSONAS } from "../../../../fixtures/staff-personas";

interface Workspace {
  role: string;
  capabilities: readonly string[];
}

const workspace: Workspace = {
  role: STAFF_PERSONAS.tenant_admin.role,
  capabilities: STAFF_PERSONAS.tenant_admin.capabilities,
};

function signInAs({ role, capabilities }: Workspace) {
  workspace.role = role;
  workspace.capabilities = capabilities;
}

const NO_AGENTS = {
  canConnect: false,
  programAddress: null,
  rightsToGive: [],
  agents: [],
  next: null,
};

const noAgents = () => Response.json(NO_AGENTS);

let readAgents = noAgents;

let agentReads = 0;

function renderSettings() {
  const user = { id: "user-1", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/admin/agents") {
      agentReads += 1;

      return readAgents();
    }

    if (url !== "/api/auth/session") {
      throw new Error(`Unexpected request ${url}`);
    }

    return Response.json({ user });
  });

  const initialState = createMCBootstrapState({
    ...workspace,
    userId: user.id,
    email: user.email,
    tenantId: "tenant-1",
  });

  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MCProvider initialState={initialState}>
        <AdminPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

let AdminPage: ComponentType;

const ADMIN_APP = path.join(
  import.meta.dirname,
  "../../../../../apps/admin/app",
);

beforeAll(async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
  AdminPage = (
    await import("../../../../../apps/admin/app/(app)/settings/page-client")
  ).default;
}, 20_000);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signInAs(STAFF_PERSONAS.tenant_admin);
  readAgents = noAgents;
  agentReads = 0;
});

/** The admin page file an href renders, Web Studio's catch-all included. */
function routeExists(href: string) {
  if (href.startsWith("/web-studio")) {
    return existsSync(
      path.join(ADMIN_APP, "(payload)/web-studio/[[...segments]]/page.tsx"),
    );
  }

  return existsSync(path.join(ADMIN_APP, "(app)", href.slice(1), "page.tsx"));
}

test("links only to administration pages that exist", () => {
  renderSettings();
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/settings/teams",
    "/settings/security",
    "/settings/starting-guide",
    "/settings/resource-library",
    "/settings/support-access",
    "/settings/integrations/resend",
    "/settings/payments",
    "/settings/funds",
    "/settings/approval-policy",
    "/settings/expenses",
    "/settings/sites",
  ]);

  for (const link of links) {
    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith("/mc/"), href).toBe(false);
    expect(href === "/admin" || href.startsWith("/admin/"), href).toBe(false);
    expect(routeExists(href), href).toBe(true);
  }

  expect(
    screen.getByRole("link", { name: /^members/i }).getAttribute("href"),
  ).toBe("/settings/teams");
  expect(screen.queryByRole("link", { name: /^eve/i })).toBeNull();

  for (const link of links) {
    expect(link.getAttribute("href"), "ADR-0241").not.toBe("/settings/eve");
  }

  expect(
    screen.getByRole("link", { name: /email delivery/i }).getAttribute("href"),
  ).toBe("/settings/integrations/resend");
});

test("shows no unavailable controls or invented service health", () => {
  renderSettings();
  expect(screen.queryByRole("button", { name: "Audit Logs" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Security Scan" })).toBeNull();
  expect(screen.queryByText("Operational")).toBeNull();
  expect(screen.queryByText(/Postmark/)).toBeNull();
});

test("lists Eve for nobody and offers Members, read-only there, to all live staff", () => {
  signInAs(STAFF_PERSONAS.finance);
  renderSettings();
  expect(screen.queryByRole("link", { name: /^eve/i })).toBeNull();
  expect(
    screen.getByRole("link", { name: /^members/i }).getAttribute("href"),
  ).toBe("/settings/teams");
  expect(screen.queryByRole("link", { name: /email delivery/i })).toBeNull();
  expect(screen.queryByRole("link", { name: /payment accounts/i })).toBeNull();
  expect(screen.queryByRole("link", { name: /support access/i })).toBeNull();
});

test("lists Sites under Public identity only for an assignment that holds sites.manage (AL-2676 WP3b part 3)", () => {
  workspace.capabilities = ["admin.dashboard.access", "sites.manage"];
  renderSettings();
  const identity = screen.getByRole("region", { name: "Public identity" });
  const link = within(identity).getByRole("link", { name: /^sites/i });
  expect(link.getAttribute("href")).toBe("/settings/sites");
  expect(routeExists("/settings/sites")).toBe(true);
  cleanup();
  vi.unstubAllGlobals();

  workspace.capabilities = ["admin.dashboard.access"];
  renderSettings();
  expect(screen.queryByRole("region", { name: "Public identity" })).toBeNull();
  expect(screen.queryByRole("link", { name: /^sites/i })).toBeNull();
  cleanup();
  vi.unstubAllGlobals();

  signInAs(STAFF_PERSONAS.finance);
  renderSettings();
  expect(screen.queryByRole("link", { name: /^sites/i })).toBeNull();
});

test("offers Security to all staff, because clearance doesn't follow from an administrator role (AL-2687)", () => {
  signInAs(STAFF_PERSONAS.member_care);
  renderSettings();
  expect(
    screen.getByRole("link", { name: /^security/i }).getAttribute("href"),
  ).toBe("/settings/security");
  expect(routeExists("/settings/security")).toBe(true);
});

test("sets the sections side by side on wide screens instead of one narrow column", () => {
  renderSettings();
  const people = screen.getByRole("region", { name: "People and access" });
  const layout = people.parentElement?.className.split(" ");
  expect(layout).toContain("xl:grid-cols-2");
  // Narrower screens keep a readable single column.
  expect(layout).toContain("max-xl:max-w-3xl");
});

test("lists Funds under Giving only for an assignment that holds contributions.manage_settings (AL-2681)", () => {
  workspace.capabilities = [
    "admin.dashboard.access",
    "contributions.manage_settings",
  ];
  renderSettings();
  const giving = screen.getByRole("region", { name: "Giving" });
  const link = within(giving).getByRole("link", { name: /^funds/i });
  expect(link.getAttribute("href")).toBe("/settings/funds");
  expect(routeExists("/settings/funds")).toBe(true);
  cleanup();
  vi.unstubAllGlobals();

  signInAs(STAFF_PERSONAS.finance);
  renderSettings();
  expect(screen.queryByRole("region", { name: "Giving" })).toBeNull();
  expect(screen.queryByRole("link", { name: /^funds/i })).toBeNull();
});

test.each([
  [
    "programs can connect",
    () => Response.json({ ...NO_AGENTS, canConnect: true }),
  ],
  [
    "it can't be read, because agents must stay stoppable",
    () => new Response("", { status: 503 }),
  ],
])("lists Agents when %s (AL-2310)", async (_name, answer) => {
  readAgents = answer;
  renderSettings();
  const link = await screen.findByRole("link", { name: /^agents/i });
  expect(link.getAttribute("href")).toBe("/settings/agents");
  expect(routeExists("/settings/agents")).toBe(true);
});

test("lists no Agents while none exists and programs can't connect, and asks only for an administrator (AL-2310)", async () => {
  renderSettings();
  await vi.waitFor(() => expect(agentReads).toBe(1));
  expect(screen.queryByRole("link", { name: /^agents/i })).toBeNull();
  cleanup();
  vi.unstubAllGlobals();

  signInAs(STAFF_PERSONAS.finance);
  renderSettings();
  expect(screen.queryByRole("link", { name: /^agents/i })).toBeNull();
  expect(agentReads).toBe(1);
});
