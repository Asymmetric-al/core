import * as React from "react";
import { createRoot } from "react-dom/client";

import YearOverYearChart from "../../../apps/missionary/app/analytics/analytics-charts";
import { GivingBreakdownChart } from "../../../packages/missionary/components/giving-breakdown-chart";
import { MetricTiles } from "../../../packages/missionary/components/metric-tiles";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(
  <main className="p-4 bg-background text-foreground">
    {document.body.dataset.comparisonCurrency ? (
      <div className="h-72">
        <YearOverYearChart
          currency={document.body.dataset.comparisonCurrency}
          data={[
            { label: "Nov", thisYear: 74_123, lastYear: 12_000 },
            { label: "Dec", thisYear: 0, lastYear: 0 },
          ]}
        />
      </div>
    ) : (
      <>
        <MetricTiles missionaryId="local-chart-fixture" />
        <div data-testid="breakdown">
          <GivingBreakdownChart missionaryId="local-chart-fixture" />
        </div>
      </>
    )}
  </main>,
);
