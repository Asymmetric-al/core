import { expect, test } from "@playwright/test";
import type { Page, Response } from "@playwright/test";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import {
  demoTenantPath,
  fixturePerson,
  signInAs,
  TENANTS,
} from "./helpers/tenant-address";

const demoAvailabilitySchema = z.looseObject({
  roles: z
    .record(
      z.string(),
      z.union([z.boolean(), z.object({ available: z.boolean().optional() })]),
    )
    .optional(),
  accounts: z
    .record(
      z.string(),
      z.union([z.boolean(), z.object({ available: z.boolean().optional() })]),
    )
    .optional(),
});

const createdTicketSchema = z.object({ id: z.string() });

async function ensureAdminDemo(page: Page) {
  const availability = await page.request.get(
    `${adminBaseURL}/api/auth/demo-account`,
  );

  test.skip(!availability.ok(), "Demo availability endpoint is unavailable.");

  const roles =
    getDemoRoleMap(demoAvailabilitySchema.parse(await availability.json())) ??
    {};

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

async function setupTableSmokeSession(page: Page, bypassRead: boolean) {
  if (bypassRead) {
    const session = await installDemoSessionInBrowser(
      page,
      "admin",
      adminBaseURL,
    );

    expect(session.ok).toBe(true);

    return;
  }

  await ensureAdminDemo(page);
}

function waitForCrmTagsIfBypass(
  page: Page,
  bypassRead: boolean,
  routePath: string,
): Promise<Response | null> {
  if (!bypassRead || routePath !== "/crm") {
    return Promise.resolve(null);
  }

  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/admin/crm/tags" &&
      response.request().method() === "GET",
    { timeout: 120_000 },
  );
}

async function verifyBypassCrmRefusal(
  page: Page,
  crmApi: string | undefined,
  bypassRead: boolean,
  tagOptions: Response | null,
) {
  if (!bypassRead || !crmApi) {
    return;
  }

  const refusal = await page.request.get(new URL(crmApi, adminBaseURL).href, {
    headers: { "x-asym-tenant": TENANTS.demo },
  });

  expect(refusal.status()).toBe(401);
  expect(await refusal.json()).toMatchObject({
    code: "SESSION_REQUIRED",
  });

  if (tagOptions) {
    expect(tagOptions.status()).toBe(401);

    const search = page.getByRole("searchbox", {
      name: "Search CRM records",
    });

    await expect(search).toBeVisible();
    const term = "shell-session-check";

    const [searched] = await Promise.all([
      page.waitForResponse(
        (reply) => {
          const url = new URL(reply.url());

          return url.pathname === crmApi && url.searchParams.get("q") === term;
        },
        { timeout: 120_000 },
      ),
      search.fill(term),
    ]);

    expect(searched.status()).toBe(401);
  }

  await expect(
    page.getByRole("alert").filter({ hasText: "Access required" }),
  ).toBeVisible({ timeout: 120_000 });
}

async function verifyBypassCareRefusal(page: Page, routePath: string) {
  if (routePath !== "/care" || process.env.E2E_AUTH_BYPASS !== "true") {
    return;
  }

  const careRefusal = await page.request.get(
    new URL("/api/admin/member-care/dashboard", adminBaseURL).href,
    {
      headers: { "x-asym-tenant": TENANTS.demo },
    },
  );

  expect(careRefusal.status()).toBe(403);
  const note = page.getByRole("note");
  await expect(note).toBeVisible({ timeout: 120_000 });
  await expect(note).toContainText(/No access to Member Care/i);
  await expect(page.getByText(/Check your connection/i)).toHaveCount(0);
  await page.getByRole("link", { name: "Go to home" }).click();
  await expect(page).toHaveURL(new RegExp(`/${TENANTS.demo}/?$`), {
    timeout: 120_000,
  });
}

function isBypassCrmRead(crmApi: string | undefined): boolean {
  return Boolean(crmApi) && process.env.E2E_AUTH_BYPASS === "true";
}

