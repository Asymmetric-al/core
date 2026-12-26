// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

import { MotionProvider } from "@asym/lib/motion-provider";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DashboardHome } from "../../../../packages/missionary/components/dashboard-home";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../../apps/missionary/task-server";
import { SupportCard } from "../../../../packages/missionary/components/home/home-cards";
import { metricsPath } from "../../../fixtures/missionary-metrics";

const mocks = { refetch: vi.fn<() => void>() };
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
  getQueryClient().clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

const snapshot = {
  profile: { id: "m1", displayName: "Jordan Hale", avatarUrl: null },
  support: null,
  donorRelationships: [],
  recentGifts: [],
  ministryUpdates: [],
};

async function failedHome() {
  const client = getQueryClient();
  client.setQueryDefaults(["missionary", "portal"], { retry: false });
  const pending = Promise.withResolvers<Response>();
  const retry = vi.fn(() => pending.promise);
  let initial = true;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === `GET ${metricsPath("explicit-fixture")}`) {
      return Response.json({ currency: "USD", donations: [] });
    }

    if (request === "GET /api/follower-requests?status=pending") {
      return Response.json({ requests: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (request === "GET /api/missionary/portal") {
      if (initial) {
        initial = false;
        throw new Error("Local fixture failure");
      }

      return await retry();
    }

    unexpected.push(request);
    throw new Error(request);
  });
  render(<QueryClientProvider client={client}>{home()}</QueryClientProvider>);
  await screen.findByRole("button", { name: "Try again" });

  return { retry, pending };
}

const home = () => (
  <MotionProvider>
    <DashboardHome missionaryId="explicit-fixture" />
  </MotionProvider>
);

/** Focuses Try again and presses it, as a keyboard user would. */
function pressTryAgain() {
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);

  return button;
}

describe("home page Try again", () => {
  it("keeps focus on the button while retrying, then lands on the page heading", async () => {
    const { retry, pending } = await failedHome();
    const button = pressTryAgain();

    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.textContent).toBe("Trying again…");
    expect(screen.queryByLabelText("Loading your home page")).toBeNull();

    pending.resolve(Response.json({ portal: snapshot }));
    await waitFor(() => expect(button.isConnected).toBe(false));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Welcome back, Jordan" }),
    );
  });

  it("leaves focus on the button and announces again when the retry fails again", async () => {
    const { retry, pending } = await failedHome();
    const firstAlert = screen.getByRole("alert");
    const button = pressTryAgain();
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    pending.reject(new Error("Still failing"));
    await waitFor(() => expect(button.textContent).toBe("Try again"));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(button.textContent).toBe("Try again");
    // A new alert node, so the unchanged message is read out again.
    expect(screen.getByRole("alert")).not.toBe(firstAlert);
  });
});

describe("giving totals Try again", () => {
  function card(props: { failed: boolean; loading: boolean }) {
    return (
      <SupportCard
        committedCents={10_000}
        committedCurrency="USD"
        goalCents={20_000}
        goalCurrency="USD"
        metricsCurrency="USD"
        thisMonthCents={500}
        lastMonthCents={600}
        yearCents={700}
        monthlyPartners={2}
        metricsLoading={props.loading}
        metricsFailed={props.failed}
        onRetryMetrics={mocks.refetch}
      />
    );
  }

  it("keeps focus on the button while retrying, then lands on the card heading", () => {
    const view = render(card({ failed: true, loading: false }));
    const button = pressTryAgain();
    expect(mocks.refetch).toHaveBeenCalledOnce();

    view.rerender(card({ failed: false, loading: true }));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");

    view.rerender(card({ failed: false, loading: false }));
    const region = screen.getByRole("region", { name: "Monthly support" });
    expect(within(region).getByText("This month so far")).toBeTruthy();
    expect(document.activeElement).toBe(
      within(region).getByRole("heading", { name: "Monthly support" }),
    );
  });

  it("leaves focus on the button and announces again when the totals still can't load", () => {
    const view = render(card({ failed: true, loading: false }));
    const firstAlert = screen.getByRole("alert");
    const button = pressTryAgain();
    view.rerender(card({ failed: false, loading: true }));
    view.rerender(card({ failed: true, loading: false }));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.getByRole("alert")).not.toBe(firstAlert);
  });
});
