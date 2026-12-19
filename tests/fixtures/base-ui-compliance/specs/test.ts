import { test as base, expect } from "@playwright/test";
import { z } from "zod";

import type { Locator } from "@playwright/test";

export async function requireBoundingBox(locator: Locator) {
  const box = await locator.boundingBox();

  if (box === null) {
    throw new Error("Expected a visible fixture element");
  }

  return box;
}

export function requireBaseUrl(baseURL: string | undefined) {
  if (baseURL === undefined) {
    throw new Error("Expected the fixture's Playwright baseURL");
  }

  return baseURL;
}

export async function taskActionCounts(locator: Locator) {
  const text = await locator.textContent();

  return z.record(z.string(), z.number()).parse(JSON.parse(text || "{}"));
}

type Fixture = {
  path: string;
  heading: string;
  themeAfterNavigation?: boolean;
};

export const test = base.extend<{ runtimeErrors: string[]; fixture: Fixture }>({
  fixture: [{ path: "/", heading: "Base UI contracts" }, { option: true }],
  runtimeErrors: [
    async ({ page, fixture, baseURL }, use, testInfo) => {
      const fixtureOrigin = new URL(requireBaseUrl(baseURL)).origin;
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (
          message.type() === "error" ||
          (message.type() === "warning" &&
            /duplicate extension names|multiple versions|already registered|loaded more than once/i.test(
              message.text(),
            ))
        ) {
          errors.push(message.text());
        }
      });
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());

        if (url.origin === fixtureOrigin && !url.pathname.startsWith("/api/")) {
          await route.continue();
        } else {
          errors.push(
            `Unexpected external or API request: ${url.origin}${url.pathname}`,
          );
          await route.abort();
        }
      });

      if (!fixture.themeAfterNavigation) {
        await page.addInitScript((dark) => {
          const applyTheme = () => {
            if (document.documentElement === null) {
              return false;
            }

            document.documentElement.classList.toggle("dark", dark);

            return true;
          };

          if (!applyTheme()) {
            const observer = new MutationObserver(() => {
              if (applyTheme()) {
                observer.disconnect();
              }
            });

            observer.observe(document, { childList: true });
          }
        }, testInfo.project.use.colorScheme === "dark");
      }

      await page.goto(fixture.path);

      if (fixture.themeAfterNavigation) {
        await page.evaluate(
          (dark) => document.documentElement.classList.toggle("dark", dark),
          testInfo.project.use.colorScheme === "dark",
        );
      }

      expect(
        await page.evaluate(
          () => matchMedia("(prefers-reduced-motion: reduce)").matches,
        ),
      ).toBe(testInfo.project.use.contextOptions?.reducedMotion === "reduce");
      await expect(
        page.getByRole("heading", { name: fixture.heading, exact: true }),
      ).toBeVisible();
      await use(errors);
      expect(
        errors,
        "Fixture must not hide runtime errors or call external services",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
