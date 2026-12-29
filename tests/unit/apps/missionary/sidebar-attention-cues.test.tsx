// @vitest-environment jsdom

import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { PENDING_FOLLOW_REQUESTS_QUERY_KEY } from "../../../../packages/database/hooks/missionary-portal";
import { AppHeader } from "../../../../apps/missionary/components/app-header";
import { AppSidebar } from "../../../../apps/missionary/components/app-sidebar";
import { SidebarProvider } from "../../../../packages/ui/components/shadcn/sidebar";

const counts = { followRequests: 4, overdue: 0 };
const screenSize = vi.hoisted(() => ({ phone: false }));

function Workspace({
  children,
  client: providedClient,
}: {
  children: React.ReactNode;
  client?: QueryClient;
}) {
  const client =
    providedClient ??
    new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

  if (!providedClient) {
    client.setQueryData(
      PENDING_FOLLOW_REQUESTS_QUERY_KEY,
      counts.followRequests,
    );
  }

  return (
    <PathnameContext value="/">
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </PathnameContext>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.startsWith("/api/missionary/tasks/counts?")) {
      return Response.json({
        by_status: {
          not_started: counts.overdue,
          in_progress: 0,
          waiting: 0,
          completed: 0,
          deferred: 0,
        },
        overdue: counts.overdue,
        due_today: 0,
        oldest_overdue: null,
      });
    }

    if (path !== "/api/auth/session?profile=1") {
      throw new Error(`Unexpected route ${path}`);
    }

    return Response.json({ error: "Signed out" }, { status: 401 });
  });
  counts.followRequests = 4;
  counts.overdue = 0;
  screenSize.phone = false;
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: screenSize.phone && media.includes("max-width"),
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
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

function renderSidebar({ open = true }: { open?: boolean } = {}) {
  return render(
    <Workspace>
      <SidebarProvider defaultOpen={open}>
        <AppSidebar role="missionary" />
        <AppHeader title="Home" />
      </SidebarProvider>
    </Workspace>,
  );
}

test.each([undefined, "/logo.png"])(
  "names the organization home link when the sidebar is collapsed (logo %s)",
  (tenantLogo) => {
    render(
      <Workspace>
        <SidebarProvider defaultOpen={false}>
          <AppSidebar
            role="missionary"
            tenantName="Chiang Mai Sending Society"
            tenantLogo={tenantLogo}
          />
        </SidebarProvider>
      </Workspace>,
    );
    expect(
      screen
        .getByRole("link", { name: "C Chiang Mai Sending Society home" })
        .getAttribute("href"),
    ).toBe("/");
  },
);

