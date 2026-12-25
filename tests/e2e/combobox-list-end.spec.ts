import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

const controls = [
  "searchable select",
  "table column filter",
  "table filter with one choice",
  "table filter with several choices",
  "partner picker",
  "support label filter",
  "conversation labels",
];

const windows = [
  { width: 320, height: 568, text: "100%" },
  { width: 1280, height: 720, text: "200%" },
  { width: 320, height: 568, text: "200%" },
];

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-combobox-list-end-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "tests/e2e/fixtures/build-donor-wallet.mjs",
      bundle,
      "tests/e2e/fixtures/combobox-list-end.tsx",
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

async function openList(page: Page, control: string, text: string) {
  await page.route("**/*", (route) => route.abort());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent(
    `<!doctype html><html lang="en" style="font-size: ${text}"><head><title>Searchable list</title></head><body><div id="root" data-control="${control}"></div></body></html>`,
  );
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await page.locator('main [aria-haspopup="dialog"]').click();
  await expect(page.getByRole("option")).toHaveCount(60);
}

async function edges(locator: Locator) {
  const box = await locator.boundingBox();

  if (!box) {
    throw new Error("Expected a bounding box");
  }

  return { top: box.y, bottom: box.y + box.height, height: box.height };
}

for (const control of controls) {
  for (const { width, height, text } of windows) {
    test(`${control} reaches its last option at ${width}x${height} with ${text} text`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await openList(page, control, text);

      const popup = page.locator('[data-slot="combobox-content"]');
      const list = popup.locator('[data-slot="combobox-list"]');
      const search = popup.locator('[data-slot="input-group"]');
      const last = page.getByRole("option", { name: "Option 60" });

      await expect(popup.getByRole("combobox")).toBeFocused();
      const searchHeight = (await edges(search)).height;
      await page.keyboard.press("End");
      await expect(last).toHaveAttribute("data-highlighted", "");

      await expect(async () => {
        const frame = await edges(popup);
        const scroller = await edges(list);
        const option = await edges(last);
        const field = await edges(search);

        expect(frame.top).toBeGreaterThanOrEqual(0);
        expect(frame.bottom).toBeLessThanOrEqual(height);
        expect(field.top).toBeGreaterThanOrEqual(frame.top);
        expect(field.height).toBe(searchHeight);
        expect(option.top).toBeGreaterThanOrEqual(field.bottom);
        expect(option.top).toBeGreaterThanOrEqual(scroller.top);
        expect(option.bottom).toBeLessThanOrEqual(scroller.bottom);
        expect(option.bottom).toBeLessThanOrEqual(frame.bottom);
      }).toPass({ timeout: 5000 });

      for (const button of await popup.getByRole("button").all()) {
        await button.focus();
        const action = await edges(button);
        const frame = await edges(popup);
        expect(action.top).toBeGreaterThanOrEqual(frame.top - 1);
        expect(action.bottom).toBeLessThanOrEqual(frame.bottom + 1);
      }
    });
  }
}
