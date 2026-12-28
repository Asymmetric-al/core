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
const BANK = "/api/admin/accounting/bank";

const BANK_TABLES = [
  "bank_statement_repeats",
  "bank_evidence_observations",
  "bank_statement_withdrawals",
  "bank_statements",
  "tenant_bank_accounts",
] as const;

const GOOD = [
  "04/01/2026,DEPOSIT 0401,1250.00",
  "04/02/2026,OFFICE RENT,-812.50",
  "04/03/2026,FEE WAIVED,0.00",
];

let finance: Person | null = null;

const statementFile = (rows: readonly string[]) => ({
  name: "statement.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(["Date,Text,Amount", ...rows].join("\n")),
});

async function removeBankRows() {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("begin");

    for (const table of BANK_TABLES) {
      await db.query(
        `alter table private.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(`delete from private.${table} where tenant_id = $1`, [
        DEMO,
      ]);
      await db.query(
        `alter table private.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("commit");
  });
}

async function signInFinance(page: Page) {
  if (!finance) {
    throw new Error("Expected the bank fixture person");
  }

  await signIn(page, finance.email, finance.password);
}

const bankOf = (page: Page) =>
  page.getByRole("region", { name: "Bank activity" });

async function press(page: Page, name: string) {
  const button = bankOf(page).getByRole("button", { name, exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
}

async function choose(page: Page, question: string, answer: RegExp) {
  await bankOf(page)
    .getByRole("combobox", { name: question, exact: true })
    .focus();
  await page.keyboard.press("Enter");
  const option = page.getByRole("option", { name: answer });
  await expect(option).toBeVisible();
  await option.press("Enter");
  await expect(option).toBeHidden();
}

async function mark(page: Page, question: string, answer: string) {
  const option = page
    .getByRole("radiogroup", { name: question })
    .getByRole("radio", { name: answer });

  await option.focus();
  await page.keyboard.press("Space");
  await expect(option).toBeChecked();
}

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

test.describe("AL-1086: bank activity in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error("The bank journey needs the local stack and a baseURL");
    }

    await removeBankRows();
    finance = await createPerson(env, `bank-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/accounting`,
      BANK,
      `${BANK}/files`,
      `${BANK}/files/check`,
      `${BANK}/statements`,
      `${BANK}/statements/check`,
      `${BANK}/statements/columns`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeBankRows();
    await deletePerson(env, finance);
  });

  test("finance staff import a statement by keyboard after a bad file, confirm by hand and withdraw", async ({
    page,
  }) => {
    test.setTimeout(600_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInFinance(page);
    await page.goto(`/${DEMO}/accounting`);
    const bank = bankOf(page);

    await press(page, "Add a bank account");
    await bank.getByLabel("Name").fill("Operating 123456789");
    await page.keyboard.press("Enter");
    await expect(bank.getByRole("alert")).toBeFocused();
    await bank.getByLabel("Name").fill("Operating");
    await bank.getByLabel(/^Last four digits/u).fill("4821");
    await page.keyboard.press("Enter");
    await expect(bank.getByText("The account was added")).toBeVisible();

    await press(page, "Import a statement");
    const file = bank.getByLabel("File from your bank");
    await expect(file).toHaveAccessibleDescription(
      /type checked, not scanned for viruses/u,
    );
    await file.setInputFiles(
      statementFile([...GOOD, "04/31/2026,DEPOSIT,twelve"]),
    );
    await press(page, "Read the file");
    await expect(bank.getByText("4 rows read.")).toBeVisible();
    await choose(page, "Date", /^Date/u);
    await choose(page, "How are its dates written?", /^Month/u);
    await choose(page, "Description", /^Text/u);
    await mark(
      page,
      "How does the file show amounts?",
      "One column, with plus and minus",
    );
    await choose(page, "Amount", /^Amount/u);
    await mark(
      page,
      "How does it show money out?",
      "With a minus or in brackets",
    );
    await choose(page, "What marks the decimals?", /^A point/u);
    await mark(
      page,
      "Does the file mark pending rows?",
      "No, every row is posted",
    );
    await press(page, "Look at what was read");

    const wrong = bank.getByRole("alert");
    await expect(wrong).toBeFocused();
    await expect(wrong.getByRole("link")).toHaveCount(2);
    await expectUsable(page);

    await press(page, "Choose another file");
    await expect(file).toBeFocused();
    await file.setInputFiles(statementFile(GOOD));
    await press(page, "Read the file");
    await expect(bank.getByText("3 rows read.")).toBeVisible();
    await press(page, "Look at what was read");
    await expect(
      bank.getByText("Left out, because the amount is zero"),
    ).toBeVisible();
    await expectUsable(page);
    await press(page, "Import statement");
    await expect(bank.getByText("Statement imported")).toBeVisible();
    await expect(
      bank.getByRole("heading", { name: "Bank activity" }),
    ).toBeFocused();

    await press(page, "Confirm by hand");
    await mark(page, "Which way did the money go?", "Money came in");
    await bank.getByLabel("Date at the bank").fill("2026-04-09");
    await bank.getByLabel("Amount in USD").fill("75.00");
    await bank.getByLabel("How do you know this?").fill("Seen in the list.");
    await press(page, "Save confirmation");
    await expect(bank.getByText("Confirmation saved")).toBeVisible();
    await expect(
      bank.getByText("Confirmed by hand", { exact: true }),
    ).toHaveCount(1);
    await expectUsable(page);

    await expect(
      bank
        .getByRole("region", { name: "Statements" })
        .getByText("Files are type checked, not scanned for viruses."),
    ).toBeVisible();
    const download = page.waitForEvent("download");
    await bank.getByRole("button", { name: /^Download file of/u }).click();
    expect((await download).suggestedFilename()).toBe("bank-statement.csv");

    await bank
      .getByRole("button", { name: /^Withdraw the statement/u })
      .click();
    await bank.getByLabel("Why are you withdrawing it?").fill("Wrong month.");
    await press(page, "Withdraw statement");
    await expect(bank.getByText("Statement withdrawn")).toBeVisible();
    await expect(bank.getByText("OFFICE RENT")).toHaveCount(0);
    await expect(bank.getByText("Seen in the list.")).toBeVisible();
  });
});
