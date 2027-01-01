// @vitest-environment jsdom

import { Activity } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DocumentScopeProvider } from "@asym/database/document-scope";
import { useTasks } from "@asym/lib/hooks/use-tasks";
import { SessionRetainedDraftProvider } from "@asym/ui/hooks";

import AnalyticsPage from "../../../../apps/missionary/app/analytics/page-client";
import { DonorsPageContent } from "../../../../apps/missionary/app/donors/donors-page-content";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { ProfilePageClient } from "../../../../apps/missionary/app/profile/profile-page-client";
import TasksPage from "../../../../apps/missionary/app/tasks/page-client";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { DashboardHome } from "../../../../packages/missionary/components/dashboard-home";
import {
  givingLastYear,
  metricsPath,
} from "../../../fixtures/missionary-metrics";
import { answerTaskRead } from "./task-server";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED", "false");
});

afterAll(() => vi.unstubAllEnvs());

const failedReads = {
  "a 503 answer": () =>
    Response.json({ user: null, profile: null }, { status: 503 }),
  "a network failure": () => Promise.reject(new TypeError("Failed to fetch")),
};

function noGifts() {
  return Response.json({
    currency: "USD",
    donations: [],
    lastYear: givingLastYear([], new Date()),
  });
}

function noProfile() {
  return Response.json({
    user: { id: "user-1", email: null },
    profile: null,
  });
}

function withProfile(userId = "user-1", profileId = "m-1") {
  return Response.json({
    user: { id: userId, email: null },
    profile: {
      id: profileId,
      user_id: userId,
      email: null,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  });
}

const domainReads: string[] = [];

let domainAnswer: (
  path: string,
) => Response | Promise<Response> | undefined = () => undefined;

function shown(text: string | RegExp) {
  return screen
    .queryAllByText(text)
    .filter((element) => element.closest("[hidden]") === null);
}

function serveSession(answer: () => Response | Promise<Response>) {
  const session = vi.fn(answer);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";

    if (method === "GET" && path === "/api/auth/session?profile=1") {
      return await session();
    }

    domainReads.push(`${method} ${path}`);

    return (
      (await domainAnswer(path)) ??
      Response.json({ error: "Unexpected" }, { status: 500 })
    );
  });

  return session;
}

const pages = [
  {
    name: "Partners",
    path: "/donors",
    ui: () => (
      <DonorsPageViewProvider>
        <DonorsPageContent />
      </DonorsPageViewProvider>
    ),
    subject: "your partners",
    notice: "Your partners are unavailable in this account.",
    falseEmpty: [/^No partners/, /Add your first partner/],
    dataRead: "/api/missionary/donors",
  },
  {
    name: "Tasks",
    path: "/tasks",
    ui: () => <TasksPage />,
    subject: "your tasks",
    notice: "Your tasks are unavailable in this account.",
    falseEmpty: ["No tasks yet"],
    dataRead: "/api/missionary/tasks",
  },
  {
    name: "Analytics",
    path: "/analytics",
    ui: () => <AnalyticsPage />,
    subject: "your giving history",
    notice: "Your giving history is unavailable in this account.",
    falseEmpty: [/No completed gifts/],
    dataRead: "/metrics",
  },
  {
    name: "Giving page",
    path: "/profile",
    ui: () => <ProfilePageClient />,
    subject: "your giving page",
    notice: "Your giving page is unavailable in this account.",
    falseEmpty: [],
    dataRead: "/api/profile",
  },
];

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "ui-010",
};