function requireCareAssignmentId(): string {
  const careAssignment = fixturePerson("twoRows").memberships.find(
    (membership) => membership.staffRole === "member_care",
  );

  expect(careAssignment).toBeDefined();

  if (!careAssignment) {
    throw new Error("Expected member_care assignment on twoRows fixture.");
  }

  return careAssignment.id;
}

/** A signed-in page in the demo admin's one organization (plan 5.2). */
function adminPath(path: string): string {
  return new URL(demoTenantPath(path), adminBaseURL).toString();
}

async function ensureSupportHubDatabase(page: Page) {
  const response = await page.request.get(`${adminBaseURL}/api/admin/support`);

  if (response.ok()) {
    return;
  }

  const body = await response.text();
  test.skip(
    body.includes("support_tickets") || body.includes("support_contacts"),
    "Support Hub database migration is not applied in this environment.",
  );
}

async function enterTicketContact(page: Page) {
  const saved = page.getByRole("combobox", { name: "Contact", exact: true });
  const name = page.getByLabel("Contact name", { exact: true });
  await expect(saved.or(name)).toBeVisible();

  if (await saved.isVisible()) {
    await saved.click();
    await page.getByRole("option").first().click();

    return;
  }

  await name.fill("Support smoke contact");
  await page
    .getByLabel("Contact email", { exact: true })
    .fill("support-smoke@example.test");
}

async function ensureSupportHubDatabaseForRoute(page: Page, routePath: string) {
  if (routePath === "/support" || routePath === "/support/tickets") {
    await ensureSupportHubDatabase(page);
  }
}

/** Many admin pages use `PageShell` (no `<main>`); the shell chrome is the stable signal. */
async function expectMissionControlChrome(page: Page) {
  const brand = page.getByRole("link", { name: /Mission Control/i });

  const mobileSearch = page.getByRole("banner").getByRole("button", {
    name: "Search pages in Mission Control",
    exact: true,
  });

  await expect(brand.or(mobileSearch).first()).toBeVisible({
    timeout: 120_000,
  });
}

const TABLE_ROUTES: readonly {
  path: string;
  name: string;
  crmApi?: string;
}[] = [
  { path: "/crm", name: "CRM", crmApi: "/api/admin/crm/records" },
  { path: "/crm/notes", name: "CRM Notes", crmApi: "/api/admin/crm/notes" },
  {
    path: "/crm/relationships",
    name: "CRM Relationships",
    crmApi: "/api/admin/crm/relationships",
  },
  { path: "/contributions", name: "Contributions" },
  { path: "/tasks", name: "Tasks" },
  { path: "/care", name: "Care" },
  { path: "/mobilize/locations", name: "Locations" },
] as const;

const SUPPORT_ROUTES = [
  { path: "/support", heading: "Support Hub" },
  { path: "/support/tickets", heading: "Support Tickets" },
  { path: "/support/tickets/new", heading: "New Support Ticket" },
  { path: "/support/contacts", heading: "Support Contacts" },
  { path: "/support/macros", heading: "Macros" },
  { path: "/support/knowledge", heading: "Support Knowledge" },
] as const;

