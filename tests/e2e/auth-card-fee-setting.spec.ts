import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { proveStaffPassword } from "./helpers/staff-proof";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_CARD_FEE_SCREENSHOT_DIR;
const PATH = `/${DEMO}/settings/payments`;

const UNLESS = "Donors pay it unless they take it off";
const CAN_ADD = "Donors can add it";
const NOT_PAID = "Donors don't pay it";

let administrator: Person | null = null;

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("The card fee journey needs the local stack");
  }

  return env;
}

async function openSetting(page: Page, width: number) {
  if (!administrator) {
    throw new Error("Expected the card fee fixture person");
  }

  await page.setViewportSize({ width, height: 900 });
  await signIn(page, administrator.email, administrator.password);
  await proveStaffPassword(page, administrator.password);
  await page.goto(PATH);

  const choices = page.getByRole("radiogroup", {
    name: "Do donors pay the fee?",
  });

  const form = page.locator("form").filter({ has: choices });

  await expect(choices).toBeVisible();

  return {
    form,
    choice: (name: string) => choices.getByRole("radio", { name }),
    rate: form.getByRole("textbox", { name: "Your card rate" }),
    reason: form.getByRole("textbox", {
      name: "Card processing fee audit reason",
    }),
    save: form.getByRole("button", { name: "Save card fee" }),
  };
}

async function stored() {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{
      enabled: boolean;
      mode: string;
      rate: number;
      revision: number;
    }>(
      "select enabled, mode, rate_bps as rate, revision::int from public.tenant_fee_cover_config where tenant_id = $1",
      [DEMO],
    );

    return rows;
  });
}

async function save(offered: boolean, mode: string, rateBps: number) {
  await withOwner(requireEnv(), async (db) => {
    await db.query(
      `insert into public.tenant_fee_cover_config as c
         (tenant_id, method, enabled, rate_bps, mode, created_by)
       values ($1, 'card', $2, $3, $4, gen_random_uuid())
       on conflict (tenant_id, method) do update
         set enabled = $2, rate_bps = $3, mode = $4, revision = c.revision + 1`,
      [DEMO, offered, rateBps, mode],
    );
  });
}

async function removeSetting() {
  await withOwner(requireEnv(), async (db) => {
    await db.query(
      "delete from public.tenant_fee_cover_config where tenant_id = $1",
      [DEMO],
    );
  });
}

async function expectUsable(page: Page, form: Locator) {
  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
  expect(
    await form.evaluate((node) => {
      const edge = Math.min(
        node.getBoundingClientRect().right,
        document.documentElement.clientWidth,
      );

      return [...node.querySelectorAll("*")].flatMap((part) =>
        part.getBoundingClientRect().right > edge + 1
          ? [`${part.tagName}: ${part.textContent}`]
          : [],
      );
    }),
    "parts that stick out of the form or the screen",
  ).toEqual([]);
}

async function expectNoSidewaysScrolling(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

async function withLargeText(page: Page, check: () => Promise<void>) {
  const size = (value: string) =>
    page.evaluate((given) => {
      document.documentElement.style.fontSize = given;
    }, value);

  await size("200%");
  await check();
  await size("");
}

async function capture(page: Page, name: string) {
  if (screenshots) {
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    });
  }
}

test.describe("AL-705: the organization decides whether donors pay the card processing fee", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    await removeSetting();
    administrator = await createPerson(requireEnv(), `card-fee-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: true },
    ]);

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The card fee journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      PATH,
      "/api/admin/payment-accounts",
      "/api/admin/payment-accounts/card-fee",
    ]);
  });

  test.beforeEach(removeSetting);

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeSetting();
    await deletePerson(env, administrator);
  });

  for (const width of [320, 375, 1280]) {
    test(`at ${width} pixels an administrator sees the default and saves another answer and rate by keyboard`, async ({
      page,
    }) => {
      const {
        form,
        choice,
        rate,
        reason,
        save: button,
      } = await openSetting(page, width);

      await expect(choice(UNLESS)).toBeChecked();
      await expect(choice(UNLESS)).toHaveAccessibleDescription(
        "The box at checkout starts ticked.",
      );
      await expect(rate).toHaveValue("2.9");
      await expect(rate).toHaveAccessibleDescription(
        "The percentage your payment processor charges for cards. Nonprofits often get a lower one.",
      );
      await expectUsable(page, form);
      await expectNoSidewaysScrolling(page);
      await capture(page, `setting-${width}`);
      await withLargeText(page, async () => {
        await expectUsable(page, form);

        if (width === 1280) {
          await expectNoSidewaysScrolling(page);
        }

        await capture(page, `setting-${width}-text-200`);
      });

      await choice(UNLESS).focus();
      await page.keyboard.press("ArrowUp");
      await expect(choice(CAN_ADD)).toBeFocused();
      await expect(choice(CAN_ADD)).toBeChecked();
      await page.keyboard.press("Tab");
      await expect(rate).toBeFocused();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("6");
      await page.keyboard.press("Enter");

      await expect(rate).toBeFocused();
      await expect(rate).toHaveAccessibleDescription(
        /Enter a rate above 0 and at most 5%/,
      );
      await expect(reason).toHaveAccessibleDescription(
        "Enter a reason of 3 to 500 characters.",
      );
      await expectUsable(page, form);
      await expectNoSidewaysScrolling(page);
      expect(await stored()).toEqual([]);

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("2.2");
      await page.keyboard.press("Tab");
      await expect(reason).toBeFocused();
      await page.keyboard.type("Our nonprofit rate from Stripe");
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await page.keyboard.press("Enter");

      await expect(reason).toHaveValue("");
      await expect(button).toBeEnabled();
      await expect(choice(CAN_ADD)).toBeChecked();
      await expect(rate).toHaveValue("2.2");
      expect(await stored()).toEqual([
        { enabled: true, mode: "optional_opt_in", rate: 220, revision: 1 },
      ]);

      await page.reload();
      await expect(choice(CAN_ADD)).toBeChecked();
      await expect(rate).toHaveValue("2.2");
    });
  }

  test("somebody else's answer, saved in between, is shown and kept", async ({
    page,
  }) => {
    const {
      form,
      choice,
      rate,
      reason,
      save: button,
    } = await openSetting(page, 320);

    await choice(NOT_PAID).click();
    await reason.fill("We pay the fee ourselves");
    await save(true, "optional_opt_in", 310);
    await button.click();

    await expect(form.getByRole("alert")).toHaveText(
      "Somebody else saved another answer first. Nothing of yours was saved.",
    );
    await expect(choice(CAN_ADD)).toBeChecked();
    await expect(rate).toHaveValue("3.1");
    expect(await stored()).toEqual([
      { enabled: true, mode: "optional_opt_in", rate: 310, revision: 1 },
    ]);
    await expectUsable(page, form);
    await capture(page, "setting-saved-by-somebody-else");
  });
});
