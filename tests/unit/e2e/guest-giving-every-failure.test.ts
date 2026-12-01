import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

const SPEC = "tests/e2e/guest-giving.spec.ts";

async function journeyConfig(level: 1 | 2) {
  vi.resetModules();
  vi.stubEnv("GIVING_STRIPE_TEST_PROOF", level === 2 ? "1" : "");
  return (await import("../../../playwright.guest-giving.config")).default;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("AL-2671: one run of the guest-giving journeys reports every failure", () => {
  it("runs the Level 1 journeys without serial mode, which skips every journey after the first failure, and keeps Level 2 serial", () => {
    const spec = readFileSync(SPEC, "utf8");
    const modes = [
      ...spec.matchAll(/test\.describe\.configure\(\s*\{([^}]*)\}\s*\)/g),
    ]
      .map((match) => match[1]!.replace(/\s+/g, " ").trim())
      .filter((body) => body.includes("mode"));
    expect(modes).toEqual(['mode: LEVEL_2 ? "serial" : "default"']);
    expect(spec).not.toMatch(/test\.describe\.serial\(/);
  });

  it("keeps one worker, no parallel files and no retries, so the Level 1 journeys still run one after another in file order", async () => {
    const config = await journeyConfig(1);
    expect(config.workers).toBe(1);
    expect(config.fullyParallel).toBe(false);
    expect(config.retries).toBe(0);
  });

  it("stops a Level 1 run after ten failures, so a server that stopped answering cannot use up the step's time limit", async () => {
    expect((await journeyConfig(1)).maxFailures).toBe(10);
  });

  it("sets no failure limit on the Level 2 proof, whose serial mode already stops at the first failure", async () => {
    expect((await journeyConfig(2)).maxFailures).toBe(0);
  });
});
