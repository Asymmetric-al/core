import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_FIELD_ACCOUNTS_SCREENSHOT_DIR;
const API = "/api/admin/field-accounts";
const SUPPORT_ASSIGNMENTS = `${API}/support-assignments`;
const SUPPORT_SOURCES = `${API}/support-sources`;

const TABLES = [
  "field_support_sources",
  "field_accounts",
  "field_support_assignments",
  "field_account_assessment_policies",
  "field_account_default_currencies",
];

const NOT_STARTED = "Field Accounts haven’t started yet";
let finance: Person | null = null;
let development: Person | null = null;

async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the Field Accounts fixture person");
  }

  await signIn(page, person.email, person.password);
}

async function capture(page: Page, name: string) {
  if (screenshots) {
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    });
  }
}

async function demoEntityName() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ name: string }>(
      "select coalesce(nullif(btrim(legal_name), ''), name) as name from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    expect(rows).toHaveLength(1);

    return rows[0]?.name ?? "";
  });
}

async function removeSupportAssignments() {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("begin");

    for (const table of TABLES) {
      await db.query(
        `alter table private.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(`delete from private.${table} where tenant_id = $1`, [
        DEMO,
      ]);
      await db.query(
        `alter table private.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("commit");
  });
}

async function expectFitsAndAccessible(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  const cutOff = await page
    .locator("main [data-slot=alert-title]")
    .evaluateAll((titles) =>
      titles
        .filter((title) => title.scrollHeight > title.clientHeight)
        .map((title) => title.textContent),
    );

  expect(cutOff).toEqual([]);

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
}

