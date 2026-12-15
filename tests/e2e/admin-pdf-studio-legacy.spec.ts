import { expect, test } from "@playwright/test";
import type { PdfTemplateRowAnswer } from "../../packages/api/src/pdf-templates/answers";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { demoTenantPath } from "./helpers/tenant-address";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

function createDeferred() {
  let resolveDeferred!: () => void;

  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });

  return { promise, resolve: resolveDeferred };
}

async function ensureAdminDemo(page: Page) {
  const availability = await page.request.get(
    `${adminBaseURL}/api/auth/demo-account`,
  );

  test.skip(!availability.ok(), "Demo availability endpoint is unavailable.");

  const parsedAvailability = demoAvailabilitySchema.parse(
    await availability.json(),
  );

  const roles = getDemoRoleMap(parsedAvailability) ?? {};
  test.skip(!roles.admin, "Admin demo account is not configured.");

  const { ok, status } = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  if (!ok) {
    test.skip(true, `Demo admin session install failed (${status})`);
  }
}

function adminPath(path: string): string {
  return new URL(path, adminBaseURL).toString();
}

test.describe("Admin PDF Studio legacy editor", () => {
  test.setTimeout(180_000);

  test("keeps PDF Studio on the explicit legacy document editor path", async ({
    page,
  }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/pdf"));
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(page.getByText("PDF Studio").first()).toBeVisible({
      timeout: 120_000,
    });
    await expect(
      page.getByRole("button", { name: /Export/i }).first(),
    ).toBeVisible();
    await expect(page.locator("#pdf-studio-editor")).toHaveCount(1, {
      timeout: 120_000,
    });
    const editorFrame = page.locator("#pdf-studio-editor iframe");
    await expect(editorFrame).toBeVisible({ timeout: 120_000 });
    await expect(editorFrame).toBeInViewport({
      ratio: 0.01,
      timeout: 120_000,
    });
    await expect
      .poll(
        () =>
          editorFrame.evaluate(
            (frame) =>
              frame.getBoundingClientRect().height / window.innerHeight,
          ),
        { timeout: 120_000 },
      )
      .toBeGreaterThan(1 / 3);
  });
});

test("recovers the selected document after an unavailable editor embed at 390px", async ({
  page,
}, testInfo) => {
  const templateName = "Quarterly donor report";
  const originalText = "Three field updates for the spring report.";

  const template = {
    id: "local-pdf-quarterly",
    tenant_id: "00000000-0000-0000-0000-000000000001",
    thumbnail: null,
    html: null,
    margins: null,
    tags: [],
    is_default: false,
    native_schema_version: null,
    native_template_current_draft_version_id: null,
    native_template_current_published_version_id: null,
    legacy_unlayer_project_id: null,
    migration_status: "not_started",
    migration_report: null,
    created_by: null,
    created_at: "2026-11-01T12:00:00Z",
    name: templateName,
    description: "Fixture for document recovery.",
    category: "custom",
    page_size: "A4",
    orientation: "portrait",
    engine: "unlayer",
    status: "draft",
    updated_at: "2026-11-01T12:00:00Z",
    design: {
      body: {
        rows: [
          {
            columns: [
              { contents: [{ type: "text", values: { text: originalText } }] },
            ],
          },
        ],
      },
    },
  } satisfies PdfTemplateRowAnswer;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/pdf-templates", (route) =>
    route.fulfill({ json: { success: true, templates: [template] } }),
  );

  let attempts = 0;
  const provider = createDeferred();
  const scriptURL = "https://editor.unlayer.com/embed.js?2";
  await page.route(scriptURL, async (route) => {
    attempts++;

    if (attempts === 1) {
      await route.abort("failed");

      return;
    }

    await provider.promise;
    await route.fulfill({
      contentType: "application/javascript",
      path: "tests/e2e/fixtures/unlayer-document-provider.js",
    });
  });

  try {
    await ensureAdminDemo(page);
    await page.goto(adminPath(demoTenantPath("/pdf")));
    const retry = page.getByRole("button", { name: "Retry editor" });
    const save = page.getByRole("button", { name: "Save", exact: true });

    const exportButton = page.getByRole("button", {
      name: "Export",
      exact: true,
    });

    const scrollHint = page.getByText(
      /Scroll left or right within the editor below/i,
    );

    await expect(retry).toBeVisible();
    await expect(scrollHint).toBeHidden();
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(save).toBeDisabled();
    await expect(exportButton).toBeDisabled();
    await page
      .getByRole("button", { name: "Open template", exact: true })
      .click();
    await page.getByRole("button", { name: new RegExp(templateName) }).click();
    const selected = page.getByText(templateName, { exact: true }).first();
    await expect(selected).toBeVisible();

    const before = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );

    expect(before).toBe(0);
    await testInfo.attach("PDF editor unavailable", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    await retry.focus();
    await expect(retry).toBeFocused();
    await Promise.all([page.waitForRequest(scriptURL), retry.press("Enter")]);
    await expect(
      page.getByRole("group", { name: "document editor", exact: true }),
    ).toBeFocused();
    await expect(exportButton).toBeDisabled();
    await expect(save).toBeDisabled();
    provider.resolve();

    const content = page.getByRole("textbox", { name: "Document content" });
    await expect(content).toHaveValue(originalText);
    await expect(scrollHint).toBeVisible();
    await expect(retry).toBeHidden();
    await expect(save).toBeEnabled();
    await expect(exportButton).toBeEnabled();
    await content.fill("Reviewed spring report");
    await expect(content).toHaveValue("Reviewed spring report");
    await expect(selected).toBeVisible();
    expect(attempts).toBe(2);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await testInfo.attach("PDF editor recovered", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await exportButton.press("Enter");
    await page.getByRole("menuitem", { name: /Export as HTML/ }).press("Enter");
    const exported = page.getByRole("dialog", { name: "Export HTML" });
    await expect(exported).toContainText("Reviewed spring report");
  } finally {
    provider.resolve();
  }
});
