import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();
const bundle = { directory: "", javascript: "", css: "" };

test.beforeAll(async () => {
  bundle.directory = await mkdtemp(path.join(os.tmpdir(), "core-follow-ups-"));
  const buildScript = path.join(bundle.directory, "build.ts");
  await writeFile(
    buildScript,
    `const result = await Bun.build({
      entrypoints: [${JSON.stringify(path.join(root, "tests/e2e/fixtures/follow-up-cards.tsx"))}],
      outdir: ${JSON.stringify(bundle.directory)},
      target: "browser",
      format: "iife",
      banner: 'globalThis.process ??= { env: { NODE_ENV: "production", SKIP_ENV_VALIDATION: "1" } };',
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (!result.success) throw new Error(result.logs.join("\\n"));`,
  );
  execFileSync("bun", ["--no-env-file", buildScript], {
    cwd: root,
    stdio: "pipe",
    timeout: 60_000,
  });
  bundle.javascript = await readFile(
    path.join(bundle.directory, "follow-up-cards.js"),
    "utf-8",
  );
  bundle.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.afterAll(async () => {
  if (bundle.directory) {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

for (const width of [320, 390]) {
  test(`a follow-up card with a long commitment number stays inside the page at ${width}px`, async ({
    page,
  }) => {
    await page.route("**/*", (route) => route.abort());
    await page.setViewportSize({ width, height: 844 });
    await page.setContent(
      '<!doctype html><html lang="en"><head><title>Tasks</title></head><body><div id="root"></div></body></html>',
    );
    await page.addStyleTag({ content: bundle.css });
    await page.addScriptTag({ content: bundle.javascript });

    const cards = page.locator('[data-slot="item"]');
    await expect(cards).toHaveCount(2);

    const edges = await cards.evaluateAll((nodes) =>
      nodes.map((node) => {
        const card = node.getBoundingClientRect();

        const inside = [...node.querySelectorAll("*")].map(
          (part) => part.getBoundingClientRect().right,
        );

        return { card: card.right, widest: Math.max(...inside) };
      }),
    );

    for (const { card, widest } of edges) {
      expect(card).toBeLessThanOrEqual(width);
      expect(widest).toBeLessThanOrEqual(card);
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}
