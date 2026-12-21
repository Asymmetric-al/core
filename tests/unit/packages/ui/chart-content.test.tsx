import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ChartContainer,
  ChartLegendContent,
  ChartTooltipContent,
} from "@asym/ui/components/shadcn/chart";

import type { ReactNode } from "react";

// Server rendering cannot measure a responsive chart. Keep the real Recharts
// content contracts and bypass only its browser-dependent sizing boundary.
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Static markup has no measured container size. Only ResponsiveContainer is bypassed so real tooltip and legend formatters run on the original series data.
vi.mock(
  "../../../../packages/ui/node_modules/recharts",
  async (importOriginal) => {
    const upstream =
      await importOriginal<
        typeof import("../../../../packages/ui/node_modules/recharts")
      >();

    return {
      ...upstream,
      ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
    };
  },
);

const config = {
  donations: { label: "Donations", color: "var(--chart-1)" },
  pledges: { label: "Pledges", color: "var(--chart-2)" },
};

function renderContent(children: ReactNode) {
  return renderToStaticMarkup(
    <ChartContainer config={config}>{children}</ChartContainer>,
  );
}

describe("shared chart content contracts", () => {
  it("counts only visible tooltip entries when passing the formatter index", () => {
    const row = { donations: 0, pledges: -10 };

    const donations = {
      graphicalItemId: "donations",
      dataKey: "donations",
      name: "donations",
      value: 0,
      payload: row,
    };

    const pledges = {
      graphicalItemId: "pledges",
      dataKey: "pledges",
      name: "pledges",
      value: -10,
      payload: row,
    };

    const formatter = vi.fn(() => <span>Amount</span>);

    renderContent(
      <ChartTooltipContent
        active
        payload={[
          { graphicalItemId: "hidden", type: "none" },
          donations,
          { graphicalItemId: "hidden", type: "none" },
          pledges,
        ]}
        formatter={formatter}
      />,
    );

    expect(formatter).toHaveBeenCalledTimes(2);
    expect(formatter).toHaveBeenNthCalledWith(
      1,
      0,
      "donations",
      donations,
      0,
      row,
    );
    expect(formatter).toHaveBeenNthCalledWith(
      2,
      -10,
      "pledges",
      pledges,
      1,
      row,
    );
  });

  it("renders configured tooltip labels and formatted values", () => {
    const markup = renderContent(
      <ChartTooltipContent
        active
        label="donations"
        payload={[
          {
            graphicalItemId: "donations",
            dataKey: "donations",
            name: "donations",
            value: 1250,
            color: "var(--chart-1)",
            payload: { donations: 1250 },
          },
        ]}
      />,
    );

    expect(markup).toContain("Donations");
    expect(markup).toContain("1,250");
    expect(markup).toContain("--color-bg:var(--chart-1)");
  });

  it("passes the original series item and source row to formatters", () => {
    const row = { donations: 35 };

    const item = {
      graphicalItemId: "donations",
      dataKey: "donations",
      name: "donations",
      value: 35,
      payload: row,
    };

    const formatter = vi.fn(() => <span>Custom amount</span>);

    const markup = renderContent(
      <ChartTooltipContent active payload={[item]} formatter={formatter} />,
    );

    expect(markup).toContain("Custom amount");
    expect(formatter).toHaveBeenCalledWith(35, "donations", item, 0, row);
  });

  it("omits inactive tooltips and legend entries explicitly hidden by Recharts", () => {
    const markup = renderContent(
      <>
        <ChartTooltipContent active={false} payload={[]} />
        <ChartLegendContent
          verticalAlign="top"
          payload={[
            {
              dataKey: "donations",
              value: "donations",
              color: "var(--chart-1)",
            },
            { dataKey: "pledges", value: "pledges", type: "none" },
          ]}
        />
      </>,
    );

    expect(markup).toContain("Donations");
    expect(markup).not.toContain("Pledges");
    expect(markup).toContain("pb-3");
    expect(markup).not.toContain("min-w-[8rem]");
  });
});

