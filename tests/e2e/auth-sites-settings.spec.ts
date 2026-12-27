import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import { waitForOverlayOpen } from "./helpers/overlay";

import { proveStaffPassword } from "./helpers/staff-proof";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  DEMO,
  documentScopeHeaders,
  SECOND,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const MEMBER_CARE_EMAIL = "member-care@givehope.test";
const fixtureName = `E2E Axe ${randomUUID().slice(0, 8)}`;
let fixtureSiteId: string | null = null;

const errorCodeSchema = z.object({ code: z.string() });

function requireValue<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}

function requireEnv() {
  return requireValue(env, "auth-mail environment");
}

async function reopenCreateDialogIfClosed(page: Page, create: Locator) {
  if (!(await create.isVisible())) {
    await page
      .getByRole("region", { name: "All Sites", exact: true })
      .getByRole("button", { name: "Create Site" })
      .click();
  }
}

type SiteRow = {
  id: string;
  name: string;
  status: string;
  is_default: boolean;
};

async function sitesOf(tenant: string): Promise<SiteRow[]> {
  return await withOwner(
    requireEnv(),
    async (db) =>
      (
        await db.query<SiteRow>(
          "select id::text, name, status, is_default from public.sites where tenant_id = $1 order by is_default desc, name, id",
          [tenant],
        )
      ).rows,
  );
}

async function brandOf(tenant: string): Promise<string | null> {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{ display_name: string | null }>(
      "select display_name from public.donor_account_brands where tenant_id = $1",
      [tenant],
    );

    return rows[0]?.display_name ?? null;
  });
}

async function statusOf(siteId: string): Promise<string | null> {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{ status: string }>(
      "select status from public.sites where id = $1",
      [siteId],
    );

    return rows[0]?.status ?? null;
  });
}

async function openSites(page: Page, tenant: string) {
  await page.goto(`/${tenant}/settings/sites`);
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator("#__next_error__")).toHaveCount(0);
}

const FILED_SHELL_CONTROLS = [
  'button[aria-label="Search pages in Mission Control"]',
];

async function seriousViolations(page: Page, include?: string) {
  const builder = new AxeBuilder({ page });

  if (include) {
    builder.include(include);
  } else {
    for (const control of FILED_SHELL_CONTROLS) {
      builder.exclude(control);
    }
  }

  const results = await builder
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  return results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
}

