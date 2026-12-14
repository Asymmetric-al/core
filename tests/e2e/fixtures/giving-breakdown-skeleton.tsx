import * as React from "react";
import { createRoot } from "react-dom/client";

import { GivingBreakdownChart } from "../../../packages/missionary/components/giving-breakdown-chart";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(
  <main data-testid="giving-loading" className="w-full">
    <GivingBreakdownChart missionaryId="loading-fixture" />
  </main>,
);
