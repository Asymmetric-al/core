// @vitest-environment jsdom
import { MotionProvider } from "@asym/lib/motion-provider";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import {
  afterEach,
  beforeEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DashboardHome } from "../../../packages/missionary/components/dashboard-home";

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../apps/missionary/task-server";
import type { Task } from "@asym/lib/hooks/use-tasks";
import { PENDING_FOLLOW_REQUESTS_QUERY_KEY as followers } from "../../../packages/database/hooks/missionary-portal";
import type { MissionaryPortalSnapshot } from "../../../packages/database/hooks/missionary-portal";
import { metricsPath } from "../../fixtures/missionary-metrics";

function session(id: string) {
  const email = "staff@example.test";

  return Response.json({
    user: { id: "user-1", email },
    profile: {
      id,
      user_id: "user-1",
      email,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  });
}

const portal = ["missionary", "portal"];
const metricRequests = vi.fn<(id: string) => void>();
const sessionRequests = vi.fn<() => void>();
const refetch = vi.fn<() => void>();
let signingIn = false;
let metricFailure: Error | null = null;

let countsAnswer: ((path: string) => Response | Promise<Response>) | null =
  null;

let pending: ReturnType<typeof Promise.withResolvers<Response>>;
const client = getQueryClient();
const defaults = client.getDefaultOptions();

const overdueTask: Task = {
  id: "1",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "high",
  due_date: "2026-01-01T00:00:00.000Z",
  sort_key: 1,
  is_auto_generated: false,
  created_at: null,
  updated_at: null,
};

const tasks: Task[] = [
  overdueTask,
  { ...overdueTask, id: "2", title: "Completed task", status: "completed" },
];

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if ((init.method ?? "GET") === "GET") {
    if (path === "/api/auth/session?profile=1") {
      sessionRequests();

      return signingIn ? await pending.promise : session("auth-fixture");
    }

    if (path === "/api/missionary/portal") {
      refetch();

      return await pending.promise;
    }

    if (isTaskCountsRead(path)) {
      return await (countsAnswer ?? ((read) => taskCountsAnswer(read, tasks)))(
        path,
      );
    }

    for (const id of ["auth-fixture", "explicit-fixture"]) {
      if (path === metricsPath(id)) {
        metricRequests(id);

        if (metricFailure) {
          return Response.json(
            {
              error: metricFailure.message,
              code: "code" in metricFailure ? metricFailure.code : undefined,
            },
            {
              status:
                "status" in metricFailure && metricFailure.status === 409
                  ? 409
                  : 503,
            },
          );
        }

        return Response.json({
          currency: "USD",
          donations: [12_500, 30_000, 207_500].map((amount, index) => ({
            id: String(index),
            amount,
            created_at: new Date(2026, 10 - index, 5, 12).toISOString(),
            currency: "USD",
            status: "completed",
            donation_type: "one_time",
          })),
        });
      }
    }
  }

  throw new Error(`Unexpected dashboard request: ${path}`);
});

function failedQuery(key: readonly string[], error: Error) {
  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey: key }));

  query.setState({
    status: "error",
    error,
    errorUpdatedAt: Date.now(),
    errorUpdateCount: 1,
    fetchStatus: "idle",
    data: undefined,
  });
}

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });

  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    value: NoopResizeObserver,
  });
});

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 10, 15, 12));
  signingIn = false;
  metricFailure = null;
  countsAnswer = null;
  pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", transport);
  client.setDefaultOptions({
    queries: {
      ...client.getDefaultOptions().queries,
      retry: false,
      retryOnMount: false,
    },
  });
  client.setQueryData(followers, 2);
});

afterEach(() => {
  cleanup();
  client.clear();
  client.setDefaultOptions(defaults);
  pending.resolve(Response.json({}));
  vi.useRealTimers();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw result.value;
    }
  }

  vi.restoreAllMocks();
});

