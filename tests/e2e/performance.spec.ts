import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

const LCP_THRESHOLD_MS = 2500;

// This suite runs against `next dev` (Turbopack), where homepage TTFB includes
// development-time server overhead. Baseline runs showed ~500-900ms, so we
// keep a 1s guardrail to catch real regressions without flaking on harness noise.
const TTFB_THRESHOLD_MS = 1000;

async function measureWebVitals(page: Page) {
  return await page.evaluate(
    () =>
      new Promise<{
        lcp: number | null;
        fcp: number | null;
        ttfb: number | null;
        cls: number | null;
      }>((resolve) => {
        let lcp: number | null = null;
        let fcp: number | null = null;
        let ttfb: number | null = null;
        let cls = 0;

        const navEntry = performance.getEntriesByType("navigation")[0];

        if (navEntry instanceof PerformanceNavigationTiming) {
          ttfb = navEntry.responseStart - navEntry.requestStart;
        }

        const paintEntries = performance.getEntriesByType("paint");

        for (const entry of paintEntries) {
          if (entry.name === "first-contentful-paint") {
            fcp = entry.startTime;
          }
        }

        new PerformanceObserver((list) => {
          const entries = list.getEntries();

          for (const entry of entries) {
            if (entry.entryType === "largest-contentful-paint") {
              lcp = entry.startTime;
            }
          }
        }).observe({ type: "largest-contentful-paint", buffered: true });

        const isLayoutShift = (
          entry: PerformanceEntry,
        ): entry is PerformanceEntry & {
          hadRecentInput: boolean;
          value: number;
        } =>
          "hadRecentInput" in entry &&
          typeof entry.hadRecentInput === "boolean" &&
          "value" in entry &&
          typeof entry.value === "number";

        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (isLayoutShift(entry) && !entry.hadRecentInput) {
              cls = (Number.isNaN(cls) ? 0 : cls) + entry.value;
            }
          }
        }).observe({ type: "layout-shift", buffered: true });

        setTimeout(() => {
          resolve({ lcp, fcp, ttfb, cls });
        }, 3000);
      }),
  );
}

test.describe("@perf Performance Budgets", () => {
  test("Public page LCP should be under 2.5s", async ({ page }) => {
    const staticAssetRequests: { url: string; cacheControl: string | null }[] =
      [];

    page.on("response", (response) => {
      const url = response.url();

      if (url.includes("/_next/static/") || /\.(js|css|woff2?)$/.test(url)) {
        staticAssetRequests.push({
          url,
          cacheControl: response.headers()["cache-control"] ?? null,
        });
      }
    });

    await page.goto("/privacy");
    // oxlint-disable-next-line playwright/no-networkidle -- AL-2728: The public page budget samples its completed asset requests at network idle, as pinned by #2225.
    await page.waitForLoadState("networkidle");

    for (const asset of staticAssetRequests) {
      console.log(`Asset: ${asset.url}, Cache-Control: ${asset.cacheControl}`);
    }

    const vitals = await measureWebVitals(page);

    console.log("Public page Web Vitals:", vitals);

    expect(vitals.lcp).not.toBeNull();
    expect(vitals.ttfb).not.toBeNull();
    expect(vitals.lcp).toBeLessThan(LCP_THRESHOLD_MS);
    expect(vitals.ttfb).toBeLessThan(TTFB_THRESHOLD_MS);
  });

  test("Login page LCP should be under 2.5s", async ({ page }) => {
    await page.goto("/login");
    // oxlint-disable-next-line playwright/no-networkidle -- AL-2728: The login LCP and TTFB comparison uses the network-idle measurement point required by #2225.
    await page.waitForLoadState("networkidle");

    const vitals = await measureWebVitals(page);

    console.log("Login Page Web Vitals:", vitals);

    expect(vitals.lcp).not.toBeNull();
    expect(vitals.lcp).toBeLessThan(LCP_THRESHOLD_MS);
  });

  test("Login page reaches DOMContentLoaded under 5s", async ({ page }) => {
    const startTime = Date.now();

    await page.goto("/login");
    await page.waitForLoadState("domcontentloaded");

    const loginLoadTime = Date.now() - startTime;
    console.log(`Login page load time: ${loginLoadTime}ms`);

    expect(loginLoadTime).toBeLessThan(5000);
  });
});

test.describe("@perf SSR Integrity", () => {
  test("Public page renders valid HTML", async ({ page }) => {
    const response = await page.goto("/privacy");

    expect(response?.status()).toBe(200);
    expect(response?.headers()["content-type"]).toContain("text/html");

    const html = await page.content();
    expect(html).toContain("<html");
    expect(html).toContain("</body>");
  });

  test("Login page renders without hydration errors", async ({ page }) => {
    const consoleErrors: string[] = [];
    const messageType = (msg: { type: () => string }) => msg.type();
    page.on("console", (msg) => {
      if (messageType(msg) === "error") {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto("/login");
    // oxlint-disable-next-line playwright/no-networkidle -- AL-2728: The #2225 hydration check collects console errors through network idle so it includes late client work.
    await page.waitForLoadState("networkidle");

    const hydrationErrors = consoleErrors.filter(
      (e) => e.includes("Hydration") || e.includes("hydration"),
    );

    expect(hydrationErrors).toHaveLength(0);
  });
});
