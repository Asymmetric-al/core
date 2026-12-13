import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

const root = process.cwd();
const rootRequire = createRequire(path.join(root, "package.json"));
const tailwindPostcss = rootRequire("@tailwindcss/postcss");

const postcss = createRequire(rootRequire.resolve("@tailwindcss/postcss"))(
  "postcss",
);

let temporaryDirectory: string;
let javascript: string;
let css: string;

test.beforeAll(async () => {
  temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-missionary-charts-"),
  );
  const buildScript = path.join(temporaryDirectory, "build.ts");
  await writeFile(
    buildScript,
    `const result = await Bun.build({
      entrypoints: [${JSON.stringify(path.join(root, "tests/e2e/fixtures/missionary-dashboard-charts.tsx"))}],
      outdir: ${JSON.stringify(temporaryDirectory)},
      target: "browser",
      format: "iife",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "loading-metrics", setup(build) {
        build.onResolve({ filter: /^@asym\\/lib\\/hooks$/ }, () => ({ path: "loading-state", namespace: "loading-metrics" }));
        build.onLoad({ filter: /.*/, namespace: "loading-metrics" }, () => ({
          contents: "const metric={total:90071992547410,change:12.5,trend:'up',data:[{date:'1',value:10},{date:'2',value:30}]}; export function useDonationMetrics() { return { currency:'USD',thisMonth:metric,lastMonth:{...metric,total:-1234567890},yearToDate:metric,isLoading: false, error: null, monthlyBreakdown: Array.from({length:13},(_,i)=>({month:String(i+1),recurring:100,oneTime:50,offline:25,total:175})) }; }",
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
  javascript = await readFile(
    path.join(temporaryDirectory, "missionary-dashboard-charts.js"),
    "utf-8",
  );
  const stylesheet = path.join(root, "packages/ui/styles/globals.css");
  css = (
    await postcss([tailwindPostcss({ base: root, optimize: false })]).process(
      await readFile(stylesheet, "utf-8"),
      { from: stylesheet },
    )
  ).css;
});

test.afterAll(async () => {
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

for (const currency of ["USD", "CAD"]) {
  test(`monthly comparison shows the full ${currency} axis labels on a phone`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.setContent(
      `<body data-comparison-currency="${currency}"><div id="root"></div></body>`,
    );
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: javascript });

    const ticks = page.locator(
      ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
    );

    await expect(ticks.first()).toBeVisible();
    await expect
      .poll(() =>
        ticks.evaluateAll((nodes) =>
          nodes.every((node) => {
            const svg = node.closest("svg")!;

            return (
              node.getBoundingClientRect().left >=
              svg.getBoundingClientRect().left - 1
            );
          }),
        ),
      )
      .toBe(true);
  });
}

for (const width of [320, 768, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    for (const reducedMotion of ["reduce", "no-preference"] as const) {
      test(`missionary charts retain container geometry and tooltip values at ${width}px in ${theme}, motion ${reducedMotion}`, async ({
        page,
      }) => {
        const errors: string[] = [];
        const requests: string[] = [];

        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", (route) => {
          requests.push(route.request().url());

          return route.abort();
        });
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion });
        await page.setContent(
          `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Missionary charts</title></head><body><div id="root"></div></body></html>`,
        );
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ content: javascript });
        await expect(page.locator("[data-chart]")).toHaveCount(4);
        await expect(page.locator(".recharts-bar-rectangle path")).toHaveCount(
          39,
        );

        const sizes = await page.locator("[data-chart]").evaluateAll((nodes) =>
          nodes.map((n) => {
            const r = n.getBoundingClientRect();

            const svg = n
              .querySelector("svg.recharts-surface")!
              .getBoundingClientRect();

            return {
              width: r.width,
              height: r.height,
              svgWidth: svg.width,
              svgHeight: svg.height,
            };
          }),
        );

        for (const size of sizes) {
          expect(size.width).toBeGreaterThan(0);
          expect(size.height).toBeGreaterThan(0);
          expect(Math.abs(size.width - size.svgWidth)).toBeLessThan(1.1);
          expect(Math.abs(size.height - size.svgHeight)).toBeLessThan(1.1);
        }

        // h-64, then sm:h-72.
        expect(sizes[3]!.height).toBe(width < 640 ? 256 : 288);

        const amountBoundaries = await page.locator("h3").evaluateAll((nodes) =>
          nodes.map((n) => {
            const text = document.createRange();
            text.selectNodeContents(n);
            const rect = text.getBoundingClientRect();

            const chart =
              n.parentElement!.parentElement!.nextElementSibling!.getBoundingClientRect();

            return {
              amount: n.textContent,
              right: rect.right,
              chartLeft: chart.left,
            };
          }),
        );

        expect(amountBoundaries.map(({ amount }) => amount)).toEqual([
          // Amounts are stored in cents and shown in dollars.
          "$900719925.5k",
          "-$12,345,678.90",
          "$900719925.5k",
        ]);

        for (const amount of amountBoundaries) {
          expect(amount.right).toBeLessThanOrEqual(amount.chartLeft + 1);
        }

        const tickBounds = await page
          .getByTestId("breakdown")
          .locator(
            ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
          )
          .evaluateAll((nodes) =>
            nodes.map((n) => {
              const r = n.getBoundingClientRect();

              const svg = n
                .closest("svg.recharts-surface")!
                .getBoundingClientRect();

              return {
                text: n.textContent,
                left: r.left - svg.left,
                right: r.right - svg.right,
                top: r.top - svg.top,
                bottom: r.bottom - svg.bottom,
              };
            }),
          );

        expect(tickBounds.length).toBeGreaterThan(0);

        for (const tick of tickBounds) {
          expect(
            tick.left,
            `${tick.text} must retain its currency prefix`,
          ).toBeGreaterThanOrEqual(0);
          expect(tick.right).toBeLessThanOrEqual(0);
        }

        const legendItems = page
          .getByTestId("breakdown")
          .locator(".recharts-legend-wrapper > div > div");

        await expect(legendItems).toHaveText([
          "Recurring",
          "One-time",
          "Offline",
        ]);

        const bar = page
          .getByTestId("breakdown")
          .locator(".recharts-bar-rectangle path")
          .first();

        await bar.hover();
        const tooltip = page.locator(".recharts-tooltip-wrapper");
        await expect(tooltip).toBeVisible();
        // The fixture's 100, 50 and 25 are cents.
        await expect(tooltip).toContainText("Recurring");
        await expect(tooltip).toContainText("$1.00");
        await expect(tooltip).toContainText("One-time");
        await expect(tooltip).toContainText("$0.50");
        await expect(tooltip).toContainText("Offline");
        await expect(tooltip).toContainText("$0.25");
        await page.mouse.move(0, 0);

        // Screen readers get the values from a hidden table, so the plotted
        // area is hidden from them and holds no focus stop of its own.
        const plot = page
          .getByTestId("breakdown")
          .locator("svg.recharts-surface");

        await expect(plot).toHaveAttribute("aria-hidden", "true");
        await expect(plot).not.toHaveAttribute("tabindex");
        await expect(
          page.getByTestId("breakdown").getByRole("application"),
        ).toHaveCount(0);

        const table = page
          .getByTestId("breakdown")
          .getByRole("table", { name: /^Giving by month/ });

        await expect(table).toHaveCount(1);
        await expect(table.getByRole("row")).toHaveCount(14);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        expect(errors).toEqual([]);
        expect(requests).toEqual([]);
      });
    }
  }
}
