import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import type {
  EmailTemplateRowAnswer,
  EmailTemplateSavedAnswer,
} from "../../packages/api/src/email/template-answers";

import { adminBaseURL } from "./base-urls";
import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { demoTenantPath, TENANTS } from "./helpers/tenant-address";

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

const saveTemplatePayloadSchema = z.object({
  name: z.string(),
  builder: z.literal("react_email"),
  builderVersion: z.string(),
  designJson: z.record(z.string(), jsonValueSchema),
  htmlContent: z.string(),
  textContent: z.string(),
  defaultSubject: z.string().nullable().optional(),
  defaultPreheader: z.string().nullable().optional(),
});

type SaveTemplatePayload = z.infer<typeof saveTemplatePayloadSchema>;

const testSendPayloadSchema = z.object({
  builder: z.string(),
  html: z.string(),
  text: z.string(),
  toEmail: z.string(),
});

type TestSendPayload = z.infer<typeof testSendPayloadSchema>;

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

test.describe("Admin Email Studio", () => {
  test.setTimeout(180_000);

  test("saves, exports, reopens, and test-sends a React Email template", async ({
    page,
  }, testInfo) => {
    const saveRequests: SaveTemplatePayload[] = [];
    const testSendRequests: TestSendPayload[] = [];
    let savedTemplate: EmailTemplateRowAnswer | null = null;

    await page.route("**/api/email/templates", async (route) => {
      const request = route.request();

      if (request.method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            templates: savedTemplate ? [savedTemplate] : [],
          }),
        });

        return;
      }

      if (request.method() === "POST") {
        const payload = saveTemplatePayloadSchema.parse(request.postDataJSON());

        saveRequests.push(payload);

        const savedAt = "2026-05-11T00:00:00.000Z";

        const shared = {
          tenant_id: TENANTS.demo,
          builder: payload.builder,
          builder_version: payload.builderVersion,
          design_json: payload.designJson,
          html_content: payload.htmlContent,
          text_content: payload.textContent,
          editor_metadata: { source: "admin_email_studio", savedAt },
          version: 1,
          created_at: savedAt,
          created_by: null,
        };

        savedTemplate = {
          ...shared,
          id: "template_1",
          name: payload.name,
          description: null,
          category: "campaign",
          html_exported_at: savedAt,
          text_exported_at: savedAt,
          legacy_unlayer_project_id: null,
          default_subject: payload.defaultSubject ?? null,
          default_preheader: payload.defaultPreheader ?? null,
          is_active: true,
          is_system: false,
          updated_at: savedAt,
        };

        const answer: EmailTemplateSavedAnswer = {
          success: true,
          template: savedTemplate,
          version: {
            ...shared,
            id: "version_1",
            template_id: savedTemplate.id,
            subject: savedTemplate.default_subject,
            preheader: savedTemplate.default_preheader,
          },
        };

        await route.fulfill({ status: 201, json: answer });

        return;
      }

      await route.fallback();
    });

    await page.route("**/api/email/**/test-send", (route) => route.abort());
    await page.route(
      "**/api/email/templates/template_1/test-send",
      async (route) => {
        const payload = testSendPayloadSchema.parse(
          route.request().postDataJSON(),
        );

        testSendRequests.push(payload);

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            messageId: "msg_test_123",
            correlationId: "corr_test_123",
            auditLogged: true,
            warnings: [],
          }),
        });
      },
    );

    await ensureAdminDemo(page);
    await page.goto(adminPath(demoTenantPath("/email")));
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(
      page.getByRole("main", { name: "Mission Control workspace" }),
    ).toBeVisible({ timeout: 120_000 });
    await expect(
      page.getByRole("heading", { name: "Email Studio" }),
    ).toBeVisible();

    const saveButton = page.getByRole("button", { name: /^Save$/ });
    await expect(saveButton).toBeEnabled({ timeout: 120_000 });

    await page
      .getByRole("button", { name: "More email template actions" })
      .click();
    await page.getByRole("menuitem", { name: /Export as HTML/i }).click();
    await expect(
      page.getByRole("heading", { name: "Exported HTML" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await saveButton.click();

    const saveDialog = page.getByRole("dialog", {
      name: "Save email template",
    });

    await expect(saveDialog).toBeVisible();
    await saveDialog
      .getByLabel(/Template name/i)
      .fill("Migration smoke template");
    await saveDialog
      .getByLabel("Email subject")
      .fill("Migration smoke subject");
    await saveDialog
      .getByLabel("Inbox preview text")
      .fill("Migration smoke preheader");
    await saveDialog.getByRole("button", { name: "Save template" }).click();

    await expect(page.getByText("Template saved")).toBeVisible({
      timeout: 60_000,
    });
    await testInfo.attach("Saved email template", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    expect(saveRequests).toHaveLength(1);
    expect(saveRequests[0]?.builder).toBe("react_email");
    expect(saveRequests[0]?.htmlContent.length).toBeGreaterThan(0);
    expect(saveRequests[0]?.textContent).toBeDefined();

    await page
      .getByRole("button", { name: "More email template actions" })
      .click();
    await page.getByRole("menuitem", { name: /New template/i }).click();
    await page
      .getByRole("button", { name: "Open template", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Open template" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Migration smoke template/i })
      .click();
    await expect(
      page.getByRole("textbox", { name: "Template name" }),
    ).toHaveValue("Migration smoke template");

    await page
      .getByRole("button", { name: "Send test email", exact: true })
      .click();
    const testDialog = page.getByRole("dialog", { name: "Send test email" });
    await expect(
      testDialog.getByRole("heading", { name: "Send test email" }),
    ).toBeVisible();
    await testDialog
      .getByLabel("Recipient", { exact: true })
      .fill("qa@example.com");
    await testDialog
      .getByRole("button", { name: "Send test email", exact: true })
      .click();

    await expect(
      page.getByText("Test email sent", { exact: true }),
    ).toBeVisible({
      timeout: 60_000,
    });
    expect(testSendRequests).toHaveLength(1);
    expect(testSendRequests[0]?.builder).toBe("react_email");
    expect(testSendRequests[0]?.toEmail).toBe("qa@example.com");
    expect(testSendRequests[0]?.html.length).toBeGreaterThan(0);
    expect(testSendRequests[0]?.text).toBeDefined();
  });
});
