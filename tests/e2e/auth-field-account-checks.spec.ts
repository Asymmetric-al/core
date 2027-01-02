import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Locator, Page } from "@playwright/test";

import { prepareAccountChecks } from "./helpers/account-checks";
import type { AccountChecks } from "./helpers/account-checks";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_FIELD_ACCOUNTS_SCREENSHOT_DIR;
const FIELD_ACCOUNTS = `/${DEMO}/field-accounts`;
const PAGE = `${FIELD_ACCOUNTS}/checks`;
const CHECKS = "/api/admin/field-accounts/checks";
const REPAIR = `${CHECKS}/repair`;
const ACCOUNT = `Coastal field ${runTag}`;

let finance: Person | null = null;
let development: Person | null = null;
let accountChecks: AccountChecks | null = null;

function prepared<T>(value: T | null): T {
  if (value === null) {
    throw new Error("The account checks journey needs its fixtures");
  }

  return value;
}

async function signInPerson(page: Page, person: Person | null) {
  const { email, password } = prepared(person);

  await signIn(page, email, password);
}

async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 60; step += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
}

async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

async function showsWell(page: Page, name: string, scope = "main") {
  const before = page.viewportSize() ?? { width: 1280, height: 900 };

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });

      const { overflow, height } = await page.evaluate(() => {
        const { scrollWidth, clientWidth, scrollHeight } =
          document.documentElement;

        return { overflow: scrollWidth - clientWidth, height: scrollHeight };
      });

      expect(overflow, `${name} at ${width} pixels`).toBeLessThanOrEqual(0);
      await page.setViewportSize({ width, height: Math.max(900, height) });

      const { violations } = await new AxeBuilder({ page })
        .include(scope)
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(violations).toEqual([]);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/${name}-${width}-${colorScheme}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize(before);
}

async function warmUpSignedIn(
  browser: Browser,
  baseURL: string,
  paths: readonly string[],
) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signInPerson(page, finance);

  for (const path of paths) {
    await page.goto(path, { timeout: 300_000 });
  }

  await context.close();
}

test.describe("AL-1150: what the checks of the field accounts found", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(1_500_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error("The account checks journey needs the local stack");
    }

    finance = await createPerson(env, `checks-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `checks-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    accountChecks = await prepareAccountChecks(env, finance, ACCOUNT);
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      FIELD_ACCOUNTS,
      PAGE,
      CHECKS,
      REPAIR,
    ]);
    await warmUpSignedIn(browser, baseURL, [FIELD_ACCOUNTS, PAGE]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await accountChecks?.remove();
    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("before Field Accounts start, their page offers no checks and the checks say why", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);

    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === CHECKS,
    );

    await page.goto(FIELD_ACCOUNTS);
    expect((await answered).status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "Field Accounts" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "See account checks" }),
    ).toHaveCount(0);

    await page.goto(PAGE);
    await expect(
      page.getByText(
        "Field Accounts haven’t started for any legal entity that you can see.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Open problems" }),
    ).toHaveCount(0);
    await showsWell(page, "checks-not-started");
  });

  test("finance adds a missing gift once, by keyboard alone at 320 pixels, and a later check closes the problem", async ({
    page,
  }) => {
    test.setTimeout(900_000);

    const { givenOn, start, missGift, check, books } = prepared(accountChecks);

    const day = new Intl.DateTimeFormat("en-US", {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(new Date(givenOn));

    const title = `Gift of ${day}, not counted in full`;
    await start();
    await missGift(7342);
    await check();
    expect(await books()).toEqual({
      balance: "0",
      items: 0,
      steps: ["opened"],
    });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(FIELD_ACCOUNTS);

    const main = page.getByRole("main");
    await expect(main.getByText("1 problem isn’t solved yet.")).toBeVisible();
    await press(page, main.getByRole("link", { name: "See account checks" }));
    await expect(
      main.getByRole("heading", { level: 1, name: "Account checks" }),
    ).toBeVisible();

    const open = main
      .getByRole("region", { name: "Open problems" })
      .getByRole("listitem", { name: title });

    await expect(open).toContainText(`The support balance of ${ACCOUNT}.`);
    await expect(open).toContainText("Asym does this by itself");
    await showsWell(page, "checks-open");

    const add = open.getByRole("button", {
      name: new RegExp(`^Add what’s missing ?, ${title}$`, "u"),
    });

    await press(page, add);

    const question = page.getByRole("alertdialog", {
      name: "Add what’s missing?",
    });

    await expect(question).toContainText(
      `This is for the gift of ${day} and the support balance of ${ACCOUNT}.`,
    );
    await showsWell(page, "checks-question", "[role=alertdialog]");
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(add).toBeFocused();
    expect(await books()).toEqual({
      balance: "0",
      items: 0,
      steps: ["opened"],
    });

    await page.keyboard.press("Enter");
    await press(
      page,
      question.getByRole("button", { name: "Add what’s missing" }),
    );
    await expect(
      main.getByRole("status").filter({
        hasText:
          "What was missing is in the accounts now. The next check confirms it.",
      }),
    ).toBeFocused();

    const added = { balance: "7342", items: 1 };
    expect(await books()).toEqual({ ...added, steps: ["opened", "repaired"] });
    await expect(open).toContainText(
      "The balance was wrong until this was added.",
    );
    await expect(open).toContainText("the next check confirms it");
    await expect(add).toHaveCount(0);
    await showsWell(page, "checks-added");

    await check();
    await press(page, main.getByRole("button", { name: "Refresh" }));
    await expect(main.getByText("No problem is open.")).toBeVisible();
    await expect(open).toHaveCount(0);
    await press(page, main.getByRole("button", { name: "Earlier problems" }));

    const earlier = main
      .getByRole("region", { name: "Earlier problems" })
      .getByRole("listitem", { name: title });

    await expect(earlier).toContainText(
      "Your team added what was missing, and a later check confirmed it.",
    );
    expect(await books()).toEqual({
      ...added,
      steps: ["opened", "repaired", "cleared"],
    });
    await showsWell(page, "checks-solved");
  });

  test("staff without the right find no page, and the server tells them nothing", async ({
    page,
  }) => {
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(CHECKS)) {
        asked.push(request.url());
      }
    });
    await signInPerson(page, development);
    await page.goto(PAGE);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(page.getByText(/account checks|not counted/iu)).toHaveCount(0);
    await page.goto(FIELD_ACCOUNTS);
    await expect(page.getByText("No access to Field Accounts")).toBeVisible();
    expect(asked).toEqual([]);

    const answers = await page.evaluate(
      async ([read, repair]) => {
        const refused = await Promise.all([
          fetch(`${read}?list=open`),
          fetch(repair, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              caseId: crypto.randomUUID(),
              expectedVersion: 1,
              commandId: crypto.randomUUID(),
            }),
          }),
        ]);

        return refused.map(({ status }) => status);
      },
      [CHECKS, REPAIR] as const,
    );

    expect(answers).toEqual([403, 403]);
  });
});
