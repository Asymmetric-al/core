// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MetricTiles } from "../../../../packages/missionary/components/metric-tiles";

function gift(
  created_at: string,
  amount: number,
  currency: string | null = "USD",
) {
  return { id: created_at, created_at, amount, currency, status: "completed" };
}

const requests = vi.fn<typeof fetch>();

function showMetrics(response: Response) {
  requests.mockResolvedValueOnce(response);
  render(<MetricTiles missionaryId="fixture" />);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 15, 12));
  requests.mockReset();
  vi.stubGlobal("fetch", requests);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  const [request] = requests.mock.calls;

  if (
    requests.mock.calls.length !== 1 ||
    request?.[0] !==
      "/api/missionaries/fixture/metrics?months=25&month=2026-01" ||
    (request[1]?.method ?? "GET") !== "GET" ||
    !(request[1]?.signal instanceof AbortSignal) ||
    requests.mock.settledResults[0]?.type !== "fulfilled"
  ) {
    throw new Error(
      "Expected one completed metrics request with a cancellation signal",
    );
  }
});

test("announces metric loading and failures without presenting a failed request as zero giving", async () => {
  showMetrics(Response.json({ error: "Offline" }, { status: 503 }));
  expect(screen.getAllByRole("status").map((node) => node.textContent)).toEqual(
    ["Loading This Month", "Loading Last Month", "Loading Year to Date"],
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Unable to load donation metrics",
  );
});

test("shows no comparison instead of an invented percentage", async () => {
  showMetrics(
    Response.json({
      currency: "USD",
      donations: [
        gift("2026-01-05", 5000),
        gift("2025-11-05", 500),
        gift("2025-01-05", 4444),
      ],
    }),
  );
  await expect(
    screen.findAllByText("No prior-period comparison"),
  ).resolves.toHaveLength(1);
  expect(screen.queryByText("+100.0%")).toBeNull();
  expect(screen.getByText("+12.5%")).toBeTruthy();
});

test("keeps compact USD while exposing the exact original amount", async () => {
  showMetrics(
    Response.json({
      currency: "USD",
      donations: [gift("2026-01-05", 3_000_000), gift("2025-12-05", 2_050_050)],
    }),
  );
  const amounts = await screen.findAllByRole("heading", { name: "$30,000.00" });
  expect(amounts).toHaveLength(2);

  for (const amount of amounts) {
    expect(amount.textContent).toBe("$30k");
    expect(amount.getAttribute("title")).toBe("$30,000.00");
  }

  const lastMonth = screen.getByRole("heading", { name: "$20,500.50" });
  expect(lastMonth.textContent).toBe("$20.5k");
  expect(lastMonth.getAttribute("title")).toBe("$20,500.50");
});

test.each([null, "XXX"])(
  "suppresses monetary changes for unknown currency %s",
  async (currency) => {
    showMetrics(
      Response.json({
        currency,
        donations: [
          gift("2026-01-05", 8100, currency),
          gift("2025-12-05", 7200, currency),
          gift("2025-11-05", 6400, currency),
          gift("2025-01-05", 7200, currency),
        ],
      }),
    );
    await expect(
      screen.findAllByRole("heading", { name: "Unavailable" }),
    ).resolves.toHaveLength(3);
    expect(screen.queryAllByText("+12.5%")).toHaveLength(0);
    expect(screen.getByText(/currencies are mixed or unknown/)).toBeTruthy();
  },
);
