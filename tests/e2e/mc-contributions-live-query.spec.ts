import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { getDemoRoleMap } from "./helpers/demo-auth";
import { demoTenantPath } from "./helpers/tenant-address";
import { DEMO_TENANT_ID } from "../../packages/auth/constants";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

test.describe.configure({ timeout: 120_000 });

async function loginAsAdminDemo(page: Page, protectedPath: string) {
  const availability = await page.request.get("/api/auth/demo-account");

  await page.goto(`/login?next=${encodeURIComponent(protectedPath)}`, {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });

  if (availability.ok()) {
    const payload = demoAvailabilitySchema.parse(await availability.json());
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

    await expect(page.getByTestId("mc-contributions-live")).toBeVisible({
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
    await expect(page.getByTestId("mc-contributions-live")).toBeVisible({
      timeout: 90_000,
    });
  });
});

test("retains a refused retry and submits the reviewed generation on confirmation", async ({
  page,
}) => {
  const id = "00000000-0000-4000-8000-000000000321";
  const decisions: unknown[] = [];
  await page.route(
    "**/api/admin/contribution-operations/parked*",
    async (route) => {
      if (route.request().method() === "POST") {
        decisions.push(route.request().postDataJSON());
        await route.fulfill(
          decisions.length === 1
            ? { status: 409, json: { error: "Review the current evidence." } }
            : { json: { outcome: "retried" } },
        );

        return;
      }

      await route.fulfill({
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
    },
  );
  await loginAsAdminDemo(page, "/contributions");
  await page.getByRole("button", { name: "Review parked payments" }).click();
  await page.getByRole("button", { name: "Retry operation" }).click();
  const submit = page.getByRole("button", { name: "Save decision" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("Decision reason").fill("Reviewed the failed attempt");
  await page.getByRole("checkbox", { name: "Confirm this decision" }).check();
  await submit.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Review the current evidence." }),
  ).toHaveText("Review the current evidence.");
  await submit.click();
  await expect(page.getByText("No parked payments.")).toBeVisible();

  const expectedDecision = {
    kind: "operation",
    id,
    generation: 3,
    action: "retry",
    reason: "Reviewed the failed attempt",
    confirmed: true,
  };

  expect(decisions).toEqual([expectedDecision, expectedDecision]);
});

test("adopts only when staff allocations equal the verified partial capture", async ({
  page,
}) => {
  const id = "00000000-0000-4000-8000-000000000312";
  const eventId = "00000000-0000-4000-8000-000000000420";
  const fundId = "00000000-0000-4000-8000-000000000530";

  const decisions: unknown[] = [];

  const fundLookups: {
    id: string | null;
    event: string | null;
    candidates: string | null;
  }[] = [];

  await page.route("**/api/admin/funds?*", (route) =>
    route.fulfill({
      json: { funds: [{ id: fundId, name: "Community fund" }] },
    }),
  );
  await page.route("**/api/admin/contribution-operations/parked*", (route) => {
    const lookup = new URL(route.request().url()).searchParams;

    if (lookup.get("target") === "fund") {
      fundLookups.push({
        id: lookup.get("id"),
        event: lookup.get("event"),
        candidates: lookup.get("candidates"),
      });

      return route.fulfill({ json: [fundId] });
    }

    if (route.request().method() === "POST") {
      decisions.push(route.request().postDataJSON());

      return route.fulfill({ json: { outcome: "adopted" } });
    }

    return route.fulfill({
      json: {
        items: decisions.length
          ? []
          : [
              {
                id,
                kind: "operation",
                state: "parked",
                generation: 1,
                requestKind: "create_payment",
                createdAt: "2027-01-01T01:00:00Z",
                amount: 10_300,
                currency: "usd",
                collectedAmount: 7800,
                collectedCurrency: "usd",
                evidenceEventId: eventId,
                evidenceStatus: "succeeded",
                requiresLines: true,
              },
            ],
        next: null,
      },
    });
  });
  await loginAsAdminDemo(page, "/contributions");
  await page.getByRole("button", { name: "Review parked payments" }).click();
  await expect(page.getByText(/Verified collection.*78\.00/)).toBeVisible();
  await page
    .getByRole("button", { name: "Record verified payment as a gift" })
    .click();
  await page.getByRole("combobox", { name: "Fund", exact: true }).click();
  await page.getByRole("option", { name: "Community fund" }).click();
  await page.getByLabel("Amount (USD)", { exact: true }).fill("103.00");
  await page
    .getByLabel("Decision reason")
    .fill("Reviewed the signed partial capture");
  await page.getByRole("checkbox", { name: "Confirm this decision" }).check();
  const submit = page.getByRole("button", { name: "Save decision" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("Amount (USD)", { exact: true }).fill("78.00");
  await submit.click();
  await expect(page.getByText("No parked payments.")).toBeVisible();
  expect(fundLookups).toContainEqual({
    id,
    event: eventId,
    candidates: fundId,
  });
  expect(decisions).toEqual([
    {
      kind: "operation",
      id,
      generation: 1,
      action: "adopt",
      reason: "Reviewed the signed partial capture",
      confirmed: true,
      eventId,
      lines: [{ fund_id: fundId, amount: 7800 }],
    },
  ]);
});

test("retires a dead-lettered cancel when the signed payment succeeded", async ({
  page,
}) => {
  const id = "00000000-0000-4000-8000-000000000991";
  const eventId = "00000000-0000-4000-8000-000000000992";

  let sent: unknown;
  await page.route("**/api/admin/contribution-operations/parked*", (route) => {
    if (route.request().method() === "POST") {
      sent = route.request().postDataJSON();

      return route.fulfill({ json: { outcome: "abandoned" } });
    }

    return route.fulfill({
      json: {
        items:
          sent === undefined
            ? [
                {
                  id,
                  kind: "operation",
                  state: "dead_letter",
                  generation: 1,
                  requestKind: "cancel_payment",
                  evidenceStatus: "succeeded",
                  evidenceEventId: eventId,
                  createdAt: "2027-01-01T01:00:00Z",
                },
              ]
            : [],
        next: null,
      },
    });
  });
  await loginAsAdminDemo(page, "/contributions");
  await page.getByRole("button", { name: "Review parked payments" }).click();
  await page
    .getByRole("button", { name: "Abandon operation" })
    .click({ timeout: 10_000 });
  await page
    .getByLabel("Decision reason")
    .fill("Payment succeeded before cancellation");
  await page.getByRole("checkbox", { name: "Confirm this decision" }).check();
  await page.getByRole("button", { name: "Save decision" }).click();
  await expect(page.getByText("No parked payments.")).toBeVisible();
  expect(sent).toMatchObject({ id, eventId, action: "abandon" });
});

test("retries the selected invoice when two events have the same time and attempt", async ({
  page,
}) => {
  const first = "00000000-0000-4000-8000-000000000881";
  const second = "00000000-0000-4000-8000-000000000882";
  let sent: unknown;
  await page.route("**/api/admin/contribution-operations/parked*", (route) => {
    if (route.request().method() === "POST") {
      sent = route.request().postDataJSON();

      return route.fulfill({ json: { outcome: "retried" } });
    }

    const ids = sent === undefined ? [first, second] : [first];

    return route.fulfill({
      json: {
        items: ids.map((id) => ({
          kind: "event",
          eventType: "invoice.paid",
          state: "dead_letter",
          createdAt: "2027-01-01T01:00:00Z",
          generation: 8,
          id,
        })),
        next: null,
      },
    });
  });
  await loginAsAdminDemo(page, "/contributions");
  await page.getByRole("button", { name: "Review parked payments" }).click();

  const invoices = page
    .getByRole("listitem")
    .filter({ hasText: "Invoice paid" });

  const selected = invoices.filter({ hasText: second });

  await expect(invoices).toHaveCount(2);
  await selected.getByRole("button", { name: "Retry event" }).press("Enter");
  await selected.getByLabel("Decision reason").fill("Verified account access");
  await selected
    .getByRole("checkbox", { name: "Confirm this decision" })
    .check();
  await selected.getByRole("button", { name: "Save decision" }).click();
  await expect(selected).toHaveCount(0);
  await expect(invoices.filter({ hasText: first })).toBeVisible();
  expect(sent).toEqual({
    kind: "event",
    id: second,
    generation: 8,
    action: "retry",
    reason: "Verified account access",
    confirmed: true,
  });
});
