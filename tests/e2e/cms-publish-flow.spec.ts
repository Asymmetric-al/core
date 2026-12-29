import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  deleteDocument,
  fixturePerson,
  NO_IDLE_CONNECTION,
  signInAs,
  signsInThroughStub,
  siteOf,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";

const createdNavigationSchema = z.object({
  doc: z.object({
    id: z.union([z.string(), z.number()]),
    updatedAt: z.string(),
  }),
});

const navigationDocSchema = z.object({
  label: z.string(),
  updatedAt: z.string(),
});

function requireDemoAdminTenantId(): string {
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Expected demoAdmin membership");
  }

  return membership.tenantId;
}

async function deleteNavigationDirectly(id: string | number) {
  const connectionString =
    process.env.PAYLOAD_DATABASE_URI || process.env.DATABASE_URL;

  if (!connectionString) {
    return;
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query("delete from cms.navigation where id = $1", [
      String(id),
    ]);
  } finally {
    await client.end();
  }
}

async function cleanupNavigation(page: Page, documentId: string | undefined) {
  if (documentId === undefined) {
    return;
  }

  if (signsInThroughStub) {
    const deleted = await deleteDocument(
      page,
      adminBaseURL,
      "navigation",
      documentId,
    );

    expect(deleted.status()).toBe(200);

    return;
  }

  await deleteNavigationDirectly(documentId);
}

