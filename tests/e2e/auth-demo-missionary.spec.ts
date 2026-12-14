import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEMO_TENANT_PREFIX, routePathname } from "./helpers/tenant-address";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

test("missionary demo login redirects and persists session", async ({
  page,
}) => {
  const availability = await page.request.get("/api/auth/demo-account");
  test.skip(!availability.ok(), "Demo availability endpoint is unavailable.");

  const payload = demoAvailabilitySchema.parse(await availability.json());

  const roles = payload.roles ?? payload.availableRoles ?? {};
  test.skip(!roles.missionary, "Missionary demo account is not configured.");

  const protectedPath = "/";
  await page.goto(`/login?next=${encodeURIComponent(protectedPath)}`);
  await page.getByRole("button", { name: "Demo Access" }).click();
  // One organization: the address without a tenant lands in it (plan 5.2).
  await page.waitForURL((url) => url.pathname === DEMO_TENANT_PREFIX);

  await page.reload({ waitUntil: "load" });
  await expect(page.locator("[data-tenant-scope]")).toHaveAttribute(
    "data-tenant-scope",
    DEMO_TENANT_PREFIX,
  );
  expect(new URL(page.url()).pathname).toBe(DEMO_TENANT_PREFIX);
  expect(routePathname(page.url())).toBe(protectedPath);
  expect(page.url()).not.toContain("/login");
});
