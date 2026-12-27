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
const screenshots = process.env.E2E_APPROVAL_POLICY_SCREENSHOT_DIR;
const TITLE = "Refund & Correction Approval Policy";
const PATH = `/${DEMO}/settings/approval-policy`;

let administrator: Person | null = null;
let finance: Person | null = null;

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("The approval policy journey needs the local stack");
  }

  return env;
}

async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the approval policy fixture person");
  }

  await signIn(page, person.email, person.password);
}

async function storedPolicy() {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{ mode: string; amount: string | null }>(
      "select ownership_mode as mode, second_approver_amount_cents::text as amount from public.contribution_approval_policies where tenant_id = $1",
      [DEMO],
    );

    return rows;
  });
}

async function removePolicy() {
  await withOwner(requireEnv(), async (db) => {
    await db.query(
      "delete from public.contribution_approval_policies where tenant_id = $1",
      [DEMO],
    );
  });
}

async function expectUsable(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

async function capture(page: Page, name: string) {
  if (screenshots) {
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    });
  }
}

test.describe("AL-2896: the Refund & Correction Approval Policy screen", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    await removePolicy();
    administrator = await createPerson(requireEnv(), `appr-adm-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: true },
    ]);
    finance = await createPerson(requireEnv(), `appr-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The approval policy journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/settings`,
      PATH,
      "/api/admin/contribution-operations/policy",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removePolicy();
    await deletePerson(env, administrator);
    await deletePerson(env, finance);
  });

  test("an administrator finds the policy, reads what an amount would do, and saves it by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, administrator);
    await page.goto(`/${DEMO}/settings`);

    const main = page.getByRole("main");
    await main.getByRole("link", { name: new RegExp(`^${TITLE}`) }).click();
    await expect(
      main.getByRole("heading", { level: 1, name: TITLE }),
    ).toBeVisible();
    await expect(
      main.getByText(
        "One approver. This is Core’s default. Your organization has not chosen this.",
      ),
    ).toBeVisible();

    const amount = main.getByRole("textbox", {
      name: /Amount that needs a second approver/,
    });

    await amount.focus();
    await page.keyboard.type("500");
    await expect(
      main.getByText(/^Above \$500\.00, a second person must approve a refund/),
    ).toBeVisible();
    expect(await storedPolicy()).toEqual([]);
    await expectUsable(page);
    await capture(page, "preview-1280");

    await page.keyboard.press("Tab");
    await expect(main.getByLabel("Reason")).toBeFocused();
    await page.keyboard.type("The board asked for this");
    await page.keyboard.press("Tab");

    const confirm = main.getByRole("checkbox", {
      name: "I have read what this would do",
    });

    await expect(confirm).toBeFocused();
    await page.keyboard.press("Space");
    await expect(confirm).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");

    await expect(
      main.getByText(
        "One approver, and a second one above $500.00. Your organization chose this.",
      ),
    ).toBeVisible();
    expect(await storedPolicy()).toEqual([
      { mode: "one_approver", amount: "50000" },
    ]);
  });

  test("at 320 pixels the page names what is missing, offers no amount for two people, and stays accessible", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signInPerson(page, administrator);
    await page.goto(PATH);

    const main = page.getByRole("main");

    const amount = main.getByRole("textbox", {
      name: /Amount that needs a second approver/,
    });

    await expect(amount).toHaveValue("500.00");
    await expectUsable(page);
    await capture(page, "stored-320");

    await amount.fill("0");
    await main.getByRole("button", { name: "Save policy" }).click();
    await expect(amount).toBeFocused();
    await expect(
      main.getByText("Give a reason of 3 to 500 characters."),
    ).toBeVisible();
    await expectUsable(page);
    await capture(page, "problems-320");

    await main.getByRole("radio", { name: "Two people, every time" }).click();
    await expect(amount).toHaveCount(0);
    await expect(
      main.getByText(
        "A second person must approve every refund, whatever the amount.",
      ),
    ).toBeVisible();
    await expectUsable(page);
    expect(await storedPolicy()).toEqual([
      { mode: "one_approver", amount: "50000" },
    ]);
  });

  test("finance staff who may not change it get no link and no policy", async ({
    page,
  }) => {
    await signInPerson(page, finance);
    await page.goto(PATH);
    await expect(page.getByText("You can’t change this policy")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save policy" })).toHaveCount(
      0,
    );
  });
});
