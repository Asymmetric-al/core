import { expect, requireBoundingBox, test } from "./test";

import type { Locator, Page } from "@playwright/test";

const LONG_FUND = /^The Very Long Named Fund/;
const NET_GIVING = "$1,247,541.43";

test.use({ fixture: { path: "/reports.html", heading: "Reports" } });

async function lines(locator: Locator) {
  return await locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);

    return new Set([...range.getClientRects()].map((rect) => rect.top)).size;
  });
}

async function showAt(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(async () => {
    await document.fonts.load("600 18px 'Analytics Fixture Inter'", "$1");
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      });
    });
  });
}

test("a total stays on one line inside its card at every phone, tablet and desktop width", async ({
  page,
}) => {
  for (const width of [320, 360, 390, 430, 480, 640, 768, 1024, 1280, 1440]) {
    await showAt(page, width);

    const value = page
      .getByRole("region", { name: "Giving summary" })
      .getByText(NET_GIVING, { exact: true });

    await expect(value).toBeVisible();
    expect(await lines(value), `${width}px`).toBe(1);

    const card = await requireBoundingBox(
      page.locator("[data-slot=metric-card]").filter({ hasText: NET_GIVING }),
    );

    const box = await requireBoundingBox(value);
    expect(box.x + box.width, `${width}px`).toBeLessThanOrEqual(
      card.x + card.width,
    );
  }
});

test("a long fund name is shortened with an ellipsis inside the chart, never cut off by its edge", async ({
  page,
}) => {
  for (const width of [320, 390, 1440]) {
    await showAt(page, width);

    const chart = page.getByRole("application", { name: "Giving by fund" });
    const label = chart.locator(".recharts-yAxis-tick-labels text").first();
    await expect(label).toHaveText(/^The Very Long.*…$/);

    const frame = await requireBoundingBox(chart);
    const box = await requireBoundingBox(label);
    expect(box.y, `${width}px`).toBeGreaterThanOrEqual(frame.y);
    expect(box.x, `${width}px`).toBeGreaterThanOrEqual(frame.x);
  }
});

test("the funds table shows a long fund name in full without scrolling sideways", async ({
  page,
}) => {
  for (const width of [1280, 1440]) {
    await showAt(page, width);

    const name = page.getByRole("cell", { name: LONG_FUND });
    await expect(name).toBeVisible();

    const overflow = await name.evaluate((cell) => {
      const widths: number[] = [];

      for (
        let element: Element | null = cell;
        element !== null;
        element = element.parentElement
      ) {
        widths.push(element.scrollWidth - element.clientWidth);
      }

      return Math.max(...widths);
    });

    expect(overflow, `${width}px`).toBeLessThanOrEqual(1);
  }
});

test("a gift card keeps the fund, the worker and the receipt version inside a phone's width", async ({
  page,
}) => {
  await page.goto("/reports.html?surface=contributions");

  for (const width of [320, 390]) {
    await showAt(page, width);

    const received = page
      .locator("[data-slot=metric-card]")
      .filter({ hasText: "Received" })
      .getByText(NET_GIVING, { exact: true });

    expect(await lines(received), `${width}px total`).toBe(1);

    for (const text of ["General Fund", "Kofi Mensah", "Queued · v2"]) {
      const shown = page.getByRole("listitem").getByText(text, { exact: true });
      const box = await requireBoundingBox(shown);
      expect(box.x + box.width, `${width}px ${text}`).toBeLessThanOrEqual(
        width - 16,
      );
    }
  }
});