describe("sidebar attention counts say what they count", () => {
  it("shows what the Updates count means in the expanded sidebar", () => {
    renderSidebar();

    const link = screen.getByRole("link", {
      name: "Updates, 4 requests to follow you",
    });

    expect(link.getAttribute("href")).toBe("/feed");
    // The meaning is visible text, not only a screen-reader label.
    const cue = within(link).getByText("4 requests");
    expect(cue.closest(".sr-only")).toBeNull();
    expect(cue.getAttribute("aria-hidden")).toBe("true");
    expect(link.querySelector(".sr-only")).toBeNull();
  });

  it("uses the singular for one follow request", () => {
    counts.followRequests = 1;
    renderSidebar();

    const link = screen.getByRole("link", {
      name: "Updates, 1 request to follow you",
    });

    expect(within(link).getByText("1 request")).toBeTruthy();
  });

  it("says overdue beside the Tasks count", async () => {
    counts.overdue = 2;
    renderSidebar();
    const link = await screen.findByRole("link", { name: "Tasks, 2 overdue" });
    expect(within(link).getByText("2 overdue")).toBeTruthy();
  });

  it("leaves the plain name when nothing is waiting", () => {
    counts.followRequests = 0;
    renderSidebar();
    const link = screen.getByRole("link", { name: "Updates" });
    expect(within(link).queryByText(/request/)).toBeNull();
    expect(
      link
        .closest('[data-slot="sidebar-menu-item"]')
        ?.querySelector("[data-attention-dot]"),
    ).toBeNull();
  });

  it("marks the icon and names the count in the tooltip when collapsed to icons", async () => {
    renderSidebar({ open: false });
    expect(
      document
        .querySelector('[data-slot="sidebar"]')
        ?.getAttribute("data-collapsible"),
    ).toBe("icon");

    const link = screen.getByRole("link", {
      name: "Updates, 4 requests to follow you",
    });

    // A dot on the icon is the cue while labels are hidden. It sits on the
    // menu item, beside the link, so the link keeps one name.
    const dot = link
      .closest('[data-slot="sidebar-menu-item"]')
      ?.querySelector("[data-attention-dot]");

    expect(dot).toBeTruthy();
    expect(link.contains(dot ?? null)).toBe(false);
    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    expect(dot?.className).toContain("group-data-[collapsible=icon]:block");
    // The text cue is hidden with the label, so the tooltip carries it.
    fireEvent.focus(link);
    fireEvent.pointerEnter(link);
    fireEvent.mouseEnter(link);
    await expect(
      screen.findByText("Updates · 4 requests to follow you"),
    ).resolves.toBeTruthy();
  });

  it("shows the meaning in the mobile navigation drawer", async () => {
    screenSize.phone = true;
    vi.stubGlobal("innerWidth", 390);
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    const drawer = await screen.findByRole("dialog", { name: "Sidebar" });

    const link = within(drawer).getByRole("link", {
      name: "Updates, 4 requests to follow you",
    });

    expect(within(link).getByText("4 requests")).toBeTruthy();
  });

  it("hides the follow-request cue when a refresh fails and restores it on recovery (REQ28-Q08)", async () => {
    let requestsStatus = 503;

    vi.stubGlobal("fetch", async (path: string) => {
      if (path.startsWith("/api/missionary/tasks/counts?")) {
        return Response.json({
          by_status: {
            not_started: 0,
            in_progress: 0,
            waiting: 0,
            completed: 0,
            deferred: 0,
          },
          overdue: 0,
          due_today: 0,
          oldest_overdue: null,
        });
      }

      if (path === "/api/follower-requests?status=pending") {
        return requestsStatus === 200
          ? Response.json({ requests: [{ id: "req-1" }] })
          : Response.json({ error: "unavailable" }, { status: requestsStatus });
      }

      if (path === "/api/auth/session?profile=1") {
        return Response.json({ error: "Signed out" }, { status: 401 });
      }

      throw new Error(`Unexpected route ${path}`);
    });

    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

    client.setQueryData(PENDING_FOLLOW_REQUESTS_QUERY_KEY, 4);

    render(
      <Workspace client={client}>
        <SidebarProvider defaultOpen>
          <AppSidebar role="missionary" />
          <AppHeader title="Home" />
        </SidebarProvider>
      </Workspace>,
    );

    expect(
      screen.getByRole("link", { name: "Updates, 4 requests to follow you" }),
    ).toBeTruthy();

    await act(async () => {
      await client.invalidateQueries({
        queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY,
      });
    });

    await waitFor(() => {
      const link = screen.getByRole("link", { name: "Updates" });
      expect(within(link).queryByText(/request/)).toBeNull();
    });

    requestsStatus = 200;

    await act(async () => {
      await client.invalidateQueries({
        queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY,
      });
    });

    await waitFor(() => {
      const link = screen.getByRole("link", {
        name: "Updates, 1 request to follow you",
      });

      expect(within(link).getByText("1 request")).toBeTruthy();
    });
  });

  it("keeps the follow-request cue hidden across offline pause and pending reconnect until fresh data arrives (REQ28-Q08)", async () => {
    const reconnect = Promise.withResolvers<Response>();
    const fetchRequests = vi.fn(() => reconnect.promise);

    vi.stubGlobal("fetch", async (path: string) => {
      if (path.startsWith("/api/missionary/tasks/counts?")) {
        return Response.json({
          by_status: {
            not_started: 0,
            in_progress: 0,
            waiting: 0,
            completed: 0,
            deferred: 0,
          },
          overdue: 0,
          due_today: 0,
          oldest_overdue: null,
        });
      }

      if (path === "/api/follower-requests?status=pending") {
        return await fetchRequests();
      }

      if (path === "/api/auth/session?profile=1") {
        return Response.json({ error: "Signed out" }, { status: 401 });
      }

      throw new Error(`Unexpected route ${path}`);
    });

    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

    client.setQueryData(PENDING_FOLLOW_REQUESTS_QUERY_KEY, 4);

    render(
      <Workspace client={client}>
        <SidebarProvider defaultOpen>
          <AppSidebar role="missionary" />
          <AppHeader title="Home" />
        </SidebarProvider>
      </Workspace>,
    );

    expect(
      screen.getByRole("link", { name: "Updates, 4 requests to follow you" }),
    ).toBeTruthy();

    act(() => {
      onlineManager.setOnline(false);
      client
        .invalidateQueries({ queryKey: PENDING_FOLLOW_REQUESTS_QUERY_KEY })
        .catch(() => undefined);
    });

    await waitFor(() => {
      const link = screen.getByRole("link", { name: "Updates" });
      expect(within(link).queryByText(/request/)).toBeNull();
    });

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => expect(fetchRequests).toHaveBeenCalledOnce());

    const linkDuringReconnect = screen.getByRole("link", { name: "Updates" });
    expect(within(linkDuringReconnect).queryByText(/request/)).toBeNull();

    await act(async () => {
      reconnect.resolve(Response.json({ requests: [{ id: "req-1" }] }));
      await reconnect.promise;
    });

    await waitFor(() => {
      const link = screen.getByRole("link", {
        name: "Updates, 1 request to follow you",
      });

      expect(within(link).getByText("1 request")).toBeTruthy();
    });
  });
});
