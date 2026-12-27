import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { PAYOUTS, placePayouts, removePayouts } from "./helpers/payouts";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_PAYOUTS_SCREENSHOT_DIR;
const PAGE = `/${DEMO}/accounting/settlements`;

let finance: Person | null = null;

let development: Person | null = null;

async function signInAs(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the payouts fixture person");
  }

  await signIn(page, person.email, person.password);
}

async function follow(page: Page, name: string | RegExp) {
  const link = page.getByRole("main").getByRole("link", { name });
  await link.focus();
  await page.keyboard.press("Enter");
}

const rowsOf = async (page: Page) =>
  await page
    .getByRole("table", { name: "What this payout is made of" })
    .getByRole("row")
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.querySelectorAll("th, td"), (cell) => {
          const shown = document.createElement("div");
          shown.innerHTML = cell.innerHTML;

          for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) {
            hidden.remove();
          }

          return (shown.textContent ?? "").replaceAll(/\s+/gu, " ").trim();
        }),
      ),
    );

async function expectUsable(page: Page) {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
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
  }
}

async function expectTotalsInSight(page: Page) {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole("heading", { name: "By fund" }).evaluate((heading) => {
    heading.scrollIntoView({ block: "start" });
  });
  await expect(
    page.getByRole("columnheader", { name: "Total" }),
  ).toBeInViewport({ ratio: 1 });
}

async function capture(page: Page, name: string) {
  if (!screenshots) {
    return;
  }

  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const [device, width, height, zoom] of [
      ["desktop", 1280, 1100, ""],
      ["phone", 390, 844, ""],
      ["large-text", 1280, 1100, "200%"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, zoom);
      await page.screenshot({
        path: `${screenshots}/${name}-${device}-${colorScheme}.png`,
        fullPage: true,
      });
    }
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
    document.documentElement.classList.remove("dark");
  });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.describe("AL-1080: payouts in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error(
        "The payouts journey needs the local stack and a baseURL",
      );
    }

    finance = await createPerson(env, `payouts-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `payouts-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    await removePayouts(env);
    await placePayouts(env, finance);
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/accounting`,
      PAGE,
      "/api/admin/accounting",
      "/api/admin/accounting/payouts",
      `/api/admin/accounting/payouts/${PAYOUTS.first.id}`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removePayouts(env);
    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("finance staff follow two payouts from Accounting to the cent, by keyboard", async ({
    page,
  }) => {
    test.setTimeout(600_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInAs(page, finance);
    await page.goto(`/${DEMO}/accounting`);
    await expect(
      page.getByRole("listitem", {
        name: "Payment processor: Only test payments read",
      }),
    ).toBeVisible();
    await follow(page, "Payouts");

    const list = page.getByRole("list", { name: "Your payouts" });
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(list.getByRole("listitem").nth(0)).toContainText(
      "Doesn’t match",
    );
    await expect(list.getByRole("listitem").nth(1)).toContainText(
      "Closest bank row is $0.01 off",
    );
    await expect(list.getByRole("listitem").nth(2)).toContainText(
      "A bank row has the same amount",
    );
    await expectUsable(page);
    await capture(page, "list");

    await follow(page, /^\$167\.02/u);
    await expect(
      page.getByRole("heading", { name: "Payout of $167.02" }),
    ).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`payout=${PAYOUTS.first.id}`, "u"));
    expect(await rowsOf(page)).toEqual([
      ["Fund", "Total", "Gifts", "Refunds", "Disputes"],
      ["Clean water", "$85.00", "$85.00", "$0.00", "$0.00"],
      ["School meals", "$40.00", "$40.00", "$0.00", "$0.00"],
      ["Teacher training", "$50.00", "$50.00", "$0.00", "$0.00"],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $5.98", "", "", ""],
      ["Charged on their own", "minus $2.00", "", "", ""],
      ["All listed transactions", "$167.02", "", "", ""],
      ["This payout", "$167.02", "", "", ""],
    ]);
    await expect(
      page.getByText("One bank row near its day has the same amount."),
    ).toBeVisible();
    await expectTotalsInSight(page);
    await expectUsable(page);
    await capture(page, "adds-up");

    await follow(page, "All payouts");
    await expect(
      page.getByRole("heading", { name: "Your payouts" }),
    ).toBeFocused();
    await follow(page, /^\$65\.92/u);
    await expect(
      page.getByRole("heading", { name: "Payout of $65.92" }),
    ).toBeFocused();
    expect(await rowsOf(page)).toEqual([
      ["Fund", "Total", "Gifts", "Refunds", "Disputes"],
      ["Clean water", "minus $6.01", "$24.99", "minus $6.00", "minus $25.00"],
      ["School meals", "$36.00", "$40.00", "minus $4.00", "$0.00"],
      ["Teacher training", "$55.01", "$55.01", "$0.00", "$0.00"],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $19.08", "", "", ""],
      ["All listed transactions", "$65.92", "", "", ""],
      ["This payout", "$65.92", "", "", ""],
    ]);
    await expect(page.getByText("$0.01 more than the payout")).toBeVisible();
    await expectUsable(page);
    await capture(page, "a-cent-off");
  });

  test("a payout that doesn’t add up says so, and what isn’t a gift here is for no fund", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInAs(page, finance);
    await page.goto(`${PAGE}?payout=${PAYOUTS.wrong.id}`);
    await expect(
      page.getByRole("heading", { name: "Payout of $50.00" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The listed transactions add up to $49.99, not to the payout’s $50.00.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "For posted deposits in USD, there’s no bank row near its day yet.",
      ),
    ).toBeVisible();
    expect((await rowsOf(page)).slice(1)).toEqual([
      ["For no fund"],
      [
        "No gift found (1)Taken outside Asym, not recorded here, or recorded in an older way this page doesn’t read.",
        "$51.47",
        "",
        "",
        "",
      ],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $1.48", "", "", ""],
      ["All listed transactions", "$49.99", "", "", ""],
      ["This payout", "$50.00", "", "", ""],
      ["Difference", "$0.01", "", "", ""],
    ]);
    await expectTotalsInSight(page);
    await expectUsable(page);
    await capture(page, "does-not-match");
  });

  test("someone without the Accounting right sees no payout", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    await signInAs(page, development);
    await page.goto(`${PAGE}?payout=${PAYOUTS.first.id}`);
    await expect(page.getByText("No access to Accounting")).toBeVisible();
    await expect(page.getByText("$167.02")).toHaveCount(0);

    const answer = await page.request.get(
      `/api/admin/accounting/payouts/${PAYOUTS.first.id}`,
    );

    expect(answer.status()).toBe(403);
  });
});
