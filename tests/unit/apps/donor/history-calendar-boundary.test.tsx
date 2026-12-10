// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { HistorySkeleton } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/history-skeleton";
import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const PHONE = "(max-width: 639px)";

class MeasuredResizeObserver implements ResizeObserver {
  readonly #report: ResizeObserverCallback;

  constructor(report: ResizeObserverCallback) {
    this.#report = report;
  }

  observe = (target: Element) => {
    this.#report(
      [
        {
          target,
          contentRect: {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            width: 640,
            height: 240,
            right: 640,
            bottom: 240,
            toJSON: () => ({}),
          },
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this,
    );
  };

  unobserve = () => undefined;

  disconnect = () => undefined;
}

function answer(input: RequestInfo | URL): Response {
  const url = input instanceof Request ? input.url : String(input);
  if (url.endsWith("/api/donor/portal")) {
    return Response.json({
      portal: {
        profile: { displayName: "Avery Lopez" },
        summary: { statementYears: [] },
        donations: [],
        recurringGifts: [],
      },
    });
  }
  throw new Error(`Unexpected request: ${url}`);
}

const chartMonthLabels = () =>
  [
    ...document.querySelectorAll(
      ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
    ),
  ].map((tick) => tick.textContent);

async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mountAt(now: Date) {
  vi.useFakeTimers({ now });
  render(
    <QueryProvider>
      <DonorHistoryPage />
    </QueryProvider>,
  );
  for (let step = 0; step < 50 && chartMonthLabels().length === 0; step += 1) {
    await settle(10);
  }
}

beforeAll(async () => {
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/monthly-giving-chart");
}, 120_000);

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(answer));
  vi.stubGlobal("ResizeObserver", MeasuredResizeObserver);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === PHONE,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("moves the chart's month in progress from May to June while the history stays open", async () => {
  await mountAt(new Date(2024, 4, 31, 23, 59));
  expect(chartMonthLabels()).toEqual(["Jan", "Mar", "May"]);

  await settle(60_000);

  expect(chartMonthLabels()).toEqual(["Feb", "Apr", "Jun"]);
});

it("treats the open year as past once the history crosses into January", async () => {
  await mountAt(new Date(2024, 11, 31, 23, 59));
  expect(
    screen.getByText(
      "2 gifts to Clean Water Initiative and The Miller Family so far this year.",
    ),
  ).toBeTruthy();
  expect(chartMonthLabels()).toEqual([
    "Feb",
    "Apr",
    "Jun",
    "Aug",
    "Oct",
    "Dec",
  ]);

  await settle(60_000);

  expect(
    screen.getByText(
      "2 gifts to Clean Water Initiative and The Miller Family in 2024.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/so far this year/)).toBeNull();
  expect(chartMonthLabels()).toEqual([
    "Feb",
    "Apr",
    "Jun",
    "Aug",
    "Oct",
    "Dec",
  ]);
});

it("renders only its loading frame on the server, before the browser's month is known", () => {
  const html = renderToString(<DonorHistoryPage />);
  expect(html).toBe(renderToString(<HistorySkeleton />));
});