test.describe("Admin table pages smoke", () => {
  test.setTimeout(180_000);

  for (const { path, name, crmApi } of TABLE_ROUTES) {
    test(`${name} (${path}) loads without client error overlay`, async ({
      page,
    }) => {
      const bypassRead = isBypassCrmRead(crmApi);
      await setupTableSmokeSession(page, bypassRead);

      const [tagOptions] = await Promise.all([
        waitForCrmTagsIfBypass(page, bypassRead, path),
        page.goto(adminPath(path), { waitUntil: "domcontentloaded" }),
      ]);

      await verifyBypassCrmRefusal(page, crmApi, bypassRead, tagOptions);

      await expect(page.locator("#__next_error__")).toHaveCount(0);
      await expectMissionControlChrome(page);
      await verifyBypassCareRefusal(page, path);
    });
  }

  test("Care API refuses a sessionless member_care bypass fixture with 401 SESSION_REQUIRED", async ({
    page,
  }) => {
    test.skip(
      process.env.E2E_AUTH_BYPASS !== "true",
      "E2E bypass session check only",
    );

    const careAssignmentId = requireCareAssignmentId();
    await signInAs(page, "admin", "twoRows", adminBaseURL);

    const refusal = await page.request.get(
      new URL("/api/admin/member-care/dashboard", adminBaseURL).href,
      {
        headers: {
          "x-asym-tenant": TENANTS.demo,
          "x-asym-assignment": careAssignmentId,
        },
      },
    );

    expect(refusal.status()).toBe(401);
    expect(await refusal.json()).toMatchObject({
      code: "SESSION_REQUIRED",
    });
  });

  test.describe("Support Hub smoke", () => {
    for (const { path, heading } of SUPPORT_ROUTES) {
      test(`${heading} (${path}) loads without client error overlay`, async ({
        page,
      }) => {
        const hydrationMessages: string[] = [];
        page.on("console", (message) => {
          const text = message.text();

          if (text.includes("hydrated but some attributes")) {
            hydrationMessages.push(text);
          }
        });

        await ensureAdminDemo(page);
        await ensureSupportHubDatabaseForRoute(page, path);

        await page.goto(adminPath(path));
        await page.waitForLoadState("domcontentloaded");

        await expect(page.locator("#__next_error__")).toHaveCount(0);
        await expectMissionControlChrome(page);
        await expect(
          page.getByRole("heading", { name: heading }).first(),
        ).toBeVisible();
        expect(hydrationMessages).toEqual([]);
      });
    }

    for (const { path, width } of [
      { path: "/support/contacts", width: 1280 },
      { path: "/support/knowledge", width: 390 },
    ]) {
      test(`direct entry to ${path} keeps the four sections and a route back to Inbox`, async ({
        page,
      }) => {
        await ensureAdminDemo(page);
        await page.setViewportSize({ width, height: 800 });
        await page.goto(adminPath(path));

        const sections = page.getByRole("navigation", {
          name: "Support Hub section",
        });

        await expect(sections).toBeVisible();
        await expect(sections.getByRole("link")).toHaveText([
          "Inbox",
          "Tickets",
          "Reports",
          "Settings",
        ]);
        await expect(sections.locator("[aria-current]")).toHaveCount(0);

        const inbox = sections.getByRole("link", { name: "Inbox" });

        await inbox.click();
        await expect(page).toHaveURL(adminPath("/support"), {
          timeout: 120_000,
        });
        await expect(inbox).toHaveAttribute("aria-current", "page");
      });
    }

    test("new ticket exposes real form controls", async ({ page }) => {
      await ensureAdminDemo(page);
      await page.goto(adminPath("/support/tickets/new"));
      await page.waitForLoadState("domcontentloaded");

      await enterTicketContact(page);
      await expect(page.getByLabel("Subject")).toBeVisible();
      await expect(page.getByLabel("Support track")).toBeVisible();
      await expect(page.getByLabel("Priority")).toBeVisible();
      await expect(page.getByLabel("Summary")).toBeVisible();

      for (const width of [320, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await expect
          .configure({ soft: true })
          .poll(
            () => page.evaluate(() => document.documentElement.scrollWidth),
            { timeout: 2000 },
          )
          .toBe(width);
        const hints = page.getByText("Track hints", { exact: true });
        expect
          .soft(await hints.evaluate((el) => el.getBoundingClientRect().right))
          .toBeLessThanOrEqual(width - 16);
      }

      await page.goto(adminPath("/support/tickets"));
      const search = page.getByRole("searchbox", { name: "Search tickets" });
      await expect(search).toBeVisible();

      for (const width of [768, 820, 1024, 320]) {
        await page.setViewportSize({ width, height: 820 });
        expect
          .soft(await search.evaluate((el) => el.clientWidth))
          .toBeGreaterThanOrEqual(175);
      }
    });

    test("created ticket appears in the live list and opens in detail", async ({
      page,
    }) => {
      const subject = `Live read path smoke ${Date.now()}`;

      await ensureAdminDemo(page);
      await ensureSupportHubDatabase(page);
      await page.goto(adminPath("/support/tickets/new"));
      await page.waitForLoadState("domcontentloaded");

      await enterTicketContact(page);
      await page.getByLabel("Subject").fill(subject);
      await page
        .getByRole("combobox", { name: "Support track", exact: true })
        .click();
      await page
        .getByRole("option", { name: "Donor Care", exact: true })
        .click();
      await expect(
        page.getByRole("combobox", { name: "Priority", exact: true }),
      ).toContainText("Normal");
      await page
        .getByLabel("Summary")
        .fill("Verify that created support tickets are served by live reads.");

      const createResponse = page.waitForResponse(
        (response) =>
          response.url().includes("/api/admin/support/tickets") &&
          response.request().method() === "POST",
      );

      await page.getByRole("button", { name: "Create ticket" }).click();

      const response = await createResponse;
      expect(response.ok()).toBe(true);
      const ticket = createdTicketSchema.parse(await response.json());

      await expect(page.getByText(`Created ticket ${ticket.id}`)).toBeVisible();

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(adminPath("/support/tickets"));

      const tickets = page.getByRole("list", {
        name: "Support tickets",
        exact: true,
      });

      await expect(tickets).toBeVisible();

      const ticketLink = tickets.getByRole("link", {
        name: subject,
        exact: true,
      });

      await expect(ticketLink).toBeVisible();

      const ticketURL = new RegExp(`/support/tickets/${ticket.id}`);

      await Promise.all([
        page.waitForURL(ticketURL, { waitUntil: "commit" }),
        ticketLink.click(),
      ]);
      await expect(page).toHaveURL(ticketURL);
      await expect(
        page.getByRole("heading", { name: subject }).first(),
      ).toBeVisible();
    });

    test("the phone queue keeps results in view and scopes track totals to the search", async ({
      page,
    }) => {
      await ensureAdminDemo(page);
      await ensureSupportHubDatabase(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(adminPath("/support/tickets"));

      const main = page.getByRole("main");

      const results = main.getByRole("region", {
        name: "Support tickets",
        exact: true,
      });

      await expect(results).toBeInViewport();
      await expect(
        main.getByRole("link", { name: "New ticket", exact: true }),
      ).toHaveAttribute("href", demoTenantPath("/support/tickets/new"));
      await expect(
        main.getByRole("link", { name: "Inbox", exact: true }),
      ).toHaveAttribute("href", demoTenantPath("/support"));
      await expect(
        main.getByRole("link", { name: "Back to Support Hub" }),
      ).toHaveCount(0);

      await main
        .getByRole("searchbox", { name: "Search tickets" })
        .fill(`absent-${Date.now()}`);
      await main.getByRole("button", { name: "Filter", exact: true }).click();
      await expect(results).toContainText("No tickets match your filters");

      const matches = main.getByRole("region", {
        name: "Tickets matching filters",
      });

      await expect(matches.getByRole("definition")).toHaveText(["0", "0", "0"]);
    });

    test("support hub exposes three support tracks and no timing-risk copy", async ({
      page,
    }) => {
      const timingRiskPattern = new RegExp(
        `${String.fromCodePoint(83, 76, 65)}|${String.fromCodePoint(83, 76, 65)} risk`,
        "i",
      );

      await ensureAdminDemo(page);
      await ensureSupportHubDatabase(page);
      await page.goto(adminPath("/support"));
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByText(timingRiskPattern)).toHaveCount(0);
      await page
        .getByRole("main")
        .getByRole("link", { name: "Tickets", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Support tickets", exact: true }),
      ).toBeVisible();

      await expect(page.getByText("Donor Care").first()).toBeVisible();
      await expect(
        page.getByText("Mobilization / Interested in Joining").first(),
      ).toBeVisible();
      await expect(
        page.getByText("Existing Missionary Support").first(),
      ).toBeVisible();
      await expect(page.getByText(timingRiskPattern)).toHaveCount(0);
    });
  });
});
