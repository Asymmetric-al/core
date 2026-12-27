import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDonorPhotoFixture } from "./helpers/donor-photo";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

async function installDemoDonorSession(page: Page) {
  const { ok, status } = await installDemoSessionInBrowser(page, "donor");
  expect(ok, `donor demo session failed (${status})`).toBeTruthy();
}

test.describe("Donor usability smoke", () => {
  test("login page renders the shared auth screen", async ({ page }) => {
    await page.goto("/login");

    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /sign in|demo access/i }).first(),
    ).toBeVisible();
  });

  test("demo auth availability endpoint exposes donor access", async ({
    request,
  }) => {
    const response = await request.get("/api/auth/demo-account");

    expect(response.ok()).toBeTruthy();

    const roles = getDemoRoleMap(
      demoAvailabilitySchema.parse(await response.json()),
    );

    expect(roles?.donor).toBe(true);
  });

  test("short donor content keeps the footer below the first viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1200 });
    await installDemoDonorSession(page);
    await page.route(
      (url) => url.pathname === "/api/posts",
      (route) => route.fulfill({ json: { posts: [] } }),
    );
    await page.goto("/donor-dashboard/feed", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "No updates yet" }),
    ).toBeVisible();

    const footer = page.getByRole("contentinfo");
    await expect(footer).not.toBeInViewport();
    const privacy = footer.getByRole("link", { name: "Privacy", exact: true });
    await privacy.scrollIntoViewIfNeeded();
    await expect(privacy).toBeInViewport();
  });

  for (const { status, reason, wrong } of [
    {
      status: 401,
      reason:
        "We couldn’t verify your access. Try again. If this continues, sign in again.",
      wrong: "Something went wrong",
    },
    {
      status: 403,
      reason:
        "Your account doesn’t have access to these updates. If you think it should, contact the organization.",
      wrong: /sign in/i,
    },
  ]) {
    test(`a ${status} on the donor feed says what would help`, async ({
      page,
    }) => {
      await installDemoDonorSession(page);
      await page.route(
        (url) => url.pathname === "/api/posts",
        (route) =>
          route.fulfill({ status, json: { error: "Refused", requestId: "r" } }),
      );
      await page.goto("/donor-dashboard/feed", {
        waitUntil: "domcontentloaded",
      });

      const alert = page.getByRole("alert").filter({
        has: page.getByRole("heading", { name: "Couldn’t load updates" }),
      });

      await expect(alert).toContainText(reason);
      await expect(alert).not.toContainText(wrong);
      await expect(
        page.getByRole("button", { name: "Try again" }),
      ).toBeVisible();
    });
  }

  test("authenticated donor settings page renders avatar upload controls", async ({
    page,
  }) => {
    await installDemoDonorSession(page);
    await installDonorPhotoFixture(page);
    await page.goto("/donor-dashboard/settings");

    await expect(
      page.getByRole("heading", { name: "Photo", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Change photo", exact: true }),
    ).toBeEnabled();
    const remove = page.getByRole("button", { name: "Remove", exact: true });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(
      page.getByRole("button", { name: "Upload photo", exact: true }),
    ).toBeEnabled();
    await expect(remove).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save changes", exact: true }),
    ).toBeVisible();
  });
});
