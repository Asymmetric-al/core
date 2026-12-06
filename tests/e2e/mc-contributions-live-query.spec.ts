import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import {
  getDemoRoleMap,
  type DemoAvailabilityPayload,
} from "./helpers/demo-auth";
import { demoTenantPath } from "./helpers/tenant-address";
import { DEMO_TENANT_ID } from "../../packages/auth/constants";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

test.describe.configure({ timeout: 120_000 });

async function loginAsAdminDemo(page: Page, protectedPath: string) {
  const availability = await page.request.get("/api/auth/demo-account");

  await page.goto(`/login?next=${encodeURIComponent(protectedPath)}`, {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });

  if (availability.ok()) {
    const payload = (await availability.json()) as DemoAvailabilityPayload;
    const roles = getDemoRoleMap(payload) ?? {};

    if (roles.admin) {
      await page.getByRole("button", { name: "Demo Access" }).click();
      // The demo admin's one organization (plan 5.2).
      await page.waitForURL(
        (url) => url.pathname === demoTenantPath(protectedPath),
        {
          timeout: 120_000,
        },
      );
      return;
    }
  }

  const adminEmail =
    process.env.E2E_ADMIN_EMAIL ?? process.env.DEMO_ADMIN_EMAIL ?? "";
  const adminPassword =
    process.env.E2E_ADMIN_PASSWORD ?? process.env.DEMO_PASSWORD ?? "";

  test.skip(
    !adminEmail || !adminPassword,
    "Admin demo credentials are not configured.",
  );

  await page.getByLabel("Email", { exact: true }).fill(adminEmail);
  await page.getByLabel("Password", { exact: true }).fill(adminPassword);
  await page.getByRole("button", { name: "Sign In" }).click();
  // The named organization's address for the page, exactly, and the page
  // rendered in that organization: not any tenant prefix (council round 1,
  // A24). The demo admin's organization unless E2E_ADMIN_TENANT_ID names
  // the configured admin's.
  const prefix = buildTenantPrefix(
    process.env.E2E_ADMIN_TENANT_ID ?? DEMO_TENANT_ID,
    null,
  );
  await page.waitForURL((url) => url.pathname === `${prefix}${protectedPath}`, {
    timeout: 120_000,
  });
  await expect(page.locator("[data-tenant-scope]")).toHaveAttribute(
    "data-tenant-scope",
    prefix,
    { timeout: 90_000 },
  );
}

test.describe("Mission Control contributions live query", () => {
  test("resolves the contributions table shell", async ({ page }) => {
    await loginAsAdminDemo(page, "/contributions");

    await page.waitForSelector('[data-testid="mc-contributions-live"]', {
      timeout: 90_000,
    });
  });

  test("uses the canonical contributions href in the app shell", async ({
    page,
  }) => {
    await loginAsAdminDemo(page, "/contributions");

    const contributionsLink = page
      .getByRole("link", { name: /^Contributions$/ })
      .first();

    await expect(contributionsLink).toHaveAttribute(
      "href",
      demoTenantPath("/contributions"),
    );
    await contributionsLink.click();

    await expect(page).toHaveURL(/\/contributions$/);
    await expect(
      page.getByRole("heading", { name: /^Contributions$/ }),
    ).toBeVisible({ timeout: 90_000 });
    await page.waitForSelector('[data-testid="mc-contributions-live"]', {
      timeout: 90_000,
    });
  });
});

test("retains a refused retry and submits the reviewed generation on confirmation", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "core-parked-work-"));
  try {
    execFileSync(
      "bun",
      [
        "--no-env-file",
        "tests/e2e/fixtures/build-react-cleanup.ts",
        dir,
        "tests/e2e/fixtures/parked-provider-work.tsx",
      ],
      { stdio: "pipe" },
    );
    const id = "00000000-0000-4000-8000-000000000321";
    const decisions: unknown[] = [];
    await page.route("**/*", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/parked-work-fixture")
        return route.fulfill({
          contentType: "text/html",
          body: '<main id="root"></main>',
        });
      if (path === "/api/admin/contribution-operations/parked") {
        if (route.request().method() === "POST") {
          decisions.push(route.request().postDataJSON());
          return route.fulfill(
            decisions.length === 1
              ? { status: 409, json: { error: "Review the current evidence." } }
              : { json: { outcome: "retried" } },
          );
        }
        return route.fulfill({
          json: {
            items:
              decisions.length === 2
                ? []
                : [
                    {
                      id,
                      kind: "operation",
                      state: "dead_letter",
                      requestKind: "create_payment",
                      createdAt: "2027-01-01T01:00:00Z",
                      generation: 3,
                      amount: 3200,
                      currency: "usd",
                    },
                  ],
            next: null,
          },
        });
      }
      return route.abort();
    });
    await page.goto("http://localhost:48329/parked-work-fixture");
    await page.addScriptTag({
      content: readFileSync(join(dir, "parked-provider-work.js"), "utf8"),
    });
    await page.getByRole("button", { name: "Review parked payments" }).click();
    await page.getByRole("button", { name: "Retry operation" }).click();
    const submit = page.getByRole("button", { name: "Save decision" });
    await expect(submit).toBeDisabled();
    await page
      .getByLabel("Decision reason")
      .fill("Reviewed the failed attempt");
    await page.getByLabel("Confirm this decision").check();
    await submit.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Review the current evidence.",
    );
    await submit.click();
    await expect(page.getByText("No parked payments.")).toBeVisible();
    expect(decisions).toEqual(
      Array(2).fill({
        kind: "operation",
        id,
        generation: 3,
        action: "retry",
        reason: "Reviewed the failed attempt",
        confirmed: true,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
