import { expect, test } from "vitest";

import { countResponse, emptyCounts, p95 } from "../../perf/report";

test("orders TTFB numerically across digit widths", () => {
  expect(p95([100, 20, 3])).toBe(100);
});

test("rounds the 95th percentile rank upward in 15 samples", () => {
  expect(p95(Array.from({ length: 15 }, (_, i) => i + 10))).toBe(24);
});

test("counts a 307 as an unexpected response", () => {
  const counts = emptyCounts();
  countResponse(counts, 307, 200);
  expect(counts.errors).toBe(1);
});
