import { describe, expect, it } from "vitest";

import { countResponse, emptyCounts, makeReport, p95 } from "../../perf/report";

const sample = () => ({
  visitors: 1,
  durationSeconds: 2,
  elapsedSeconds: 4,
  thumbnails: 24,
  pageMs: [399.9],
  imageMs: [299.9],
  counts: { ...emptyCounts(), requests: 26 },
  pages: 1,
  images: 1,
  imageReads: 1,
  refused: 0,
  refusedReads: 0,
  prefetches: 1,
  pageReads: 1,
  prefetchReads: 1,
});

const budgets = { pageMs: 400, imageMs: 300, thumbnails: 24 };

describe("public release load report", () => {
  it("uses the nearest rank for small samples, ties and an outlier", () => {
    expect(p95([11, 1, 1])).toBe(11);
    expect(p95([...Array.from({ length: 19 }, () => 7), 999])).toBe(7);
    expect(p95([])).toBeNull();
  });

  it("fails both latency budgets when the percentile samples are missing", () => {
    const missing: number[] = [];
    missing.length = 1;

    const report = makeReport(
      { ...sample(), pageMs: missing, imageMs: missing },
      budgets,
    );

    expect(report.passed).toBe(false);
    expect(report.breaches).toEqual(["page TTFB", "image TTFB"]);
    expect(report.page.p95TtfbMs).toBeNull();
    expect(report.image.p95TtfbMs).toBeNull();
  });

  it("counts unexpected statuses, timeout and refusal exactly once each", () => {
    const counts = emptyCounts();

    for (const result of [200, 500, 404, "timeout", "network"] as const) {
      countResponse(counts, result, 200);
    }

    countResponse(counts, 404, 404);
    countResponse(counts, 200, 404);
    expect(counts).toEqual({
      requests: 7,
      errors: 5,
      expected404: 1,
      unexpected404: 1,
      timeouts: 1,
      networkErrors: 1,
    });
    expect(makeReport({ ...sample(), counts }, budgets).errorRate).toBe(5 / 7);
  });

  it("enforces strict latency and inclusive image-count budgets and requires evidence", () => {
    expect(makeReport(sample(), budgets).passed).toBe(true);

    for (const delta of [
      { pageMs: [400] },
      { pageMs: [400.1] },
      { imageMs: [300] },
      { imageMs: [300.1] },
      { thumbnails: 25 },
      { pageMs: [] },
      { imageMs: [] },
      { prefetches: 0 },
      { pages: 0 },
      { counts: { ...emptyCounts(), requests: 1, errors: 1 } },
    ]) {
      expect(makeReport({ ...sample(), ...delta }, budgets).passed).toBe(false);
    }

    expect(makeReport({ ...sample(), thumbnails: 23 }, budgets).passed).toBe(
      true,
    );
  });

  it("prints a stable report with separately attributed reads and latency samples", () => {
    expect(
      makeReport(
        {
          ...sample(),
          pages: 3,
          pageReads: 6,
          prefetches: 4,
          prefetchReads: 4,
        },
        budgets,
      ),
    ).toStrictEqual({
      visitors: 1,
      durationSeconds: 2,
      load: {
        mode: "batched",
        elapsedSeconds: 4,
        pageRequestsPerSecond: 0.75,
        imageRequestsPerSecond: 0.25,
      },
      thumbnails: 24,
      budgets,
      requests: 26,
      errors: 0,
      expected404: 0,
      unexpected404: 0,
      timeouts: 0,
      networkErrors: 0,
      errorRate: 0,
      page: {
        admitted: { requests: 3, admissionReads: 6, readsPerRequest: 2 },
        refused: { requests: 0, admissionReads: 0, readsPerRequest: null },
        admittedSamples: 1,
        p95TtfbMs: 399.9,
      },
      image: {
        requests: 1,
        admissionReads: 1,
        readsPerRequest: 1,
        revalidatedSamples: 1,
        p95TtfbMs: 299.9,
      },
      prefetch: { requests: 4, admissionReads: 4, readsPerRequest: 1 },
      breaches: ["admitted page: more than one admission read per request"],
      passed: false,
    });
  });
});
