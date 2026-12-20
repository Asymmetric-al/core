import { readFileSync } from "node:fs";

import { afterEach, assert, describe, expect, it, vi } from "vitest";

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
    const spec = readFileSync(SPEC, "utf-8");

    const modes: string[] = [];

    for (const [, options] of spec.matchAll(
      /test\.describe\.configure\(\s*\{([^}]*)\}\s*\)/g,
    )) {
      assert.isDefined(options);
      const body = options.replaceAll(/\s+/g, " ").trim();

      if (body.includes("mode")) {
        modes.push(body);
      }
    }

    expect(modes).toEqual(['mode: LEVEL_2 ? "serial" : "default"']);
    expect(spec).not.toMatch(/test\.describe\.serial\(/);
  });

  it("keeps one worker, no parallel files and no retries, so the Level 1 journeys still run one after another in file order", async () => {
    const config = await journeyConfig(1);
    expect(config.workers).toBe(1);
    expect(config.fullyParallel).toBe(false);
    expect(config.retries).toBe(0);
  });

  it("caps a Level 1 run no lower than the number of Level 1 journeys, so a red run always names every failing journey", async () => {
    const spec = readFileSync(SPEC, "utf-8");

    const start = spec.indexOf(
      'test.describe("Guest giving with the switch on (Level 1',
    );

    const end = spec.indexOf('test.describe("Level 2:');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const journeys = spec.slice(start, end).match(/^ {2}test\(/gm) ?? [];
    expect(journeys.length).toBeGreaterThan(0);
    expect((await journeyConfig(1)).maxFailures).toBeGreaterThanOrEqual(
      journeys.length,
    );
  });

  it("sets no failure limit on the Level 2 proof, whose serial mode already stops at the first failure", async () => {
    expect((await journeyConfig(2)).maxFailures).toBe(0);
  });
});
