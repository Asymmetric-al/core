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
const screenshots = process.env.E2E_MISSIONARY_STATEMENT_SCREENSHOT_DIR;
const PATH = `/${DEMO}/settings/payments`;
const FIELD = "What donors read when they give to a missionary";
const THEIRS = "Our board decides how gifts for missionaries are used.";

const HELP =
  "The same words show for every missionary, so don't name one. Donors see them once you save. To show nothing, save the field empty.";

const HIDDEN =
  /Donors don't see these words at the moment\. Write them without a person's name, then save\./;

const WITHHELD = "Zebedee Quillfeather";

let administrator: Person | null = null;

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("The missionary statement journey needs the local stack");
  }

  return env;
}

async function stored() {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{
      version: number;
      statement: string | null;
    }>(
      `select version, statement
         from private.missionary_gift_statements
        where tenant_id = $1
        order by version`,
      [DEMO],
    );

    return rows;
  });
}

async function saveAsSomebodyElse(statement: string) {
  await withOwner(requireEnv(), async (db) => {
    await db.query(
      `insert into private.missionary_gift_statements
         (tenant_id, legal_entity_id, version, statement, saved_by)
       select le.tenant_id, le.id, 1, $2, gen_random_uuid()
         from public.legal_entities as le
        where le.tenant_id = $1
        order by le.created_at, le.id
        limit 1`,
      [DEMO, statement],
    );
  });
}

async function removeStatements() {
  await withOwner(requireEnv(), async (db) => {
    const table = "private.missionary_gift_statements";
    const trigger = "missionary_gift_statements_no_mutate";
    await db.query("begin");
    await db.query(`alter table ${table} disable trigger ${trigger}`);
    await db.query(`delete from ${table} where tenant_id = $1`, [DEMO]);
    await db.query(`alter table ${table} enable always trigger ${trigger}`);
    await db.query("commit");
  });
}

async function withWorkerWithheld(name: string, run: () => Promise<void>) {
  const party = randomUUID();
  const worker = randomUUID();

  await withOwner(requireEnv(), async (db) => {
    await db.query(
      `insert into public.parties
         (id, tenant_id, display_name, public_alias, security_level, security_level_source)
       values ($1, $2, $3, 'Field Team Quiet', 'restricted', 'manual')`,
      [party, DEMO, name],
    );
    await db.query(
      `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id)
       select $1, le.tenant_id, le.id, $2
         from public.legal_entities as le
        where le.tenant_id = $3
        order by le.created_at, le.id
        limit 1`,
      [worker, party, DEMO],
    );
  });

  try {
    await run();
  } finally {
    await withOwner(requireEnv(), async (db) => {
      await db.query("delete from public.missionaries where id = $1", [worker]);
      await db.query("delete from public.parties where id = $1", [party]);
    });
  }
}

async function openSetting(page: Page, width: number) {
  if (!administrator) {
    throw new Error("Expected the missionary statement fixture person");
  }

  await page.setViewportSize({ width, height: 900 });
  await signIn(page, administrator.email, administrator.password);
  await proveStaffPassword(page, administrator.password);
  await page.goto(PATH);

  const form = page
    .locator("form")
    .filter({ has: page.getByRole("textbox", { name: FIELD }) })
    .first();

  const words = form.getByRole("textbox", { name: FIELD });
  await expect(words).toBeVisible();

  return {
    form,
    words,
    offer: form.getByRole("button", { name: "Use this text" }),
    reason: form.getByRole("textbox", {
      name: "Reason for changing these words",
    }),
    save: form.getByRole("button", { name: "Save these words" }),
  };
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

async function capture(page: Page, form: Locator, name: string) {
  if (screenshots) {
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    });
    await form.screenshot({ path: `${screenshots}/${name}-form.png` });
  }
}

