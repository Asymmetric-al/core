import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

import type { Page } from "@playwright/test";

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-giving-page-preview-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      "tests/e2e/fixtures/giving-page-preview.tsx",
      "--target=browser",
      "--format=iife",
      "--define",
      'process.env.NODE_ENV="production"',
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 60_000 },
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

for (const { width, previewMode } of [
  { width: 375, previewMode: "mobile" },
  { width: 1280, previewMode: "desktop" },
] as const) {
  const openPreview = async (page: Page, longDraft = false) => {
    await page.route("**/*", (route) => route.abort());
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Giving Page preview</title><script>window.process = { env: {} };</script></head><body data-preview-mode="${previewMode}" ${longDraft ? "data-long-draft" : ""}><div id="root"></div></body></html>`,
    );
    await page.addStyleTag({ content: bundleState.css });
    await page.addScriptTag({ content: bundleState.javascript });

    const preview = page.locator("[data-giving-page-preview]");
    await expect(preview).toBeVisible();

    return preview;
  };

  test(`the ${previewMode} preview lets readers scroll through the full tagline and story`, async ({
    page,
  }) => {
    const preview = await openPreview(page, true);
    const tagline = preview.getByText(/next generation of leaders/);
    const story = preview.getByText(/Thank you for joining us/);

    for (const paragraph of [tagline, story]) {
      const clipped = await paragraph.evaluate(
        (node) => node.scrollHeight - node.clientHeight,
      );

      expect(clipped).toBeLessThanOrEqual(1);
    }

    const viewport = page.getByRole("region", {
      name: "Draft preview content",
    });

    await viewport.hover();
    await page.mouse.wheel(0, 120);
    await expect
      .poll(() => viewport.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);

    await page.getByRole("button", { pressed: true }).focus();
    await page.keyboard.press("Tab");
    await expect(viewport).toBeFocused();
    await page.keyboard.press("End");
    await expect
      .poll(() =>
        viewport.evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
  });

  test(`the ${previewMode} Giving Page preview at ${width}px shows only the public page's contents`, async ({
    page,
  }) => {
    const preview = await openPreview(page);
    await expect(page.getByText("Draft preview")).toBeVisible();

    const heading = preview.getByRole("heading", { level: 2 });
    await expect(heading).toHaveText("Support this work");
    await expect
      .poll(() =>
        heading.evaluate((node) => {
          let shown = 1;

          for (let at: Element | null = node; at; at = at.parentElement) {
            shown *= Number(getComputedStyle(at).opacity);
          }

          return shown;
        }),
      )
      .toBe(1);
    await expect(
      preview.getByText("Teaching in the Rift Valley"),
    ).toBeVisible();
    await expect(
      preview.getByText("We serve alongside local churches."),
    ).toBeVisible();
    await expect(preview).toHaveJSProperty("inert", true);
    await expect(
      page.getByRole("region", { name: "Draft preview content" }),
    ).toHaveJSProperty("tabIndex", -1);
    await expect(preview.locator("input, button, a, form")).toHaveCount(0);
    await expect(preview).not.toContainText(/USD|\$|Give|Donation amount/i);
    await expect(preview).not.toContainText(/Updates|approved public posts/);
    await expect(preview).not.toContainText(/Sam|Ortiz|\bSO\b|Nairobi/);
    await expect(preview).not.toContainText(/Our Story|Field Journal/);
    await expect(preview.getByRole("tab")).toHaveCount(0);
    await expect(
      preview.locator(
        ".lucide-check, .lucide-dollar-sign, .lucide-map-pin, .lucide-instagram, .lucide-facebook, .lucide-twitter, .lucide-youtube, .lucide-globe",
      ),
    ).toHaveCount(0);

    await expect(
      page.getByText(
        "Supporters see your public name, photo, tagline and story only after your organization approves them and publishes your page.",
      ),
    ).toBeVisible();
    await expect(page.getByText(/not live|isn’t live/)).toHaveCount(0);
    await expect(page.locator("[class*='animate-ping']")).toHaveCount(0);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);

    const toggle = page.getByRole("group", { name: "Draft preview" });

    const otherSize = toggle.getByRole("button", {
      name: previewMode === "mobile" ? "Desktop preview" : "Mobile preview",
    });

    await expect(otherSize).toHaveAttribute("aria-pressed", "false");
    await otherSize.click();
    await expect(otherSize).toHaveAttribute("aria-pressed", "true");
    await expect(preview).toHaveJSProperty("inert", true);
  });
}
