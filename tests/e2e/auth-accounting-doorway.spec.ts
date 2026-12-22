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
const screenshots = process.env.E2E_ACCOUNTING_SCREENSHOT_DIR;
let finance: Person | null = null;
let development: Person | null = null;

function requirePerson(person: Person | null) {
  if (!person) {
    throw new Error("Expected the accounting fixture person");
  }

  return person;
}

async function signInPerson(page: Page, person: Person | null) {
  const { email, password } = requirePerson(person);
  await signIn(page, email, password);
}

async function demoEntity() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ id: string; name: string }>(
      "select id, coalesce(nullif(btrim(legal_name), ''), name) as name from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    expect(rows).toHaveLength(1);

    return rows[0] ?? { id: "", name: "" };
  });
}

async function storedRoots() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ legal_entity_id: string }>(
      "select legal_entity_id from public.accounting_roots where tenant_id = $1",
      [DEMO],
    );

    return rows.map((row) => row.legal_entity_id);
  });
}

async function removeRoots() {
  if (env?.dbUrl) {
    await withOwner(env, (db) =>
      db.query("delete from public.accounting_roots where tenant_id = $1", [
        DEMO,
      ]),
    );
  }
}

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

async function capture(page: Page, name: string) {
  if (!screenshots) {
    return;
  }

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
        page.getByRole("heading", { level: 1, name: "Accounting" }),
      ).toBeVisible();
      await page.screenshot({
        path: `${screenshots}/${name}-${device}-${colorScheme}.png`,
        fullPage: true,
      });
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.describe("AL-1041: the Accounting doorway in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("The accounting journey needs the local stack");
    }

    await removeRoots();
    finance = await createPerson(env, `acct-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `acct-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);

    const baseURL = test.info().project.use.baseURL;

    if (!baseURL) {
      throw new Error("The accounting journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/accounting`,
      "/api/admin/accounting",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeRoots();
    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("finance staff reach Ready for Accounting from the sidebar, choose nothing, and start setup by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const entity = await demoEntity();
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}`);
    await page.getByRole("link", { name: "Accounting", exact: true }).click();
    await expect(page).toHaveURL(/\/accounting$/);

    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: "Accounting" }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
    ).toBeVisible();
    await expect(main.getByText(entity.name, { exact: true })).toBeVisible();
    await expect(main.getByRole("combobox")).toHaveCount(0);
    await expect(main.getByRole("radiogroup")).toHaveCount(0);
    await expect(
      main.getByRole("listitem", { name: "Books: Not set up yet" }),
    ).toBeVisible();

    const sources = main.getByRole("list", {
      name: "What accounting can use",
    });

    for (const source of [
      "Gifts and refunds",
      "Donor credit changes",
      "Check and cash deposits",
      "Expenses and reimbursements",
    ]) {
      await expect(
        sources.getByRole("listitem", { name: `${source}: Not ready` }),
      ).toBeVisible();
    }

    await expect(sources.getByRole("listitem")).toHaveCount(4);
    await expect(sources.getByRole("button")).toHaveCount(0);
    await expect(
      main.getByRole("link", { name: "Contributions" }),
    ).toHaveAttribute("href", new RegExp(`${DEMO}/contributions$`));
    expect(await storedRoots()).toEqual([]);
    await capture(page, "not-started");

    const refresh = main.getByRole("button", { name: "Refresh" });
    const startSetup = main.getByRole("button", { name: "Start setup" });
    await refresh.focus();
    await page.keyboard.press("Tab");
    await expect(startSetup).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(main.getByText(/setting up your books/)).toBeVisible();
    await expect(startSetup).toHaveCount(0);
    await expect(
      main.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
    ).toBeFocused();
    await expect(
      main.getByText("Nothing is ready for accounting yet"),
    ).toBeVisible();
    expect(await storedRoots()).toEqual([entity.id]);
    await capture(page, "started");
  });

  test("the page has no accessibility violation and no sideways scroll at 320 pixels", async ({
    page,
  }) => {
    await signInPerson(page, finance);

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${DEMO}/accounting`);
      await expect(
        page.getByRole("list", { name: "Accounting records" }),
      ).toBeVisible();
      await expectNoSidewaysScroll(page);

      const { violations } = await new AxeBuilder({ page })
        .include("main")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(violations).toEqual([]);
    }
  });

  test("staff without the capability get no link, no page and no answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, development);
    await page.goto(`/${DEMO}`);
    await expect(
      page.getByRole("link", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Accounting", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${DEMO}/accounting`);
    await expect(page.getByText("No access to Accounting")).toBeVisible();
    await expect(page.getByText("Ready for Accounting")).toHaveCount(0);
  });
});