async function tabUntilFocused(
  page: Page,
  target: ReturnType<Page["locator"]>,
) {
  for (let step = 0; step < 15; step += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
}

test.describe("Mission Control's Sites settings on real sessions (AL-2676 WP3b part 3)", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("The Sites journeys need the local stack's database");
    }

    fixtureSiteId = await withOwner(env, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.sites (tenant_id, name) values ($1, $2) returning id::text",
        [DEMO, fixtureName],
      );

      return requireValue(rows[0], "inserted site row").id;
    });

    const baseURL = requireValue(
      test.info().project.use.baseURL,
      "project baseURL",
    );

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/settings`,
      `/${DEMO}/settings/sites`,
      "/api/admin/sites",
    ]);
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || !fixtureSiteId) {
      return;
    }

    await withOwner(env, async (db) => {
      await db.query("delete from public.sites where id = $1", [fixtureSiteId]);
    });
  });

  test("J1: the demo owner creates, deactivates, reactivates and renames, each shown as the database holds it", async ({
    page,
  }) => {
    const name = `E2E Site ${randomUUID().slice(0, 8)}`;
    const newBrand = `E2E brand ${randomUUID().slice(0, 8)}`;
    const originalBrand = await brandOf(DEMO);

    try {
      await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
      await page.goto(`/${DEMO}/settings`);
      await page
        .getByRole("region", { name: "Public identity" })
        .getByRole("link", { name: /^Sites/ })
        .click();
      await expect(page).toHaveURL(new RegExp(`/${DEMO}/settings/sites$`));

      const table = page.getByRole("table", {
        name: "Sites in this organization",
      });

      await expect(table).toBeVisible();

      const [defaultSiteRaw] = await sitesOf(DEMO);
      const defaultSite = requireValue(defaultSiteRaw, "default demo site");
      expect(defaultSite.is_default).toBe(true);
      await expect(
        table.getByRole("row").nth(1).getByRole("cell").first(),
      ).toHaveAccessibleName(defaultSite.name);
      await expect(
        page.getByRole("textbox", { name: "Donor account name" }),
      ).toHaveValue(originalBrand ?? "");

      await page
        .getByRole("region", { name: "All Sites", exact: true })
        .getByRole("button", { name: "Create Site" })
        .click();
      const create = page.getByRole("dialog", { name: "Create a Site" });
      await expect(create.getByLabel("Site name")).toBeFocused();
      await create.getByLabel("Site name").fill(name);
      await create.getByRole("button", { name: "Create Site" }).click();
      const proof = page.getByRole("dialog", { name: "Confirm your identity" });
      await expect(proof).toBeVisible();
      expect((await sitesOf(DEMO)).some((site) => site.name === name)).toBe(
        false,
      );
      await proof.getByLabel("Current password").fill(SEEDED_PASSWORD);
      await proof.getByRole("button", { name: "Confirm identity" }).click();
      await page
        .getByRole("dialog", { name: "Identity confirmed" })
        .getByRole("button", { name: "Done" })
        .click();

      await reopenCreateDialogIfClosed(page, create);

      await create.getByLabel("Site name").fill(name);
      await create.getByRole("button", { name: "Create Site" }).dblclick();
      await expect(create).toBeHidden();
      await expect(
        table.getByRole("cell", { name, exact: true }),
      ).toBeVisible();
      const created = (await sitesOf(DEMO)).filter((s) => s.name === name);
      expect(created).toHaveLength(1);
      const createdSite = requireValue(created[0], "created site");
      const siteId = createdSite.id;
      expect(createdSite.status).toBe("active");

      await page
        .getByRole("button", { name: `Deactivate ${name}`, exact: true })
        .click();

      let confirm = page.getByRole("alertdialog", {
        name: `Deactivate ${name}?`,
      });

      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();
      expect(await statusOf(siteId)).toBe("active");

      await page
        .getByRole("button", { name: `Deactivate ${name}`, exact: true })
        .click();
      confirm = page.getByRole("alertdialog", { name: `Deactivate ${name}?` });
      await confirm
        .getByRole("button", { name: "Deactivate", exact: true })
        .click();
      await expect(confirm).toBeHidden();

      const reactivate = page.getByRole("button", {
        name: `Reactivate ${name}`,
        exact: true,
      });

      await expect(reactivate).toBeVisible();
      await expect.poll(() => statusOf(siteId)).toBe("inactive");
      await expect(
        table.getByRole("row").filter({ hasText: name }).getByText("Inactive"),
      ).toBeVisible();

      await reactivate.click();
      await expect(
        page.getByRole("button", { name: `Deactivate ${name}`, exact: true }),
      ).toBeVisible();
      await expect.poll(() => statusOf(siteId)).toBe("active");

      await page
        .getByRole("textbox", { name: "Donor account name" })
        .fill(newBrand);
      await page.getByRole("button", { name: "Save" }).click();
      await expect.poll(() => brandOf(DEMO)).toBe(newBrand);
      await expect(
        page.getByRole("textbox", { name: "Donor account name" }),
      ).toHaveValue(newBrand);
    } finally {
      await withOwner(requireEnv(), async (db) => {
        await db.query(
          "delete from public.sites where tenant_id = $1 and name = $2",
          [DEMO, name],
        );

        if (originalBrand !== null) {
          await db.query(
            "update public.donor_account_brands set display_name = $1 where tenant_id = $2",
            [originalBrand, DEMO],
          );
        }
      });
    }
  });

  test("J2: no serious or critical axe violation on the page or in either dialog", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await openSites(page, DEMO);
    await expect(
      page.getByRole("table", { name: "Sites in this organization" }),
    ).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await page
      .getByRole("region", { name: "All Sites", exact: true })
      .getByRole("button", { name: "Create Site" })
      .click();
    const create = page.getByRole("dialog", { name: "Create a Site" });
    await waitForOverlayOpen(create);
    expect(await seriousViolations(page, '[role="dialog"]')).toEqual([]);
    await create.getByRole("button", { name: "Cancel" }).click();
    await expect(create).toBeHidden();

    await page
      .getByRole("button", { name: `Deactivate ${fixtureName}`, exact: true })
      .click();

    const confirm = page.getByRole("alertdialog", {
      name: `Deactivate ${fixtureName}?`,
    });

    await waitForOverlayOpen(confirm);
    expect(await seriousViolations(page, '[role="alertdialog"]')).toEqual([]);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toBeHidden();
    expect(await statusOf(requireValue(fixtureSiteId, "fixtureSiteId"))).toBe(
      "active",
    );
  });

  test("J3: both dialogs open and close from the keyboard and give focus back", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await openSites(page, DEMO);

    const createButton = page
      .getByRole("region", { name: "All Sites", exact: true })
      .getByRole("button", { name: "Create Site" });

    await expect(createButton).toBeVisible();
    await page.getByText("Donor account name", { exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "Donor account name" }),
    ).toBeFocused();
    await tabUntilFocused(page, createButton);
    await page.keyboard.press("Enter");
    const create = page.getByRole("dialog", { name: "Create a Site" });
    await expect(create.getByLabel("Site name")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(create).toBeHidden();
    await expect(createButton).toBeFocused();

    const deactivate = page.getByRole("button", {
      name: `Deactivate ${fixtureName}`,
      exact: true,
    });

    await tabUntilFocused(page, deactivate);
    await page.keyboard.press("Enter");

    const confirm = page.getByRole("alertdialog", {
      name: `Deactivate ${fixtureName}?`,
    });

    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(deactivate).toBeFocused();
    expect(await statusOf(requireValue(fixtureSiteId, "fixtureSiteId"))).toBe(
      "active",
    );
  });

  test("J3b: at 390px every row's actions show on screen with no hidden sideways scroll (UI-018)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await openSites(page, DEMO);

    const region = page.getByRole("region", { name: "All Sites", exact: true });

    const table = region.getByRole("table", {
      name: "Sites in this organization",
    });

    await expect(table).toBeVisible();

    const container = table.locator("xpath=..");
    const sites = await sitesOf(DEMO);

    const defaultSite = requireValue(
      sites.find((site) => site.is_default),
      "the demo default Site",
    );

    const onScreen = [
      region.getByRole("button", {
        name: `Edit ${defaultSite.name}`,
        exact: true,
      }),
      region.getByText("Always active", { exact: true }),
      region.getByRole("button", {
        name: `Edit ${fixtureName}`,
        exact: true,
      }),
      region.getByRole("button", {
        name: `Deactivate ${fixtureName}`,
        exact: true,
      }),
    ];

    async function expectActionsOnScreen() {
      const overflow = await container.evaluate((element) => ({
        client: element.clientWidth,
        scroll: element.scrollWidth,
      }));

      expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);

      for (const target of onScreen) {
        const box = requireValue(await target.boundingBox(), "a bounding box");

        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
    }

    await expectActionsOnScreen();

    const longestUnbrokenName = "NorthAtlanticMissionaryPartnershipNetwork"
      .repeat(4)
      .slice(0, 160);

    await table
      .locator("td > span", { hasText: fixtureName })
      .first()
      .evaluate((element, shown) => {
        element.textContent = shown;
      }, longestUnbrokenName);
    await expectActionsOnScreen();

    await onScreen[0]?.click();
    await expect(
      page.getByRole("dialog", { name: "Edit Site identity" }),
    ).toBeVisible();
  });

  test("J4: a Member Care worker sees no Sites link, the no-access note, and a 403 from the read", async ({
    page,
  }) => {
    await signIn(page, MEMBER_CARE_EMAIL, SEEDED_PASSWORD);
    await page.goto(`/${DEMO}/settings`);
    await page.waitForLoadState("domcontentloaded");
    await expect(
      page.getByRole("region", { name: "People and access" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation").getByRole("link", { name: /^Sites/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Sites/ })).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Public identity" }),
    ).toHaveCount(0);

    await openSites(page, DEMO);
    const note = page.getByRole("note");
    await expect(note).toBeVisible();
    await expect(note).toContainText("No access to Sites");
    await expect(page.getByRole("table")).toHaveCount(0);

    const reply = await page.request.get("/api/admin/sites", {
      headers: await documentScopeHeaders(page),
    });

    expect(reply.status()).toBe(403);
  });

  test("J5: Harbor Light's administrator sees no demo Site and cannot change one", async ({
    page,
  }) => {
    const demoSites = await sitesOf(DEMO);

    const target = requireValue(
      demoSites.find((site) => site.is_default),
      "default demo site",
    );

    await signIn(page, SEEDED.morgan.email, SEEDED_PASSWORD);
    await openSites(page, SECOND);
    await proveStaffPassword(page, SEEDED_PASSWORD);

    const table = page.getByRole("table", {
      name: "Sites in this organization",
    });

    await expect(table).toBeVisible();

    for (const site of await sitesOf(SECOND)) {
      await expect(
        table.getByRole("cell", { name: site.name, exact: true }),
      ).toBeVisible();
    }

    for (const site of demoSites) {
      await expect(page.getByText(site.name, { exact: true })).toHaveCount(0);
    }

    const reply = await page.request.post("/api/admin/sites/status", {
      headers: {
        ...(await documentScopeHeaders(page)),
        Origin: new URL(page.url()).origin,
      },
      data: { siteId: target.id, status: "inactive" },
    });

    expect(reply.status()).toBe(404);
    expect(errorCodeSchema.parse(await reply.json()).code).toBe(
      "SITE_NOT_FOUND",
    );
    expect(await statusOf(target.id)).toBe(target.status);
  });
});
