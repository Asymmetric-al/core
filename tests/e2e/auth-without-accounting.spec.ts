import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const ACCOUNTING = /\/accounting(?:\/|$)/u;

const NOTHING_HERE =
  /^(?:This page couldn’t load|This page couldn't load|Page not found|No access)/u;

const people = new Map<string, Person>();

const STAFF = [
  {
    staffRole: "development",
    journeys: ["/contributions", "/crm", "/crm/notes", "/feed", "/reports"],
  },
  {
    staffRole: "member_care",
    journeys: ["/care", "/care/directory", "/contributions", "/crm"],
  },
] as const;

async function signInAs(page: Page, staffRole: string) {
  const person = people.get(staffRole);

  if (!person) {
    throw new Error(`Expected a ${staffRole} staff member`);
  }

  await signIn(page, person.email, person.password);
}

function watch(page: Page) {
  const asked: string[] = [];
  const broken: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());

    if (ACCOUNTING.test(pathname)) {
      asked.push(pathname);
    }
  });
  page.on("pageerror", (error) => {
    broken.push(`${new URL(page.url()).pathname}: ${error.message}`);
  });

  return { asked, broken };
}

async function menuEntries(page: Page) {
  const menu = page.locator("[data-slot=sidebar]");
  await expect(menu.getByRole("link", { name: "CRM" })).toBeVisible();
  const closed = menu.getByRole("button", { name: /^Show .+ pages$/u });

  while ((await closed.count()) > 0) {
    await closed.first().click();
  }

  const addresses = await menu
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

  return [...new Set(addresses)].filter((address) => address !== null);
}

async function expectPage(page: Page, address: string) {
  const answer = await page.goto(address);
  expect(answer?.status(), address).toBeLessThan(400);
  await expect(page.locator("h1").first(), address).toBeVisible();
  await expect(page.getByText(NOTHING_HERE), address).toHaveCount(0);
}

test.describe("AL-3702: Mission Control for staff without any accounting right", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error("This journey needs the local stack");
    }

    for (const { staffRole } of STAFF) {
      people.set(
        staffRole,
        await createPerson(env, `no-books-${staffRole}-${runTag}`, [
          { role: "staff", tenantId: DEMO, staffRole, admin: false },
        ]),
      );
    }

    await warmUpRoutes(baseURL, ["/login", `/${DEMO}`]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    for (const person of people.values()) {
      await deletePerson(env, person);
    }
  });

  for (const { staffRole, journeys } of STAFF) {
    test(`${staffRole} staff open every entry of the menu, and nothing asks for accounting`, async ({
      page,
    }) => {
      test.setTimeout(900_000);
      await page.setViewportSize({ width: 1280, height: 900 });
      const { asked, broken } = watch(page);
      await signInAs(page, staffRole);
      await page.goto(`/${DEMO}`);
      const entries = await menuEntries(page);
      const paths = entries.map((address) => address.replace(`/${DEMO}`, ""));

      expect(paths).toEqual(expect.arrayContaining([...journeys]));
      expect(paths.filter((path) => ACCOUNTING.test(path))).toEqual([]);

      for (const address of entries) {
        await expectPage(page, address);
      }

      expect(broken).toEqual([]);
      expect(asked).toEqual([]);
    });
  }

  test("a gift opens from the list of contributions, and nothing asks for accounting", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const { asked, broken } = watch(page);
    await signInAs(page, "development");
    await page.goto(`/${DEMO}/contributions`);
    const main = page.getByRole("main");
    await main.locator("a[href*='/contributions/']").first().click();
    await expect(page).toHaveURL(/\/contributions\/[^/]+$/u);
    await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText(NOTHING_HERE)).toHaveCount(0);
    expect(broken).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("imports and Field Accounts, whose staff also hold accounting rights, ask nothing of accounting", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const { asked, broken } = watch(page);
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

    for (const path of ["/crm/imports", "/field-accounts"]) {
      await expectPage(page, `/${DEMO}${path}`);
    }

    expect(broken).toEqual([]);
    expect(asked).toEqual([]);
  });
});
