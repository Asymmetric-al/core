import { afterEach, describe, expect, it, vi } from "vitest";

import { configuredMaxWorkers } from "../../vitest.config.mts";

describe("configuredMaxWorkers", () => {
  it("takes a positive integer from CORE_VITEST_MAX_WORKERS on any platform", () => {
    expect(
      configuredMaxWorkers({ CORE_VITEST_MAX_WORKERS: "3" }, "linux"),
    ).toBe(3);
    expect(
      configuredMaxWorkers({ CORE_VITEST_MAX_WORKERS: " 12 " }, "win32"),
    ).toBe(12);
  });

  it("keeps today's default without it: 4 on Windows, Vitest's own elsewhere", () => {
    expect(configuredMaxWorkers({}, "win32")).toBe(4);
    expect(configuredMaxWorkers({}, "linux")).toBeUndefined();
    expect(configuredMaxWorkers({}, "darwin")).toBeUndefined();
  });

  it.each(["", "0", "-2", "1.5", "50%", "two", "03"])(
    "ignores a value that is not a positive integer (%j)",
    (value) => {
      expect(
        configuredMaxWorkers({ CORE_VITEST_MAX_WORKERS: value }, "linux"),
      ).toBeUndefined();
      expect(
        configuredMaxWorkers({ CORE_VITEST_MAX_WORKERS: value }, "win32"),
      ).toBe(4);
    },
  );
});

describe("the root configuration with CORE_VITEST_MAX_WORKERS set", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("caps the unit run and leaves the api-contract project serial", async () => {
    vi.stubEnv("CORE_VITEST_MAX_WORKERS", "3");
    vi.resetModules();

    const root = (await import("../../vitest.config.mts")).default;

    const apiContract = (
      await import("../../tests/integration/api-contract/vitest.config.mts")
    ).default;

    expect(root.test?.maxWorkers).toBe(3);
    expect(apiContract.test?.maxWorkers).toBe(1);
    expect(apiContract.test?.fileParallelism).toBe(false);
  });
});
