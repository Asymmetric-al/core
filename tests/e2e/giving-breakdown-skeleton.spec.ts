import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();
const percentages = [45, 62, 38, 71, 55, 82, 48, 67, 41, 75, 58, 89, 52];

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

function requirePercentage(index: number): number {
  const value = percentages[index];

  if (value === undefined) {
    throw new Error(`Missing skeleton percentage at index ${index}`);
  }

  return value;
}

function readOverflow(page: Page) {
  return page.evaluate(() => {
    const fixture = document.querySelector('[data-testid="giving-loading"]');

    if (!fixture) {
      throw new Error("Missing giving-loading fixture element");
    }

    return {
      viewport: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      fixtureWidth: fixture.scrollWidth,
    };
  });
}

function readSkeletonBars(skeletons: Locator) {
  return skeletons.evaluateAll((nodes) =>
    nodes.slice(0, 13).map((node) => {
      const bounds = node.getBoundingClientRect();
      const parent = node.parentElement;

      if (!parent) {
        throw new Error("Missing skeleton bar parent column");
      }

      const column = parent.getBoundingClientRect();

      return {
        width: bounds.width,
        height: bounds.height,
        columnHeight: column.height,
        bottomGap: column.bottom - bounds.bottom,
        animationDuration: getComputedStyle(node).animationDuration,
      };
    }),
  );
}

function expectReducedMotionDuration(
  reducedMotion: "reduce" | "no-preference",
  animationDuration: string,
) {
  if (reducedMotion === "reduce") {
    expect(Number.parseFloat(animationDuration)).toBeLessThanOrEqual(0.00001);
  }
}

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-giving-skeleton-"),
  );
  const buildScript = path.join(bundleState.temporaryDirectory, "build.ts");
  await writeFile(
    buildScript,
    `const result = await Bun.build({
      entrypoints: [${JSON.stringify(path.join(root, "tests/e2e/fixtures/giving-breakdown-skeleton.tsx"))}],
      outdir: ${JSON.stringify(bundleState.temporaryDirectory)},
      target: "browser",
      format: "iife",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "loading-metrics", setup(build) {
        build.onResolve({ filter: /^@asym\\/lib\\/hooks$/ }, () => ({ path: "loading-state", namespace: "loading-metrics" }));
        build.onLoad({ filter: /.*/, namespace: "loading-metrics" }, () => ({
          contents: "export function useDonationMetrics() { return { isLoading: true, error: null, monthlyBreakdown: [] }; }",
          loader: "ts",
        }));
      }}],
    });
    if (!result.success) throw new Error(result.logs.join("\\n"));`,
  );
  execFileSync("bun", ["--no-env-file", buildScript], {
    cwd: root,
    stdio: "pipe",
    timeout: 30_000,
  });
  bundleState.javascript = await readFile(
    path.join(bundleState.temporaryDirectory, "giving-breakdown-skeleton.js"),
    "utf-8",
  );
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

for (const width of [320, 768, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    for (const reducedMotion of ["reduce", "no-preference"] as const) {
      test(`giving loading bars remain visible and proportional at ${width}px in ${theme}, motion ${reducedMotion}`, async ({
        page,
      }) => {
        const requests: string[] = [];
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/*", (route) => {
          requests.push(route.request().url());

          return route.abort();
        });
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion });
        await page.setContent(
          `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><title>Giving loading state</title></head><body><div id="root"></div></body></html>`,
        );
        await page.addStyleTag({ content: bundleState.css });
        await page.addScriptTag({ content: bundleState.javascript });

        const skeletons = page
          .getByTestId("giving-loading")
          .locator('[data-slot="skeleton"]');

        await expect(skeletons).toHaveCount(16);

        const overflow = await readOverflow(page);

        expect(overflow.pageWidth).toBeLessThanOrEqual(overflow.viewport);
        expect(overflow.fixtureWidth).toBeLessThanOrEqual(overflow.viewport);

        const bars = await readSkeletonBars(skeletons);

        for (const [index, bar] of bars.entries()) {
          expect(bar.width).toBeGreaterThan(0);
          expect(Number.isFinite(bar.columnHeight)).toBe(true);
          expect(bar.columnHeight).toBeGreaterThan(0);
          expect(bar.height).toBeGreaterThan(0);
          expect(
            Math.abs(
              bar.height - (bar.columnHeight * requirePercentage(index)) / 100,
            ),
          ).toBeLessThanOrEqual(1 / 64);
          expect(Math.abs(bar.bottomGap)).toBeLessThanOrEqual(1 / 64);
          expectReducedMotionDuration(reducedMotion, bar.animationDuration);
        }

        expect(errors).toEqual([]);
        expect(requests).toEqual([]);
      });
    }
  }
}
