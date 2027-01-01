import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { adminBaseURL } from "./base-urls";
import { getDemoRoleMap } from "./helpers/demo-auth";
import {
  DEMO_AUTH_CONTRACT,
  requireSetupUnder,
} from "./helpers/fixture-contract";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { SUPPORT_CONVERSATIONS_FIXTURE } from "../../packages/api/src/admin/support-hub/adapter/fixtures";
import { DEMO_TENANT_ID } from "../../packages/auth/constants";

function requireConversationFixture() {
  const [conversation] = SUPPORT_CONVERSATIONS_FIXTURE;

  if (!conversation) {
    throw new Error("Support Hub needs a conversation fixture.");
  }

  return conversation;
}

/** Required setup is broken: fail under CI (the smoke gate), skip locally. */
const requireDemoSetup = requireSetupUnder(
  DEMO_AUTH_CONTRACT,
  test,
  process.env,
);

async function ensureAdminDemo(page: Page) {
  const availability = await page.request.get(
    `${adminBaseURL}/api/auth/demo-account`,
  );

  if (!availability.ok()) {
    requireDemoSetup("Demo availability endpoint is unavailable.");
  }

  const roles = getDemoRoleMap(await availability.json()) ?? {};

  if (!roles.admin) {
    requireDemoSetup("Admin demo account is not configured.");
  }

  const { ok, status } = await installDemoSessionInBrowser(
    page,
    "admin",
    adminBaseURL,
  );

  if (!ok) {
    requireDemoSetup(`Demo admin session install failed (${status})`);
  }
}

function adminPath(path: string): string {
  return new URL(path, adminBaseURL).toString();
}

async function expectMissionControlChrome(page: Page) {
  await expect(
    page.getByRole("link", { name: /Mission Control/i }),
  ).toBeVisible({ timeout: 120_000 });
}

/**
 * Phase 7 smoke spec for the donor care Support Hub. Mirrors the
 * `admin-table-pages-smoke.spec.ts` shape so it slots into the existing
 * `bun run test:e2e:smoke` suite.
 */
test.describe("Support Hub smoke", () => {
  test.setTimeout(180_000);

  test("loads /support inside the Mission Control shell", async ({ page }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/support"));
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expectMissionControlChrome(page);
    await expect(
      page.getByRole("heading", { name: "Support Hub", level: 1 }),
    ).toBeVisible();
  });

  test("clicking Table switches the inbox from board to table layout", async ({
    page,
  }) => {
    await ensureAdminDemo(page);
    const conversation = requireConversationFixture();

    const access = { agentId: null, canManageAll: true };

    const reads = {
      agents: { agents: [] },
      "saved-views": { savedViews: [], access },
      conversations: {
        conversations: [{ ...conversation, tenantId: DEMO_TENANT_ID }],
      },
      "conversations/unassigned": {
        conversations: [],
        total: 0,
        byStatus: { open: 0, pending: 0, snoozed: 0 },
        nextCursor: null,
      },
      "inboxes/cover": { inboxes: [], agents: [], staff: null },
      labels: { labels: [] },
      macros: { macros: [] },
      "canned-responses": { cannedResponses: [] },
      "notification-preferences": { preferences: [], access },
    };

    for (const [resource, json] of Object.entries(reads)) {
      await page.route(adminPath(`/api/admin/support/${resource}`), (route) =>
        route.request().method() === "GET"
          ? route.fulfill({ json })
          : route.abort("blockedbyclient"),
      );
    }

    await page.goto(adminPath("/support?layout=board"));

    const boardRegion = page.getByRole("region", {
      name: "Conversation board",
    });

    await expect(
      boardRegion.getByText(conversation.subject, { exact: true }),
    ).toBeVisible();

    const layout = page.getByRole("group", { name: "Inbox layout" });
    await layout.getByRole("button", { name: "Table" }).click();

    await expect(layout.getByRole("button", { name: "Table" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(layout.getByRole("button", { name: "Board" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(boardRegion).toHaveCount(0);
    await expect(
      page
        .getByRole("region", { name: "Conversations", exact: true })
        .getByText(conversation.subject, { exact: true }),
    ).toBeVisible();
  });

  test("status filter param applies", async ({ page }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/support?status=open"));
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#__next_error__")).toHaveCount(0);
    // The trigger also holds the aria-hidden chevron; assert the value slot.
    await expect(
      page
        .getByRole("combobox", { name: "Status filter" })
        .locator('[data-slot="select-value"]'),
    ).toHaveText("Open");
  });

  test("deep link to an unknown conversation id that fails to load shows an in-page state, not an error page", async ({
    page,
  }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/support?id=conv-e2e-does-not-exist"));
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(
      page
        .getByText(/Conversation not found|Couldn.t load conversation/)
        .first(),
    ).toBeVisible({
      timeout: 30_000,
    });
  });

  test("nested /support/reports/overview loads", async ({ page }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/support/reports/overview"));
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /Reports overview/i }),
    ).toBeVisible();
  });

  test("nested /support/settings/inbox loads", async ({ page }) => {
    await ensureAdminDemo(page);
    await page.goto(adminPath("/support/settings/inbox"));
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /Inbox identity/i }).first(),
    ).toBeVisible();
  });
});
