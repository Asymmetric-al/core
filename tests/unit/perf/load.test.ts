import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadFixture } from "./load-fixture";

let local: Awaited<ReturnType<typeof loadFixture>>;

beforeEach(async () => {
  local = await loadFixture();
});

afterEach(async () => {
  await local.close();
});

test("refuses missing admission evidence on the warm page before applying load", async () => {
  local.fixture.warmReads = 0;
  const report = await local.run();
  expect(report.passed).toBe(false);
  expect(report.breaches).toContain("warm page: no admission read observed");
  expect(local.fixture.pages).toBe(1);
  expect(local.fixture.images).toBe(0);
});

test("refuses to judge reads once the database has dropped counted statements", async () => {
  local.fixture.evictions = 1;
  await expect(local.run()).rejects.toThrow("dropped statements");
});

test("refuses to judge reads once the database's statement counts were reset during the run", async () => {
  await expect(
    local.run(async () => {
      local.fixture.statsReset = "2026-12-22 09:00:01+00";
    }),
  ).rejects.toThrow("were reset");
});

test.each([
  ["pageReads", "admitted page"],
  ["prefetchReads", "prefetch request"],
  ["refusedReads", "refused page"],
] as const)(
  "judges %s without averaging it with other phases",
  async (key, label) => {
    const withdraw = async () => {
      local.fixture.withdrawn = true;
    };

    for (const reads of [0, 1, 2]) {
      local.fixture[key] = reads;
      local.fixture.withdrawn = false;
      local.fixture.pages = 0;

      const report = await local.run(
        key === "refusedReads" ? withdraw : undefined,
      );

      expect(report.breaches).toEqual(
        reads === 1
          ? []
          : [
              label +
                (reads === 0
                  ? ": no admission read observed"
                  : ": more than one admission read per request"),
            ],
      );
      expect(report.passed).toBe(reads === 1);

      const metric = {
        prefetchReads: report.prefetch,
        refusedReads: report.page.refused,
        pageReads: report.page.admitted,
      }[key];

      expect(metric.readsPerRequest).toBe(reads);
    }
  },
);

test("separates media admission from page admission and detects both missing and excess reads", async () => {
  for (const reads of [0, 1, 2]) {
    local.fixture.imageReads = reads;
    local.fixture.pages = 0;
    const report = await local.run();
    expect(report.image.readsPerRequest).toBe(reads);
    expect(report.passed).toBe(reads === 1);
    expect(report.image.admissionReads).toBe(report.image.requests * reads);
    expect(report.page.admitted.readsPerRequest).toBe(1);
  }
});

test("expects 404 only after the withdrawal has committed", async () => {
  local.fixture.refusedReads = 1;

  const report = await local.run(async () => {
    local.fixture.withdrawn = true;
  });

  expect(report.errors).toBe(0);
  expect(report.expected404).toBeGreaterThan(0);
});

test("takes page TTFB before consuming a slow body", async () => {
  const clock = performance.now.bind(performance);
  const httpFetch = globalThis.fetch;
  let bodyTime = 0;

  const timer = vi
    .spyOn(performance, "now")
    .mockImplementation(() => clock() + bodyTime);

  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const response = await httpFetch(input, init);

      if (
        new URL(input instanceof Request ? input.url : input).pathname ===
        "/tp3-directory"
      ) {
        const consume = response.arrayBuffer.bind(response);
        vi.spyOn(response, "arrayBuffer").mockImplementation(async () => {
          const bytes = await consume();
          bodyTime += 60_000;

          return bytes;
        });
      }

      return response;
    });

  try {
    const report = await local.run();
    expect(bodyTime).toBeGreaterThanOrEqual(60_000);
    expect(report.page.p95TtfbMs).toBeLessThan(60_000);
  } finally {
    transport.mockRestore();
    timer.mockRestore();
  }
});

test("sends each validator when measuring a 304", async () => {
  const report = await local.run();
  expect(local.fixture.conditional).toBe(report.image.requests);
  expect(report.image.revalidatedSamples).toBeGreaterThan(0);
});

test("fails the page latency budget when headers arrive late", async () => {
  local.fixture.pageDelay = 450;
  const report = await local.run();
  expect(report.page.p95TtfbMs).toBeGreaterThanOrEqual(400);
  expect(report.breaches).toContain("page TTFB");
});

test.each([404, 307])(
  "counts a live page returning %i as an error",
  async (status) => {
    local.fixture.pageStatus = status;
    const report = await local.run();
    expect(report.errors).toBeGreaterThan(0);
    expect(report.passed).toBe(false);
    expect(report.unexpected404 > 0).toBe(status === 404);
  },
);

test("rejects an unconditional 200 in the revalidation phase", async () => {
  local.fixture.imageStatus = 200;
  const report = await local.run();
  expect(report.errors).toBe(report.image.requests);
  expect(report.image.revalidatedSamples).toBe(0);
  expect(report.passed).toBe(false);
});

test("rejects a stale 200 after withdrawal", async () => {
  local.fixture.refusedStatus = 200;

  const report = await local.run(async () => {
    local.fixture.withdrawn = true;
  });

  expect(report.expected404).toBe(0);
  expect(report.errors).toBeGreaterThan(0);
});

test("records a refused connection", async () => {
  await local.close();
  const report = await local.run();
  expect(report.networkErrors).toBe(1);
  expect(report.passed).toBe(false);
});

test("records a hanging image as a timeout", async () => {
  local.fixture.hangingImage = true;
  const report = await local.run();
  expect(report.timeouts).toBe(1);
  expect(report.passed).toBe(false);
}, 30_000);

test("rejects a directory containing an eager thumbnail", async () => {
  local.fixture.eager = true;
  const report = await local.run();
  expect(report.breaches).toContain("thumbnail is not lazy");
  expect(report.passed).toBe(false);
});

test("reports achieved page and image rates over the elapsed batched load", async () => {
  local.fixture.refusedReads = 1;

  const report = await local.run(async () => {
    local.fixture.withdrawn = true;
  });

  const actual = report.load;
  expect(actual.mode).toBe("batched");
  expect(actual.elapsedSeconds).toBeGreaterThan(report.durationSeconds);
  expect(actual.pageRequestsPerSecond).toBeCloseTo(
    (report.page.admitted.requests + report.page.refused.requests) /
      actual.elapsedSeconds,
  );
  expect(actual.imageRequestsPerSecond).toBeCloseTo(
    report.image.requests / actual.elapsedSeconds,
  );
});
