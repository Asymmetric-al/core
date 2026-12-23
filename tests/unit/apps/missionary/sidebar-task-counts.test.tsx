// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppSidebar } from "../../../../apps/missionary/components/app-sidebar";
import type { UserRole } from "../../../../apps/missionary/components/navigation-items";
import { SidebarProvider } from "../../../../packages/ui/components/shadcn/sidebar";

const COUNTS_PATH = "/api/missionary/tasks/counts";

const server = vi.hoisted(() => ({
  requested: new Array<string>(),
  counts: (): Response | Promise<Response> => Response.json({}),
}));

function countsAnswer(overdue: number) {
  return Response.json({
    by_status: {
      not_started: overdue,
      in_progress: 0,
      waiting: 0,
      completed: 0,
      deferred: 0,
    },
    overdue,
    due_today: 0,
    oldest_overdue: null,
  });
}

beforeEach(() => {
  server.requested.length = 0;
  vi.spyOn(console, "error").mockReturnValue();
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
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.split("?")[0] ?? "";
    server.requested.push(path);

    if (path === COUNTS_PATH) {
      return await server.counts();
    }

    if (path === "/api/follower-requests") {
      return Response.json({ requests: [] });
    }

    if (path === "/api/auth/session") {
      return Response.json({ error: "Signed out" }, { status: 401 });
    }

    return Response.json({ error: "Not served" }, { status: 500 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSidebar(role: UserRole = "missionary") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <PathnameContext value="/profile">
      <QueryClientProvider client={client}>
        <SidebarProvider defaultOpen>
          <AppSidebar role={role} />
        </SidebarProvider>
      </QueryClientProvider>
    </PathnameContext>,
  );
}

const settled = () =>
  waitFor(() => {
    expect(server.requested).toContain("/api/follower-requests");
    expect(server.requested).toContain(COUNTS_PATH);
  });

describe("the sidebar's overdue count", () => {
  it("comes from the task counts and never loads the Home snapshot", async () => {
    server.counts = () => countsAnswer(3);
    renderSidebar();
    await waitFor(() =>
      expect(server.requested).toContain("/api/follower-requests"),
    );
    expect(server.requested).not.toContain("/api/missionary/portal");
    await expect(
      screen.findByRole("link", { name: "Tasks, 3 overdue" }),
    ).resolves.toBeTruthy();
    expect(server.requested).not.toContain("/api/missionary/portal");
    expect(
      server.requested.filter((path) => path === COUNTS_PATH),
    ).toHaveLength(1);
  });

  it("shows nothing while the count is on its way and nothing when it fails", async () => {
    let fail!: (response: Response) => void;
    server.counts = () =>
      new Promise<Response>((resolve) => {
        fail = resolve;
      });
    renderSidebar();
    await settled();
    expect(screen.getByRole("link", { name: "Tasks" })).toBeTruthy();
    fail(Response.json({ error: "Broken" }, { status: 500 }));
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Tasks" })).toBeTruthy(),
    );
    expect(screen.queryByText(/overdue/)).toBeNull();
  });

  it("shows nothing when no task is overdue", async () => {
    server.counts = () => countsAnswer(0);
    renderSidebar();
    await settled();
    expect(screen.getByRole("link", { name: "Tasks" })).toBeTruthy();
    expect(screen.queryByText(/overdue/)).toBeNull();
  });

  it("asks nothing for a person who is not a missionary", async () => {
    renderSidebar("donor");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(server.requested).not.toContain(COUNTS_PATH);
    expect(server.requested).not.toContain("/api/missionary/portal");
  });
});
