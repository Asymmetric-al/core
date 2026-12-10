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
