import { expect, test } from "@playwright/test";
import { z } from "zod";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

test("donor demo login redirects and persists session", async ({ page }) => {
  const availability = await page.request.get("/api/auth/demo-account");
  test.skip(!availability.ok(), "Demo availability endpoint is unavailable.");

  const payload = demoAvailabilitySchema.parse(await availability.json());

  const roles = payload.roles ?? payload.availableRoles ?? {};
  test.skip(!roles.donor, "Donor demo account is not configured.");

  const protectedPath = "/donor-dashboard";
  await page.goto(`/login?next=${encodeURIComponent(protectedPath)}`);
  await page.getByRole("button", { name: "Demo Access" }).click();
  await page.waitForURL((url) => url.pathname === protectedPath);

  await page.reload({ waitUntil: "load" });
  await expect(page.getByRole("main")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(protectedPath);
  expect(page.url()).not.toContain("/login");
});
