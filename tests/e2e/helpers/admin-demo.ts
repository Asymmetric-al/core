import { test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { adminBaseURL } from "../base-urls";
import { demoRoleMapSchema } from "./demo-auth";
import { installDemoSessionInBrowser } from "./install-demo-session";

export async function ensureAdminDemo(page: Page) {
  const availability = await page.request.get(
    `${adminBaseURL}/api/auth/demo-account`,
  );

  test.skip(!availability.ok(), "Demo availability endpoint is unavailable.");

  const roles = demoRoleMapSchema.parse(await availability.json());
  test.skip(!roles?.admin, "Admin demo account is not configured.");

  const { ok, status } = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  if (!ok) {
    test.skip(true, `Demo admin session install failed (${status})`);
  }
}
