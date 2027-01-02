import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { waitForMotionToEnd } from "./helpers/overlay";
import { signIn } from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const screenshots = process.env.E2E_PAYOUTS_SCREENSHOT_DIR;

export async function signInForPayouts(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the payouts fixture person");
  }

  await signIn(page, person.email, person.password);
}

export async function followPayoutLink(page: Page, name: string | RegExp) {
  const link = page.getByRole("main").getByRole("link", { name });
  await link.focus();
  await page.keyboard.press("Enter");
}

export const payoutRows = async (
  page: Page,
  name = "What this payout is made of",
) =>
  await page
    .getByRole("table", { name })
    .getByRole("row")
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.querySelectorAll("th, td"), (cell) => {
          const shown = document.createElement("div");
          shown.innerHTML = cell.innerHTML;

          for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) {
            hidden.remove();
          }

          return (shown.textContent ?? "").replaceAll(/\s+/gu, " ").trim();
        }),
      ),
    );

export async function expectPayoutUsable(page: Page) {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    await waitForMotionToEnd(page.locator("html"));

    const { violations } = await new AxeBuilder({ page })
      .include("main")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();

    expect(violations).toEqual([]);
  }
}

export async function expectPayoutTotalsInSight(page: Page) {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole("heading", { name: "By fund" }).evaluate((heading) => {
    heading.scrollIntoView({ block: "start" });
  });
  await expect(
    page.getByRole("columnheader", { name: "Total" }),
  ).toBeInViewport({ ratio: 1 });
}

export async function capturePayout(page: Page, name: string) {
  if (!screenshots) {
    return;
  }

  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const [device, width, height, zoom] of [
      ["desktop", 1280, 1100, ""],
      ["phone", 390, 844, ""],
      ["large-text", 1280, 1100, "200%"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, zoom);
      await page.screenshot({
        path: `${screenshots}/${name}-${device}-${colorScheme}.png`,
        fullPage: true,
      });
    }
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
    document.documentElement.classList.remove("dark");
  });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}
