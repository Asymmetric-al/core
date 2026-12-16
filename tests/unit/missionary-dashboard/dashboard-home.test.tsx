// @vitest-environment jsdom
import { MotionProvider } from "@asym/lib/motion-provider";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DashboardHome } from "../../../packages/missionary/components/dashboard-home";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  followRequests: vi.fn(),
  auth: vi.fn(),
  metrics: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@asym/database/hooks", () => ({
  useMissionaryPortalSnapshot: mocks.query,
  usePendingFollowRequestCount: mocks.followRequests,
}));

vi.mock("@asym/lib/hooks", async () => {
  const { useLocaleFormat } =
    await import("../../../packages/lib/hooks/use-locale-format");

  return {
    useAuth: mocks.auth,
    useDonationMetrics: mocks.metrics,
    useLocaleFormat,
  };
});

vi.mock("@asym/env", () => ({
  clientEnv: { NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED: false },
}));

vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    <img src={src} alt={alt} />
  ),
}));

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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const snapshot = {
  profile: { id: "m1", displayName: "Jordan Hale", avatarUrl: null },
  support: {
    goalCents: 500_000,
    goalCurrency: "USD",
    recurringCurrency: "USD",
    raisedCents: 200_000,
    recurringMonthlyCents: 200_000,
    percentFunded: 40,
    activeDonorCount: 3,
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
  tasks: [
    {
      id: "1",
      title: "Call partner",
      status: "not_started",
      priority: "high",
      due_date: "2026-01-01",
    },
    {
      id: "2",
      title: "Completed task",
      status: "completed",
      priority: "low",
      due_date: "2026-01-01",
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
    "goalCurrency" | "recurringCurrency" | "recurringMonthlyCents"
  > & {
    goalCurrency: string | null;
    recurringCurrency: string | null;
    recurringMonthlyCents: number | null;
    monthlyPartnerCount?: number;
  };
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
  mocks.query.mockReturnValue({
    data: snapshot,
    isLoading: false,
    error: null,
    refetch: mocks.refetch,
    ...overrides,
  });
  mocks.followRequests.mockReturnValue({ data: 2 });
  mocks.auth.mockReturnValue({
    profile: { id: "auth-fixture" },
    loading: false,
  });

  const metric = (total: number) => ({
    total,
    change: null,
    trend: "neutral",
    data: [],
  });

  mocks.metrics.mockReturnValue({
    currency: "USD",
    thisMonth: metric(12_500),
    lastMonth: metric(30_000),
    yearToDate: metric(250_000),
    monthlyBreakdown: [],
    isLoading: false,
    error: null,
  });
}

const defaultProps = { missionaryId: "explicit-fixture" };

function show(
  props: React.ComponentProps<typeof DashboardHome> = defaultProps,
) {
  return render(
    <MotionProvider>
      <DashboardHome
        {...props}
        belowHeaderSlot={<p>Inserted dashboard content</p>}
      />
    </MotionProvider>,
  );
}

describe("missionary home", () => {
  it("greets the missionary and offers the two things they do most", () => {
    setup();
    show({});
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

  it("shows monthly support against the goal in plain words", () => {
    setup();
    show();
    const card = screen.getByRole("region", { name: "Monthly support" });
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
    expect(mocks.metrics).toHaveBeenCalledWith("explicit-fixture");
  });

  it.each([
    { data: { support: snapshot.support }, count: "Unavailable" },
    { data: { support: snapshot.support, donorRelationships: [] }, count: "0" },
  ])(
    "keeps monthly support visible when the partner count is $count",
    ({ data, count }) => {
      setup({ data });
      show();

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

  it("celebrates a reached goal without overfilling the meter", () => {
    setup({
      data: {
        ...snapshot,
        support: { ...snapshot.support, recurringMonthlyCents: 750_000 },
      },
    });
    show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(
      within(card).getByText("You’ve reached your monthly goal."),
    ).toBeTruthy();
    expect(within(card).getByRole("meter").getAttribute("aria-valuenow")).toBe(
      "500000",
    );
  });

  it("explains an unavailable goal comparison without a settings link", () => {
    setup({
      data: { ...snapshot, support: { ...snapshot.support, goalCents: 0 } },
    });
    show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(within(card).queryByRole("meter")).toBeNull();
    expect(
      within(card).getByText(
        "Goal comparison unavailable: the goal and commitments need the same known currency.",
      ),
    ).toBeTruthy();
    expect(within(card).queryByRole("link")).toBeNull();
  });

  it("says no partner has committed yet instead of an unavailable amount", () => {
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
    show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(
      within(card).getByText("No partners have committed monthly support yet."),
    ).toBeTruthy();
    expect(within(card).queryByText("Unavailable")).toBeNull();
    expect(within(card).queryByText(/Goal comparison unavailable/)).toBeNull();
    expect(within(card).queryByRole("meter")).toBeNull();
  });

  it("says the giving totals couldn't load instead of showing $0", () => {
    setup();
    const retry = vi.fn();
    mocks.metrics.mockReturnValue({
      ...mocks.metrics(),
      thisMonth: { total: 0, change: null, trend: "neutral", data: [] },
      error: new Error("Local fixture failure"),
      retry,
    });
    show();
    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(within(card).getByRole("alert").textContent).toContain(
      "We couldn’t load your giving totals.",
    );
    expect(within(card).queryByText("$0.00")).toBeNull();
    expect(within(card).queryByText("This month so far")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    const chart = screen.getByRole("region", { name: "Giving by month" });
    expect(
      within(chart).getByText("We couldn’t load your giving chart."),
    ).toBeTruthy();
  });

  it("puts urgent work before the totals in reading order", () => {
    setup();
    show();
    const support = screen.getByRole("region", { name: "Monthly support" });
    const needsYou = screen.getByRole("region", { name: "Needs you" });
    expect(
      needsYou.compareDocumentPosition(support) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("lists what needs the missionary, each with an action", () => {
    setup();
    show();
    const card = screen.getByRole("region", { name: "Needs you" });
    expect(within(card).getByText("1 overdue task")).toBeTruthy();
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

  it("shows recent gifts with the partner's name and the latest published updates", () => {
    setup();
    show();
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

  it("keeps the inserted slot and retry callback in the error state", () => {
    setup({ error: new Error("Local fixture failure"), data: undefined });
    show();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });

  it("uses the signed-in identity when no explicit id is provided", () => {
    setup();
    show({});
    expect(mocks.auth).toHaveBeenCalledOnce();
    expect(mocks.metrics).toHaveBeenCalledWith("auth-fixture");
  });

  it("waits for sign-in instead of asking for anyone else's numbers", () => {
    setup();
    mocks.auth.mockReturnValue({ profile: null, loading: true });
    show({});

    for (const [id] of mocks.metrics.mock.calls) {
      expect(id).toBe("");
    }

    const card = screen.getByRole("region", { name: "Monthly support" });
    expect(within(card).queryByText("$125.00")).toBeNull();
  });

  it("uses the same page header as the other missionary pages", () => {
    setup();
    const { container } = show();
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

  it("fix round C5: when only the gift history answers that the sign-in is not connected, the page shows the one notice, not a retry card, and offers nothing that would be refused (red: the totals' Try again under Add partner and Write an update)", () => {
    setup();
    mocks.metrics.mockReturnValue({
      ...mocks.metrics(),
      error: NOT_SET_UP,
      retry: vi.fn(),
    });
    show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
  });

  it("WP7 1d, issue 2835 item 3: when only the follow-request count answers it, Home shows the one notice and offers nothing that would be refused (red: Home with Add partner and Write an update)", () => {
    setup();
    mocks.followRequests.mockReturnValue({
      data: undefined,
      error: NOT_SET_UP,
    });
    show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
  });

  it("fix round C5: when the portal answers it, the notice comes with no subtitle and no action link (red: Add partner and Write an update above the notice)", () => {
    setup({ data: undefined, error: NOT_SET_UP });
    show();
    expect(notice()).toBeTruthy();
    offersNothingRefused();
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
  });

  it("fix round C5: an empty polite live region is on the page while it loads, and the same element says the sentence once the answer arrives (red: the sentence mounts with its own status region)", () => {
    setup({ isLoading: true, data: undefined });
    const view = show();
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

  const showAgain = (view: ReturnType<typeof show>) =>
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
    const view = show();
    screen.getByRole("link", { name: "Add partner" }).focus();
    mocks.followRequests.mockReturnValue({
      data: undefined,
      error: NOT_SET_UP,
    });
    showAgain(view);
    await waitFor(() => expect(document.activeElement).toBe(notice()));
    expect(screen.getByTestId("worker-record-status").textContent).toBe("");
  });

  it("2884 F7: after a Try again that meets the answer, focus goes to the notice (red: focus is left on nothing)", async () => {
    setup({ error: new Error("Local fixture failure"), data: undefined });
    const view = show();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    setup({ data: undefined, error: NOT_SET_UP });
    showAgain(view);
    await waitFor(() => expect(document.activeElement).toBe(notice()));
  });

  it("2884 F7: on a first load the notice takes no focus and the status region says the sentence", async () => {
    setup({ isLoading: true, data: undefined });
    const view = show();
    setup({ data: undefined, error: NOT_SET_UP });
    showAgain(view);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(notice()).toBeTruthy();
    expect(document.activeElement).not.toBe(notice());
    expect(screen.getByTestId("worker-record-status").textContent).not.toBe("");
  });

  it("names the busy loading group while keeping the inserted content", () => {
    setup({ isLoading: true, data: undefined });
    show();
    expect(
      screen
        .getByRole("group", { name: "Loading your home page" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.getByText("Inserted dashboard content")).toBeTruthy();
  });
});

describe("Home currency containment", () => {
  it.each([null, "JPY"])(
    "does not compare commitments with an unknown or different goal currency %s",
    (goalCurrency) => {
      setup({
        data: { ...snapshot, support: { ...snapshot.support, goalCurrency } },
      });
      show();
      const card = screen.getByRole("region", { name: "Monthly support" });
      expect(within(card).queryByRole("meter")).toBeNull();
      expect(
        within(card).getByText(/Goal comparison unavailable/),
      ).toBeTruthy();
      expect(card.textContent).not.toContain("40%");
    },
  );

  it.each([
    ["JPY", "¥5,000"],
    ["BHD", "5.000"],
    [null, "Unavailable"],
  ])("keeps %s recent gifts qualified", (currency, expected) => {
    setup({
      data: {
        ...snapshot,
        recentGifts: snapshot.recentGifts.map((gift) => ({
          ...gift,
          currency,
        })),
      },
    });
    show();
    const gifts = screen.getByRole("region", { name: "Recent gifts" });
    expect(gifts.textContent).toContain(expected);
    expect(gifts.textContent).not.toContain("$50");
  });
});
