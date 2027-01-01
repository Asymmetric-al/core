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
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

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
  await expect(field(page)).toBeVisible();
}

function watchHydrationErrors(...pages: Page[]) {
  const errors: string[] = [];

  const record = (message: string) => {
    if (
      /hydration failed|hydration-mismatch|hydrated but some attributes/i.test(
        message,
      )
    ) {
      errors.push(message);
    }
  };

  for (const page of pages) {
    page.on("pageerror", (error) => record(error.message));
    page.on("console", (message) => record(message.text()));
  }

  return errors;
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: FIELD, exact: true });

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
      await waitForMotionToEnd(page.locator("#workspace-content"));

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
    await expect(field(page)).toHaveCount(0);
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
    await expect(field(page)).toBeVisible();
    await expect(said(page, "Nothing is saved.")).toBeVisible();
    await expect(
      said(
        page,
        "You lose access to your check-in 90 days after you last change it. Core deletes it during a later cleanup.",
      ),
    ).toBeVisible();
    await look(page, "2-empty");

    await field(page).focus();
    await page.keyboard.type(FIRST);
    await expect(said(page, "Saving…")).toBeVisible();
    await expect(
      said(
        page,
        /^Draft saved.*your access ends on.*Core deletes it during a later cleanup/,
      ),
    ).toBeVisible();
    await page.reload();
    await expect(field(page)).toHaveValue(FIRST);
    await look(page, "3-saved");

    const stranger = await openAs(browser, peer);
    await openCheckIn(stranger);
    await expect(field(stranger)).toHaveValue("");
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
    await expect(field(desk)).toHaveValue(FIRST);
    await expect(field(phone)).toHaveValue(FIRST);

    await field(phone).fill(
      `${"Written on the phone.\n".repeat(60)}<b>Plain</b>`,
    );
    await expect(said(phone, /^Draft saved/)).toBeVisible();
    await field(desk).fill("Written at the desk.");
    await expect(said(desk, "Changed somewhere else")).toBeVisible();
    await expect(field(desk)).toHaveValue("Written at the desk.");
    await expect(
      desk.getByRole("region", { name: /The other text/ }),
    ).toContainText("<b>Plain</b>");
    await look(desk, "4-two-texts");

    await desk.getByRole("button", { name: "Save my text" }).focus();
    await desk.keyboard.press("Enter");
    await expect(said(desk, /^Draft saved/)).toBeVisible();
    await expect(field(desk)).toBeFocused();
    await phone.reload();
    await expect(field(phone)).toHaveValue("Written at the desk.");
    await phone.context().close();
    await desk.context().close();
  });

  test("says Not saved without a connection, keeps the text and saves it later (AC28-C30-04)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    await setPeriod(90);
    const page = await openAs(browser, writer);
    await openCheckIn(page);
    await page.context().setOffline(true);
    await field(page).fill("Written on a slow line.");
    await expect(said(page, /^Not saved\./)).toBeVisible();
    await expect(said(page, /^Draft saved/)).toHaveCount(0);
    await look(page, "5-not-saved");
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(said(page, /^Draft saved/)).toBeVisible();
    await page.reload();
    await expect(field(page)).toHaveValue("Written on a slow line.");

    await page.setViewportSize({ width: 390, height: 844 });
    const long = "🙂".repeat(4001);
    await field(page).fill(long);
    await expect(field(page)).toHaveValue(long);
    await field(page).evaluate((node) =>
      node.scrollIntoView({ block: "center" }),
    );
    await expect(
      said(page, /This is 1 character over the limit of 4,000/),
    ).toBeInViewport();
    await look(page, "6-too-long");
    await page.context().close();
  });

  test("leaves nothing on the page after sign-out (AC28-C30-04)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const page = await openAs(browser, writer);
    await openCheckIn(page);
    await expect(field(page)).toHaveValue("Written on a slow line.");
    await page.locator("[data-sidebar=footer] button").first().click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goBack();
    await expect(field(page)).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("slow line");
    await page.context().close();
  });

  test("a lost reservation reply cannot undo a clear on another device (AC28-C30-03)", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    await setPeriod(90);
    const desk = await openAs(browser, peer);
    const phone = await openAs(browser, peer);
    const hydrationErrors = watchHydrationErrors(desk, phone);
    await openCheckIn(desk);
    const writes: unknown[] = [];
    const lost: unknown[] = [];
    const phoneCleared: PromiseWithResolvers<void> = Promise.withResolvers();
    await desk.route("**/api/missionary/check-in", async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();

        return;
      }

      writes.push(route.request().postDataJSON());

      if (writes.length === 1) {
        const reply = await route.fetch();
        lost.push(await reply.json());
        await route.abort("connectionreset");

        return;
      }

      await phoneCleared.promise;
      await route.continue();
    });
    await field(desk).fill("Only on this computer.");
    await expect(said(desk, /^Not saved\./)).toBeVisible();
    expect(lost).toMatchObject([{ state: "ready" }]);
    expect(writes).toEqual([
      { text: "", expectedRevision: null, operationId: expect.any(String) },
    ]);

    try {
      await openCheckIn(phone);
      await field(phone).fill("I changed my mind.");
      await expect(said(phone, /^Draft saved/)).toBeVisible();
      await field(phone).fill("");
      await expect(said(phone, "Nothing is saved.")).toBeVisible();
    } finally {
      phoneCleared.resolve();
    }

    await expect(said(desk, "There’s no saved check-in")).toBeVisible();
    await expect(field(desk)).toHaveValue("Only on this computer.");
    expect(writes).toEqual([writes[0], writes[0]]);
    await phone.reload();
    await expect(field(phone)).toHaveValue("");

    await desk.getByRole("button", { name: "Save my text" }).click();
    await expect(said(desk, /^Draft saved/)).toBeVisible();
    await phone.reload();
    await expect(field(phone)).toHaveValue("Only on this computer.");
    await phone.context().close();
    await desk.context().close();
    expect(hydrationErrors).toEqual([]);
  });

  test("keeps a refused edit available to copy and lets the writer delete the retained check-in after withdrawal (AC28-C33-05)", async ({
    browser,
  }) => {
    await setPeriod(90);
    const page = await openAs(browser, writer);
    const retained = "Saved before writing closed.";
    const local = "Only in this tab.";
    await openCheckIn(page);
    await field(page).fill(retained);
    await expect(said(page, /^Draft saved/)).toBeVisible();
    await setPeriod(null);
    await field(page).fill(local);
    await expect(
      said(page, /^Not saved\. Check-ins aren’t available any more/),
    ).toBeVisible();
    await expect(field(page)).toHaveValue(local);
    await expect(field(page)).not.toBeEditable();
    await page.getByRole("button", { name: "Discard my text" }).click();
    await expect(field(page)).toHaveValue(retained);
    await expect(field(page)).not.toBeEditable();
    await look(page, "7-writing-closed");

    await page.getByRole("button", { name: "Delete saved check-in" }).click();
    await expect(said(page, "Check-ins aren’t available")).toBeVisible();
    await expect(field(page)).toHaveCount(0);
    await page.reload();
    await expect(said(page, "Check-ins aren’t available")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Check-in", exact: true }),
    ).toHaveCount(0);
    await page.context().close();
  });
});
