// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { ComponentProps } from "react";
import { ReportLineChart } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportLineChart";
import { ReportBarChart } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportBarChart";

const day = { key: "day", label: "Day", value: 0, secondaryValue: null };

const series = {
  slice: "volume",
  generatedAt: "2026-11-11T00:00:00.000Z",
  unit: "count",
  total: 0,
  buckets: [day],
} satisfies ComponentProps<typeof ReportLineChart>["series"];

afterEach(cleanup);

test.each(["team-mix", "label-mix", "agent-mix"] as const)(
  "describes each %s bar in conversations, including a single conversation",
  (slice) => {
    render(
      <ReportBarChart
        title="Conversations by group"
        series={{
          ...series,
          slice,
          total: 3,
          buckets: [
            { ...day, key: "a", label: "A", value: 2 },
            { ...day, key: "b", label: "B", value: 1 },
          ],
        }}
      />,
    );
    expect(
      screen.getByRole("figure", {
        description: "A: 2 conversations. B: 1 conversation.",
      }),
    ).toBeTruthy();
  },
);

test.each([ReportLineChart, ReportBarChart])(
  "does not call a zero-filled ready series activity in %s",
  (Chart) => {
    render(<Chart title="Activity" series={series} />);
    expect(screen.getByText("No activity in this range")).toBeTruthy();
  },
);

test.each([ReportLineChart, ReportBarChart])(
  "gives %s a named figure, data summary and visible caveat",
  (Chart) => {
    render(
      <Chart
        title="Conversations created"
        series={{
          ...series,
          total: 3,
          buckets: [{ ...day, value: 3 }],
        }}
        note="Counts conversations created in this range."
      />,
    );
    expect(
      screen.getByRole("figure", { name: "Conversations created" }),
    ).toBeTruthy();
    expect(screen.getByText("Day: 3 conversations created.")).toBeTruthy();
    expect(
      screen.getByText("Counts conversations created in this range."),
    ).toBeTruthy();
  },
);

test.each([ReportLineChart, ReportBarChart])(
  "does not offer a retry without a handler in %s",
  (Chart) => {
    render(<Chart title="Activity" series={series} isError />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  },
);

test.each([ReportLineChart, ReportBarChart])(
  "retries %s rather than displaying zero data on error",
  (Chart) => {
    const retry = vi.fn<() => void>();
    render(<Chart title="Activity" series={series} isError onRetry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.queryByText("No activity in this range")).toBeNull();
  },
);
