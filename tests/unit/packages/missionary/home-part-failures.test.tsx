// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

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
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DashboardHome } from "../../../../packages/missionary/components/dashboard-home";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../../apps/missionary/task-server";
import { metricsPath } from "../../../fixtures/missionary-metrics";

const METRICS = `GET ${metricsPath("explicit-fixture")}`;

const NO_SUPPORT = "We couldn’t load your monthly support.";
const NO_GIFTS = "We couldn’t load your recent gifts.";
const NO_UPDATES = "We couldn’t load your updates.";
const NO_CHART = "We couldn’t load your giving chart.";

const FALSE_CLAIMS =
  /\$0|No partners|No gifts|Gifts will show up|haven’t heard from you|all caught up|Nothing is waiting/u;

const unexpected: string[] = [];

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
  vi.useRealTimers();
  getQueryClient().clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

function daysAgo(days: number) {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

const everyPart = {
  profile: { id: "m1", displayName: "Jordan Hale", avatarUrl: null },
  support: {
    goalCents: null,
    goalCurrency: null,
    recurringMonthlyCents: 20_000,
    recurringCurrency: "USD",
    monthlyPartnerCount: 4,
    unnamedMonthlyPartnerCount: 1,
  },
  donorRelationships: [
    {
      id: "taylor",
      displayName: "Taylor Nguyen",
      email: null,
      phone: null,
      preferredContact: null,
      avatarUrl: null,
      location: null,
      status: "active",
      totalGivenCents: null,
      lastGiftAt: null,
      lastGiftAmountCents: null,
      giftCount: 1,
      frequency: null,
      tags: [],
      hasActivePledge: true,
    },
  ],
  recentGifts: [
    {
      id: "g1",
      donorId: "taylor",
      amountCents: 5000,
      currency: "USD",
      date: daysAgo(2),
      type: "One-Time",
    },
  ],
  ministryUpdates: [
    {
      id: "u1",
      title: "New classroom opens",
      excerpt: "We opened it",
      postType: "Story",
      imageUrl: null,
      visibility: "public",
      status: "published",
      createdAt: daysAgo(3),
      engagementCount: 0,
    },
  ],
  tasks: [],
};

const supportFailed = {
  support: {
    goalCents: null,
    goalCurrency: null,
    recurringMonthlyCents: null,
    recurringCurrency: null,
    monthlyPartnerCount: null,
  },
};

const giftsFailed = { recentGifts: null, donorRelationships: null };

async function home(
  portal: () => Response | Promise<Response>,
  metrics = () => Response.json({ donations: [], currency: "USD" }),
) {
  getQueryClient().setQueryDefaults(["missionary", "portal"], { retry: false });

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === METRICS) {
      return metrics();
    }

    if (request === "GET /api/follower-requests?status=pending") {
      return Response.json({ requests: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (request === "GET /api/missionary/portal") {
      return await portal();
    }

    unexpected.push(request);
    throw new Error(request);
  });

  render(
    <QueryClientProvider client={getQueryClient()}>
      <MotionProvider>
        <DashboardHome missionaryId="explicit-fixture" />
      </MotionProvider>
    </QueryClientProvider>,
  );
}

type MissingParts = Partial<
  typeof supportFailed &
    Record<
      keyof typeof giftsFailed | "ministryUpdates" | "tasks" | "publicPage",
      null
    >
>;

const answer = (parts: MissingParts) =>
  Response.json({ portal: { ...everyPart, ...parts } });

const card = async (name: string) =>
  await screen.findByRole("region", { name });

const failures = () =>
  screen.queryAllByRole("alert").map((alert) => alert.textContent);

function stat(region: HTMLElement, label: string) {
  return within(region).getByText(label).nextElementSibling?.textContent;
}

describe("refreshing a loaded Home", () => {
  const portalKey = ["missionary", "portal"];

  const refresh = () =>
    act(() => getQueryClient().invalidateQueries({ queryKey: portalKey }));

  it.each([
    ["a server error", () => new Response(null, { status: 500 })],
    ["a network error", () => Promise.reject(new TypeError("Offline"))],
    ["an unexpected response", () => Response.json({ portal: false })],
  ] as const)(
    "replaces a loaded Home with the unavailable state on %s until Try again succeeds (REQ28-Q08)",
    async (_reason, failure) => {
      let read: () => Response | Promise<Response> = () => answer({});
      await home(() => read());
      const gifts = await card("Recent gifts");
      expect(gifts.textContent).toContain("Taylor Nguyen");
      read = failure;
      await refresh();
      await screen.findByText("We couldn’t load your home page.");
      expect(screen.queryByRole("region", { name: "Recent gifts" })).toBeNull();
      expect(screen.queryByText("Taylor Nguyen")).toBeNull();
      expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
      expect(screen.queryByText(/may be out of date/)).toBeNull();

      const retry = screen.getByRole("button", { name: "Try again" });
      read = () => Response.json({ portal: { ...everyPart, recentGifts: [] } });
      retry.focus();
      fireEvent.click(retry);
      const recovered = await card("Recent gifts");
      await within(recovered).findByText(
        "Gifts will show up here as they arrive.",
      );
      expect(screen.queryByText("Taylor Nguyen")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { level: 1 }),
        ),
      );
    },
  );

  it.each([401, 403, 404, 410])(
    "withdraws the previous Home on %s even if the next read fails transiently",
    async (status) => {
      let read = () => answer({});
      await home(() => read());
      await screen.findByText("Taylor Nguyen");
      read = () => new Response(null, { status: 500 });
      await refresh();

      const firstRetry = await screen.findByRole("button", {
        name: "Try again",
      });

      expect(screen.queryByText("Taylor Nguyen")).toBeNull();

      read = () => new Response(null, { status });
      fireEvent.click(firstRetry);
      await waitFor(() =>
        expect(getQueryClient().getQueryData(portalKey)).toBeUndefined(),
      );
      await screen.findByText("We couldn’t load your home page.");
      expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
      expect(screen.queryByText("Taylor Nguyen")).toBeNull();

      const retry = screen.getByRole("button", { name: "Try again" });
      read = () => new Response(null, { status: 503 });
      fireEvent.click(retry);
      await waitFor(() => expect(retry.textContent).toBe("Try again"));
      expect(screen.queryByText(/may be out of date/)).toBeNull();
      expect(screen.queryByRole("region", { name: "Recent gifts" })).toBeNull();
      expect(screen.queryByText("Welcome back, Jordan")).toBeNull();

      read = () => Response.json({ portal: { ...everyPart, recentGifts: [] } });
      fireEvent.click(retry);
      await screen.findByText("Gifts will show up here as they arrive.");
      expect(screen.queryByText("Taylor Nguyen")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("keeps the first refusal when two Home retries overlap", async () => {
    let read = () => answer({});
    await home(() => read());
    await screen.findByText("Taylor Nguyen");
    read = () => new Response(null, { status: 503 });
    await refresh();
    const retry = await screen.findByRole("button", { name: "Try again" });

    const responses = vi
      .fn(read)
      .mockReturnValueOnce(new Response(null, { status: 403 }));

    read = responses;
    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    await waitFor(() =>
      expect(getQueryClient().isFetching({ queryKey: portalKey })).toBe(0),
    );
    expect(responses).toHaveBeenCalledOnce();
    await screen.findByText("We couldn’t load your home page.");
    expect(screen.queryByText("Taylor Nguyen")).toBeNull();
    expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
  });

  it("lets a worker setup refusal replace a previously loaded Home", async () => {
    let read = () => answer({});
    await home(() => read());
    await screen.findByText("Taylor Nguyen");
    read = () =>
      Response.json({ code: "WORKER_RECORD_NOT_SET_UP" }, { status: 409 });
    await refresh();
    await screen.findByTestId("worker-record-not-set-up");
    expect(screen.queryByText("Welcome back, Jordan")).toBeNull();
    expect(screen.queryByText("Taylor Nguyen")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Retry|Try again/ }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: "Add partner" })).toBeNull();
  });
});

