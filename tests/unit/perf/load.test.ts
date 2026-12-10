import { afterEach, beforeEach, expect, it } from "vitest";
import { loadFixture } from "./load-fixture";

let local: Awaited<ReturnType<typeof loadFixture>>;
beforeEach(async () => {
  local = await loadFixture();
});
afterEach(async () => {
  await local.close();
});

it("refuses missing admission evidence on the warm page before applying load", async () => {
  local.fixture.warmReads = 0;
  const report = await local.run();
  expect(report.passed).toBe(false);
  expect(report.breaches).toContain("warm page: no admission read observed");
  expect(local.fixture.pages).toBe(1);
  expect(local.fixture.images).toBe(0);
});

it.each([
  ["pageReads", "admitted page"],
  ["prefetchReads", "prefetch request"],
  ["refusedReads", "refused page"],
] as const)(
  "judges %s without averaging it with other phases",
  async (key, label) => {
    for (const reads of [0, 1, 2]) {
      local.fixture[key] = reads;
      local.fixture.withdrawn = false;
      local.fixture.pages = 0;
      const report = await local.run(
        key === "refusedReads"
          ? async () => {
              local.fixture.withdrawn = true;
            }
          : undefined,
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
      const metric =
        key === "prefetchReads"
          ? report.prefetch
          : key === "refusedReads"
            ? report.page.refused
            : report.page.admitted;
      expect(metric.readsPerRequest).toBe(reads);
    }
  },
);

it("separates media admission from page admission and detects both missing and excess reads", async () => {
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