function inWorkspace(path: string, children: React.ReactNode) {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value={path}>
        <SearchParamsContext value={new URLSearchParams()}>
          <QueryProvider>
            <SessionRetainedDraftProvider>
              <DocumentScopeProvider
                scope={{
                  userId: "user-1",
                  tenantId: "tenant-1",
                  assignmentId: "assignment-1",
                  addressPrefix: "/tenant-1",
                }}
              >
                {children}
              </DocumentScopeProvider>
            </SessionRetainedDraftProvider>
          </QueryProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

async function settle(ui: React.ReactNode) {
  await act(async () => {
    render(ui);
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

beforeEach(() => {
  domainReads.length = 0;
  domainAnswer = () => undefined;
  getQueryClient().clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectNoFalseEmpty(page: (typeof pages)[number]) {
  for (const text of page.falseEmpty) {
    expect(shown(text)).toEqual([]);
  }

  expect(domainReads.filter((read) => read.includes(page.dataRead))).toEqual(
    [],
  );
}

describe.each(pages)("$name (UI-010)", (page) => {
  it.each(Object.entries(failedReads))(
    "says it couldn’t load when the session read ends in %s, with Try again, never an empty account",
    async (_failure, answer) => {
      serveSession(answer);
      await settle(inWorkspace(page.path, page.ui()));

      expect(screen.getByRole("alert").textContent).toBe(
        `We couldn’t load ${page.subject}.`,
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(shown(page.notice)).toEqual([]);
      expectNoFalseEmpty(page);
    },
  );

  it("keeps focus on a failed retry, then moves it to the recovered heading", async () => {
    const session = serveSession(failedReads["a 503 answer"]);
    domainAnswer = (path) => {
      if (path.includes("/metrics")) {
        return noGifts();
      }

      const read = answerTaskRead(path, "GET", []);

      if (read) {
        return read;
      }

      if (path.startsWith("/api/missionary/donors")) {
        return Response.json({ donors: [], hasMore: false, nextOffset: null });
      }

      if (path === "/api/profile") {
        return Response.json({
          profile: { first_name: "Sam", missionary: {} },
        });
      }

      throw new Error(`Unexpected domain read ${path}`);
    };

    await settle(inWorkspace(page.path, page.ui()));
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry.textContent).toBe("Try again"));
    expect(document.activeElement).toBe(retry);
    expectNoFalseEmpty(page);

    session.mockImplementation(withProfile);
    fireEvent.click(retry);
    await waitFor(() => expect(retry.isConnected).toBe(false));
    await waitFor(() =>
      expect(domainReads.some((read) => read.includes(page.dataRead))).toBe(
        true,
      ),
    );

    const heading = await screen.findByRole("heading", {
      level: 1,
      name: page.name,
    });

    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("says the page is unavailable in this account when the session names no profile, without a retry", async () => {
    serveSession(noProfile);
    await settle(inWorkspace(page.path, page.ui()));

    expect(shown(page.notice)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(shown(/We couldn’t load/)).toEqual([]);
    expectNoFalseEmpty(page);
  });

  it("shows neither notice nor an empty account while the session is still being read", async () => {
    const pending = Promise.withResolvers<Response>();
    serveSession(() => pending.promise);
    await settle(inWorkspace(page.path, page.ui()));

    expect(shown(page.notice)).toEqual([]);
    expect(shown(/We couldn’t load/)).toEqual([]);
    expectNoFalseEmpty(page);
  });
});

describe("Home with a working portal and a separate session read", () => {
  beforeEach(() => {
    domainAnswer = (path) => {
      if (path === "/api/missionary/portal") {
        return Response.json({
          portal: {
            profile: { id: "m-1", displayName: "Sam Carter" },
            support: {
              monthlyPartnerCount: 1,
              recurringMonthlyCents: 2500,
              recurringCurrency: "USD",
            },
          },
        });
      }

      if (path === "/api/follower-requests?status=pending") {
        return Response.json({ requests: [] });
      }

      return path === metricsPath("m-1")
        ? noGifts()
        : answerTaskRead(path, "GET", []);
    };
  });

  const metricsReads = () =>
    domainReads.filter((path) => path.includes("/metrics"));

  it.each([
    ["Monthly support", failedReads["a 503 answer"]],
    ["Giving by month", failedReads["a network failure"]],
  ] as const)(
    "retries the session from %s and recovers both giving cards in place",
    async (name, answer) => {
      const session = serveSession(answer);
      await settle(inWorkspace("/", <DashboardHome />));

      const support = within(
        await screen.findByRole("region", { name: "Monthly support" }),
      );

      const chart = within(
        screen.getByRole("region", { name: "Giving by month" }),
      );

      const monthlyPartners = () =>
        support.getByText("Monthly partners").nextElementSibling?.textContent;

      expect(support.getByText("$25.00")).toBeTruthy();
      expect(monthlyPartners()).toBe("1");
      expect(support.getByRole("alert").textContent).toBe(
        "We couldn’t load your giving totals.",
      );
      expect(chart.getByRole("alert").textContent).toBe(
        "We couldn’t load your giving chart.",
      );
      expect(screen.queryByText("This month so far")).toBeNull();
      expect(screen.queryByText(/No gifts/)).toBeNull();
      expect(metricsReads()).toEqual([]);

      session.mockClear();
      const totalsRetry = support.getByRole("button", { name: "Try again" });
      totalsRetry.focus();
      fireEvent.click(totalsRetry);
      expect(monthlyPartners()).toBe("1");
      await waitFor(() => expect(totalsRetry.textContent).toBe("Try again"));
      expect(document.activeElement).toBe(totalsRetry);
      expect(monthlyPartners()).toBe("1");
      expect(metricsReads()).toEqual([]);

      const target = within(screen.getByRole("region", { name }));
      const retry = target.getByRole("button", { name: "Try again" });
      const heading = target.getByRole("heading");
      session.mockImplementation(withProfile);
      retry.focus();
      fireEvent.click(retry);
      await chart.findByText("No gifts in the last 13 months yet.");
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(monthlyPartners()).toBe("1");
      expect(
        support.getByText("This month so far").nextElementSibling?.textContent,
      ).toBe("$0.00");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(metricsReads()).toEqual([`GET ${metricsPath("m-1")}`]);
      expect(session).toHaveBeenCalledTimes(2);
    },
  );

  it("shows skeletons only until a signed-in session answers without a profile", async () => {
    const pending = Promise.withResolvers<Response>();
    serveSession(() => pending.promise);
    await settle(inWorkspace("/", <DashboardHome />));

    const support = await screen.findByRole("region", {
      name: "Monthly support",
    });

    const chart = screen.getByRole("region", { name: "Giving by month" });

    for (const card of [support, chart]) {
      expect(card.querySelector('[data-slot="skeleton"]')).toBeTruthy();
      expect(card.textContent).not.toMatch(
        /couldn’t load|unavailable in this account|No gifts/,
      );
    }

    await act(async () => pending.resolve(noProfile()));
    expect(support.textContent).toContain(
      "Your giving totals are unavailable in this account.",
    );
    expect(chart.textContent).toContain(
      "Your giving chart is unavailable in this account.",
    );

    for (const card of [support, chart]) {
      expect(card.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(
        within(card).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
    }

    expect(metricsReads()).toEqual([]);
  });

  it.each([
    ["another person", () => withProfile("user-2", "m-2")],
    ["a different profile", () => withProfile("user-1", "m-2")],
    [
      "a signed-out session",
      () => Response.json({ user: null, profile: null }, { status: 401 }),
    ],
  ] as const)(
    "withdraws Home when a retry finds %s",
    async (_outcome, answer) => {
      const session = serveSession(failedReads["a 503 answer"]);
      await settle(inWorkspace("/", <DashboardHome />));

      const support = await screen.findByRole("region", {
        name: "Monthly support",
      });

      expect(within(support).getByText("$25.00")).toBeTruthy();

      const tryAgain = within(support).getByRole("button", {
        name: "Try again",
      });

      tryAgain.focus();
      session.mockImplementation(answer);
      await act(async () => {
        fireEvent.click(tryAgain);
      });
      expect(metricsReads()).toEqual([]);
      expect(screen.queryByText("Welcome back, Sam")).toBeNull();
      expect(screen.queryByText("$25.00")).toBeNull();
      expect(screen.queryByRole("link", { name: "Add partner" })).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe(
        "Your home page is unavailable in this account.",
      );
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 1, name: "Home" }),
      );
    },
  );

  it("does not move focus to the heading when Activity hides and re-shows Home after a focused link", async () => {
    serveSession(() => withProfile("user-1", "m-1"));

    const view = render(
      <Activity mode="visible">{inWorkspace("/", <DashboardHome />)}</Activity>,
    );

    const link = await screen.findByRole("link", { name: "Add partner" });
    link.focus();
    expect(document.activeElement).toBe(link);

    view.rerender(
      <>
        <Activity mode="hidden">{inWorkspace("/", <DashboardHome />)}</Activity>
        <button type="button">Other route</button>
      </>,
    );

    const otherRoute = screen.getByRole("button", { name: "Other route" });
    otherRoute.focus();
    expect(document.activeElement).toBe(otherRoute);

    view.rerender(
      <Activity mode="visible">{inWorkspace("/", <DashboardHome />)}</Activity>,
    );

    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "Welcome back, Sam",
    });

    expect(document.activeElement).not.toBe(heading);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("Try again after a failed session read (UI-010)", () => {
  it("allows another attempt after a failed page retry without waiting for a duplicate session read", async () => {
    const session = serveSession(failedReads["a 503 answer"]);
    await settle(inWorkspace("/analytics", <AnalyticsPage />));
    const pending = Promise.withResolvers<Response>();
    session.mockClear();
    session.mockImplementationOnce(failedReads["a 503 answer"]);
    session.mockReturnValueOnce(pending.promise);
    const button = screen.getByRole("button", { name: "Try again" });

    try {
      await act(async () => {
        fireEvent.click(button);
      });
      expect(session).toHaveBeenCalledOnce();
      await waitFor(() => expect(button.textContent).toBe("Try again"));
      expect(button).toHaveProperty("disabled", false);
    } finally {
      await act(async () => pending.resolve(failedReads["a 503 answer"]()));
    }
  });

  it("reads the session again in place and loads the page, without reloading the document", async () => {
    const session = serveSession(failedReads["a 503 answer"]);
    domainAnswer = (path) =>
      path === metricsPath("m-1") ? noGifts() : undefined;
    await settle(inWorkspace("/analytics", <AnalyticsPage />));
    const reads = session.mock.calls.length;
    session.mockImplementation(withProfile);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(session.mock.calls.length).toBeGreaterThan(reads);
    expect(domainReads).toContain(`GET ${metricsPath("m-1")}`);
    expect(shown(/We couldn’t load/)).toEqual([]);
    expect(shown("No completed gifts in the last 12 months.")).not.toHaveLength(
      0,
    );
  });
});

describe("useTasks while the session is still being read", () => {
  it("holds Add task and Refresh until the session settles, then allows drafting while tasks load", async () => {
    const ready = Promise.withResolvers<boolean>();
    serveSession(async () => {
      await ready.promise;

      return withProfile();
    });
    const tasks = Promise.withResolvers<null>();
    domainAnswer = (path) =>
      path.startsWith("/api/missionary/tasks")
        ? tasks.promise.then(
            () => answerTaskRead(path, "GET", []) ?? Response.error(),
          )
        : Response.json({ donors: [], hasMore: false, nextOffset: null });
    await settle(inWorkspace("/tasks", <TasksPage />));
    const add = screen.getByRole("button", { name: "Add task" });
    const refresh = screen.getByRole("button", { name: "Refresh tasks" });
    fireEvent.click(add);
    fireEvent.click(refresh);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(add).toHaveProperty("disabled", true);
    expect(refresh).toHaveProperty("disabled", true);
    expect(domainReads).toEqual([]);
    await act(async () => ready.resolve(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refresh).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    await screen.findByRole("dialog", { name: "Create Task" });
    await act(async () => tasks.resolve(null));
  });

  it("stays loading rather than settling an empty list (red: loading false with no tasks before the profile arrives)", async () => {
    const pending = Promise.withResolvers<Response>();
    serveSession(() => pending.promise);

    const { result } = renderHook(() => useTasks(), {
      wrapper: QueryProvider,
    });

    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.unavailable).toBe(false);

    await act(async () => {
      pending.resolve(noProfile());
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.sessionReadFailed).toBe(false);
    expect(domainReads).toEqual([]);
  });
});
