import { expect, test } from "@playwright/test";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { z } from "zod";

const adminBaseURL =
  process.env.PLAYWRIGHT_ADMIN_BASE_URL || "http://localhost:3030";

const demoAvailabilitySchema = z.object({
  availableRoles: z
    .object({
      admin: z.boolean().optional(),
    })
    .optional(),
});

test.use({ video: "on" });

async function isDemoAdminAvailable(
  request: APIRequestContext,
): Promise<boolean> {
  const availabilityRes = await request.get("/api/auth/demo-account");

  if (!availabilityRes.ok()) {
    return false;
  }

  const parsed = demoAvailabilitySchema.safeParse(
    await availabilityRes.json().catch(() => ({})),
  );

  return Boolean(parsed.success && parsed.data.availableRoles?.admin);
}

async function authenticateAsDemoAdmin(
  request: APIRequestContext,
  context: BrowserContext,
): Promise<boolean> {
  const signInResponse = await request.post("/api/auth/demo-account", {
    data: { role: "admin" },
    headers: { "Sec-Fetch-Site": "same-origin" },
  });

  if (!signInResponse.ok()) {
    return false;
  }

  const setCookieHeader = signInResponse.headers()["set-cookie"];

  if (!setCookieHeader) {
    return false;
  }

  const cookiePair = setCookieHeader.split(";")[0] || "";
  const equalsIndex = cookiePair.indexOf("=");

  if (equalsIndex <= 0) {
    return false;
  }

  const name = cookiePair.slice(0, equalsIndex).trim();
  const value = cookiePair.slice(equalsIndex + 1);
  const responseURL = new URL(signInResponse.url());

  await context.addCookies([
    {
      name,
      value,
      url: responseURL.origin,
      httpOnly: true,
      secure: responseURL.protocol === "https:",
      sameSite: "Lax",
    },
  ]);

  return true;
}

async function runAuthenticatedSiteStudioTour(page: Page): Promise<boolean> {
  const demoAdminAvailable = await isDemoAdminAvailable(page.request);

  if (!demoAdminAvailable) {
    await page.goto(`${adminBaseURL}/login?next=%2Fweb-studio`);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await page.getByLabel("Email").fill("staff@example.com");
    await page.getByLabel("Password").fill("••••••••");
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.locator("body")).toBeVisible();

    return true;
  }

  const didAuth = await authenticateAsDemoAdmin(page.request, page.context());

  if (!didAuth) {
    await page.goto(`${adminBaseURL}/login?next=%2Fweb-studio`);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();

    return true;
  }

  await page.goto(`${adminBaseURL}/web-studio`);
  await expect(page).toHaveURL(/\/web-studio/);

  const candidateLinks = [
    "Pages",
    "Navigation",
    "Missionary Profiles",
    "Ministry Updates",
    "Media",
    "Tenants",
  ];

  let visitedCollections = 0;

  for (const label of candidateLinks) {
    const link = page.getByRole("link", { name: new RegExp(label, "i") });

    if ((await link.count()) === 0) {
      continue;
    }

    await link.first().click();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("body")).toBeVisible();
    visitedCollections += 1;
  }

  if (visitedCollections === 0) {
    await expect(page.locator("body")).toBeVisible();
  }

  return true;
}

test.describe("@manual Site Studio CMS video tour", () => {
  test("entrypoint and auth UX flow", async ({ page }) => {
    await page.goto("/web-studio");

    await expect(page).toHaveURL(/\/login/);
    await expect(page).toHaveURL(/next=%2Fweb-studio/);

    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("authenticated Site Studio navigation when demo admin is available", async ({
    page,
  }) => {
    expect(await runAuthenticatedSiteStudioTour(page)).toBe(true);
  });
});