describe("one part of Home that couldn’t load", () => {
  it("says so in the monthly support card only", async () => {
    await home(() => answer(supportFailed));
    const support = await card("Monthly support");

    expect(within(support).getByRole("alert").textContent).toBe(NO_SUPPORT);
    expect(stat(support, "Monthly partners")).toBe("Unavailable");
    await waitFor(() =>
      expect(stat(support, "This month so far")).toBe("$0.00"),
    );
    expect(support.textContent).not.toMatch(/No partners|a month|goal/u);
    expect(
      within(await card("Giving by month")).getByText(
        "The last 13 months. We couldn’t load what partners have committed, so there’s no commitment line.",
      ),
    ).toBeTruthy();
    expect(failures()).toEqual([NO_SUPPORT]);
    expect(
      within(await card("Recent gifts")).getByText("Taylor Nguyen"),
    ).toBeTruthy();
    expect(
      within(await card("Your latest updates")).getByText(
        "New classroom opens",
      ),
    ).toBeTruthy();
  });

  it("says so in the recent gifts card, and Needs you says it couldn’t check them", async () => {
    await home(() => answer(giftsFailed));
    const gifts = await card("Recent gifts");
    const needsYou = await card("Needs you");

    expect(within(gifts).getByRole("alert").textContent).toBe(NO_GIFTS);
    expect(gifts.textContent).not.toMatch(FALSE_CLAIMS);
    expect(needsYou.textContent).toContain("Couldn’t check for gifts to thank");
    expect(needsYou.textContent).not.toMatch(FALSE_CLAIMS);
    expect(failures()).toEqual([NO_GIFTS]);
    const support = await card("Monthly support");
    expect(support.textContent).toContain("$200.00");
    expect(stat(support, "Monthly partners")).toBe("4");
  });

  it("says so in the updates card only", async () => {
    await home(() => answer({ ministryUpdates: null }));
    const updates = await card("Your latest updates");

    expect(within(updates).getByRole("alert").textContent).toBe(NO_UPDATES);
    expect(updates.textContent).not.toMatch(FALSE_CLAIMS);
    expect(failures()).toEqual([NO_UPDATES]);
    expect((await card("Recent gifts")).textContent).toContain("$50.00");
  });

  it("shows the rest when a part no card uses couldn’t load", async () => {
    await home(() => answer({ tasks: null, publicPage: null }));

    expect((await card("Recent gifts")).textContent).toContain("$50.00");
    expect(failures()).toEqual([]);
  });

  it.each([
    ["4", everyPart.support],
    ["0", { ...supportFailed.support, monthlyPartnerCount: 0 }],
    ["Unavailable", supportFailed.support],
  ] as const)(
    "keeps Monthly partners at %s when giving totals fail",
    async (expected, support) => {
      await home(
        () => Response.json({ portal: { ...everyPart, support } }),
        () => new Response(null, { status: 500 }),
      );
      const region = await card("Monthly support");
      await within(region).findByText("We couldn’t load your giving totals.");
      expect(stat(region, "Monthly partners")).toBe(expected);
      expect(within(region).queryByText("This month so far")).toBeNull();
    },
  );

  it("offers Try again in the giving chart", async () => {
    let failing = true;
    await home(
      () => answer({}),
      () =>
        failing
          ? new Response(null, { status: 500 })
          : Response.json({ donations: [], currency: "USD" }),
    );
    const trend = await card("Giving by month");
    await expect(within(trend).findByText(NO_CHART)).resolves.toBeTruthy();
    failing = false;
    fireEvent.click(within(trend).getByRole("button", { name: "Try again" }));

    await expect(
      within(trend).findByText("No gifts in the last 13 months yet."),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["Monthly support", supportFailed, NO_SUPPORT, "$200.00"],
    ["Recent gifts", giftsFailed, NO_GIFTS, "$50.00"],
    [
      "Your latest updates",
      { ministryUpdates: null },
      NO_UPDATES,
      "New classroom opens",
    ],
  ])(
    "tries again from the %s card, keeping the rest of the page",
    async (name, failed, message, recovered) => {
      let next = Promise.withResolvers<Response>();
      let first = true;
      await home(() => {
        if (first) {
          first = false;

          return answer(failed);
        }

        return next.promise.then((response) => response.clone());
      });
      const region = await card(name);
      const firstAlert = within(region).getByRole("alert");

      const button = within(region).getByRole("button", { name: "Try again" });

      button.focus();
      fireEvent.click(button);
      expect(button.textContent).toBe("Trying again…");
      expect(screen.queryByLabelText("Loading your home page")).toBeNull();
      next.resolve(answer(failed));
      await waitFor(() => expect(button.textContent).toBe("Try again"));
      expect(document.activeElement).toBe(button);
      expect(within(region).getByRole("alert")).not.toBe(firstAlert);
      expect(within(region).getByRole("alert").textContent).toBe(message);

      next = Promise.withResolvers<Response>();
      fireEvent.click(button);
      next.resolve(answer({}));
      await waitFor(() => expect(region.textContent).toContain(recovered));
      expect(within(region).queryByRole("alert")).toBeNull();
      expect(document.activeElement).toBe(
        within(region).getByRole("heading", { name }),
      );
    },
  );

  it.each([
    ["Monthly support", supportFailed, "$200.00"],
    ["Recent gifts", giftsFailed, "$50.00"],
    ["Your latest updates", { ministryUpdates: null }, "New classroom opens"],
  ])(
    "loads the %s card on its own once its read answers again",
    async (name, failed, recovered) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let asked = 0;
      await home(() => {
        asked += 1;

        return answer(asked === 1 ? failed : {});
      });
      const region = await card(name);
      within(region).getByRole("button", { name: "Try again" }).focus();

      await vi.advanceTimersByTimeAsync(1000);
      await waitFor(() => expect(region.textContent).toContain(recovered));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(region).getByRole("heading", { name }),
        ),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toBe(2);
    },
  );

  it("asks on its own after 1, 2 and 4 seconds, then stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const waits: number[] = [];
    let askedAt = 0;
    await home(() => {
      waits.push(Math.round((Date.now() - askedAt) / 1000));
      askedAt = Date.now();

      return answer(giftsFailed);
    });
    await card("Recent gifts");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(waits.slice(1)).toEqual([1, 2, 4]);
    expect(failures()).toEqual([NO_GIFTS]);
  });

  it.each([401, 403, 500])(
    "still ends the whole page when the request itself is answered %s",
    async (status) => {
      await home(() => Response.json({ error: "no" }, { status }));

      await expect(
        screen.findByText("We couldn’t load your home page."),
      ).resolves.toBeTruthy();
      expect(screen.queryByRole("region", { name: "Recent gifts" })).toBeNull();
    },
  );
});

describe("Home giving chart with current USD commitments", () => {
  it.each([
    ["USD", "$0.00"],
    ["JPY", "¥0"],
  ])(
    "shows only the period when the last %s gift is older than the chart",
    async (currency, zero) => {
      await home(
        () => Response.json({ portal: { ...everyPart, recentGifts: [] } }),
        () =>
          Response.json({
            currency,
            donations: [
              {
                id: "older-gift",
                amount: 5000,
                currency,
                created_at: daysAgo(450),
                donation_type: "one_time",
                status: "completed",
              },
            ],
          }),
      );
      const chart = within(await card("Giving by month"));

      await expect(
        chart.findByText("No gifts in the last 13 months yet."),
      ).resolves.toBeTruthy();
      expect(chart.getByText("The last 13 months.")).toBeTruthy();
      expect(stat(await card("Monthly support"), "This month so far")).toBe(
        zero,
      );
    },
  );
});
