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

  if (result === 404 && expected === 404) {
    counts.expected404++;
  }

  if (result === 404 && expected !== 404) {
    counts.unexpected404++;
  }

  if (result === "timeout") {
    counts.timeouts++;
  }

  if (result === "network") {
    counts.networkErrors++;
  }

  if (result !== expected) {
    counts.errors++;
  }
}

export function p95(values: number[]) {
  if (!values.length) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.ceil(values.length * 0.95) - 1] ?? null;
}

export type Samples = {
  visitors: number;
  durationSeconds: number;
  elapsedSeconds: number;
  thumbnails: number;
  pageMs: number[];
  imageMs: number[];
  counts: ReturnType<typeof emptyCounts>;
  pages: number;
  images: number;
  imageReads: number;
  pageReads: number;
  refused: number;
  refusedReads: number;
  prefetches: number;
  prefetchReads: number;
};

export function makeReport(
  s: Samples,
  budgets: Budgets,
  setupFailures: string[] = [],
) {
  const pageMs = p95(s.pageMs);
  const imageMs = p95(s.imageMs);
  const { requests: totalRequests, errors } = s.counts;
  const breaches = [...setupFailures];

  function metric(label: string, requests: number, admissionReads: number) {
    if (requests > 0 && admissionReads !== requests) {
      let reason = "fewer admission reads than requests";

      if (admissionReads <= 0) {
        reason = "no admission read observed";
      } else if (admissionReads > requests) {
        reason = "more than one admission read per request";
      }

      breaches.push(`${label}: ${reason}`);
    }

    return {
      requests,
      admissionReads,
      readsPerRequest: requests ? admissionReads / requests : null,
    };
  }

  const admitted = metric("admitted page", s.pages, s.pageReads);
  const refused = metric("refused page", s.refused, s.refusedReads);
  const image = metric("image request", s.images, s.imageReads);
  const prefetch = metric("prefetch request", s.prefetches, s.prefetchReads);

  if (errors) {
    breaches.push("unexpected response");
  }

  if (pageMs === null || pageMs >= budgets.pageMs) {
    breaches.push("page TTFB");
  }

  if (imageMs === null || imageMs >= budgets.imageMs) {
    breaches.push("image TTFB");
  }

  if (s.thumbnails > budgets.thumbnails) {
    breaches.push("thumbnail limit");
  }

  if (!totalRequests || !s.pages || !s.prefetches) {
    breaches.push("missing load samples");
  }

  return {
    visitors: s.visitors,
    durationSeconds: s.durationSeconds,
    load: {
      mode: "batched",
      elapsedSeconds: s.elapsedSeconds,
      pageRequestsPerSecond: s.elapsedSeconds
        ? (s.pages + s.refused) / s.elapsedSeconds
        : null,
      imageRequestsPerSecond: s.elapsedSeconds
        ? s.images / s.elapsedSeconds
        : null,
    },
    thumbnails: s.thumbnails,
    budgets,
    ...s.counts,
    errorRate: totalRequests ? errors / totalRequests : null,
    page: {
      admitted,
      refused,
      admittedSamples: s.pageMs.length,
      p95TtfbMs: pageMs,
    },
    image: {
      ...image,
      revalidatedSamples: s.imageMs.length,
      p95TtfbMs: imageMs,
    },
    prefetch,
    breaches,
    passed: breaches.length === 0,
  };
}
