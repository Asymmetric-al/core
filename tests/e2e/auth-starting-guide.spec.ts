import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

import { authMailPorts } from "../../scripts/e2e/auth-mail-ports.mjs";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForMotionToEnd } from "./helpers/overlay";
import {
  createPerson,
  deletePerson,
  documentScopeHeaders,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_STARTING_GUIDE_SCREENSHOT_DIR;
const missionaryURL = `http://localhost:${authMailPorts().missionary}`;
const title = `Your first month ${runTag}`;
const staffRoute = "/settings/starting-guide";
let administrator: Person | null = null;
let finance: Person | null = null;
let missionary: Person | null = null;

async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the starting guide fixture person");
  }

  await signIn(page, person.email, person.password);
}

async function openMissionary(browser: Browser) {
  const context = await browser.newContext({
    baseURL: missionaryURL,
    viewport: { width: 1280, height: 900 },
  });

  const page = await context.newPage();
  await signInPerson(page, missionary);

  return page;
}

async function openStaff(page: Page) {
  await page.goto(`/${DEMO}${staffRoute}`);
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
}

async function removeGuide() {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("begin");
    await db.query("delete from public.workspace_guides where tenant_id = $1", [
      DEMO,
    ]);

    for (const table of [
      "workspace_guide_disables",
      "workspace_guide_releases",
    ]) {
      await db.query(
        `alter table public.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(`delete from public.${table} where tenant_id = $1`, [
        DEMO,
      ]);
      await db.query(
        `alter table public.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("commit");
  });
}

async function expectAccessible(page: Page, scope: string) {
  await waitForMotionToEnd(page.locator("html"));

  const { violations } = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
}

async function expectFits(page: Page) {
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

  expect(sideways).toBeLessThanOrEqual(0);
}

async function expectTouchable(page: Page, names: readonly string[]) {
  for (const name of names) {
    const box = await page
      .getByRole("main")
      .getByRole("button", { name, exact: true })
      .boundingBox();

    expect(box?.height, name).toBeGreaterThanOrEqual(44);
    expect(box?.width, name).toBeGreaterThanOrEqual(44);
  }
}

async function look(page: Page, name: string, heading: string) {
  const scope = name.startsWith("missionary") ? "#workspace-content" : "main";

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const [device, width, height] of [
      ["desktop", 1280, 1100],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(
        page.getByRole("heading", { level: 1, name: heading }),
      ).toBeVisible();
      await expectFits(page);
      await expectAccessible(page, scope);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/${name}-${device}-${colorScheme}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function tabTo(page: Page, name: string) {
  const target = page
    .getByRole("main")
    .getByRole("button", { name, exact: true });

  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused({ timeout: 50 });
  }).toPass({ intervals: [0], timeout: 60_000 });
}

