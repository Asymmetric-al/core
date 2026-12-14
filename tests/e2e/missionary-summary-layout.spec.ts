import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

function readPlaceholders(page: Page) {
  return page.locator('[data-slot="skeleton"]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const bounds = node.getBoundingClientRect();
      const parentElement = node.parentElement;

      if (!parentElement) {
        throw new Error("Missing skeleton parent element");
      }

      const parent = parentElement.getBoundingClientRect();

      return {
        right: bounds.right,
        left: bounds.left,
        parentRight: parent.right,
        parentLeft: parent.left,
        duration: getComputedStyle(node).animationDuration,
      };
    }),
  );
}

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-missionary-summary-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      "tests/e2e/fixtures/missionary-summary.tsx",
      "--target=browser",
      "--format=iife",
      "--define",
      'process.env.NODE_ENV="production"',
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

for (const theme of ["light", "dark"]) {
  for (const width of [375, 768, 1280]) {
    test(`missionary funds and loading placeholders fit ${width}px in ${theme}`, async ({
      page,
    }) => {
      await page.route("**/*", (route) => route.abort());
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setContent(
        `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Missionary summary layout</title></head><body><div id="root"></div></body></html>`,
      );
      await page.addStyleTag({ content: bundleState.css });
      await page.addScriptTag({ content: bundleState.javascript });
      await expect(page.getByTestId("missionary-summary")).toBeVisible();

      for (const balance of [0, -1234.56, 1_234_567_890_123.45]) {
        const card = page.getByTestId(`balance-${balance}`);
        await expect(card.getByRole("heading")).toHaveText(
          `$${balance.toLocaleString("en-US")}`,
        );

        const amount = await card.getByRole("heading").evaluate((node) => ({
          available: node.clientWidth,
          used: node.scrollWidth,
        }));

        expect(amount.used).toBeLessThanOrEqual(amount.available + 1);
      }

      await expect(
        page.getByTestId("metrics").locator('[data-slot="skeleton"]'),
      ).toHaveCount(16);
      await expect(
        page.getByTestId("chart").locator('[data-slot="skeleton"]'),
      ).toHaveCount(3);
      await expect(
        page.getByTestId("activity").locator('[data-slot="skeleton"]'),
      ).toHaveCount(19);

      const placeholders = await readPlaceholders(page);

      for (const placeholder of placeholders) {
        expect(placeholder.right).toBeLessThanOrEqual(
          placeholder.parentRight + 1,
        );
        expect(placeholder.left).toBeGreaterThanOrEqual(
          placeholder.parentLeft - 1,
        );
        expect(Number.parseFloat(placeholder.duration)).toBeLessThanOrEqual(
          0.001,
        );
      }

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    });
  }
}
