export type Budgets = { pageMs: number; imageMs: number; thumbnails: number };
export const planBudgets: Budgets = {
  pageMs: 400,
  imageMs: 300,
  thumbnails: 24,
};

export function emptyCounts() {
  return {
    requests: 0,
    errors: 0,
    expected404: 0,
    unexpected404: 0,
    timeouts: 0,
    networkErrors: 0,
  };
}

export function countResponse(
  counts: ReturnType<typeof emptyCounts>,
  result: number | "timeout" | "network",
  expected: number,
) {
  counts.requests++;
  if (result === 404 && expected === 404) counts.expected404++;
  if (result === 404 && expected !== 404) counts.unexpected404++;
  if (result === "timeout") counts.timeouts++;
  if (result === "network") counts.networkErrors++;
  if (result !== expected) counts.errors++;
}

export function p95(values: number[]) {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[
    Math.ceil(values.length * 0.95) - 1
  ]!;
}

export type Samples = {
  visitors: number;
  durationSeconds: number;
  thumbnails: number;
  pageMs: number[];
  imageMs: number[];
  counts: ReturnType<typeof emptyCounts>;
  pages: number;
  pageReads: number;
  prefetches: number;
  prefetchReads: number;
};

export function makeReport(
  s: Samples,
  budgets: Budgets,
  breaches: string[] = [],
) {
  const pageMs = p95(s.pageMs);
  const imageMs = p95(s.imageMs);
  const { requests, errors } = s.counts;
  return {
    visitors: s.visitors,
    durationSeconds: s.durationSeconds,
    thumbnails: s.thumbnails,
    budgets,
    ...s.counts,
    errorRate: requests ? errors / requests : null,
    page: {
      views: s.pages,
      admittedSamples: s.pageMs.length,
      p95TtfbMs: pageMs,
      admissionReads: s.pageReads,
      readsPerView: s.pages ? s.pageReads / s.pages : null,
    },
    image: { revalidatedSamples: s.imageMs.length, p95TtfbMs: imageMs },
    prefetch: {
      requests: s.prefetches,
      admissionReads: s.prefetchReads,
      readsPerPrefetch: s.prefetches ? s.prefetchReads / s.prefetches : null,
    },
    breaches,
    passed:
      breaches.length === 0 &&
      errors === 0 &&
      requests > 0 &&
      s.pages > 0 &&
      s.prefetches > 0 &&
      pageMs !== null &&
      pageMs < budgets.pageMs &&
      imageMs !== null &&
      imageMs < budgets.imageMs &&
      s.thumbnails <= budgets.thumbnails,
  };
}