const snapshot = {
  profile: { id: "auth-fixture", displayName: "Jordan Hale", avatarUrl: null },
  support: {
    goalCents: 500_000,
    goalCurrency: "USD",
    recurringCurrency: "USD",
    raisedCents: 200_000,
    recurringMonthlyCents: 200_000,
    percentFunded: 40,
    giftCount: 7,
    lastGiftAt: null,
  },
  donorRelationships: [
    {
      id: "taylor",
      displayName: "Taylor Nguyen",
      avatarUrl: null,
      status: "active",
      lastGiftAt: null,
      hasActivePledge: true,
    },
  ],
  recentGifts: [
    {
      id: "g1",
      donorId: "taylor",
      amountCents: 5000,
      currency: "USD",
      date: "2026-01-05T12:00:00.000Z",
      type: "Recurring",
    },
  ],
  ministryUpdates: [
    {
      id: "u1",
      title: "New classroom opens",
      excerpt: "An actual fixture update",
      postType: "Story",
      imageUrl: "https://images.unsplash.com/photo-1",
      visibility: "public",
      status: "published",
      createdAt: "2026-01-05T12:00:00.000Z",
      engagementCount: 2,
    },
    {
      id: "u2",
      title: "Unfinished draft",
      excerpt: "Draft",
      postType: "Update",
      imageUrl: null,
      visibility: "public",
      status: "draft",
      createdAt: null,
      engagementCount: 0,
    },
  ],
};

type DashboardData = Omit<typeof snapshot, "support" | "recentGifts"> & {
  support: Omit<
    typeof snapshot.support,
    "goalCents" | "goalCurrency" | "recurringCurrency" | "recurringMonthlyCents"
  > & {
    goalCents: number | null;
    goalCurrency: string | null;
    recurringCurrency: string | null;
    recurringMonthlyCents: number | null;
    monthlyPartnerCount?: number | null;
  } & Pick<
      NonNullable<MissionaryPortalSnapshot["support"]>,
      "pausedSupport" | "uncollectedSupport"
    >;
  recentGifts: (Omit<(typeof snapshot.recentGifts)[number], "currency"> & {
    currency: string | null;
  })[];
};

type SupportOnly = Pick<DashboardData, "support"> &
  Partial<Pick<DashboardData, "donorRelationships">>;

function setup(
  overrides: {
    data?: DashboardData | SupportOnly | undefined;
    error?: Error;
    isLoading?: boolean;
  } = {},
) {
  if (overrides.error) {
    failedQuery(portal, overrides.error);
  } else if (!overrides.isLoading) {
    client.setQueryData(portal, overrides.data ?? snapshot);
  }
}

const defaultProps = { missionaryId: "explicit-fixture" };

async function show(
  props: React.ComponentProps<typeof DashboardHome> = defaultProps,
) {
  const view = render(
    <MotionProvider>
      <DashboardHome
        {...props}
        belowHeaderSlot={<p>Inserted dashboard content</p>}
      />
    </MotionProvider>,
    { wrapper: QueryProvider },
  );

  await act(async () => {});

  return view;
}

