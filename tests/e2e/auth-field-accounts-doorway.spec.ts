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

test.describe("AL-1134: the Field Accounts doorway in Mission Control", () => {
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
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/field-accounts`,
      API,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("finance staff open Field Accounts from the sidebar and use it by keyboard alone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const entity = await demoEntityName();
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
    await expect(main.getByText(entity, { exact: true })).toBeVisible();

    const refresh = main.getByRole("button", { name: "Refresh" });
    const contributions = main.getByRole("link", { name: "Contributions" });
    await expect(main.getByRole("button")).toHaveCount(1);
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
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(0);

        const { violations } = await new AxeBuilder({ page })
          .include("main")
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();

        expect(violations).toEqual([]);

        await capture(page, `not-started-${width}-${colorScheme}`);
      }
    }
  });

  test("staff without the right get no link, and the page asks the server nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, development);
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === API) {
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
    expect(
      await page.evaluate(async (url) => (await fetch(url)).status, API),
    ).toBe(403);
  });
});