test.describe("@cms CMS publish flow guards", () => {
  test("staff-only admin route redirects unauthenticated users", async ({
    page,
  }) => {
    await page.goto(`${adminBaseURL}/web-studio`);

    await expect(page).toHaveURL(/\/login/);
    await expect(page).toHaveURL(/next=%2Fweb-studio/);
  });

  test("authenticated preview route redirects unauthenticated users", async ({
    page,
  }) => {
    await page.goto(`${adminBaseURL}/web-studio/preview/pages/draft_123`);

    await expect(page).toHaveURL(/\/login/);
    await expect(page).toHaveURL(
      /next=%2Fweb-studio%2Fpreview%2Fpages%2Fdraft_123/,
    );
  });

  test("publishing and withdrawing through the Web Studio dialogs never save the document or clear unsaved edits", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const sawPayloadDbFailure = attachPayloadDbConsoleListener(page);
    let documentId: string | undefined;

    try {
      await signInAs(page, "admin", "demoAdmin", adminBaseURL);
      await switchOrganization(
        page,
        adminBaseURL,
        requireDemoAdminTenantId(),
        "/web-studio/collections/navigation",
      );
      await waitForWebStudioShellOrSkip(page, sawPayloadDbFailure);

      const stamp = Date.now();
      const originalLabel = `Publish dialog guard ${stamp}`;
      const unsavedLabel = `Unsaved dialog edit ${stamp}`;
      const siteId = await siteOf(page, adminBaseURL);

      const created = await page.request.post(
        `${adminBaseURL}/web-studio/api/navigation`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            purpose: "footer",
            label: originalLabel,
            site: siteId,
            items: [
              {
                kind: "group",
                label: "Explore",
                links: [{ label: "Home", href: "https://example.org/" }],
              },
            ],
          },
        },
      );

      expect(created.status(), await created.text()).toBe(201);

      const createdBody = createdNavigationSchema.parse(await created.json());

      documentId = String(createdBody.doc.id);
      const originalUpdatedAt = createdBody.doc.updatedAt;

      let headStatus: "none" | "live" | "withdrawn" = "none";
      let withdrawalCause: "manual" | "worker_restriction" = "manual";
      let failNextRead = false;
      let publishCalls = 0;
      let withdrawCalls = 0;

      await page.route("**/web-studio/api/web-studio/heads*", async (route) => {
        if (failNextRead) {
          failNextRead = false;
          await route.fulfill({ status: 503 });

          return;
        }

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            canPublish: true,
            orgDefaultReach: "listed",
            latestVersionId: null,
            head:
              headStatus === "none"
                ? null
                : {
                    id: "66666666-6666-4666-8666-666666666666",
                    status: headStatus,
                    path: null,
                    releaseId:
                      headStatus === "live"
                        ? "77777777-7777-4777-8777-777777777777"
                        : null,
                    headRevision: headStatus === "live" ? 1 : 2,
                    reach: headStatus === "live" ? "listed" : null,
                    sourceVersionId: null,
                    sourceUpdatedAt: originalUpdatedAt,
                    withdrawalCause:
                      headStatus === "withdrawn" ? withdrawalCause : null,
                    publishedAt: "2026-12-01T07:00:00.000Z",
                    updatedAt: "2026-12-01T07:00:00.000Z",
                  },
            siteNavigations: [],
          }),
        });
      });

      await page.route(
        "**/web-studio/api/web-studio/publish",
        async (route) => {
          publishCalls += 1;
          headStatus = "live";
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              intentId: "88888888-8888-4888-8888-888888888888",
              navigationReleaseId: "77777777-7777-4777-8777-777777777777",
              reach: "listed",
              path: null,
            }),
          });
        },
      );

      await page.route(
        "**/web-studio/api/web-studio/withdraw",
        async (route) => {
          withdrawCalls += 1;
          headStatus = "withdrawn";

          if (withdrawalCause === "worker_restriction") {
            failNextRead = true;
            await route.fulfill({
              status: 404,
              json: { error: "No live release to withdraw" },
            });

            return;
          }

          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              headId: "66666666-6666-4666-8666-666666666666",
              withdrawnReleaseId: "77777777-7777-4777-8777-777777777777",
              headRevision: 2,
              status: "withdrawn",
            }),
          });
        },
      );

      const saveRequests: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());

        if (url.pathname !== `/web-studio/api/navigation/${documentId}`) {
          return;
        }

        const method = request.method();
        const override = request.headers()["x-payload-http-method-override"];

        if (method === "PATCH" || (method === "POST" && override !== "GET")) {
          saveRequests.push(`${method} ${url.pathname}`);
        }
      });

      await page.goto(
        `${adminBaseURL}/web-studio/collections/navigation/${documentId}`,
      );
      const labelInput = page.getByRole("textbox", { name: /^Label/ }).first();
      await expect(labelInput).toHaveValue(originalLabel);
      await expect(
        page.getByText("Footer menu", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: /^Label/ }).nth(1),
      ).toHaveValue("Explore");
      await expect(
        page.getByRole("textbox", { name: /^Label/ }).nth(2),
      ).toHaveValue("Home");

      const publishButton = page.getByRole("button", { name: /^Publish$/ });
      await expect(publishButton).toBeVisible();
      await publishButton.click();

      const publishDialog = page.getByRole("dialog", {
        name: /Publish navigation/i,
      });

      await expect(publishDialog).toBeVisible();
      await publishDialog.getByRole("button", { name: "Publish now" }).click();
      await expect(publishDialog).toHaveCount(0);

      const withdrawButton = page.getByRole("button", { name: /^Withdraw$/ });
      await expect(withdrawButton).toBeVisible();
      expect(publishCalls).toBe(1);
      expect(saveRequests).toEqual([]);

      const afterPublishRes = await page.request.get(
        `${adminBaseURL}/web-studio/api/navigation/${documentId}?depth=0`,
        { headers: NO_IDLE_CONNECTION },
      );

      expect(afterPublishRes.ok()).toBe(true);

      const afterPublishDoc = navigationDocSchema.parse(
        await afterPublishRes.json(),
      );

      expect(afterPublishDoc.label).toBe(originalLabel);
      expect(afterPublishDoc.updatedAt).toBe(originalUpdatedAt);

      await labelInput.fill(unsavedLabel);
      await expect(
        page.getByText("Unsaved changes", { exact: true }).first(),
      ).toBeVisible();

      await publishButton.click();

      const modifiedPublishDialog = page.getByRole("dialog", {
        name: /Publish navigation/i,
      });

      await expect(modifiedPublishDialog).toBeVisible();
      await expect(
        modifiedPublishDialog.getByRole("button", { name: "Publish now" }),
      ).toBeDisabled();
      await modifiedPublishDialog
        .locator("form")
        .evaluate((form) =>
          form.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
        );
      await modifiedPublishDialog
        .getByRole("button", { name: "Cancel" })
        .click();
      await expect(modifiedPublishDialog).toHaveCount(0);
      expect(saveRequests).toEqual([]);
      await expect(
        page.getByText("Unsaved changes", { exact: true }).first(),
      ).toBeVisible();

      await withdrawButton.click();

      const withdrawDialog = page.getByRole("dialog", {
        name: /Withdraw from site/i,
      });

      await expect(withdrawDialog).toBeVisible();
      await withdrawDialog
        .getByLabel("Reason")
        .fill("Withdrawing while edits stay unsaved");
      await withdrawDialog
        .getByRole("button", { name: "Withdraw now" })
        .click();
      await expect(withdrawDialog).toHaveCount(0);
      await expect(withdrawButton).toHaveCount(0);

      expect(withdrawCalls).toBe(1);
      const state = page.getByRole("region", { name: "Document state" });
      await expect(state.getByText("Withdrawn", { exact: true })).toBeVisible();
      headStatus = "live";
      await page.evaluate(() =>
        window.dispatchEvent(new Event("visibilitychange")),
      );
      await withdrawButton.click();
      await withdrawDialog.getByLabel("Reason").fill("Campaign ended");
      withdrawalCause = "worker_restriction";

      const confirm = withdrawDialog.getByRole("button", {
        name: "Withdraw now",
      });

      await confirm.click();
      await expect(
        withdrawDialog.getByText("No live release to withdraw"),
      ).toBeVisible();
      await expect(
        withdrawDialog.getByText("Publication state unconfirmed"),
      ).toBeVisible();
      await expect(confirm).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(withdrawDialog).toHaveCount(0);
      await expect(withdrawButton).toHaveCount(0);
      await state.getByRole("button", { name: "Retry" }).click();
      await expect(
        state.getByText("Withdrawn automatically", { exact: true }),
      ).toBeVisible();
      await expect(withdrawButton).toHaveCount(0);
      expect(withdrawCalls).toBe(2);
      expect(saveRequests).toEqual([]);
      await expect(
        page.getByText("Unsaved changes", { exact: true }).first(),
      ).toBeVisible();
      await expect(labelInput).toHaveValue(unsavedLabel);

      const afterWithdrawRes = await page.request.get(
        `${adminBaseURL}/web-studio/api/navigation/${documentId}?depth=0`,
        { headers: NO_IDLE_CONNECTION },
      );

      expect(afterWithdrawRes.ok()).toBe(true);

      const afterWithdrawDoc = navigationDocSchema.parse(
        await afterWithdrawRes.json(),
      );

      expect(afterWithdrawDoc.label).toBe(originalLabel);
      expect(afterWithdrawDoc.updatedAt).toBe(originalUpdatedAt);
    } finally {
      await cleanupNavigation(page, documentId);

      await page.request
        .post(`${adminBaseURL}/api/auth/signout`, {
          headers: { Origin: new URL(adminBaseURL).origin },
        })
        .catch(() => undefined);
    }
  });
});
