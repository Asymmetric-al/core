import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  accessible,
  press,
  withPracticeOpening,
} from "./helpers/field-accounts-start";

const START = "/api/admin/field-accounts/start";

const READINESS = "/api/admin/field-accounts/readiness";

async function loseAnswer(page: Page, path: string) {
  const calls: string[] = [];

  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const method = route.request().method();

      calls.push(method);

      if (method === "POST") {
        const accepted = await route.fetch();

        expect(accepted.status(), await accepted.text()).toBe(200);
        await route.abort("connectionclosed");

        return;
      }

      if (path === START && calls.length === 2) {
        await route.abort("connectionclosed");

        return;
      }

      await route.continue();
    },
  );

  return calls;
}

test("AL-1221 Finance recovers a committed review and practice start by keyboard after losing both replies", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(900_000);
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Requires a real Mission Control session.",
  );

  const reviews = await loseAnswer(page, READINESS);

  await withPracticeOpening(page, baseURL, async (practice) => {
    const { start, accounts, review } = practice;

    await expect(review).toContainText(
      "missionaries with access will see nothing. No view has been chosen.",
    );
    await accessible(page);

    expect(reviews.filter((method) => method === "POST")).toHaveLength(1);
    expect(reviews.at(-1)).toBe("GET");

    const calls = await loseAnswer(page, START);

    await press(page, start);

    await expect(page.getByText(/couldn’t confirm the start/iu)).toBeVisible();
    expect(calls).toEqual(["POST", "GET"]);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );

    const receipt = page
      .getByRole("status")
      .filter({ hasText: "USD Field Accounts started at zero" });

    await expect(receipt).toBeFocused();
    await expect(receipt).toContainText("Practice only");
    await expect(page.getByRole("main")).not.toContainText(
      "Nothing has started.",
    );
    await expect(start).toHaveCount(0);
    expect(calls).toEqual(["POST", "GET", "GET"]);

    const refresh = page.getByRole("button", {
      name: "Refresh",
      exact: true,
    });

    const checked = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === READINESS &&
        response.request().method() === "GET",
    );

    await press(page, refresh);
    expect((await checked).ok()).toBe(true);
    await expect(refresh).toBeEnabled();
    await expect(receipt).toBeVisible();
    await expect(start).toHaveCount(0);
    expect(calls).toEqual(["POST", "GET", "GET"]);
    await accessible(page);
    await page.goto(accounts);
    await expect(
      page.getByRole("heading", { name: "Practice only" }),
    ).toBeVisible();
    await expect(page.getByRole("main")).toContainText(
      "USD Field Accounts started at zero on March 1, 2026",
    );
    await expect(refresh).toBeEnabled();
    await expect(
      page.getByText("No view chosen. Missionaries see nothing.", {
        exact: true,
      }),
    ).toBeVisible();
  });
});

test("AL-1221 the same Finance worker can finish a stale review in two tabs and retire a missing start", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(900_000);
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Requires a real Mission Control session.",
  );

  const second = await page.context().newPage();
  const startName = "Start USD Field Accounts on March 1, 2026";
  const otherStart = second.getByRole("button", { name: startName });

  await page.route(
    (url) => url.pathname === READINESS,
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();

        return;
      }

      await second.goto(page.url());
      await press(
        second,
        second.getByRole("button", { name: "Save this review" }),
      );
      await expect(otherStart).toBeEnabled();

      const stale = await route.fetch();
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "stale" });
      await route.fulfill({ response: stale });
    },
  );

  try {
    await withPracticeOpening(page, baseURL, async ({ start, review }) => {
      await expect(review).not.toContainText(
        "The opening needs another check.",
      );
      await page.route(
        (url) => url.pathname === START,
        async (route) => {
          if (route.request().method() === "POST") {
            await route.abort("connectionclosed");

            return;
          }

          await route.continue();
        },
      );
      await press(page, start);

      const retry = review.getByRole("button", {
        name: "Retry the same start",
      });

      await expect(retry).toBeEnabled();
      await press(second, otherStart);
      await expect(
        second
          .getByRole("status")
          .filter({ hasText: "USD Field Accounts started at zero" }),
      ).toBeVisible();
      await press(
        page,
        page.getByRole("button", { name: "Refresh", exact: true }),
      );
      await expect(page.getByRole("region", { name: "Checks" })).toContainText(
        "These accounts have started.",
      );
      await expect(
        review.getByRole("button", { name: "Check this start" }),
      ).toHaveCount(0);
      await expect(retry).toHaveCount(0);
      await expect(start).toHaveCount(0);
    });
  } finally {
    await second.close();
  }
});
