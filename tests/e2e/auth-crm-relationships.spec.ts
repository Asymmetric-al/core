import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { warmUpRoutes } from "./helpers/auth-mail";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import {
  DEMO,
  SECOND,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
} from "./helpers/request-scope-reads";

const path = `/${DEMO}/crm/relationships`;
const river = "22000000-0000-0000-0000-000000000004";
const household = "24000000-0000-0000-0000-000000000001";
const person = "23000000-0000-0000-0000-000000000004";
const org = "23000000-0000-0000-0000-000000000003";

async function picture(page: Page, subject: string) {
  await page.evaluate(() => document.fonts.ready);
  const width = page.viewportSize()?.width;

  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width ?? 0);
  await page.screenshot({
    path: test.info().outputPath(`${subject}-${width}.png`),
    animations: "disabled",
  });
}

async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .include('[data-slot="tabs"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(
    violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => node.target),
    })),
  ).toEqual([]);
}

test.describe("CRM relationships with a staff session", () => {
  test.beforeAll(async ({ baseURL }) => {
    test.skip(test.info().project.name !== "auth-mail-admin", "Staff only.");

    if (!baseURL) {
      throw new Error("Missing admin address.");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      path,
      "/api/admin/crm/relationship-edges",
      "/api/admin/crm/relationships",
    ]);
  });

  test.beforeEach(async ({ context }) => {
    await hideNextDevOverlay(context);
  });

  test("shows the whole list, a person, household, organization and alias, with keyboard access to both tabs", async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(page.getByText("Reports to", { exact: true })).toBeVisible();
      await expect(
        page.getByText(/Giving support is shown for one record/),
      ).toBeVisible();
      await picture(page, "all");
      await accessible(page);

      await page
        .getByRole("link", { name: "Oak Street Household", exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(`${path}?party=${household}`);
      await expect(
        page.getByRole("heading", { name: "Oak Street Household" }),
      ).toBeVisible();
      await expect(page.getByText("Has member", { exact: true })).toHaveCount(
        2,
      );
      await picture(page, "household");
      await page.goBack();
      await expect(page).toHaveURL(path);
      await expect(page.getByText("Reports to", { exact: true })).toBeVisible();

      await page.goto(`${path}?party=${person}`);
      await expect(page.getByText(/^Volunteer since/u)).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Donor record" }),
      ).toBeVisible();
      await picture(page, "person");
      await page.goto(`${path}?party=${org}`);
      await expect(page.getByText("Has board member")).toBeVisible();
      await expect(page.getByText("Has contact")).toBeVisible();
      await picture(page, "organization");
      await page.goto(`${path}?party=${river}`);
      await expect(
        page.getByRole("heading", { name: "Field Team 4" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Worker page" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Donor record" }),
      ).toHaveCount(0);
      await picture(page, "alias");
      await page.getByRole("link", { name: "All relationships" }).click();
      await expect(page).toHaveURL(path);
      await page.getByRole("tab", { name: "Relationships" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(`${path}?tab=commitments`);
      await expect(
        page.getByRole("searchbox", { name: "Search commitments" }),
      ).toBeVisible();
      await expect(
        page.getByRole("group", { name: "Data sources" }),
      ).toBeVisible();
      await expect(
        page
          .getByText(/.+ pledge$/u)
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      await expect(page.getByText("Updating commitments…")).toHaveCount(0);
      await expect(page.getByText("Loading commitments…")).toHaveCount(0);
      await picture(page, "commitments");
      await accessible(page);
    }
  });

  test("shares a filtered address with member care and handles a foreign record like an unknown record", async ({
    page,
    browser,
    baseURL,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await page.goto(`${path}?party=${household}`);
    await expect(page.getByText("Has member")).toHaveCount(2);
    await page.getByRole("combobox", { name: "Relationship type" }).click();
    await page.getByRole("option", { name: "Household membership" }).click();
    await page.getByRole("switch", { name: "Show ended" }).click();
    await page.getByRole("combobox", { name: "Sort relationships" }).click();
    await page.getByRole("option", { name: "By type, reversed" }).click();
    await page
      .getByRole("searchbox", { name: "Search relationship names" })
      .fill("Oak Street");
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("q") === "Oak Street" &&
        url.searchParams.get("state") === "all" &&
        url.searchParams.get("dir") === "desc" &&
        url.searchParams.get("type") === "household_member",
    );

    const colleague = await browser.newPage({
      baseURL,
      viewport: { width: 820, height: 900 },
    });

    try {
      await hideNextDevOverlay(colleague.context());
      await signIn(colleague, "member-care@givehope.test", SEEDED_PASSWORD);
      await colleague.goto(page.url());
      await expect(colleague.getByText("Has member")).toHaveCount(2);
      await expect(
        colleague.getByRole("switch", { name: "Show ended" }),
      ).toBeChecked();
      await picture(colleague, "member-care");
      await colleague.goto(`${path}?party=${river}`);
      await expect(
        colleague.getByRole("heading", { name: "Field Team 4" }),
      ).toBeVisible();

      for (const id of [
        "24000000-0000-0000-0000-000000000002",
        "ffffffff-ffff-4fff-8fff-ffffffffffff",
      ]) {
        await colleague.goto(`${path}?party=${id}`);
        await expect(colleague.getByText("Record not found")).toBeVisible();
        await expect(colleague.getByRole("table")).toHaveCount(0);
      }
    } finally {
      await colleague.close();
    }
  });

  test("shows an ended family relationship only on request in the second organization", async ({
    page,
  }) => {
    await signIn(page, SEEDED.morgan.email, SEEDED_PASSWORD);
    await page.goto(`/${SECOND}/crm/relationships`);
    await expect(page.getByRole("table")).toBeVisible();
    await expect(page.getByText("Family of")).toHaveCount(0);
    await page.getByRole("switch", { name: "Show ended" }).click();
    await expect(page.getByText("Family of")).toBeVisible();
    await expect(page.getByText("Ended", { exact: true })).toBeVisible();
    await expect(page.getByText("Oak Street Household")).toHaveCount(0);
    await picture(page, "ended");
  });
});
