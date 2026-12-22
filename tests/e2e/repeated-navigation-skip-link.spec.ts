import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();
const origin = "http://skip-link.fixture.test";

const bundle = { directory: "", javascript: "", css: "", payloadSrOnly: "" };

test.beforeAll(async () => {
  bundle.directory = await mkdtemp(path.join(os.tmpdir(), "core-skip-link-"));

  const outfile = path.join(
    bundle.directory,
    "repeated-navigation-skip-link.js",
  );

  const buildScript = path.join(bundle.directory, "build.ts");

  const reactQuery = createRequire(
    path.join(root, "packages/database/package.json"),
  ).resolve("@tanstack/react-query");

  await writeFile(
    buildScript,
    `const result = await Bun.build({
      entrypoints: [${JSON.stringify(path.join(root, "tests/e2e/fixtures/repeated-navigation-skip-link.tsx"))}],
      outdir: ${JSON.stringify(bundle.directory)},
      target: "browser",
      format: "iife",
      banner: 'globalThis.process ??= { env: { NODE_ENV: "production", SKIP_ENV_VALIDATION: "1" } };',
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "one-query-client", setup(build) {
        build.onResolve({ filter: /^@tanstack\\/react-query$/ }, () => ({ path: ${JSON.stringify(reactQuery)} }));
      }}],
    });
    if (!result.success) throw new Error(result.logs.join("\\n"));`,
  );
  execFileSync("bun", ["--no-env-file", buildScript], {
    cwd: root,
    stdio: "pipe",
    timeout: 60_000,
  });
  bundle.javascript = await readFile(outfile, "utf-8");
  bundle.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );

  const payloadStyles = await readFile(
    path.join(root, "apps/admin/node_modules/@payloadcms/ui/dist/styles.css"),
    "utf-8",
  );

  bundle.payloadSrOnly = /\.sr-only\s*{[^}]*}/.exec(payloadStyles)?.[0] ?? "";

  expect(bundle.payloadSrOnly).toContain("clip:");
});

test.afterAll(async () => {
  if (bundle.directory) {
    await rm(bundle.directory, { recursive: true, force: true });
  }
});

const extraStyles = {
  Core: () => ":root {}",
  "Web Studio's Payload": () => bundle.payloadSrOnly,
};

for (const [width, stylesheet] of [
  [1280, "Core"],
  [390, "Core"],
  [390, "Web Studio's Payload"],
] as const) {
  test(`the first Tab and Enter skip the missionary sidebar and header at ${width}px under ${stylesheet} styles`, async ({
    page,
  }) => {
    await page.route("**/*", (route) =>
      route.request().url() === `${origin}/`
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Skip link</title></head><body><div id="root"></div></body></html>`,
          })
        : route.abort(),
    );
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${origin}/`);
    await page.addStyleTag({ content: bundle.css });

    await page.addStyleTag({ content: extraStyles[stylesheet]() });

    await page.addScriptTag({ content: bundle.javascript });

    const skip = page.getByRole("link", { name: "Skip to main content" });
    const content = page.locator("#workspace-content");
    await expect(page.getByRole("button", { name: "Add task" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^skip to/i })).toHaveCount(1);

    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
    expect(
      await skip.evaluate((link) => {
        const box = link.getBoundingClientRect();

        return (
          document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          ) === link
        );
      }),
    ).toBe(true);

    await page.keyboard.press("Enter");
    await expect(content).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Add task" })).toBeFocused();
  });
}
