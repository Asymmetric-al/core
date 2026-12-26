import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

import { authMailPorts } from "../../scripts/e2e/auth-mail-ports.mjs";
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
const screenshots = process.env.E2E_CHECK_IN_SCREENSHOT_DIR;
const missionaryURL = `http://localhost:${authMailPorts().missionary}`;
const FIELD = "Your check-in";
const FIRST = `A hard month ${runTag}.\n\nThe team is well.`;

let writer: Person | null = null;
let peer: Person | null = null;

function requireStack() {
  if (!env?.dbUrl) {
    throw new Error("The check-in journey needs the local stack");
  }

  return env;
}

async function setPeriod(days: number | null) {
  await withOwner(requireStack(), async (db) => {
    await db.query("delete from private.check_in_draft_period");

    if (days !== null) {
      await db.query(
        "insert into private.check_in_draft_period (days) values ($1)",
        [days],
      );
    }
  });
}

async function openAs(browser: Browser, person: Person | null) {
  if (!person) {
    throw new Error("Expected the check-in fixture person");
  }

  const context = await browser.newContext({
    baseURL: missionaryURL,
    viewport: { width: 1280, height: 900 },
  });

  const page = await context.newPage();
  await signIn(page, person.email, person.password);

  return page;
}

async function openCheckIn(page: Page) {
  await page.goto(`/${DEMO}/check-in`);
  await expect(page.getByLabel(FIELD)).toBeVisible();
}

const said = (page: Page, text: string | RegExp) =>
  page.getByRole("main").getByText(text);

async function look(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      theme === "dark",
    );

    for (const [device, width, height] of [
      ["desktop", 1280, 900],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(
        page.getByRole("heading", { level: 1, name: "Check-in" }),
      ).toBeVisible();

      const sideways = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );

      expect(sideways).toBeLessThanOrEqual(0);

      const { violations } = await new AxeBuilder({ page })
        .include("#workspace-content")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(violations).toEqual([]);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/${name}-${device}-${theme}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.describe("AL-2141: a missionary's private check-in", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-missionary",
      "The check-in is in the missionary workspace.",
    );
    test.setTimeout(900_000);
    await setPeriod(null);
    writer = await createPerson(requireStack(), `check-in-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    peer = await createPerson(requireStack(), `check-in-peer-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    await warmUpRoutes(missionaryURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/check-in`,
      "/api/missionary/check-in",
      "/api/missionary/check-in/entry",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-missionary") {
      return;
    }

    await deletePerson(env, writer);
    await deletePerson(env, peer);
    await setPeriod(null);
  });

  test("is not in the menu and takes no text while no period is set (AC28-C33-05)", async ({
    browser,
  }) => {
    const page = await openAs(browser, writer);
    await page.goto(`/${DEMO}/check-in`);
    await expect(said(page, "Check-ins aren’t available")).toBeVisible();
    await expect(page.getByLabel(FIELD)).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Partners", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Check-in", exact: true }),
    ).toHaveCount(0);
    await look(page, "1-not-available");
    await page.context().close();
  });

  test("is written with the keyboard alone, saved as it is written, and found again by the writer only (AC28-C30-01, AC28-C30-02)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    await setPeriod(90);
    const page = await openAs(browser, writer);
    await page.goto(`/${DEMO}`);
    const entry = page.getByRole("link", { name: "Check-in", exact: true });
    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel(FIELD)).toBeVisible();
    await expect(said(page, "Nothing is saved.")).toBeVisible();
    await look(page, "2-empty");

    await page.getByLabel(FIELD).focus();
    await page.keyboard.type(FIRST);
    await expect(said(page, "Saving…")).toBeVisible();
    await expect(said(page, /^Draft saved/)).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(FIELD)).toHaveValue(FIRST);
    await look(page, "3-saved");

    const stranger = await openAs(browser, peer);
    await openCheckIn(stranger);
    await expect(stranger.getByLabel(FIELD)).toHaveValue("");
    await stranger.context().close();
    await page.context().close();
  });

  test("keeps both texts when two devices write, and asks which to keep (AC28-C30-03)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const desk = await openAs(browser, writer);
    const phone = await openAs(browser, writer);
    await openCheckIn(desk);
    await openCheckIn(phone);
    await expect(desk.getByLabel(FIELD)).toHaveValue(FIRST);
    await expect(phone.getByLabel(FIELD)).toHaveValue(FIRST);

    await phone
      .getByLabel(FIELD)
      .fill(`${"Written on the phone.\n".repeat(60)}<b>Plain</b>`);
    await expect(said(phone, /^Draft saved/)).toBeVisible();
    await desk.getByLabel(FIELD).fill("Written at the desk.");
    await expect(
      said(desk, "Your check-in was changed somewhere else"),
    ).toBeVisible();
    await expect(desk.getByLabel(FIELD)).toHaveValue("Written at the desk.");
    await expect(
      desk.getByRole("region", { name: /The other text/ }),
    ).toContainText("<b>Plain</b>");
    await look(desk, "4-two-texts");

    await desk.getByRole("button", { name: "Save my text" }).focus();
    await desk.keyboard.press("Enter");
    await expect(said(desk, /^Draft saved/)).toBeVisible();
    await expect(desk.getByLabel(FIELD)).toBeFocused();
    await phone.reload();
    await expect(phone.getByLabel(FIELD)).toHaveValue("Written at the desk.");
    await phone.context().close();
    await desk.context().close();
  });

  test("says Not saved without a connection, keeps the text and saves it later (AC28-C30-04)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const page = await openAs(browser, writer);
    await openCheckIn(page);
    await page.context().setOffline(true);
    await page.getByLabel(FIELD).fill("Written on a slow line.");
    await expect(said(page, /^Not saved\./)).toBeVisible();
    await expect(said(page, /^Draft saved/)).toHaveCount(0);
    await look(page, "5-not-saved");
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(said(page, /^Draft saved/)).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(FIELD)).toHaveValue("Written on a slow line.");

    await page.getByLabel(FIELD).fill("🙂".repeat(4001));
    await expect(
      said(page, /This is 1 character over the limit of 4,000/),
    ).toBeVisible();
    await look(page, "6-too-long");
    await page.context().close();
  });

  test("leaves nothing on the page after sign-out (AC28-C30-04)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const page = await openAs(browser, writer);
    await openCheckIn(page);
    await expect(page.getByLabel(FIELD)).toHaveValue("Written on a slow line.");
    await page.locator("[data-sidebar=footer] button").first().click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goBack();
    await expect(page.getByLabel(FIELD)).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("slow line");
    await page.context().close();
  });
});
