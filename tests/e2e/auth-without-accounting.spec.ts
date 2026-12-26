import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  readAuthMailEnv,
  waitForHydratedControl,
  warmUpRoutes,
} from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { isAccountingName } from "../unit/acceptance/issue-3702/accounting-names";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const ACCOUNTING = /\/accounting(?:\/|$)/u;

const TIME_FOR_A_COLD_PAGE = 10 * 60_000;

const NOTHING_HERE =
  /^(?:This page couldn’t load|This page couldn't load|Page not found|No access)/u;

const CALLED = String.raw`
SELECT name, sum(calls)::int AS calls
  FROM (SELECT s.calls, (regexp_match(s.query, '"public"\."([a-z_0-9]+)"'))[1] AS name
          FROM extensions.pg_stat_statements AS s
         WHERE s.query LIKE '%pgrst%') AS asked
 WHERE name IS NOT NULL
 GROUP BY name`;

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

async function callsOfTheServer() {
  if (!env?.dbUrl) {
    throw new Error("This journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ name: string; calls: number }>(CALLED);

    return new Map(rows.map(({ name, calls }) => [name, calls]));
  });
}

async function seen({
  asked,
  broken,
  before,
}: Awaited<ReturnType<typeof watch>>) {
  const byTheServer = [...(await callsOfTheServer())].flatMap(([name, calls]) =>
    calls > (before.get(name) ?? 0) ? [name] : [],
  );

  return {
    broken,
    asked,
    askedByTheServer: byTheServer.filter(isAccountingName),
    serverWasWatched: byTheServer.includes("current_user_assignments"),
  };
}

const NOTHING_OF_ACCOUNTING = {
  broken: [],
  asked: [],
  askedByTheServer: [],
  serverWasWatched: true,
};

async function watch(page: Page) {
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

  return { asked, broken, before: await callsOfTheServer() };
}

async function menuEntries(page: Page) {
  const menu = page.locator("[data-slot=sidebar]");
  const closed = menu.getByRole("button", { name: /^Show .+ pages$/u });

  await expect(async () => {
    await page.goto(`/${DEMO}`, { timeout: TIME_FOR_A_COLD_PAGE });
    await expect(menu.getByRole("link", { name: "CRM" })).toBeVisible();

    for (let left = await closed.count(); left > 0; left -= 1) {
      await waitForHydratedControl(closed.first());
      await closed.first().click();
      await expect(closed).toHaveCount(left - 1);
    }
  }).toPass({ timeout: 3 * TIME_FOR_A_COLD_PAGE });

  const addresses = await menu
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

  return [...new Set(addresses)].filter((address) => address !== null);
}

async function expectPage(page: Page, address: string) {
  await expect(async () => {
    const answer = await page.goto(address, { timeout: TIME_FOR_A_COLD_PAGE });
    expect(answer?.status(), address).toBeLessThan(400);
  }).toPass({ timeout: TIME_FOR_A_COLD_PAGE });
  await expect(page.locator("h1").first(), address).toBeVisible();
  await expect(page.getByText(NOTHING_HERE), address).toHaveCount(0);
}

test.describe("AL-3702: Mission Control for staff without any accounting right", () => {
  test.beforeAll(async () => {
    test.setTimeout(4 * TIME_FOR_A_COLD_PAGE);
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

    await expect(async () => {
      await warmUpRoutes(baseURL, ["/login", `/${DEMO}`]);
    }).toPass({ timeout: 3 * TIME_FOR_A_COLD_PAGE });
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
      test.setTimeout(4 * TIME_FOR_A_COLD_PAGE);
      await page.setViewportSize({ width: 1280, height: 900 });
      const watched = await watch(page);
      await signInAs(page, staffRole);
      const entries = await menuEntries(page);
      const paths = entries.map((address) => address.replace(`/${DEMO}`, ""));

      expect(paths).toEqual(expect.arrayContaining([...journeys]));
      expect(paths.filter((path) => ACCOUNTING.test(path))).toEqual([]);
      test.setTimeout(entries.length * TIME_FOR_A_COLD_PAGE);

      for (const address of entries) {
        await expectPage(page, address);
      }

      expect(await seen(watched)).toEqual(NOTHING_OF_ACCOUNTING);
    });
  }

  test("a gift opens from the list of contributions, and nothing asks for accounting", async ({
    page,
  }) => {
    test.setTimeout(3 * TIME_FOR_A_COLD_PAGE);
    const watched = await watch(page);
    await signInAs(page, "development");
    await page.goto(`/${DEMO}/contributions`);
    const main = page.getByRole("main");
    await main
      .getByRole("button", { name: /^Contribution actions for /u })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "View details" }).click();
    const gift = page.getByRole("dialog");
    await expect(gift.getByRole("heading").first()).toBeVisible();
    await expect(gift.getByText(/receipt/iu).first()).toBeVisible();
    await expect(page.getByText(NOTHING_HERE)).toHaveCount(0);
    expect(await seen(watched)).toEqual(NOTHING_OF_ACCOUNTING);
  });

  test("imports and Field Accounts, whose staff also hold accounting rights, ask nothing of accounting", async ({
    page,
  }) => {
    test.setTimeout(3 * TIME_FOR_A_COLD_PAGE);
    const watched = await watch(page);
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

    for (const path of ["/crm/imports", "/field-accounts"]) {
      await expectPage(page, `/${DEMO}${path}`);
    }

    expect(await seen(watched)).toEqual(NOTHING_OF_ACCOUNTING);
  });
});