test.describe("AL-695: the organization writes what donors read before a gift toward a missionary", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });

  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    await removeStatements();
    administrator = await createPerson(requireEnv(), `statement-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: true },
    ]);

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The missionary statement journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      PATH,
      "/api/admin/payment-accounts",
      "/api/admin/payment-accounts/missionary-statement",
    ]);
  });

  test.beforeEach(removeStatements);

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeStatements();
    await deletePerson(env, administrator);
  });

  for (const width of [320, 375, 1280]) {
    test(`at ${width} pixels an administrator starts from the offered text, changes it and saves it by keyboard`, async ({
      page,
    }) => {
      const { form, words, offer, reason, save } = await openSetting(
        page,
        width,
      );

      await expect(words).toHaveValue("");
      await expect(words).toHaveAccessibleDescription(
        `${HELP} 0 of 500 characters`,
      );
      await expect(offer).toHaveAccessibleDescription(
        /^Your gift supports the ministry of the missionary you chose\. .+ is responsible for how all gifts are used\.$/,
      );
      await expectUsable(page, form);
      await expectNoSidewaysScrolling(page);
      await capture(page, form, `statement-${width}`);
      await withLargeText(page, async () => {
        await expectUsable(page, form);
        await capture(page, form, `statement-${width}-text-200`);
      });

      await words.focus();
      await page.keyboard.press("Tab");
      await expect(offer).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(words).toBeFocused();
      await expect(words).toHaveValue(/^Your gift supports the ministry/);
      expect(await stored()).toEqual([]);

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("a".repeat(501));
      await page.keyboard.press("Tab");
      await expect(reason).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(words).toBeFocused();
      await expect(words).toHaveAccessibleDescription(
        `${HELP} 501 of 500 characters Write at most 500 characters.`,
      );
      await expect(reason).toHaveAccessibleDescription(
        "Enter a reason of 3 to 500 characters.",
      );
      await expectUsable(page, form);
      await expectNoSidewaysScrolling(page);
      expect(await stored()).toEqual([]);

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("We use your gift for the missionary.");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("Thank you.");
      await page.keyboard.press("Tab");
      await page.keyboard.type("The board approved these words");
      await page.keyboard.press("Tab");
      await expect(save).toBeFocused();
      await page.keyboard.press("Enter");

      const saved = "We use your gift for the missionary.\nThank you.";
      await expect(reason).toHaveValue("");
      await expect(save).toBeEnabled();
      await expect(words).toHaveValue(saved);
      await expect(offer).toHaveCount(0);
      expect(await stored()).toEqual([{ version: 1, statement: saved }]);
      await capture(page, form, `statement-${width}-saved`);

      await page.reload();
      await expect(words).toHaveValue(saved);
    });
  }

  test("somebody else's words, saved in between, stand beside the person's own until a second save", async ({
    page,
  }) => {
    const { form, words, reason, save } = await openSetting(page, 320);
    await words.fill("My words.");
    await reason.fill("Friendlier words");
    await saveAsSomebodyElse(THEIRS);
    await save.click();

    const now = form.getByRole("group", { name: "Saved now" });
    await expect(form.getByRole("alert")).toHaveText(
      "Somebody else saved other words first. Yours were not saved.",
    );
    await expect(now).toContainText(THEIRS);
    await expect(words).toHaveValue("My words.");
    expect(await stored()).toEqual([{ version: 1, statement: THEIRS }]);
    await expectUsable(page, form);
    await capture(page, form, "statement-saved-by-somebody-else");

    await save.click();
    await expect(now).toHaveCount(0);
    await expect(words).toHaveValue("My words.");
    expect(await stored()).toEqual([
      { version: 1, statement: THEIRS },
      { version: 2, statement: "My words." },
    ]);
  });

  test("words whose save never arrived stand beside what is saved, and are saved at the second try", async ({
    page,
  }) => {
    await saveAsSomebodyElse(THEIRS);
    const { form, words, reason, save } = await openSetting(page, 320);
    await expect(words).toHaveValue(THEIRS);
    await words.fill("My words.");
    await reason.fill("Friendlier words");
    await page.route(
      "**/api/admin/payment-accounts/missionary-statement",
      (route) => route.abort(),
      { times: 1 },
    );
    await save.click();

    const now = form.getByRole("group", { name: "Saved now" });
    await expect(now).toContainText(THEIRS);
    await expect(words).toHaveValue("My words.");
    await expect(reason).toHaveValue("Friendlier words");
    expect(await stored()).toEqual([{ version: 1, statement: THEIRS }]);
    await expectUsable(page, form);
    await capture(page, form, "statement-save-lost");

    await save.click();
    await expect(now).toHaveCount(0);
    await expect(words).toHaveValue("My words.");
    expect(await stored()).toEqual([
      { version: 1, statement: THEIRS },
      { version: 2, statement: "My words." },
    ]);
  });

  test("saved words that name a person who is no longer shown say that donors don't see them", async ({
    page,
  }) => {
    await saveAsSomebodyElse(`${WITHHELD} leads the work.`);
    await withWorkerWithheld(WITHHELD, async () => {
      const { form, words, reason, save } = await openSetting(page, 320);
      await expect(words).toHaveValue(`${WITHHELD} leads the work.`);
      await expect(words).toHaveAccessibleDescription(HIDDEN);
      await expectUsable(page, form);
      await capture(page, form, "statement-hidden");

      await reason.fill("Nobody changed it yet");
      await save.click();
      await expect(form.getByRole("alert")).toHaveText(
        "These words can’t be used. Write them without a person’s name.",
      );
      await expect(words).toHaveValue(`${WITHHELD} leads the work.`);
      await expectUsable(page, form);
      await capture(page, form, "statement-refused");
      expect(await stored()).toHaveLength(1);

      await words.fill("We use your gift for the missionary.");
      await save.click();
      await expect(reason).toHaveValue("");
      await expect(form.getByText(HIDDEN)).toHaveCount(0);
      expect(await stored()).toHaveLength(2);
    });
  });
});