test.describe("AL-1134, AL-1136 and AL-1144: the Field Accounts doorway in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error("The Field Accounts journey needs the local stack");
    }

    finance = await createPerson(env, `field-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `field-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    await removeSupportAssignments();
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/field-accounts`,
      API,
      SUPPORT_ASSIGNMENTS,
      SUPPORT_SOURCES,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeSupportAssignments();
    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("finance staff open Field Accounts from the sidebar and use it by keyboard alone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}`);

    const link = page.getByRole("link", {
      name: "Field Accounts",
      exact: true,
    });

    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/field-accounts$/);

    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: "Field Accounts" }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { level: 2, name: NOT_STARTED }),
    ).toBeVisible();
    await expect(main.getByText("No support assignments yet")).toBeVisible();

    const refresh = main.getByRole("button", { name: "Refresh" });
    const contributions = main.getByRole("link", { name: "Contributions" });
    await expect(main.getByRole("button")).toHaveCount(2);
    await refresh.focus();

    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === API,
    );

    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(contributions).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${DEMO}/contributions$`));
  });

  test("the page fits and has no accessibility violation at each width, light and dark", async ({
    page,
  }) => {
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle("dark", dark),
        colorScheme === "dark",
      );

      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.getByText(NOT_STARTED)).toBeVisible();
        await expect(
          page.getByText("No support assignments yet"),
        ).toBeVisible();
        await expectFitsAndAccessible(page);

        await capture(page, `not-started-${width}-${colorScheme}`);
      }
    }
  });

  test("finance staff confirm the currency and create a support assignment by keyboard alone", async ({
    page,
  }) => {
    const label = `Coastal field ${runTag}`;
    const entity = await demoEntityName();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");

    const open = main.getByRole("button", {
      name: "Create support assignment",
    });

    await open.focus();
    await page.keyboard.press("Enter");

    const form = main.getByRole("form", { name: "New support assignment" });
    await expect(
      form.getByRole("heading", { name: "New support assignment" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await expect(
      form.getByText(
        "Shown to finance staff and administrators only. You can’t rename it later.",
      ),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(
      form.getByRole("alert").filter({ hasText: "wasn’t created" }),
    ).toBeFocused();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `create-problems-${width}`);
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await form.getByRole("textbox", { name: "Name" }).focus();
    await page.keyboard.type(label);
    await page.keyboard.press("Tab");

    const currency = form.getByRole("checkbox", {
      name: `Use USD for the Field Accounts of ${entity}`,
    });

    await expect(currency).toBeFocused();
    await page.keyboard.press("Space");
    await expect(currency).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(
      form.getByRole("button", { name: "Create", exact: true }),
    ).toBeFocused();

    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === SUPPORT_ASSIGNMENTS,
    );

    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(
      main.getByRole("heading", { level: 2, name: "Support Assignments" }),
    ).toBeFocused();
    await expect(
      main.getByText("Support assignment created with its field account."),
    ).toBeVisible();

    const item = main
      .getByRole("list", { name: "Support Assignments" })
      .getByRole("listitem");

    await expect(item).toHaveCount(1);
    await expect(item).toContainText(label);
    await expect(item).toContainText(entity);
    await expect(item).toContainText("Field account in USD");
    await expect(main.getByText(NOT_STARTED)).toBeVisible();
    await expect(page).not.toHaveTitle(new RegExp(label, "u"));
    expect(page.url()).not.toContain(runTag);

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `created-${width}`);
    }
  });

  test("a second support assignment asks for no currency, and a name already used is refused", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    await main
      .getByRole("button", { name: "Create support assignment" })
      .click();
    await expect(
      main.getByText(/Its field account will use USD/u),
    ).toBeVisible();
    await expect(main.getByRole("checkbox")).toHaveCount(0);
    await main
      .getByRole("textbox", { name: "Name" })
      .fill(` COASTAL FIELD ${runTag} `);
    await main.getByRole("button", { name: "Create", exact: true }).click();

    const refusal = main.getByRole("alert");
    await expect(refusal).toContainText(
      "already has a support assignment with this name",
    );
    await expect(refusal).toBeFocused();
    await expectFitsAndAccessible(page);
    await capture(page, "name-taken-320");
    await main.getByRole("button", { name: "Cancel" }).click();
    await expect(
      main.getByRole("button", { name: "Create support assignment" }),
    ).toBeFocused();
    await expect(
      main
        .getByRole("list", { name: "Support Assignments" })
        .getByRole("listitem"),
    ).toHaveCount(1);
  });

  test("finance staff choose what counts for a support assignment, and stop it, with the keyboard", async ({
    page,
  }) => {
    const label = `Coastal field ${runTag}`;
    const entity = await demoEntityName();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");

    const uncounted = main.getByRole("list", {
      name: `Counts nowhere: ${entity}`,
    });

    await expect(uncounted.getByRole("listitem").first()).toBeVisible();
    await main
      .getByRole("button", { name: `Gifts that count here for ${label}` })
      .focus();
    await page.keyboard.press("Enter");

    const panel = main.getByRole("group", {
      name: `Gifts that count for ${label}`,
    });

    await expect(
      panel.getByText("No missionary or fund counts here now."),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Add missionaries and funds" })
      .focus();
    await page.keyboard.press("Enter");

    const form = main.getByRole("form", { name: `Add to ${label}` });
    await expect(
      form.getByRole("heading", { name: `Add to ${label}` }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      form.getByRole("searchbox", { name: "Find a missionary or fund" }),
    ).toBeFocused();

    const choice = form.getByRole("checkbox").first();
    await expect(choice).toBeVisible();
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toBeChecked();
    await expect(form.getByText(/^Nothing is counted yet\./u)).toBeVisible();
    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes(API)) {
        saves.push(request.url());
      }
    });
    await page.keyboard.press("Enter");
    await form
      .getByRole("searchbox", { name: "Find a missionary or fund" })
      .focus();
    await page.keyboard.press("Enter");
    await expect(choice).toBeChecked();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `choose-sources-${width}`);
    }

    expect(saves).toEqual([]);
    await form.getByRole("button", { name: "Save", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeFocused();
    expect(saves).toHaveLength(1);
    await expect(panel.getByRole("status").first()).toContainText("Saved.");

    const stop = panel.getByRole("button", { name: /^Stop counting /u });
    await expect(stop.first()).toBeVisible();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `counted-sources-${width}`);
    }

    const before = await stop.count();
    await stop.first().focus();
    await page.keyboard.press("Enter");

    const question = page.getByRole("alertdialog");
    await expect(question).toBeVisible();
    await capture(page, "stop-counting-320");
    await page.setViewportSize({ width: 320, height: 256 });
    await expect
      .poll(async () => {
        const box = await question.boundingBox();

        return box !== null && box.y >= 0 && box.y + box.height <= 256;
      })
      .toBe(true);
    await question
      .getByRole("button", { name: "Stop counting", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      question.getByRole("button", { name: "Stop counting", exact: true }),
    ).toBeInViewport({ ratio: 0.95 });
    await page.setViewportSize({ width: 320, height: 900 });
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(stop.first()).toBeFocused();
    await page.keyboard.press("Enter");
    await question
      .getByRole("button", { name: "Stop counting", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(question).toBeHidden();
    await expect(stop).toHaveCount(before - 1);
    await expect(panel).toBeFocused();
  });

  test("staff without the right get no link, and the page asks the server nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, development);
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(API)) {
        asked.push(request.url());
      }
    });
    await page.goto(`/${DEMO}`);
    await expect(
      page.getByRole("link", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Field Accounts", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${DEMO}/field-accounts`);
    await expect(page.getByText("No access to Field Accounts")).toBeVisible();
    await expect(page.getByText(NOT_STARTED)).toHaveCount(0);
    expect(asked).toEqual([]);

    for (const route of [API, SUPPORT_ASSIGNMENTS, SUPPORT_SOURCES]) {
      expect(
        await page.evaluate(async (url) => (await fetch(url)).status, route),
      ).toBe(403);
    }
  });
});
