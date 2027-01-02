import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Browser, Locator, Page } from "@playwright/test";

import { waitForMotionToEnd } from "./overlay";
import { signIn } from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const screenshots = process.env.E2E_SUPPORT_SCREENSHOT_DIR;

export function known<Value>(value: Value | null): Value {
  if (value === null) {
    throw new Error("Expected the Support fixture to be ready");
  }

  return value;
}

export async function openAs(
  browser: Browser,
  person: Person | null,
  path: string,
) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });

  const page = await context.newPage();
  await signIn(page, known(person).email, known(person).password);
  await page.goto(path);

  return page;
}

export async function expectWhole(part: Locator, name: string) {
  await expect
    .poll(
      async () =>
        await part.evaluate(
          ({ clientHeight, clientWidth, scrollHeight, scrollWidth }) =>
            Math.max(scrollHeight - clientHeight, scrollWidth - clientWidth),
        ),
      `${name}: pixels that are cut off`,
    )
    .toBe(0);
}

export async function expectReadable(page: Page, name: string, part = "main") {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 });

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );

      expect(overflow, `${name} scrolls sideways at ${width}px`).toBe(0);

      await waitForMotionToEnd(page.locator("html"));

      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .include(part)
        .analyze();

      expect(violations, `${name}, ${colorScheme}, ${width}px`).toEqual([]);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/${name}-${colorScheme}-${width}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
}