test.describe("AL-2147: staff offer a starting guide and a missionary reads it", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "One run opens both apps.",
    );
    test.setTimeout(900_000);

    if (!env?.dbUrl) {
      throw new Error("The starting guide journey needs the local stack");
    }

    await removeGuide();
    administrator = await createPerson(env, `guide-admin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: true },
    ]);
    finance = await createPerson(env, `guide-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    missionary = await createPerson(env, `guide-mis-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The starting guide journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/settings`,
      `/${DEMO}${staffRoute}`,
      "/api/admin/starting-guide",
    ]);
    await warmUpRoutes(missionaryURL, [
      "/login",
      `/${DEMO}/resources`,
      `/${DEMO}/resources/getting-started`,
      "/api/missionary/starting-guide",
      "/api/missionary/starting-guide/entry",
      "/api/missionary/starting-guide/invitation",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeGuide();
    await deletePerson(env, administrator);
    await deletePerson(env, finance);
    await deletePerson(env, missionary);
  });

  test("a missionary finds no Resources before a guide is offered", async ({
    browser,
  }) => {
    const page = await openMissionary(browser);

    const entry = page.waitForResponse((response) =>
      response.url().endsWith("/api/missionary/starting-guide/entry"),
    );

    await page.goto(`/${DEMO}`);
    expect((await entry).status()).toBe(200);
    await expect(
      page.getByRole("link", { name: "Partners", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Resources", exact: true }),
    ).toHaveCount(0);
    await page.context().close();
  });

  test("an administrator writes, previews and publishes with the keyboard alone, and the missionary reads it", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, administrator);
    await page.goto(`/${DEMO}/settings`);
    await page
      .getByRole("main")
      .getByRole("link", { name: /Starting guide/ })
      .click();

    const main = page.getByRole("main");
    await expect(main.getByText("Not offered", { exact: true })).toBeVisible();
    await look(page, "staff-not-offered", "Starting guide");

    await main.getByLabel("Title", { exact: true }).focus();
    await page.keyboard.type(title);
    await page.keyboard.press("Tab");
    await page.keyboard.type("Welcome. Start wherever it helps.");
    await tabTo(page, "Add suggestion");
    await page.keyboard.press("Enter");
    await expect(main.getByLabel("Heading").first()).toBeFocused();
    await page.keyboard.type("Thank people");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Write to one person who gave this week.");
    await tabTo(page, "Add suggestion");
    await page.keyboard.press("Enter");
    await expect(main.getByLabel("Heading").nth(1)).toBeFocused();
    await page.keyboard.type("Look at your partners");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Open Partners and check two names you know.");

    const up = main.getByRole("button", {
      name: "Move Look at your partners up",
    });

    await up.focus();
    await page.keyboard.press("Enter");
    await expect(main.getByLabel("Heading").first()).toHaveValue(
      "Look at your partners",
    );
    await expect(up).toBeFocused();

    await expectTouchable(page, [
      "Add suggestion",
      "Move Look at your partners down",
      "Remove Thank people",
      "Save draft",
      "Publish",
    ]);

    await tabTo(page, "Save draft");
    await page.keyboard.press("Enter");
    await expect(main.getByText("Draft saved.")).toBeVisible();

    await main.getByRole("tab", { name: "Write" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");

    const preview = main.getByRole("region", { name: "Preview" });
    await expect(preview.getByText(title)).toBeVisible();
    await look(page, "staff-preview", "Starting guide");

    await tabTo(page, "Publish");
    await page.keyboard.press("Enter");
    await expect(
      main.getByText("Published. Missionaries can read it now."),
    ).toBeVisible();
    await expect(main.getByText("Available", { exact: true })).toBeVisible();
    await main.getByRole("tab", { name: "Write" }).click();
    await look(page, "staff-available", "Starting guide");

    const reader = await openMissionary(browser);
    await reader.goto(`/${DEMO}`);

    const resources = reader.getByRole("link", {
      name: "Resources",
      exact: true,
    });

    await resources.focus();
    await reader.keyboard.press("Enter");
    await expect(reader).toHaveURL(/\/resources$/);

    const guide = reader
      .getByRole("main")
      .getByRole("link", { name: /Getting started/ });

    await expect(guide).toBeVisible();
    await look(reader, "missionary-resources", "Resources");
    await guide.focus();
    await reader.keyboard.press("Enter");
    await expect(
      reader.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    await expect(reader.getByRole("main").getByRole("listitem")).toHaveText([
      /Look at your partners/,
      /Thank people/,
    ]);
    await look(reader, "missionary-guide", title);
    await reader.context().close();
  });

  test("a saved change stays with staff until it is published", async ({
    browser,
    page,
  }) => {
    await signInPerson(page, administrator);
    await openStaff(page);

    const main = page.getByRole("main");
    await main.getByLabel("Title", { exact: true }).fill(`${title} changed`);
    await main.getByRole("button", { name: "Save draft" }).click();
    await expect(main.getByText("Unpublished changes")).toBeVisible();

    const reader = await openMissionary(browser);
    await reader.goto(`/${DEMO}/resources/getting-started`);
    await expect(
      reader.getByRole("heading", { level: 1, name: title, exact: true }),
    ).toBeVisible();

    await main.getByRole("button", { name: "Publish changes" }).click();
    await expect(
      main.getByText("Published. Missionaries can read it now."),
    ).toBeVisible();
    await reader.reload();
    await expect(
      reader.getByRole("heading", { level: 1, name: `${title} changed` }),
    ).toBeVisible();
    await reader.context().close();
  });

  test("a missionary hides the invitation on Home, finds it hidden on another device, and brings it back (AC28-C41-02)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const reader = await openMissionary(browser);
    const name = `${title} changed`;
    const invitation = reader.getByRole("region", { name, exact: true });
    await reader.goto(`/${DEMO}`);
    await expect(invitation).toBeVisible();
    await look(reader, "missionary-home-invitation", "Welcome back");

    await invitation.getByRole("button", { name: "Hide" }).focus();
    await reader.keyboard.press("Enter");
    await expect(invitation).toHaveCount(0);
    await expect(reader.getByText("Hidden from Home")).toBeVisible();
    await expect(
      reader.getByRole("heading", { level: 1, name: "Welcome back" }),
    ).toBeFocused();
    await expect(
      reader.getByRole("link", { name: "Resources", exact: true }),
    ).toBeVisible();

    const other = await openMissionary(browser);

    const choice = other.waitForResponse((response) =>
      response.url().endsWith("/api/missionary/starting-guide/invitation"),
    );

    await other.goto(`/${DEMO}`);
    await expect((await choice).json()).resolves.toEqual({ hidden: true });
    await expect(other.getByRole("region", { name })).toHaveCount(0);

    await other.locator("[data-sidebar=footer] button").first().click();
    await other.getByRole("menuitem", { name: "Getting started" }).click();

    const shown = other.getByRole("switch", {
      name: "Show this guide on Home",
    });

    await expect(shown).not.toBeChecked();
    await look(other, "missionary-guide-hidden-from-home", name);
    await shown.focus();
    await other.keyboard.press("Space");
    await expect(shown).toBeChecked();
    await other.context().close();

    await reader.reload();
    await expect(invitation).toBeVisible();
    await reader.context().close();
  });

  test("a link and the browser's Back button each ask once before unsaved text is lost", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, administrator);
    await page.goto(`/${DEMO}/settings`);

    const main = page.getByRole("main");
    await main.getByRole("link", { name: /Starting guide/ }).click();

    const field = main.getByLabel("Title", { exact: true });
    const question = page.getByRole("alertdialog");
    await expect(field).toHaveValue(`${title} changed`);
    await field.fill(`${title} unsaved`);

    await page
      .getByRole("link", { name: "Contributions", exact: true })
      .first()
      .click();
    await expect(question).toHaveCount(1);
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(question).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/starting-guide$/);
    await expect(field).toHaveValue(`${title} unsaved`);

    await page.evaluate(() => history.back());
    await expect(question).toHaveCount(1);
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(question).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/starting-guide$/);
    await expect(field).toHaveValue(`${title} unsaved`);

    await page.evaluate(() => history.back());
    await expect(question).toHaveCount(1);
    await question.getByRole("button", { name: "Discard changes" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(question).toHaveCount(0);

    await main.getByRole("link", { name: /Starting guide/ }).click();
    await expect(field).toHaveValue(`${title} changed`);
  });

  test("a disabled guide leaves the missionary's menu and page, and its text stays with staff", async ({
    browser,
    page,
  }) => {
    await signInPerson(page, administrator);
    await openStaff(page);

    const main = page.getByRole("main");
    await main.getByRole("button", { name: "Disable" }).click();
    await expect(
      main.getByText("Disabled. Missionaries no longer see it."),
    ).toBeVisible();
    await expect(main.getByLabel("Title", { exact: true })).toHaveValue(
      `${title} changed`,
    );
    await look(page, "staff-disabled", "Starting guide");

    const reader = await openMissionary(browser);
    await reader.goto(`/${DEMO}/resources/getting-started`);
    await expect(reader.getByText("Nothing here right now")).toBeVisible();
    await expect(reader.getByText(title)).toHaveCount(0);
    await expect(
      reader.getByRole("link", { name: "Resources", exact: true }),
    ).toHaveCount(1);
    await look(reader, "missionary-nothing-offered", "Getting started");
    await reader.context().close();
  });

  test("staff without the capability get no link, no editor and no answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}${staffRoute}`);
    await expect(
      page.getByText("No access to the starting guide"),
    ).toBeVisible();
    await expect(page.getByLabel("Title", { exact: true })).toHaveCount(0);
    await expect(page.locator(`a[href$="${staffRoute}"]`)).toHaveCount(0);

    const refused = await page.request.get("/api/admin/starting-guide", {
      headers: await documentScopeHeaders(page),
    });

    expect(refused.status()).toBe(403);
  });
});