describe("missionary home", () => {
  it("greets the missionary and offers the two things they do most", async () => {
    setup();
    await show({});
    expect(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    ).toBeTruthy();
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Write an update" })
        .getAttribute("href"),
    ).toBe("/feed");
    expect(
      screen.getByRole("link", { name: "Add partner" }).getAttribute("href"),
    ).toBe("/donors?add=1");
    expect(screen.queryByText(/Download Report/i)).toBeNull();
  });

  it("shows monthly support against the goal in plain words", async () => {
    setup();
    await show();
    const card = screen.getByRole("region", { name: "Monthly support" });

    for (const role of ["heading", "region", "button", "link"]) {
      const wallets = screen.queryAllByRole(role, { name: /\bwallet\b/iu });
      expect(wallets).toHaveLength(0);
    }

    // Exact amounts always show cents, like the donor app.
    expect(within(card).getByText("$2,000.00")).toBeTruthy();
    expect(
      within(card).getByText("a month of your $5,000.00 goal"),
    ).toBeTruthy();
    expect(
      within(card).getByText(
        "40% of your goal · $3,000.00 a month still needed",
      ),
    ).toBeTruthy();
    const meter = within(card).getByRole("meter");
    expect(meter.getAttribute("aria-valuetext")).toBe(
      "40% of your monthly goal",
    );
    expect(within(card).getByText("$125.00")).toBeTruthy();
    expect(within(card).getByText("$300.00")).toBeTruthy();
    expect(within(card).getByText("$2,500.00")).toBeTruthy();
    const totals = within(card).getByText("$2,500.00").closest("dl");
    expect(totals?.closest('[class~="@container/support"]')).toBeTruthy();
    expect(totals?.classList.contains("grid-cols-2")).toBe(true);
    expect(totals?.classList.contains("@2xl/support:grid-cols-4")).toBe(true);
    expect(totals?.className).not.toMatch(/\b(?:sm|md|lg|xl):grid-cols-4\b/);
    expect(metricRequests).toHaveBeenCalledWith("explicit-fixture");
  });

  it.each([
    { data: { support: snapshot.support }, count: "Unavailable" },
    {
      data: { support: { ...snapshot.support, monthlyPartnerCount: 0 } },
      count: "0",
    },
  ])(
    "keeps monthly support visible when the partner count is $count",
    async ({ data, count }) => {
      setup({ data });
      await show();

      const card = within(
        screen.getByRole("region", { name: "Monthly support" }),
      );

      expect(card.getByText("$2,000.00")).toBeTruthy();
      expect(card.getByRole("meter").getAttribute("aria-valuetext")).toBe(
        "40% of your monthly goal",
      );
      expect(
        card.getByText("Monthly partners").nextElementSibling?.textContent,
      ).toBe(count);
      expect(card.queryByText(/No partners have committed/)).toBeNull();
    },
  );

  it("celebrates a reached goal without overfilling the meter", async () => {
    setup({
      data: {
        ...snapshot,
        support: { ...snapshot.support, recurringMonthlyCents: 750_000 },
      },
    });
    await show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(
      within(card).getByText("You’ve reached your monthly goal."),
    ).toBeTruthy();
    expect(within(card).getByRole("meter").getAttribute("aria-valuenow")).toBe(
      "500000",
    );
  });

  it.each([
    { goalCents: null, goalCurrency: null },
    { goalCents: null, goalCurrency: "JPY" },
    { goalCents: 0, goalCurrency: "USD" },
    { goalCents: 0, goalCurrency: "JPY" },
  ])(
    "says goal progress isn't available yet when there is no goal ($goalCents $goalCurrency)",
    async (goal) => {
      setup({
        data: { ...snapshot, support: { ...snapshot.support, ...goal } },
      });
      await show();
      const card = screen.getByRole("region", { name: "Monthly support" });
      expect(within(card).queryByRole("meter")).toBeNull();
      expect(
        within(card).getByText("Goal progress isn’t available yet."),
      ).toBeTruthy();
      expect(within(card).queryByText(/currency/)).toBeNull();
      expect(within(card).queryByRole("link")).toBeNull();
    },
  );

  it("shows paused support beside the total, never inside it", async () => {
    setup({
      data: {
        ...snapshot,
        support: {
          ...snapshot.support,
          recurringMonthlyCents: null,
          recurringCurrency: null,
          monthlyPartnerCount: 0,
          pausedSupport: {
            partnerCount: 2,
            monthly: [
              { currency: "jpy", cents: 3000 },
              { currency: "usd", cents: 2550 },
            ],
          },
          uncollectedSupport: { partnerCount: 1, monthly: null },
        },
      },
    });
    await show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(
      within(card).getByText("No partners give monthly support right now."),
    ).toBeTruthy();
    expect(
      within(card).getByText(
        "Not included: 2 paused (¥3,000 and $25.50 a month), 1 not being collected (amount hidden: anonymous giving).",
      ),
    ).toBeTruthy();
    expect(
      within(card).queryByText(/committed monthly support yet/),
    ).toBeNull();
  });

  it("says no partner has committed yet instead of an unavailable amount", async () => {
    setup({
      data: {
        ...snapshot,
        support: {
          ...snapshot.support,
          recurringMonthlyCents: null,
          recurringCurrency: null,
          monthlyPartnerCount: 0,
        },
      },
    });
    await show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(
      within(card).getByText("No partners have committed monthly support yet."),
    ).toBeTruthy();
    expect(within(card).queryByText("Unavailable")).toBeNull();
    expect(within(card).queryByText(/^Goal /)).toBeNull();
    expect(within(card).queryByRole("meter")).toBeNull();
  });

  it("says the giving totals couldn't load instead of showing $0", async () => {
    setup();
    metricFailure = new Error("Local fixture failure");
    await show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(within(card).getByRole("alert").textContent).toContain(
      "We couldn’t load your giving totals.",
    );
    expect(within(card).queryByText("$0.00")).toBeNull();
    expect(within(card).queryByText("This month so far")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Try again" }));
    expect(metricRequests).toHaveBeenCalledTimes(2);
    const chart = screen.getByRole("region", { name: "Giving by month" });
    await expect(
      within(chart).findByText("We couldn’t load your giving chart."),
    ).resolves.toBeTruthy();
    expect(within(chart).getByText(/^The last 13 months\./).textContent).toBe(
      "The last 13 months.",
    );
  });

  it("puts urgent work before the totals in reading order", async () => {
    setup();
    await show();
    const support = screen.getByRole("region", { name: "Monthly support" });
    const needsYou = screen.getByRole("region", { name: "Needs you" });
    expect(
      needsYou.compareDocumentPosition(support) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("lists what needs the missionary, each with an action", async () => {
    setup();
    await show();
    const card = screen.getByRole("region", { name: "Needs you" });
    await expect(
      within(card).findByText("1 overdue task"),
    ).resolves.toBeTruthy();
    expect(within(card).getByText("Oldest: Call partner")).toBeTruthy();
    expect(within(card).queryByText(/Completed task/)).toBeNull();
    expect(
      within(card).getByText("2 people want to follow your updates"),
    ).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: "Open tasks" })
        .getAttribute("href"),
    ).toBe("/tasks");
  });

  it("says it is checking tasks, never that nothing needs doing, while the task counts are on their way", async () => {
    setup();
    client.setQueryData(followers, 0);
    const counts = Promise.withResolvers<null>();
    countsAnswer = async (path) => {
      await counts.promise;

      return taskCountsAnswer(path, []);
    };

    await show();
    const card = screen.getByRole("region", { name: "Needs you" });
    expect(within(card).getByText("Checking your tasks…")).toBeTruthy();
    expect(within(card).queryByText(/overdue/)).toBeNull();
    const busy = card.textContent;
    counts.resolve(null);
    await waitFor(() =>
      expect(within(card).queryByText("Checking your tasks…")).toBeNull(),
    );
    expect(card.textContent).not.toBe(busy);
    expect(within(card).queryByText(/overdue/)).toBeNull();
  });

  it("says overdue tasks couldn’t be checked when the task counts fail, and keeps the rest of Home", async () => {
    setup();
    countsAnswer = () =>
      Response.json({ error: "Local fixture failure" }, { status: 500 });
    await show();
    const card = screen.getByRole("region", { name: "Needs you" });
    await waitFor(
      () =>
        expect(
          within(card).getByText("Couldn’t check for overdue tasks"),
        ).toBeTruthy(),
      { timeout: 4000 },
    );
    expect(
      within(card).getByText("2 people want to follow your updates"),
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Monthly support" }),
    ).toBeTruthy();
  });

  it("shows the server's count of open tasks", async () => {
    setup();
    await show();
    const card = screen.getByRole("region", { name: "Needs you" });
    await expect(
      within(card).findByRole("link", { name: "1 open task" }),
    ).resolves.toBeTruthy();
  });

  it("tells a refused task count from a failed one", async () => {
    setup();
    countsAnswer = () => Response.json({ error: "Forbidden" }, { status: 403 });
    await show();
    const card = screen.getByRole("region", { name: "Needs you" });
    await waitFor(
      () =>
        expect(card.textContent).toContain(
          "You don’t have access to tasks in this organization.",
        ),
      { timeout: 4000 },
    );
    expect(card.textContent).not.toContain("Couldn’t check");
  });

  it("shows the not-set-up page when only the task count says so", async () => {
    setup();
    countsAnswer = () =>
      Response.json(
        {
          error: "Not connected",
          code: "WORKER_RECORD_NOT_SET_UP",
        },
        { status: 409 },
      );
    await show();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull(),
    );
  });

  it("shows recent gifts with the partner's name and the latest published updates", async () => {
    setup();
    await show();
    const gifts = screen.getByRole("region", { name: "Recent gifts" });
    expect(within(gifts).getByText("Taylor Nguyen")).toBeTruthy();
    expect(within(gifts).getByText("$50.00")).toBeTruthy();
    expect(within(gifts).getByText("Jan 5 · Monthly")).toBeTruthy();
    const updates = screen.getByRole("region", { name: "Your latest updates" });
    expect(within(updates).getByText("New classroom opens")).toBeTruthy();
    expect(within(updates).getByText("Story")).toBeTruthy();
    expect(within(updates).getByText("Jan 5 · 2 responses")).toBeTruthy();
    expect(within(updates).queryByText("Unfinished draft")).toBeNull();
  });

  it("keeps the inserted slot and retry callback in the error state", async () => {
    setup({ error: new Error("Local fixture failure"), data: undefined });
    await show();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("uses the signed-in identity when no explicit id is provided", async () => {
    setup();
    await show({});
    expect(sessionRequests).toHaveBeenCalledOnce();
    expect(metricRequests).toHaveBeenCalledWith("auth-fixture");
  });

  it("waits for sign-in instead of asking for anyone else's numbers", async () => {
    setup();
    signingIn = true;
    await show({});

    expect(sessionRequests).toHaveBeenCalledOnce();
    expect(metricRequests).not.toHaveBeenCalled();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(within(card).queryByText("$125.00")).toBeNull();
  });

  it("uses the same page header as the other missionary pages", async () => {
    setup();
    const { container } = await show();
    expect(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    ).toBeTruthy();
    expect(
      container.querySelector('[data-slot="page-shell-header"]'),
    ).toBeNull();
  });

  const NOT_SET_UP = Object.assign(new Error("not set up"), {
    status: 409,
    code: "WORKER_RECORD_NOT_SET_UP",
  });

  const notice = () => screen.queryByTestId("worker-record-not-set-up");

  const offersNothingRefused = () => {
    expect(screen.queryByRole("link", { name: "Add partner" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Write an update" })).toBeNull();
    expect(
      screen.queryByText(
        "Here’s what needs you and how your support is doing.",
      ),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  };

  it("fix round C5: when only the gift history answers that the sign-in is not connected, the page shows the one notice, not a retry card, and offers nothing that would be refused (red: the totals' Try again under Add partner and Write an update)", async () => {
    setup();
    metricFailure = NOT_SET_UP;
    await show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
  });

  it("WP7 1d, issue 2835 item 3: when only the follow-request count answers it, Home shows the one notice and offers nothing that would be refused (red: Home with Add partner and Write an update)", async () => {
    setup();
    failedQuery(followers, NOT_SET_UP);
    await show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
  });

  it("fix round C5: when the portal answers it, the notice comes with no subtitle and no action link (red: Add partner and Write an update above the notice)", async () => {
    setup({ data: undefined, error: NOT_SET_UP });
    await show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
  });

  it("fix round C5: an empty polite live region is on the page while it loads, and the same element says the sentence once the answer arrives (red: the sentence mounts with its own status region)", async () => {
    setup({ isLoading: true, data: undefined });
    const view = await show();
    const region = screen.getByTestId("worker-record-status");
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe("");
    setup({ data: undefined, error: NOT_SET_UP });
    view.rerender(
      <MotionProvider>
        <DashboardHome
          missionaryId="explicit-fixture"
          belowHeaderSlot={<p>Inserted dashboard content</p>}
        />
      </MotionProvider>,
    );
    expect(screen.getByTestId("worker-record-status")).toBe(region);
    expect(region.textContent).toBe(
      "Your sign-in isn’t connected to a worker record in this organization yet. An administrator here can connect it by inviting you to your record.",
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  const showAgain = (view: Awaited<ReturnType<typeof show>>) =>
    view.rerender(
      <MotionProvider>
        <DashboardHome
          missionaryId="explicit-fixture"
          belowHeaderSlot={<p>Inserted dashboard content</p>}
        />
      </MotionProvider>,
    );

  it("2884 F7: when the answer replaces a Home in use, focus goes to the notice and the status region stays quiet, so the sentence is said once (red: focus is left on nothing)", async () => {
    setup();
    const view = await show();
    screen.getByRole("link", { name: "Add partner" }).focus();
    failedQuery(followers, NOT_SET_UP);
    showAgain(view);
    await waitFor(() => expect(document.activeElement).toBe(notice()));
    expect(screen.getByTestId("worker-record-status").textContent).toBe("");
  });

  it("2884 F7: after a Try again that meets the answer, focus goes to the notice (red: focus is left on nothing)", async () => {
    setup({ error: new Error("Local fixture failure"), data: undefined });
    const view = await show();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    setup({ data: undefined, error: NOT_SET_UP });
    showAgain(view);
    await waitFor(() => expect(document.activeElement).toBe(notice()));
  });

  it("2884 F7: on a first load the notice takes no focus and the status region says the sentence", async () => {
    setup({ isLoading: true, data: undefined });
    const view = await show();
    setup({ data: undefined, error: NOT_SET_UP });
    showAgain(view);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(notice()).toBeTruthy();
    expect(document.activeElement).not.toBe(notice());
    expect(screen.getByTestId("worker-record-status").textContent).not.toBe("");
  });

  it("names the busy loading group while keeping the inserted content", async () => {
    setup({ isLoading: true, data: undefined });
    await show();
    expect(
      screen
        .getByRole("group", { name: "Loading your home page" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
  });
});

describe("Home currency containment", () => {
  it.each([
    {
      monthlyPartnerCount: 0,
      recurringMonthlyCents: null,
      recurringCurrency: null,
      says: "The last 13 months.",
      warns: false,
    },
    {
      monthlyPartnerCount: null,
      recurringMonthlyCents: null,
      recurringCurrency: null,
      says: "The last 13 months. We couldn’t load what partners have committed, so there’s no commitment line.",
      warns: false,
    },
    {
      monthlyPartnerCount: undefined,
      recurringMonthlyCents: null,
      recurringCurrency: null,
      says: "The last 13 months. A commitment line is shown only when its currency matches these gifts.",
      warns: true,
    },
    {
      monthlyPartnerCount: 1,
      recurringMonthlyCents: null,
      recurringCurrency: null,
      says: "The last 13 months. A commitment line is shown only when its currency matches these gifts.",
      warns: true,
    },
    {
      monthlyPartnerCount: 1,
      recurringMonthlyCents: 5000,
      recurringCurrency: "JPY",
      says: "The last 13 months. A commitment line is shown only when its currency matches these gifts.",
      warns: true,
    },
    {
      monthlyPartnerCount: 0,
      recurringMonthlyCents: 5000,
      recurringCurrency: "JPY",
      says: "The last 13 months. A commitment line is shown only when its currency matches these gifts.",
      warns: true,
    },
    {
      monthlyPartnerCount: 1,
      recurringMonthlyCents: 5000,
      recurringCurrency: "USD",
      says: "The last 13 months. The dashed line is what partners have committed each month right now.",
      warns: false,
    },
  ])(
    "explains the chart for $monthlyPartnerCount monthly partners, $recurringMonthlyCents cents in $recurringCurrency",
    async ({ says, warns, ...support }) => {
      setup({
        data: { ...snapshot, support: { ...snapshot.support, ...support } },
      });
      await show();

      const chart = within(
        screen.getByRole("region", { name: "Giving by month" }),
      );

      await expect(
        chart.findByRole("cell", { name: "$125.00" }),
      ).resolves.toBeTruthy();
      expect(chart.getByText(/^The last 13 months\./).textContent).toBe(says);
      expect(
        chart.queryByText(/Committed-support line unavailable/) !== null,
      ).toBe(warns);
    },
  );

  it.each([null, "JPY"])(
    "does not compare commitments with an unknown or different goal currency %s",
    async (goalCurrency) => {
      setup({
        data: { ...snapshot, support: { ...snapshot.support, goalCurrency } },
      });
      await show();
      const card = screen.getByRole("region", { name: "Monthly support" });
      expect(within(card).queryByRole("meter")).toBeNull();
      expect(
        within(card).getByText(
          "Goal comparison unavailable: the goal and commitments need the same known currency.",
        ),
      ).toBeTruthy();
      expect(within(card).queryByText(/isn’t available yet/)).toBeNull();
      expect(card.textContent).not.toContain("40%");
    },
  );

  it.each([
    ["JPY", "¥5,000"],
    ["BHD", "5.000"],
    [null, "Unavailable"],
  ])("keeps %s recent gifts qualified", async (currency, expected) => {
    setup({
      data: {
        ...snapshot,
        recentGifts: snapshot.recentGifts.map((gift) => ({
          ...gift,
          currency,
        })),
      },
    });
    await show();
    const gifts = screen.getByRole("region", { name: "Recent gifts" });
    expect(gifts.textContent).toContain(expected);
    expect(gifts.textContent).not.toContain("$50");
  });
});