describe("shared chart config lookups", () => {
  const monthConfig = {
    jan: { label: "January" },
    feb: { label: "February" },
    total: { label: "Total" },
    value: { label: "Fallback" },
  };

  function renderWithMonths(children: ReactNode) {
    return renderToStaticMarkup(
      <ChartContainer config={monthConfig}>{children}</ChartContainer>,
    );
  }

  it("names a series from the row field that nameKey points to", () => {
    const markup = renderWithMonths(
      <ChartTooltipContent
        active
        hideLabel
        nameKey="month"
        payload={[
          {
            graphicalItemId: "total",
            dataKey: "total",
            name: "total",
            value: 5,
            payload: { month: "jan", total: 5 },
          },
        ]}
      />,
    );

    expect(markup).toContain("January");
    expect(markup).not.toContain("Total");
  });

  it("prefers a text field on the series item over the same field on its row", () => {
    const item = {
      graphicalItemId: "total",
      dataKey: "total",
      name: "total",
      value: 5,
      month: "feb",
      payload: { month: "jan", total: 5 },
    };

    const markup = renderWithMonths(
      <ChartTooltipContent active hideLabel nameKey="month" payload={[item]} />,
    );

    expect(markup).toContain("February");
    expect(markup).not.toContain("January");
  });

  it("reads the tooltip label through labelKey instead of the label text", () => {
    const markup = renderWithMonths(
      <ChartTooltipContent
        active
        label="ignored"
        labelKey="month"
        payload={[
          {
            graphicalItemId: "total",
            dataKey: "total",
            name: "total",
            value: 5,
            payload: { month: "jan", total: 5 },
          },
        ]}
      />,
    );

    expect(markup).toContain("January");
    expect(markup).not.toContain("ignored");
  });

  it("shows an unconfigured label as written", () => {
    const markup = renderWithMonths(
      <ChartTooltipContent
        active
        label="Q3"
        payload={[
          {
            graphicalItemId: "total",
            dataKey: "total",
            name: "total",
            value: 5,
            payload: {},
          },
        ]}
      />,
    );

    expect(markup).toContain("Q3");
  });

  it("does not fall back to the value config for a function dataKey without a name", () => {
    const item = {
      graphicalItemId: "total",
      dataKey: (row: { total: number }) => row.total,
      name: "",
      value: 5,
      payload: { total: 5 },
    };

    const markup = renderWithMonths(
      <ChartTooltipContent active hideLabel payload={[item]} />,
    );

    expect(markup).toContain("5");
    expect(markup).not.toContain("Fallback");
  });

  it("colours the indicator from the row fill unless a colour is passed", () => {
    const item = {
      graphicalItemId: "total",
      dataKey: "total",
      name: "total",
      value: 5,
      color: "#000000",
      payload: { fill: "#123456", total: 5 },
    };

    const fromRow = renderWithMonths(
      <ChartTooltipContent active hideLabel payload={[item]} />,
    );

    const fromProp = renderWithMonths(
      <ChartTooltipContent active hideLabel color="#abcdef" payload={[item]} />,
    );

    expect(fromRow).toContain("--color-bg:#123456");
    expect(fromRow).toContain("--color-border:#123456");
    expect(fromProp).toContain("--color-bg:#abcdef");
    expect(fromProp).not.toContain("#123456");
  });

  it("skips the formatter for an unnamed series", () => {
    const formatter = vi.fn(() => <span>Custom amount</span>);

    const markup = renderWithMonths(
      <ChartTooltipContent
        active
        hideLabel
        formatter={formatter}
        payload={[
          {
            graphicalItemId: "total",
            dataKey: "total",
            name: "",
            value: 5,
            payload: {},
          },
        ]}
      />,
    );

    expect(formatter).not.toHaveBeenCalled();
    expect(markup).toContain("5");
  });

  it("names legend entries through nameKey and colours their swatches", () => {
    const entry = {
      dataKey: "total",
      value: "total",
      color: "#abcdef",
      payload: { month: "feb" },
    };

    const markup = renderWithMonths(
      <ChartLegendContent nameKey="month" payload={[entry]} />,
    );

    expect(markup).toContain("February");
    expect(markup).toContain("--legend-color:#abcdef");
    expect(markup).toContain("pt-3");
  });
});
