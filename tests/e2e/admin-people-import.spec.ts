import { readFile } from "node:fs/promises";

import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { expireHeldRows } from "../../packages/api/src/workflows/held-row-expiry";
import { clientOf } from "../unit/acceptance/issue-2547/harness";
import { FILE } from "../unit/acceptance/issue-2557/harness";
import { LETTERS_FILE, windows1252 } from "../unit/acceptance/issue-2558/files";
import { CARD, FIELDS } from "../unit/acceptance/issue-2559/harness";
import {
  fileOf,
  knownPeople,
  personName,
} from "../unit/acceptance/issue-2561/people";
import {
  csv as addressFile,
  knownPeople as peopleInAsym,
} from "../unit/acceptance/issue-2568/known-people";
import {
  THREE_SHEETS,
  NAMES as SHEET_NAMES,
  people as sheetPeople,
  rowsOf as sheetRows,
} from "../unit/acceptance/issue-2564/harness";
import { rowsOf, workbook } from "../unit/acceptance/issue-2087/harness";
import {
  FIELDS as FIELDS_WITH_ID,
  fileOf as fileWithIds,
} from "../unit/acceptance/issue-2569/people";
import { csvIn } from "../unit/acceptance/issue-2584/file-parts";
import {
  OTHER_FILE,
  PERSON,
  preparedOf,
} from "../unit/acceptance/issue-2560/harness";
import {
  kept,
  owned,
  projectionWorld,
  restored,
} from "../unit/acceptance/issue-2589/projection-world";
import { VALUES_TAB } from "./fixtures/data-tools-scenario";
import { openAs } from "./helpers/data-tools";
import { checkPartCors } from "./helpers/import-part-cors";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { waitForMotionToEnd } from "./helpers/overlay";
import { csv, manyPeople, serveImports } from "./helpers/people-import";
import type { ServedImports } from "./helpers/people-import";
import { TENANTS, tenantPath } from "./helpers/tenant-address";

const expect = baseExpect.configure({ timeout: 90_000 });

const IMPORTS = tenantPath(TENANTS.demo, "/data-tools/imports");
const FILE_NAME = "Familie Müller, Spring.csv";

let served: ServedImports | undefined;

const imports = (): ServedImports => {
  if (served === undefined) {
    throw new Error("The imports are not served.");
  }

  return served;
};

function baseURL(): string {
  const url = test.info().project.use.baseURL;

  if (url === undefined) {
    throw new Error("The project has no base URL.");
  }

  return url;
}

test.beforeEach(async ({ context, page }) => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  await hideNextDevOverlay(context);
  await openAs(page, baseURL(), "manage");
  served = await serveImports(page, baseURL(), "manage");
});

test.afterEach(async () => {
  await served?.close();
  served = undefined;
});

const leavesOut =
  (
    name: string,
    others: ServedImports["answers"]["match"],
  ): NonNullable<ServedImports["answers"]["match"]> =>
  (person) =>
    person.values.some(({ value }) => value === name)
      ? { match: "left_out" }
      : (others?.(person) ?? { match: "none" });

const refusesNew =
  (name: string): NonNullable<ServedImports["answers"]["next"]> =>
  ({ values }) =>
    values.some(({ value }) => value === name)
      ? { outcome: "refused", code: "owner_refused" }
      : undefined;

const refusesFillIn: NonNullable<ServedImports["crm"]["hooks"]["answer"]> = ({
  port,
}) =>
  port === "fillInPerson"
    ? { outcome: "refused", code: "changed_since_check" }
    : undefined;

function opensEverybody({ answers, crm }: ServedImports) {
  const { sight } = answers;

  answers.sight = (id, viewer) => {
    const seen = sight?.(id, viewer);

    return seen?.sight === "seen"
      ? {
          ...seen,
          label:
            crm.personOf(id).fields.get("first_name")?.value ?? "Known in Asym",
          restricted: false,
        }
      : { sight: "hidden" };
  };
}

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const statusBadge = (page: Page) =>
  page.locator('[data-slot="badge"][data-status]');

const step = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Steps of this import" })
    .getByRole("listitem")
    .filter({
      has: page.getByRole("button", { name: new RegExp(`^${name}`) }),
    });

const REVIEWED = [
  "Fresh",
  "Same",
  "Filled",
  "Edited",
  "Mailbox",
  "Taken",
  "Taken",
  "Loose",
  "Held",
  "Gone",
] as const;

const FLAGGED_ONE = "1Needs attention";

const counted = (page: Page, name: string) =>
  page
    .locator('[data-slot="metric-card"]')
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator('[data-slot="card-title"]');

const groupCount = (page: Page, name: string) =>
  page
    .getByRole("region", { name: "What this import will do" })
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });

async function pressUntil(
  page: Page,
  key: string,
  arrived: () => Promise<boolean>,
  steps: number,
) {
  for (let pressed = 0; pressed < steps; pressed += 1) {
    if (await arrived()) {
      return;
    }

    await page.keyboard.press(key);
  }
}

const hasFocus = async (target: Locator) =>
  await target.evaluate((node) => node === document.activeElement);

async function tabTo(page: Page, target: Locator, steps = 90) {
  await expect(target).toBeVisible();
  await pressUntil(page, "Tab", async () => await hasFocus(target), steps);
  await expect(target).toBeFocused();
}

async function press(page: Page, target: Locator, key = "Enter") {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

async function check(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  await waitForMotionToEnd(page.locator("main"));

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .analyze();

  expect(
    violations.filter(
      ({ impact }) => impact === "serious" || impact === "critical",
    ),
  ).toEqual([]);
}

async function checkEachWidth(page: Page, given: number) {
  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await check(page);
  }

  await page.setViewportSize({ width: 1280, height: 800 });

  const root = page.locator("html");
  await root.evaluate((html) => {
    html.style.fontSize = "200%";
  });
  await check(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await check(page);
  await root.evaluate((html) => {
    html.style.fontSize = "";
  });
  await page.setViewportSize({ width: given, height: 800 });
}

async function picture(page: Page, name: string) {
  const root = page.locator("html");
  await page.mouse.move(0, 0);

  const take = async (size: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await root.evaluate((html, dark) => {
        html.classList.toggle("dark", dark);
      }, colorScheme === "dark");
      await check(page);

      const path = test.info().outputPath(`${name}-${size}-${colorScheme}.png`);
      await page.screenshot({ path, fullPage: true });
      await test.info().attach(name, { path, contentType: "image/png" });
    }
  };

  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await take(`${width}`);
  }

  await root.evaluate((html) => {
    html.style.fontSize = "200%";
  });

  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await take(`${width}-large-text`);
  }

  await root.evaluate((html) => {
    html.style.fontSize = "";
    html.classList.remove("dark");
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

const input = (page: Page) => page.locator('input[type="file"]');

async function startImport(page: Page) {
  await page.goto(IMPORTS);
  await page.getByRole("link", { name: "New import" }).click();
  await page.getByRole("radio", { name: "People import" }).click();
  await button(page, "Start this import").click();
  await expect(heading(page, "Choose your file")).toBeVisible();
}

async function giveFile(page: Page, name: string, content: string) {
  await page.locator('input[type="file"]').setInputFiles(csv(name, content));
  await expect(heading(page, "Which row names your columns?")).toBeVisible();
}

const beforeNext = (page: Page) =>
  page.getByRole("region", { name: "Before you can go on" });

const cards = (page: Page) => page.locator("[data-column]");

const column = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true });

const REASON = "No field in Asym fits";

async function pressRadio(page: Page, radio: Locator) {
  const focused = radio
    .locator('xpath=ancestor::*[@role="radiogroup"][1]')
    .locator(":focus");

  await expect(radio).toBeVisible();
  await pressUntil(page, "Tab", async () => (await focused.count()) > 0, 90);
  await pressUntil(page, "ArrowDown", async () => await hasFocus(radio), 9);
  await expect(radio).toBeFocused();
  await page.keyboard.press("Space");
  await expect(radio).toBeChecked();
}

async function leaveOutWithKeyboard(page: Page, name: string) {
  const card = column(page, name);

  await pressRadio(page, card.getByRole("radio", { name: "Leave out" }));
  await pressRadio(page, card.getByRole("radio", { name: REASON }));
}

async function leaveOutTheRest(page: Page) {
  for (const each of await cards(page).all()) {
    if ((await each.getByRole("radio", { checked: true }).count()) === 0) {
      await each.getByRole("radio", { name: "Leave out" }).click();
      await each.getByRole("radio", { name: REASON }).click();
    }
  }
}

async function chooseColumns(page: Page, row = "Row 1") {
  await page.getByRole("radio", { name: row, exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();

  for (const use of await page.getByRole("radio", { name: /^Use as/ }).all()) {
    await use.click();
  }

  await leaveOutTheRest(page);
}

async function confirmEach(page: Page, row = "Row 1") {
  await chooseColumns(page, row);
  await button(page, "Check the rows").click();
  await expect(heading(page, "Review and import")).toBeFocused();
}

for (const width of [1280, 390]) {
  test(`offers only this source's remembered columns for keyboard confirmation at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 820 });
    imports().offer(FIELDS);
    const csvFile = "Name,Contact ID\nAna,one";
    await startImport(page);
    await giveFile(page, "members.csv", csvFile);
    await chooseColumns(page);
    await page
      .getByRole("textbox", { name: "Name of the system" })
      .fill("North list");
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await startImport(page);
    await giveFile(page, "more.csv", csvFile.replace("one", "two"));
    await page.getByRole("radio", { name: "Row 1", exact: true }).click();
    await button(page, "Use this row").click();
    await expect(heading(page, "Confirm your columns")).toBeFocused();
    const labels = page.getByText("Remembered", { exact: true });
    await expect(labels).toHaveCount(0);
    await press(
      page,
      page.getByText("Remember matches by source", { exact: true }),
    );
    await press(page, page.getByRole("radio", { name: "North list" }), "Space");
    await expect(labels).toHaveCount(2);
    await expect(
      page.getByRole("radio", { name: /^Use as/, checked: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect(labels).toHaveCount(2);
    await check(page);
    await press(page, button(page, "Confirm remembered matches"));
    await expect(heading(page, "Review and import")).toBeFocused();
  });
}

function offerFrequency(label = "Monthly") {
  imports().offer([
    ...FIELDS,
    {
      key: "frequency",
      label: "Frequency",
      kind: "option",
      required: false,
      cardinality: "single",
      options: {
        allowsOpenValues: true,
        choices: [
          { id: "freq_m", label },
          { id: "freq_q", label: "Quarterly" },
        ],
      },
    },
  ]);
}

async function chooseFrequency(page: Page) {
  offerFrequency();
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    "Name,Frequency\nAna,Every month\nBen,EVERY-MONTH\nCy,Other",
  );
  await chooseColumns(page);
  await button(page, "Check the rows").click();
  await expect(heading(page, "Match your values")).toBeFocused();
}

test("reuses a renamed option by ID and still asks about an unmatched column", async ({
  page,
}) => {
  test.setTimeout(180_000);
  offerFrequency();
  const file = "Name,Frequency,Other notes\nAna,Every month,One\nBen,Other,Two";

  const openSource = async () =>
    await press(
      page,
      page.getByText("Remember matches by source", { exact: true }),
    );

  await startImport(page);
  await giveFile(page, "first.csv", file);
  await chooseColumns(page);
  await openSource();
  await page
    .getByRole("textbox", { name: "Name of the system" })
    .fill("South list");
  await press(page, button(page, "Check the rows"));
  await expect(heading(page, "Match your values")).toBeFocused();

  const choice = page.getByRole("combobox", {
    name: "Match Every month in Frequency",
  });

  await press(page, choice);
  await page.keyboard.press("m");
  await page.keyboard.press("Enter");
  await expect(choice).toContainText("Monthly");
  await expect(choice).toBeFocused();
  offerFrequency("Each month");
  await startImport(page);
  await giveFile(
    page,
    "second.csv",
    file.replace("Every month", "EVERY-MONTH"),
  );
  await page.getByRole("radio", { name: "Row 1", exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();
  await openSource();
  await press(page, page.getByRole("radio", { name: "South list" }), "Space");
  await expect(page.getByText("Remembered", { exact: true })).toHaveCount(2);
  await press(page, button(page, "Confirm remembered matches"));
  await expect(beforeNext(page)).toBeVisible();
  await leaveOutWithKeyboard(page, "Other notes");
  await press(page, button(page, "Check the rows"));
  await expect(heading(page, "Match your values")).toBeFocused();
  await expect(
    page.getByRole("combobox", { name: "Match EVERY-MONTH in Frequency" }),
  ).toContainText("Each month");
  expect(askedFor("PATCH values")).toBe(1);
  expect(imports().failures).toEqual([]);
});

test("retries Values without changing the draft after a read fails", async ({
  page,
}) => {
  const address = "**/imports/*/values?*";
  await page.route(
    address,
    async (route) => await route.fulfill({ status: 503, json: {} }),
  );
  await chooseFrequency(page);

  const retry = button(page, "Try again");
  await expect(retry).toBeVisible({ timeout: 15_000 });
  await page.unroute(address);
  await press(page, retry);
  await expect(
    page.getByRole("combobox", { name: "Match Every month in Frequency" }),
  ).toBeVisible({ timeout: 10_000 });
  expect(askedFor("PATCH values")).toBe(0);
  expect(askedFor("GET values")).toBeGreaterThan(0);
  expect(imports().failures).toEqual([]);
});

for (const width of [390, 768, 1280]) {
  test(`matches code values with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(200_000);
    await page.setViewportSize({ width, height: 830 });
    await chooseFrequency(page);
    await expect(
      page.getByText("Every month", { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText("EVERY-MONTH", { exact: true })).toHaveCount(0);

    const choice = (source: string) =>
      page.getByRole("combobox", {
        name: `Match ${source} in Frequency`,
        exact: true,
      });

    const countInTable = page
      .getByRole("row")
      .filter({ hasText: "Every month" })
      .getByRole("cell", { name: "2", exact: true });

    await expect(
      page.getByText("2 rows", { exact: true }).or(countInTable),
    ).toBeVisible();

    await expect(choice("Every month")).toBeVisible();
    await check(page);
    await press(page, choice("Every month"));
    await page.keyboard.press("m");
    await page.keyboard.press("Enter");
    await expect(choice("Every month")).toContainText("Monthly");
    await expect(choice("Every month")).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: "Your choices are saved." }),
    ).toBeVisible();
    await page.reload();
    await expect(choice("Every month")).toContainText("Monthly");
    await press(page, choice("Other"));
    await page.keyboard.press("l");
    await page.keyboard.press("Enter");
    await expect(choice("Other")).toContainText("Leave out");
    await expect(page.getByText("freq_m")).toHaveCount(0);
    await check(page);
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(groupCount(page, "New")).toHaveText("New3");
    await expect(groupCount(page, "Needs fixing")).toHaveText("Needs fixing0");
    expect(
      imports().asked.filter((name) => name === "PATCH values"),
    ).toHaveLength(2);
    expect(imports().failures).toEqual([]);
  });

  test(`discards a draft with the keyboard at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 830 });
    await startImport(page);

    const opener = page
      .getByRole("main")
      .getByRole("button", { name: "Discard draft", exact: true });

    await expect(opener).toBeVisible();
    await expect(page.getByText(/^Discard date:/)).toHaveCount(0);
    await press(page, opener);

    const dialog = page.getByRole("alertdialog", {
      name: "Discard this draft?",
    });

    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/cannot reopen/)).toBeVisible();
    await expect(button(page, "Keep draft")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    expect(imports().asked).not.toContain("POST discard");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath(`discard-${width}.png`),
    });
    await press(page, dialog.getByRole("button", { name: "Discard draft" }));
    await expect(heading(page, "Draft discarded")).toBeFocused();
    await expect(opener).toHaveCount(0);
    await expect(button(page, "Choose a file")).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Steps of this import" }),
    ).toHaveCount(0);
    await expect(page.getByText(/Discarded the draft/)).toBeVisible();
    expect(
      imports().asked.filter((call) => call === "POST discard"),
    ).toHaveLength(1);
    await check(page);
    await page.screenshot({
      path: test.info().outputPath(`closed-${width}.png`),
      fullPage: true,
    });
    await page.reload();
    await expect(heading(page, "Draft discarded")).toBeVisible();
    await expect(opener).toHaveCount(0);
  });
}

for (const width of [1280, 320]) {
  test(`walks from the file to the result with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    await page.goto(IMPORTS);
    await press(page, page.getByRole("link", { name: "New import" }));
    await expect(heading(page, "New import")).toBeVisible();
    await press(page, button(page, "Start this import"));
    await expect(
      page.getByText("Choose what you want to import.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(1);
    expect(
      await page
        .getByText(/gives nobody access\.$/)
        .evaluate((hint) => hint.scrollHeight - hint.clientHeight),
    ).toBeLessThanOrEqual(0);
    await expect(page.getByRole("radio")).toBeFocused();
    await check(page);
    await page.keyboard.press("Space");
    await press(page, button(page, "Start this import"));

    await expect(heading(page, "Choose your file")).toBeVisible();
    await expect(step(page, "File")).toContainText("To do");
    await expect(step(page, "Columns")).toContainText(
      "First confirm the row that names your columns.",
    );
    const address = page.url();
    await check(page);

    await tabTo(page, button(page, "Choose a file"));
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(csv(FILE_NAME, FILE));

    await expect(heading(page, "Which row names your columns?")).toBeFocused();
    await expect(page.getByText(FILE_NAME)).toBeVisible();
    await check(page);
    await tabTo(page, page.getByRole("radio", { name: "Row 1", exact: true }));
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("radio", { name: "Row 2", exact: true }),
    ).toBeChecked();
    await press(page, button(page, "Use this row"));

    await expect(heading(page, "Confirm your columns")).toBeFocused();
    await expect(column(page, "Shoe size")).toBeVisible();
    await expect(beforeNext(page)).toContainText("Shoe size");
    await check(page);
    await press(page, button(page, "Check the rows"));
    await expect(page.getByText("Confirm each column first.")).toBeVisible();

    for (const field of ["First name", "Last name", "Email"]) {
      await press(
        page,
        page.getByRole("radio", { name: `Use as ${field}` }),
        "Space",
      );
    }

    await leaveOutWithKeyboard(page, "Shoe size");
    await expect(beforeNext(page)).toHaveCount(0);
    await press(page, button(page, "Check the rows"));

    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(groupCount(page, "New")).toHaveText("New3");
    await expect(groupCount(page, "Needs fixing")).toHaveText("Needs fixing0");
    await expect(
      page
        .getByRole("region", { name: "What this import will do" })
        .getByRole("paragraph"),
    ).toHaveText("Rows in your file3");
    await check(page);
    await expect(page.getByRole("button", { name: /^Values / })).toHaveCount(0);
    expect(imports().asked).not.toContain("GET values");
    await press(page, button(page, "Add 3 people"));

    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await expect(
      page.getByText("Saving 0 of 3 rows", { exact: true }),
    ).toBeVisible();
    await expect(button(page, "Add 3 people")).toHaveCount(0);
    await expect(heading(page, "Review and import")).toBeFocused();
    expect(page.url()).toBe(address);
    await check(page);

    imports().refuseNext("changed_since_check");
    await imports().finish();

    await expect(
      page.getByText("3 of 3 rows finished", { exact: true }),
    ).toBeVisible();
    await expect(counted(page, "Added")).toHaveText("2");
    await expect(counted(page, "Not added")).toHaveText(FLAGGED_ONE);
    await expect(page.getByRole("status").getByText(/3 of 3/)).toHaveCount(1);
    await expect(
      page.getByRole("list", { name: "Not added" }).getByRole("listitem"),
    ).toContainText(
      "Something changed after the check, so this row wasn't added.",
    );
    await press(page, button(page, "Show each row"));
    await expect(
      page
        .getByRole("list", { name: "Added", exact: true })
        .getByRole("listitem"),
    ).toHaveCount(2);
    await check(page);
    expect(page.url()).toBe(address);

    expect(await imports().askedWithin(6000)).toEqual([]);
    expect(imports().failures).toEqual([]);
  });
}

for (const width of [1280, 320]) {
  test(`decides the rows of a review with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    const addresses: string[] = [];
    page.on("request", (request) => {
      addresses.push(request.url());
    });
    knownPeople(imports());
    imports().holdChecks();
    await startImport(page);
    await giveFile(page, "people.csv", fileOf(REVIEWED));
    await chooseColumns(page);
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(
      page.getByText(/^This check hasn't started yet\./),
    ).toBeVisible();
    await check(page);
    await page.reload();
    await expect(
      page.getByText(/^This check hasn't started yet\./),
    ).toBeVisible();
    await imports().finishChecks();

    await expect(groupCount(page, "Needs your decision")).toHaveText(
      "Needs your decision4",
    );
    await expect(page.getByRole("button", { name: /^Add / })).toHaveCount(0);
    await check(page);
    await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
    await expect(heading(page, "Will be filled in")).toBeFocused();
    await expect(page.getByText("result@asym.example.org")).toBeVisible();
    await checkEachWidth(page, width);

    await press(page, page.getByRole("link", { name: /^Held for review/ }));
    await expect(heading(page, "Held for review")).toBeFocused();

    const held = page
      .getByRole("list", { name: "Held for review" })
      .getByRole("listitem");

    await expect(held).toHaveCount(1);
    await expect(held).toContainText("held10x@file.example.org");
    await expect(
      held.getByText(
        "Held for review: someone who can see the matching records will review these rows. Nothing has changed for them.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(held).not.toContainText("In Asym");
    await expect(held.getByRole("button")).toHaveCount(0);
    await checkEachWidth(page, width);

    await press(
      page,
      page.getByRole("link", { name: "4 rows need your decision" }),
    );
    await expect(heading(page, "Needs your decision")).toBeFocused();
    await expect(page.getByText("4 rows shown.").first()).toBeVisible();
    await checkEachWidth(page, width);
    await page.goBack();
    await expect(heading(page, "Held for review")).toBeVisible();
    await page.goForward();
    await expect(heading(page, "Needs your decision")).toBeVisible();
    expect(page.url()).toContain("group=needs_decision");
    await page.reload();
    await expect(heading(page, "Needs your decision")).toBeVisible();

    await press(
      page,
      page.getByRole("button", { name: "Add as a new person: 2 rows" }),
    );
    const question = page.getByRole("alertdialog", { name: "Decide 2 rows?" });
    await expect(question).toBeVisible();
    await press(
      page,
      question.getByRole("button", { name: "Add as a new person" }),
    );
    await expect(page.getByText("2 rows decided.").first()).toBeVisible();
    await expect(heading(page, "Row 6")).toBeFocused();

    const choice = (row: number, name: string) =>
      page
        .getByRole("group", { name: `Your decision: Row ${row}` })
        .getByRole("button", { name });

    await press(page, choice(6, "Use the person in Asym"));
    await expect(heading(page, "Row 9")).toBeFocused();
    await press(page, choice(9, "Leave out"));
    await expect(heading(page, "Needs your decision")).toBeFocused();
    await expect(groupCount(page, "New")).toHaveText("New3");
    await expect(button(page, "Add 3 people and update 2")).toBeVisible();

    await tabTo(page, page.getByRole("link", { name: /^New/ }));
    await page.keyboard.press("Enter");
    await expect(heading(page, "New")).toBeFocused();
    await tabTo(page, page.getByRole("textbox", { name: "Search these rows" }));
    await page.keyboard.type("Taken7");
    await expect(page.getByText("1 row shown.").first()).toBeVisible();
    expect([page.url(), ...addresses].join("\n")).not.toMatch(/taken7/iu);
    expect(addresses.some((address) => address.includes("/rows?"))).toBe(true);
    await expect(heading(page, "Row 7")).toBeVisible();
    await expect(
      page.getByText("Decision: Add as a new person", { exact: true }),
    ).toBeVisible();
    await expect(heading(page, "Changes")).toHaveCount(0);
    await expect(page.getByText("result@asym.example.org")).toHaveCount(0);
    await check(page);
    await tabTo(page, button(page, "Add 3 people and update 2"));
    await page.keyboard.press("Enter");
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(counted(page, "Added")).toHaveText("3");
    await expect(counted(page, "Filled in")).toHaveText("2");
    await expect(counted(page, "Changed in Asym since: kept")).toHaveText("1");
    await expect(
      page.getByText("5 of 5 rows finished", { exact: true }),
    ).toBeVisible();
    await expect(counted(page, "Still to do")).toHaveCount(0);

    const others = page.getByRole("region", {
      name: "Rows this import didn't add or change",
    });

    await expect(others.getByRole("listitem")).toHaveText([
      "No change1",
      "Left out2",
      /^Held for review1These rows can be reviewed until .+\. Rows that are still held then are left out\.$/,
    ]);
    await others.scrollIntoViewIfNeeded();
    await check(page);
    expect(imports().failures).toEqual([]);
  });
}

function peopleWithTwoMatchesForBen() {
  const people = peopleInAsym(imports());
  people.know("Ana");
  const first = people.know("Benedict");
  const second = people.know("Bennet");
  const { answers } = imports();
  const { match, sight } = answers;
  answers.sight = (id, viewer) => {
    const seen = sight?.(id, viewer);

    return seen?.sight === "seen" && (id === first || id === second)
      ? { ...seen, label: id === first ? "Benedict" : "Bennet" }
      : (seen ?? { sight: "hidden" });
  };

  answers.match = (person) =>
    person.row === 3
      ? {
          match: "uncertain",
          reason: "uncertain_match",
          record: { id: first, revision: "r1" },
          fitted: [first, second].map((id) => ({ id, revision: "r1" })),
        }
      : (match?.(person) ?? { match: "none" });

  return people;
}

test("chooses the second person with the keyboard at 320 px and hides both names", async ({
  page,
}) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 320, height: 800 });
  peopleWithTwoMatchesForBen();
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([
      { first_name: "Ana", employer: "North" },
      { first_name: "Ben", employer: "West" },
    ]).file,
  );
  await chooseColumns(page);
  await press(page, button(page, "Check the rows"));
  await press(page, page.getByRole("link", { name: /^Needs your decision/ }));
  const hide = page.getByRole("switch", { name: "Hide values" });
  const choose = button(page, "Use the person in Asym");
  await expect(choose).toHaveAttribute("aria-disabled", "true");
  await press(page, hide, "Space");
  await expect(
    page.getByRole("radiogroup", { name: /Choose a person/ }),
  ).toHaveCount(0);
  await expect(choose).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/Benedict|Bennet/);
  await press(page, hide, "Space");
  await pressRadio(
    page,
    page.getByRole("radio", { name: "Bennet", exact: true }),
  );
  await check(page);
  await press(page, choose);
  await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
  await expect(
    page.getByRole("radio", { name: "Bennet", exact: true }),
  ).toBeChecked();
  await check(page);
  expect(imports().failures).toEqual([]);
});

test("reviews a repeated source ID and a decided New row on a phone", async ({
  page,
}) => {
  test.setTimeout(360_000);
  await page.setViewportSize({ width: 320, height: 800 });
  const people = peopleWithTwoMatchesForBen();
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([
      { first_name: "Ana", donor: "D-1", no_mail: "yes" },
      { first_name: "Ben", donor: "D-1", no_mail: "yes" },
      { first_name: "Cy", donor: "", no_mail: "no" },
    ]).file,
  );
  await chooseColumns(page);
  await page
    .getByRole("textbox", { name: "Name of the system" })
    .fill("SiteStacker");
  await button(page, "Check the rows").click();
  await page.getByRole("link", { name: /^Needs your decision/ }).click();
  await pressRadio(
    page,
    page.getByRole("radio", { name: "Benedict", exact: true }),
  );
  await expect(heading(page, "If you use the person in Asym")).toBeVisible();
  await button(page, "Add as a new person").click();
  await expect(
    page.getByText("The same source ID is used for different people."),
  ).toBeVisible();
  await expect(button(page, "Add 2 people and update 1")).toHaveCount(0);
  await page.getByRole("link", { name: /^New/ }).click();

  const decision = page.getByText("Decision: Add as a new person", {
    exact: true,
  });

  await expect(decision).toBeVisible();
  await expect(heading(page, "Changes")).toHaveCount(0);
  await expect(page.getByText("2 people in Asym fit this row.")).toBeVisible();
  await check(page);

  imports().answers.mayEdit = (field) => field !== "donor";
  people.hide("Bennet");
  await page.reload();
  await expect(decision).toBeVisible();
  await expect(
    page.getByText("This row won't be written. Ask someone else to review it."),
  ).toBeVisible();
  await expect(page.getByText(/fit this row/)).toHaveCount(0);
  await expect(heading(page, "Changes")).toHaveCount(0);
  await expect(
    button(page, "Add or update people you can access"),
  ).toBeVisible();
  await check(page);
  expect(imports().failures).toEqual([]);
});

function sharedMailboxes(servedImport: ServedImports) {
  knownPeople(servedImport);
  servedImport.answers.validate = ({ separateFrom = [] }) => ({
    outcome: "accepted",
    changes: [],
    ...(separateFrom.length > 0 && { leftOut: ["email"] }),
  });
}

test("explains the shared email before changing either earlier decision to Add", async ({
  page,
}) => {
  test.setTimeout(360_000);
  sharedMailboxes(imports());
  await startImport(page);
  await giveFile(page, "people.csv", fileOf(["Mailbox", "Mailbox"]));
  await confirmEach(page);
  await press(page, page.getByRole("link", { name: /^Needs your decision/ }));

  const cases = [
    [2, "Leave out", /^Left out/],
    [3, "Use the person in Asym", /^No change/],
  ] as const;

  for (const [row, name] of cases) {
    const group = page.getByRole("group", {
      name: `Your decision: Row ${row}`,
    });

    await press(page, group.getByRole("button", { name }));
    await expect(heading(page, `Row ${row}`)).toHaveCount(0);
  }

  const warning =
    "If you add this person as new, the email address stays with the person who has it now.";

  for (const [row, name, label] of cases) {
    await press(page, page.getByRole("link", { name: label }));
    await expect(page.getByText(`Decision: ${name}`)).toBeVisible();
    await expect(page.getByText(warning)).toBeVisible();
    await expect(page.getByText(/This person is added without it/)).toHaveCount(
      0,
    );

    const add = page
      .getByRole("group", { name: `Change this decision: Row ${row}` })
      .getByRole("button", { name: "Add as a new person" });

    await expect(add).toHaveAccessibleDescription(warning);
    await press(page, add);
    await expect(heading(page, `Row ${row}`)).toHaveCount(0);
  }

  await press(page, page.getByRole("link", { name: /^New/ }));
  await expect(page.getByText("Decision: Add as a new person")).toHaveCount(2);
  await expect(page.getByText(warning)).toHaveCount(0);
  await expect(
    page.getByText(
      "The email address stays with the person who has it now. This person is added without it.",
    ),
  ).toHaveCount(2);
  await check(page);
});

test("reviews with values hidden, beside a person nobody may open, and after a colleague's new check", async ({
  page,
}) => {
  test.setTimeout(360_000);
  const people = knownPeople(imports());
  await startImport(page);
  await giveFile(page, "people.csv", fileOf(REVIEWED));
  await confirmEach(page);
  await expect(
    page.getByRole("link", { name: "4 rows need your decision" }),
  ).toBeVisible();
  people.hide("Taken8x");
  await page.getByRole("switch", { name: "Hide values" }).click();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(groupCount(page, "Held for review")).toHaveText(
    "Held for review1",
  );
  people.hide("Taken8x");
  await page.getByRole("link", { name: "4 rows need your decision" }).click();
  await expect(heading(page, "Needs your decision")).toBeFocused();
  await expect(heading(page, "Row 7")).toBeVisible();
  await expect(heading(page, "Row 8")).toHaveCount(0);
  await expect(
    page.getByText("1 more row needs somebody who can open this person."),
  ).toBeVisible();
  await expect(page.getByText(/^You can't search while/)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);

  const shown = await page.content();

  for (const value of [
    "file.example.org",
    "asym.example.org",
    "Taken",
    "Reyes",
  ]) {
    expect(shown).not.toContain(value);
  }

  await check(page);
  await press(
    page,
    page
      .getByRole("group", { name: "Your decision: Row 6" })
      .getByRole("button", { name: "Leave out" }),
  );
  await expect(heading(page, "Row 7")).toBeFocused();
  await expect(groupCount(page, "Left out")).toHaveText("Left out2");

  const importId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await imports().checkAgain(importId);
  await press(
    page,
    page
      .getByRole("group", { name: "Your decision: Row 7" })
      .getByRole("button", { name: "Leave out" }),
  );
  await expect(heading(page, "Review and import")).toBeFocused();
  await expect(
    page
      .getByText("Your file was checked again. Look at the new numbers first.")
      .first(),
  ).toBeVisible();
  await expect(heading(page, "Needs your decision")).toHaveCount(0);
  await expect(groupCount(page, "Held for review")).toHaveText(
    "Held for review2",
  );
  expect(new URL(page.url()).search).toBe("");
  await check(page);
  expect(imports().failures).toEqual([]);
});

for (const width of [1280, 320]) {
  test(`adds to people in Asym, and asks where their addresses come from, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    const people = peopleInAsym(imports());
    const ana = people.know("Ana", { phone: "555-0100" });
    people.know("Ben");
    people.askNoContact("Ben");

    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      addressFile([
        { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        { first_name: "Ben", street: "New Street 1" },
        { first_name: "Cy", employer: "Northside", phone: "555-0101" },
      ]).file,
    );
    await chooseColumns(page);
    await press(page, button(page, "Check the rows"));

    const country = page.getByRole("combobox", {
      name: /^Country of these phone numbers/,
    });

    await expect(country).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.type("United States");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(country).toContainText("United States");
    await press(page, button(page, "Check the rows"));

    const question = page.getByRole("radiogroup", {
      name: "Do these addresses come from a change-of-address service?",
    });

    await expect(question.getByRole("radio").first()).toBeFocused();
    await expect(question.getByRole("radio", { checked: true })).toHaveCount(0);
    await checkEachWidth(page, width);
    await page.keyboard.press("ArrowDown");
    await expect(question.getByRole("radio").last()).toBeChecked();
    await press(page, button(page, "Check the rows"));

    await expect(heading(page, "Review and import")).toBeFocused();
    await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
    await expect(
      page.getByText("Will be added beside what is in Asym now."),
    ).toBeVisible();
    await expect(
      page.getByText(/^This person asked not to be contacted\./),
    ).toBeVisible();
    await checkEachWidth(page, width);

    imports().crm.edit(ana, "employer", "Staff entry");
    await press(page, button(page, "Add 1 person and update 2"));
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();

    await expect(
      page.getByText("3 of 3 rows finished", { exact: true }),
    ).toBeVisible();
    await expect(counted(page, "Added")).toHaveText("1");
    await expect(counted(page, "Filled in")).toHaveText("1");
    await expect(counted(page, "Changed in Asym since: kept")).toHaveText("1");
    await checkEachWidth(page, width);
    expect(imports().crm.outbox).toEqual([]);
    expect(imports().failures).toEqual([]);
  });
}

const FIRST_PERSON = "Grace Field";

const changedByMaria = (page: Page) =>
  page.getByText(
    /^Maria Lopez changed this (?:at 16:00|on 1 May 2027, 16:00 Indochina Time)\.$/,
  );

const SECOND_PERSON = "Maria Lopez";

for (const width of [1280, 390]) {
  test(`#2575 fills in only what is empty, or ignores a column, with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width, height: 800 });
    const people = peopleInAsym(imports());
    const ana = people.know("Ana", { employer: "Staff entry" });
    const ben = people.know("Ben");

    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      addressFile([
        {
          first_name: "Ana",
          employer: "Northside",
          tag: "Spring",
          no_mail: "",
        },
        { first_name: "Ben", employer: "Northside", tag: "", no_mail: "" },
        { first_name: "Cy", employer: "Southside", tag: "", no_mail: "yes" },
      ]).file,
    );
    await confirmEach(page);

    const columns = page.getByRole("region", {
      name: "What we do with each column",
    });

    const choiceFor = (name: string, mode: string) =>
      columns
        .getByRole("radiogroup", { name, exact: true })
        .getByRole("radio", { name: mode, exact: true });

    const employer = "Employer Use as Employer";
    const tag = "Tag Use as Tag";
    const start = "Add 1 person and update 2";

    await expect(columns.getByRole("radiogroup")).toHaveCount(2);
    await expect(choiceFor(employer, "Fill empty only")).toBeChecked();
    await expect(choiceFor(tag, "Fill empty only")).toBeChecked();
    await expect(
      columns.getByText("A restriction in your file is always used."),
    ).toBeVisible();
    await expect(
      columns.getByText(
        "Every new person needs this field, so it's always used.",
      ),
    ).toBeVisible();
    await expect(button(page, start)).toBeVisible();
    await picture(page, "modes");
    await page.setViewportSize({ width, height: 800 });

    await pressRadio(page, choiceFor(employer, "Ignore"));
    await expect(
      page.getByText(
        "Something changed since the last check. Check the rows again to see the new numbers.",
      ),
    ).toBeVisible();
    await expect(choiceFor(employer, "Ignore")).toBeFocused();
    await expect(choiceFor(employer, "Ignore")).toBeChecked();
    await expect(button(page, start)).toHaveCount(0);
    await picture(page, "mode-chosen");
    await page.setViewportSize({ width, height: 800 });

    await press(page, button(page, "Check the rows again"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(groupCount(page, "Will be filled in")).toContainText("1");
    await expect(groupCount(page, "No change")).toContainText("1");
    await press(page, page.getByRole("link", { name: /^New/ }));

    await expect(page.getByRole("heading", { name: "Row 4" })).toBeVisible();
    await expect(page.getByText("Southside")).toHaveCount(0);
    await checkEachWidth(page, width);

    await press(page, button(page, "Add 1 person and update 1"));
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(
      page.getByText("2 of 2 rows finished", { exact: true }),
    ).toBeVisible();

    const { crm } = imports();
    expect(crm.personOf(ana).fields.get("employer")?.value).toBe("Staff entry");
    expect(crm.personOf(ben).fields.get("employer")).toBeUndefined();
    expect(JSON.stringify(crm.asked)).not.toMatch(/Northside|Southside/u);
    expect(crm.outbox).toEqual([]);
    expect(imports().failures).toEqual([]);
  });
}

test("#2575 refuses a choice on an old page, keeps the colleague's choice and never offers one for a restriction", async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const own = imports();
  await own.seatAt(page, FIRST_PERSON);
  const people = peopleInAsym(own);
  people.know("Ana");

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([
      {
        first_name: "Ana",
        employer: "Northside",
        tag: "Spring",
        no_mail: "yes",
      },
    ]).file,
  );
  await confirmEach(page);

  const group = (name: string) =>
    page.getByRole("radiogroup", { name, exact: true });

  const employer = group("Employer Use as Employer");
  const tag = group("Tag Use as Tag");
  await expect(tag).toBeVisible();

  const context = await browser.newContext();

  try {
    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());

    const ignore = second
      .getByRole("radiogroup", {
        name: "Employer Use as Employer",
        exact: true,
      })
      .getByRole("radio", { name: "Ignore" });

    await ignore.click();
    await expect(ignore).toBeChecked();
    await expect(button(second, "Check the rows again")).toBeVisible();
  } finally {
    await context.close();
  }

  await tag.getByRole("radio", { name: "Ignore" }).click();
  await expect(changedByMaria(page)).toBeVisible();
  await expect(employer.getByRole("radio", { name: "Ignore" })).toBeChecked();
  await expect(
    tag.getByRole("radio", { name: "Fill empty only" }),
  ).toBeChecked();
  await expect(group("No mail Use as No mail")).toHaveCount(0);

  await tag.getByRole("radio", { name: "Ignore" }).click();
  await expect(tag.getByRole("radio", { name: "Ignore" })).toBeChecked();
  await button(page, "Check the rows again").click();
  await expect(groupCount(page, "Will be filled in")).toContainText("1");
  expect(imports().failures).toEqual([]);
});

const choiceForEmployer = (page: Page) =>
  page.getByRole("radiogroup", {
    name: "Employer Use as Employer",
    exact: true,
  });

const WARNS = /(?:^|\s)bg-warning(?:\s|$)/u;

const openAsAdmin = async (page: Page) => {
  await imports().seatAt(page, FIRST_PERSON);
  await imports().become("admin");
};

for (const width of [1280, 390]) {
  test(`#2575 replaces what is in Asym after a warning, with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width, height: 800 });
    await openAsAdmin(page);
    const people = peopleInAsym(imports());
    const ana = people.know("Ana", { employer: "Staff entry" });
    const ben = people.know("Ben");
    const dee = people.know("Dee", { employer: "Eastside" });

    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      addressFile([
        { first_name: "Ana", employer: "Northside", tag: "", no_mail: "" },
        { first_name: "Ben", employer: "Northside", tag: "", no_mail: "" },
        { first_name: "Cy", employer: "Southside", tag: "", no_mail: "yes" },
        { first_name: "Dee", employer: "", tag: "Spring", no_mail: "" },
      ]).file,
    );
    await confirmEach(page);

    const columns = page.getByRole("region", {
      name: "What we do with each column",
    });

    const employer = choiceForEmployer(page);
    const replace = employer.getByRole("radio", { name: "Replace" });
    const total = "1 existing value will change";

    await expect(employer.getByRole("radio")).toHaveCount(3);
    await expect(
      employer.getByRole("radio", { name: "Fill empty only" }),
    ).toBeChecked();
    await expect(columns.getByRole("radio", { name: "Replace" })).toHaveCount(
      2,
    );
    await expect(button(page, "Add 1 person and update 2")).not.toHaveClass(
      WARNS,
    );

    await pressRadio(page, replace);
    await expect(employer).toHaveAccessibleDescription(
      "The next check shows how many existing values will change.",
    );
    await expect(replace).toBeFocused();
    await expect(page.getByRole("button", { name: /^Add/ })).toHaveCount(0);
    await picture(page, "replace-chosen");
    await page.setViewportSize({ width, height: 800 });

    await press(page, button(page, "Check the rows again"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(employer).toHaveAccessibleDescription(total);
    await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
    await expect(heading(page, "Row 2")).toBeVisible();
    await expect(page.getByText("Replaces what is in Asym now.")).toHaveCount(
      1,
    );
    await picture(page, "replace-counted");
    await page.setViewportSize({ width, height: 800 });

    const start = button(page, `Add 1 person and update 3: ${total}`);

    await expect(start).toHaveClass(WARNS);
    await press(page, start);
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(
      page.getByText("4 of 4 rows finished", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("list", { name: "Who did what" })
        .getByText(`${FIRST_PERSON}: Confirmed the import with Replace`),
    ).toBeVisible();
    await checkEachWidth(page, width);

    const { crm, permissions } = imports();

    const employerOf = (person: string) =>
      crm.personOf(person).fields.get("employer")?.value;

    expect([ana, ben, dee].map((person) => employerOf(person))).toEqual([
      "Northside",
      "Northside",
      "Eastside",
    ]);
    expect(permissions.uses.map(({ key }) => key)).toEqual([
      "imports.replace_values",
    ]);
    expect(crm.outbox).toEqual([]);
    expect(imports().failures).toEqual([]);
  });
}

test("#2575 shows a colleague's Replace to a person who can only take it back", async ({
  browser,
  page,
}) => {
  test.setTimeout(480_000);
  const own = imports();
  await openAsAdmin(page);
  const people = peopleInAsym(own);
  const ana = people.know("Ana", { employer: "Staff entry" });

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([{ first_name: "Ana", employer: "Northside", tag: "Spring" }])
      .file,
  );
  await confirmEach(page);
  await choiceForEmployer(page).getByRole("radio", { name: "Replace" }).click();
  await button(page, "Check the rows again").click();

  const start = button(page, "Update 1 person: 1 existing value will change");
  await expect(start).toBeVisible();

  const context = await browser.newContext();

  try {
    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());

    const group = choiceForEmployer(second);
    const fillEmpty = group.getByRole("radio", { name: "Fill empty only" });

    await expect(group).toHaveAccessibleDescription(
      "Replace 1 existing value will change This column is set to Replace. You can change that, but you can't choose Replace yourself.",
    );
    await expect(group.getByRole("radio")).toHaveCount(2);
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(
      second.getByText("You don't have permission to replace existing values."),
    ).toBeVisible();
    await expect(second.getByRole("button", { name: /^Update/ })).toHaveCount(
      0,
    );
    await picture(second, "colleague-replace");

    await tabTo(second, fillEmpty);
    await second.keyboard.press("Space");
    await expect(fillEmpty).toBeChecked();
    await press(second, button(second, "Check the rows again"));
    await expect(button(second, "Update 1 person")).toBeVisible();
  } finally {
    await context.close();
  }

  await start.click();
  await expect(changedByMaria(page)).toBeVisible();
  await expect(
    choiceForEmployer(page).getByRole("radio", { name: "Fill empty only" }),
  ).toBeChecked();
  await expect(start).toHaveCount(0);
  expect(own.crm.personOf(ana).fields.get("employer")?.value).toBe(
    "Staff entry",
  );
  expect(own.crm.asked).toEqual([]);
  expect(own.failures).toEqual([]);
});

async function expectWholeWithLargeText(page: Page, dialog: Locator) {
  const root = page.locator("html");
  await page.setViewportSize({ width: 320, height: 800 });
  await root.evaluate((html) => {
    html.style.fontSize = "200%";
  });
  await waitForMotionToEnd(dialog);

  const place = await dialog.boundingBox();
  expect(place?.y).toBeGreaterThanOrEqual(0);
  expect((place?.y ?? 0) + (place?.height ?? 0)).toBeLessThanOrEqual(800);

  await root.evaluate((html) => {
    html.style.fontSize = "";
  });
}

const clearForEmployer = (page: Page, name: string) =>
  button(page, `${name} Employer Use as Employer`);

for (const width of [1280, 390]) {
  test(`#2575 clears what is in Asym after its own confirmation, with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width, height: 800 });
    await openAsAdmin(page);
    const people = peopleInAsym(imports());
    const ana = people.know("Ana", { employer: "Staff entry" });
    const ben = people.know("Ben");
    const dee = people.know("Dee", { employer: "Eastside" });

    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      addressFile([
        { first_name: "Ana", employer: "Northside", tag: "", no_mail: "" },
        {
          first_name: "Ben",
          employer: "Northside",
          tag: "Spring",
          no_mail: "",
        },
        { first_name: "Cy", employer: "Southside", tag: "", no_mail: "yes" },
        { first_name: "Dee", employer: "", tag: "", no_mail: "" },
      ]).file,
    );
    await confirmEach(page);

    const add = clearForEmployer(page, "Clear");
    const takeBack = clearForEmployer(page, "Don't clear");
    const confirm = clearForEmployer(page, "Clear 2 stored values");
    const question = page.getByRole("alertdialog");

    const start = button(
      page,
      "Add 1 person and update 3: 2 stored values will be cleared",
    );

    await expect(choiceForEmployer(page)).toBeVisible();
    await press(page, add);
    await expect(takeBack).toBeFocused();
    await expect(choiceForEmployer(page)).toHaveCount(0);
    await expect(
      page.getByText(
        "The next check shows how many stored values will be cleared.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Add/ })).toHaveCount(0);
    await picture(page, "clear-chosen");
    await page.setViewportSize({ width, height: 800 });

    await press(page, button(page, "Check the rows again"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(confirm).toBeVisible();
    await expect(page.getByText("A Clear isn't confirmed yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Add/ })).toHaveCount(0);
    await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
    await expect(heading(page, "Row 2")).toBeVisible();
    await expect(page.getByText("Not used").first()).toBeVisible();
    await expect(page.getByText("Removed").first()).toBeVisible();
    await picture(page, "clear-counted");
    await page.setViewportSize({ width, height: 800 });

    await press(page, confirm);
    await expect(question).toBeVisible();
    await expect(question).toHaveAccessibleDescription(
      "When this import starts, Employer is emptied for 2 people. A value that changed in Asym since the check stays.",
    );
    await expectWholeWithLargeText(page, question);
    await picture(page, "clear-question");
    await page.setViewportSize({ width, height: 800 });
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(confirm).toBeFocused();

    await page.keyboard.press("Enter");
    await press(page, button(page, "Clear 2 stored values"));
    await expect(question).toHaveCount(0);
    await expect(page.getByText("This Clear is confirmed.")).toBeVisible();
    await expect(takeBack).toBeFocused();
    await expect(start).toBeVisible();
    await expect(start).not.toHaveClass(WARNS);
    await picture(page, "clear-confirmed");
    await page.setViewportSize({ width, height: 800 });

    await press(page, start);
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(
      page.getByText("4 of 4 rows finished", { exact: true }),
    ).toBeVisible();

    await press(page, button(page, "Earlier steps"));

    const done = page.getByRole("region", { name: "Who did what" });

    for (const did of [
      "Added a Clear",
      "Confirmed a Clear",
      "Confirmed the import with Clear",
    ]) {
      await expect(done.getByText(`${FIRST_PERSON}: ${did}`)).toBeVisible();
    }

    await picture(page, "clear-done");

    const { crm, permissions } = imports();

    const employerOf = (person: string) =>
      crm.personOf(person).fields.get("employer")?.value;

    expect([ana, ben, dee].map((person) => employerOf(person))).toEqual([
      "",
      undefined,
      "",
    ]);
    expect(permissions.uses.map(({ key }) => key)).toEqual([
      "imports.clear_values",
    ]);
    expect(crm.outbox).toEqual([]);
    expect(imports().failures).toEqual([]);
  });
}

test("#2575 shows a colleague's Clear to a person who can only take it back", async ({
  browser,
  page,
}) => {
  test.setTimeout(480_000);
  const own = imports();
  await openAsAdmin(page);
  const ana = peopleInAsym(own).know("Ana", { employer: "Staff entry" });

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([{ first_name: "Ana", employer: "Northside", tag: "Spring" }])
      .file,
  );
  await confirmEach(page);
  await clearForEmployer(page, "Clear").click();
  await button(page, "Check the rows again").click();
  await clearForEmployer(page, "Clear 1 stored value").click();
  await button(page, "Clear 1 stored value").click();

  const start = button(page, "Update 1 person: 1 stored value will be cleared");
  await expect(start).toBeVisible();

  const context = await browser.newContext();

  try {
    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());

    const takeBack = clearForEmployer(second, "Don't clear");

    await expect(takeBack).toBeVisible();
    await expect(takeBack).toHaveAccessibleDescription(
      /1 stored value will be cleared/,
    );
    await expect(second.getByRole("button", { name: /^Clear/ })).toHaveCount(0);
    await expect(
      second.getByText("You don't have permission to clear stored values."),
    ).toBeVisible();
    await expect(second.getByRole("button", { name: /^Update/ })).toHaveCount(
      0,
    );
    await picture(second, "colleague-clear");

    await press(second, takeBack);
    await expect(
      choiceForEmployer(second).getByRole("radio", {
        name: "Fill empty only",
      }),
    ).toBeFocused();
    await expect(second.getByRole("button", { name: /^Clear/ })).toHaveCount(0);
    await press(second, button(second, "Check the rows again"));
    await expect(button(second, "Update 1 person")).toBeVisible();
  } finally {
    await context.close();
  }

  await start.click();
  await expect(changedByMaria(page)).toBeVisible();
  await expect(clearForEmployer(page, "Clear")).toBeVisible();
  await expect(start).toHaveCount(0);
  expect(own.crm.personOf(ana).fields.get("employer")?.value).toBe(
    "Staff entry",
  );
  expect(own.crm.asked).toEqual([]);
  expect(own.failures).toEqual([]);
});

test("#2575 refuses Replace after the right has ended, and keeps the focus in the choice", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openAsAdmin(page);
  peopleInAsym(imports()).know("Ana", { employer: "Staff entry" });

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    addressFile([{ first_name: "Ana", employer: "Northside", tag: "Spring" }])
      .file,
  );
  await confirmEach(page);

  const employer = choiceForEmployer(page);
  const fillEmpty = employer.getByRole("radio", { name: "Fill empty only" });

  await expect(employer.getByRole("radio")).toHaveCount(3);
  await imports().become("manage");
  await tabTo(page, fillEmpty);
  await page.keyboard.press("ArrowDown");

  await expect(
    page.getByText("You don't have permission to replace existing values."),
  ).toBeVisible();
  await expect(
    page.getByText("Ask a person who may replace values to do this."),
  ).toBeVisible();
  await expect(employer.getByRole("radio")).toHaveCount(2);
  await expect(fillEmpty).toBeChecked();
  await expect(fillEmpty).toBeFocused();
  await expect(button(page, "Update 1 person")).toBeVisible();
  await check(page);
  expect(imports().failures).toEqual([]);
});

const EVERY_QUESTION = [
  "Export of May,,,,",
  "First name,Donor ID,Opt-in date,Phone,Street",
  "Ana,00123,03/04/2019,555-0199,New Street 1",
  "Ben,00456,05/06/2020,555-0101,New Street 2",
].join("\n");

for (const width of [1280, 320]) {
  test(`asks one thing after the other about one file with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    peopleInAsym(imports());

    await startImport(page);
    await tabTo(page, button(page, "Choose a file"));
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(csv("people.csv", EVERY_QUESTION));

    await expect(heading(page, "Which row names your columns?")).toBeFocused();
    await tabTo(page, page.getByRole("radio", { name: "Row 1", exact: true }));
    await page.keyboard.press("ArrowDown");
    await press(page, button(page, "Use this row"));
    await expect(heading(page, "Confirm your columns")).toBeFocused();

    for (const field of [
      "First name",
      "Donor ID",
      "Opt-in date",
      "Phone",
      "Street",
    ]) {
      await press(
        page,
        page.getByRole("radio", { name: `Use as ${field}`, exact: true }),
        "Space",
      );
    }

    await press(page, button(page, "Check the rows"));
    const dayFirst = page.getByRole("radio", { name: "Day first" });
    await expect(dayFirst).toBeVisible();
    await expect(
      page.getByText("03/04/2019 is read as 3 April 2019"),
    ).toBeVisible();
    await expect(column(page, "Opt-in date").locator(":focus")).toHaveCount(1);
    await press(page, dayFirst, "Space");

    await press(page, button(page, "Check the rows"));

    const country = page.getByRole("combobox", {
      name: /^Country of these phone numbers/,
    });

    await expect(country).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.type("United States");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(country).toContainText("United States");

    await press(page, button(page, "Check the rows"));

    const addresses = page.getByRole("radiogroup", {
      name: "Do these addresses come from a change-of-address service?",
    });

    await expect(addresses.getByRole("radio").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");

    await press(page, button(page, "Check the rows"));
    const system = page.getByRole("textbox", { name: "Name of the system" });
    await expect(system).toBeFocused();
    await checkEachWidth(page, width);
    await page.keyboard.type("SiteStacker");

    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(groupCount(page, "New")).toHaveText("New2");
    await check(page);
    expect(imports().failures).toEqual([]);
  });
}

test("repeats a Confirm whose answer was lost, and shows each finished part", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "people.csv", manyPeople(150));
  await confirmEach(page);
  imports().loseAnswerTo("POST confirm");
  await button(page, "Add 150 people").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();

  expect(
    imports().asked.filter((name) => name === "POST confirm"),
  ).toHaveLength(2);

  await imports().finishPart();
  await expect(
    page.getByText("Saving 100 of 150 rows", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Saving 100 of 150 rows", { exact: true }),
  ).toBeVisible();
  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("150");
  expect(imports().people.size).toBe(150);
});

const ending = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true });

const progressLine = (page: Page, text: string) =>
  page.getByText(text, { exact: true });

const importReads = () =>
  imports().asked.filter((name) => name === "GET import").length;

const turnTab = async (page: Page, state: DocumentVisibilityState) => {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => next,
    });

    return document.dispatchEvent(
      new Event("visibilitychange", { bubbles: true }),
    );
  }, state);
};

const listen = async (page: Page) => {
  await page.evaluate(() => {
    const { dataset } = document.documentElement;
    let last = "";

    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const region =
          target instanceof Element
            ? target.closest('[aria-live="polite"]')
            : null;

        const text = region?.textContent ?? "";

        if (text !== "" && text !== last) {
          last = text;
          dataset.heard = `${dataset.heard ?? ""}${text}\n`;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
};

const heardOn = async (page: Page) => {
  const heard = await page.locator("html").getAttribute("data-heard");

  return (heard ?? "").split("\n").filter((words) => words !== "");
};

for (const width of [1280, 768, 390]) {
  test(`follows a running import to its end, and keeps the end, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await giveFile(page, "people.csv", manyPeople(150));
    await confirmEach(page);
    await listen(page);
    await press(page, button(page, "Add 150 people"));
    await expect(
      page.getByText("Saving 0 of 150 rows", { exact: true }),
    ).toBeVisible();

    await imports().finishPart();
    await expect(
      page.getByText("Saving 100 of 150 rows", { exact: true }),
    ).toBeVisible();

    const stop = button(page, "Stop after this batch");
    await tabTo(page, stop);
    await check(page);
    await turnTab(page, "hidden");
    await imports().finish();
    await expect(
      page.getByText("Saving 100 of 150 rows", { exact: true }),
    ).toBeVisible();

    const release = imports().holdNext("GET import");
    const before = importReads();
    await turnTab(page, "visible");
    await expect.poll(importReads).toBe(before + 1);
    await expect(stop).toBeFocused();
    release();

    const banner = ending(page, "This import is finished.");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Nothing needs your attention.");
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect
      .poll(async () => (await heardOn(page)).at(-1))
      .toBe("Done. 150 of 150 rows finished.");

    const heard = await heardOn(page);
    expect(
      heard.filter((words) => words.startsWith("Importing.")),
    ).toHaveLength(1);
    expect(heard.filter((words) => words.startsWith("Done."))).toHaveLength(1);

    await picture(page, `finished-from-${width}`);
    await page.setViewportSize({ width, height: 800 });
    await page.reload();
    await expect(banner).toBeVisible();

    await page
      .getByRole("navigation", { name: "Data Tools" })
      .getByRole("link", { name: "Imports", exact: true })
      .click();
    await expect(banner).toBeHidden();
    await page.goBack();
    await expect(banner).toBeVisible();
    expect(imports().failures).toEqual([]);
  });
}

test("answers a Stop that comes too late, and says what needs attention", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "people.csv", manyPeople(150));
  await confirmEach(page);
  await button(page, "Add 150 people").click();
  await expect(progressLine(page, "Saving 0 of 150 rows")).toBeVisible();
  await imports().finishPart();

  const stop = button(page, "Stop after this batch");
  await expect(stop).toBeVisible();
  await turnTab(page, "hidden");
  imports().refuseNext("value_not_accepted");
  await imports().finish();
  await press(page, stop);

  await expect(page.getByText("This import is already over.")).toBeVisible();
  await expect(
    page.getByText(
      "This page now shows the latest version. Look at it before you go on.",
    ),
  ).toBeVisible();
  await expect(ending(page, "This import needs attention.")).toContainText(
    "Some rows weren't added or changed. See the results below.",
  );
  await expect(counted(page, "Added")).toHaveText("149");
  await expect(counted(page, "Not added")).toHaveText(FLAGGED_ONE);
  expect(imports().people.size).toBe(149);
  await picture(page, "needs-attention");
});

test("shows the status that came with the page until the first read", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "people.csv", manyPeople(150));
  await confirmEach(page);
  await button(page, "Add 150 people").click();
  await imports().finishPart();
  await expect(progressLine(page, "Saving 100 of 150 rows")).toBeVisible();

  await imports().streamStatus({
    status: { code: "importing", label: "Importing" },
    progress: "Saving 90 of 150 rows",
  });
  const release = imports().holdNext("GET import");
  await page.reload();

  await expect(progressLine(page, "Saving 90 of 150 rows")).toBeVisible();
  await expect(page.locator('[data-status="importing"]')).toBeVisible();
  await expect(page.getByRole("status", { name: /^Loading/ })).toBeVisible();
  await picture(page, "status-with-the-page");
  release();
  await expect(progressLine(page, "Saving 100 of 150 rows")).toBeVisible();
  await expect(page.getByText("Saving 90 of 150 rows")).toHaveCount(0);
});

for (const width of [1280, 320]) {
  test(`cancels an import, and stops another after its batch, with the keyboard at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await giveFile(page, "first.csv", manyPeople(150));
    await confirmEach(page);
    await button(page, "Add 150 people").click();

    await expect(
      page.getByText("Nothing has been saved yet, and nothing will be."),
    ).toBeVisible();
    await checkEachWidth(page, width);
    await press(page, button(page, "Cancel import"));
    await expect(
      page.getByText(/^This import was canceled before it saved anything\./),
    ).toBeVisible();
    await expect(counted(page, "Not reached")).toHaveText("150");
    await expect(
      page.getByText(/^You can reverse this import until/),
    ).toHaveCount(0);
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(button(page, "Cancel import")).toHaveCount(0);
    await check(page);
    await imports().finish();
    expect(imports().people.size).toBe(0);

    await startImport(page);
    await giveFile(page, "second.csv", manyPeople(250));
    await confirmEach(page);
    await button(page, "Add 250 people").click();
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finishPart();

    const stop = page.getByRole("button", {
      name: "Stop after this batch",
      description:
        "Rows that are already saved stay. Prepare reversal is the way to take them back.",
    });

    await expect(stop).toBeVisible();
    await expect(button(page, "Cancel import")).toHaveCount(0);
    await checkEachWidth(page, width);
    await press(page, stop);
    await expect(
      page.getByText(
        "A person stopped this import. Rows that are already saved stay. Prepare reversal is the way to take them back.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(stop).toHaveCount(0);
    await expect(counted(page, "Added")).toHaveText("100");
    await expect(counted(page, "Not reached")).toHaveText("150");
    await expect(
      page.getByText(/^You can reverse this import until/),
    ).toHaveCount(0);

    await checkEachWidth(page, width);
    await imports().finish();
    expect(imports().people.size).toBe(100);
    expect(imports().failures).toEqual([]);
  });
}

test("a colleague can go on with a stopped import using the keyboard", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "people.csv", manyPeople(150));
  await confirmEach(page);
  await button(page, "Add 150 people").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finishPart();
  await press(page, button(page, "Stop after this batch"));
  await expect(counted(page, "Added")).toHaveText("100");
  const address = page.url();
  const first = imports().caller().subject.personId;
  await imports().asColleague();
  expect(imports().caller().subject.personId).not.toBe(first);
  await page.reload();

  const resume = page.getByRole("button", {
    name: "Go on with this import",
    description: "50 rows left. You’ll import them under your name.",
  });

  await expect(resume).toBeVisible();
  await picture(page, "staff-resume");
  await press(page, resume);
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await expect(heading(page, "Review and import")).toBeFocused();
  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("150");
  await expect(resume).toHaveCount(0);
  await expect(page).toHaveURL(address);
  expect(imports().people.size).toBe(150);
  expect(imports().asked.filter((name) => name === "POST resume")).toHaveLength(
    1,
  );
  expect(imports().failures).toEqual([]);
  await check(page);
});

test("says who lost the right to import, and keeps what was saved", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "people.csv", manyPeople(150));
  await confirmEach(page);
  await button(page, "Add 150 people").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finishPart();
  imports().answers.next = () => ({ outcome: "authority_lost" });
  await imports().finish();

  await expect(
    page.getByText(
      /^This import stopped because .+ no longer had permission \(.+\)\. Rows that are already saved stay\. Prepare reversal is the way to take them back\.$/,
    ),
  ).toBeVisible();
  await expect(counted(page, "Added")).toHaveText("100");
  expect(imports().people.size).toBe(100);
});

for (const width of [1280, 390]) {
  test(`shows until when held rows can be reviewed, and which were left out after it, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    knownPeople(imports());
    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      fileOf(["Fresh", "Held", "Gone", "Held", "Fresh"]),
    );
    await confirmEach(page);
    await button(page, "Add 2 people").click();
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await expect(
      page.getByText(/^These rows can be reviewed until/),
    ).toHaveCount(0);
    await imports().finish();

    const beside = (label: string) =>
      page
        .getByRole("region", { name: "Rows this import didn't add" })
        .getByRole("listitem")
        .filter({ has: page.getByText(label, { exact: true }) })
        .first();

    await expect(counted(page, "Added")).toHaveText("2");
    await expect(
      page.getByText("Needs attention", { exact: true }).first(),
    ).toBeVisible();
    await expect(beside("Held for review")).toHaveText(
      /^Held for review2These rows can be reviewed until \d{1,2} \w{3} \d{4}, \d{2}:\d{2} [A-Z][A-Za-z ]+\. Rows that are still held then are left out\.$/,
    );
    await expect(beside("Left out")).toHaveText("Left out1");
    await checkEachWidth(page, width);
    await picture(page, "review-deadline");

    const { world } = imports();
    const importId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    await world.finishAt(importId, new Date(Date.now() - 31 * 86_400_000));
    await page.reload();
    await expect(beside("Held for review")).toHaveText(
      /^Held for review2These rows could be reviewed until .+\. Rows that are still held will be left out\.$/,
    );
    await checkEachWidth(page, width);
    await picture(page, "review-ended");

    const [request] = await world.work.requests();
    await expireHeldRows(clientOf(world.work), {
      tenantId: world.A,
      requestId: request?.id ?? "",
    });
    await page.reload();
    await expect(beside("Left out")).toHaveText(
      "Left out3Left out: not reviewed in time2",
    );
    await expect(beside("Held for review")).toHaveCount(0);
    await expect(
      page.getByText("Needs attention", { exact: true }).first(),
    ).toBeVisible();
    await checkEachWidth(page, width);
    await picture(page, "not-reviewed-in-time");

    expect(imports().failures).toEqual([]);
  });
}

const bringInChoice = (review: Locator, row: number) =>
  review.getByRole("checkbox", {
    name: `Bring in row ${row} for this person`,
    exact: true,
  });

const crampedIn = async (review: Locator) =>
  await review.evaluate((region) => {
    const TABLE = '[data-slot="table-container"]';
    const FRAMES = `${TABLE}, article`;
    const found: string[] = [];

    const letter = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );

    for (const { scrollWidth, clientWidth } of region.querySelectorAll(
      FRAMES,
    )) {
      if (scrollWidth > clientWidth) {
        found.push(`${scrollWidth - clientWidth} px are hidden sideways`);
      }
    }

    for (const choice of region.querySelectorAll(
      'button[aria-label^="Leave out row"]',
    )) {
      const frame = choice.closest(FRAMES) ?? region;

      const room =
        frame.getBoundingClientRect().right -
        choice.getBoundingClientRect().right;

      if (room < letter) {
        found.push(`${choice.ariaLabel} is ${room} px from the edge`);
      }
    }

    for (const label of region.querySelectorAll(`${TABLE} label`)) {
      const { height } = label.getBoundingClientRect();
      const line = Number.parseFloat(getComputedStyle(label).lineHeight);

      if (height > 2.5 * line) {
        found.push(`${label.textContent} takes more than two lines`);
      }
    }

    return found;
  });

async function checkRoomToDecide(page: Page, given: number) {
  const root = page.locator("html");

  const review = page
    .getByRole("region", { name: "Held rows you can review" })
    .first();

  for (const size of ["100%", "200%"]) {
    await root.evaluate((html, fontSize) => {
      html.style.fontSize = fontSize;
    }, size);

    for (const width of [1280, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect
        .poll(async () => await crampedIn(review), {
          message: `at ${width} px with text at ${size}`,
          timeout: 10_000,
        })
        .toEqual([]);
      await expect(
        review.getByRole("button", { name: /^Leave out row/ }),
      ).toHaveCount(3);
    }
  }

  await root.evaluate((html) => {
    html.style.fontSize = "";
  });
  await page.setViewportSize({ width: given, height: 800 });
}

test("#2579 brings in only the two checked rows and leaves one out with the keyboard", async ({
  page,
}) => {
  test.setTimeout(480_000);
  await page.setViewportSize({ width: 390, height: 800 });
  const people = knownPeople(imports());
  await startImport(page);
  await giveFile(page, "people.csv", fileOf(["Fresh", "Held", "Held", "Held"]));
  await confirmEach(page);
  await button(page, "Add 1 person").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finish();

  const review = page.getByRole("region", { name: "Held rows you can review" });
  const pick = (row: number) => bringInChoice(review, row);
  const submit = button(page, "Bring in 2 rows");
  const stop = button(page, "Stop bringing in rows");

  await expect(review.getByRole("checkbox")).toHaveCount(3);
  await expect(
    review.getByText("Changes and notes", { exact: true }),
  ).toHaveCount(3);
  await expect(pick(3)).not.toBeChecked();
  await press(page, pick(3), "Space");
  await press(page, pick(5), "Space");
  await expect(pick(4)).not.toBeChecked();
  await expect(submit).toBeVisible();
  await check(page);
  await checkEachWidth(page, 390);
  await expect(pick(3)).toBeChecked();
  await expect(pick(5)).toBeChecked();
  await listen(page);
  await press(page, submit);
  await expect(stop).toBeVisible();
  await expect(
    review.getByText("Bringing in row 3…", { exact: true }),
  ).toBeVisible();
  await expect(
    review.getByText("Bringing in row 5…", { exact: true }),
  ).toBeVisible();
  await expect(review.getByText(/is brought in/)).toHaveCount(0);
  await expect(review.getByRole("checkbox")).toHaveCount(1);
  await expect(pick(4)).not.toBeChecked();
  await check(page);

  await imports().finishReview();

  for (const row of [3, 5]) {
    const says = `Row ${row} is brought in.`;
    await expect(review.getByText(says, { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        (await heardOn(page)).filter((message) => message.includes(says)),
      )
      .toHaveLength(1);
  }

  await expect(stop).toHaveCount(0);
  await expect(heading(page, "Filled in")).toBeVisible();
  await expect(
    review.getByRole("button", { name: /^Leave out row/ }),
  ).toHaveCount(1);
  await press(page, button(page, "Leave out row 4"));
  await expect(review.getByRole("checkbox")).toHaveCount(0);
  await expect(
    page.getByText("Left out by a reviewer", { exact: true }),
  ).toBeVisible();
  await checkEachWidth(page, 390);
  people.hide("Held3x");
  await page.reload();
  await expect(heading(page, "Filled in")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(
    /Row 3 is brought in|Held3x/,
  );
  expect(imports().failures).toEqual([]);
});

for (const { width, role } of [
  { width: 1280, role: "row" },
  { width: 390, role: "article" },
] as const) {
  test(`#2579 leaves held rows out with the keyboard, and shows them to nobody who can't open the person, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width, height: 800 });
    const people = knownPeople(imports());

    const showMara = () => {
      people.hide("Held3x", {
        sight: "seen",
        label: "Mara Silva, called Mara of the long road to the north coast",
        now: [
          { field: "email", value: `mara.${"long".repeat(12)}@example.org` },
          { field: "last_name", value: "Silva" },
        ],
        doNotContact: true,
      });
    };

    showMara();
    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      fileOf(["Fresh", "Held", "Gone", "Held", "Held"]),
    );
    await confirmEach(page);
    await button(page, "Add 1 person").click();
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();

    const beside = (label: string) =>
      page
        .getByRole("region", { name: "Rows this import didn't add" })
        .getByRole("listitem")
        .filter({ has: page.getByText(label, { exact: true }) })
        .first();

    const review = page.getByRole("region", {
      name: "Held rows you can review",
    });

    const leaveOut = (row: number) =>
      review.getByRole("button", { name: `Leave out row ${row}`, exact: true });

    await expect(
      review.getByRole(role).filter({
        has: button(page, "Leave out row 3"),
      }),
    ).toContainText(
      /^Row 3.*First nameHeld3x.*Mara Silva, called Mara of the long road to the north coast.*First nameEmpty.*Last nameSilva/,
    );
    await expect(beside("Held for review")).toHaveText(
      /^Held for review3These rows can be reviewed until/,
    );
    await tabTo(page, leaveOut(3));

    for (const row of [5, 6]) {
      await page.keyboard.press("Tab");
      await expect(bringInChoice(review, row)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(leaveOut(row)).toBeFocused();
    }

    await checkRoomToDecide(page, width);
    await checkEachWidth(page, width);
    await picture(page, "held-rows-to-review");
    await page.setViewportSize({ width, height: 800 });

    await listen(page);
    await press(page, leaveOut(5));
    await expect(bringInChoice(review, 6)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(leaveOut(6)).toBeFocused();
    await expect(leaveOut(5)).toHaveCount(0);
    await expect(beside("Left out")).toHaveText(
      "Left out2Left out by a reviewer1",
    );
    await expect(beside("Held for review")).toHaveText(/^Held for review2/);
    await page.keyboard.press("Space");
    await expect(leaveOut(3)).toBeFocused();
    await expect(beside("Left out")).toHaveText(
      "Left out3Left out by a reviewer2",
    );
    await expect
      .poll(async () => await heardOn(page))
      .toEqual([
        "Row 5 is left out. Nothing changed for this person.",
        "Row 6 is left out. Nothing changed for this person.",
      ]);
    await check(page);

    people.hide("Held3x");
    await page.reload();
    await expect(beside("Held for review")).toHaveText(/^Held for review1/);
    await expect(beside("Left out")).toHaveText(
      "Left out3Left out by a reviewer2",
    );
    await expect
      .poll(() => imports().asked.at(-1), { timeout: 30_000 })
      .toBe("GET held-rows");
    await expect(review).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(
      /you can review|for you to review|Mara|Held3x/,
    );
    await checkEachWidth(page, width);
    await picture(page, "held-row-of-somebody-else");
    await page.setViewportSize({ width, height: 800 });

    showMara();
    await page.reload();
    await listen(page);
    await press(page, leaveOut(3));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect
      .poll(async () => (await heardOn(page)).at(-1))
      .toBe(
        "Row 3 is left out. Nothing changed for this person. There are no more rows for you to review.",
      );
    await expect(review).toHaveCount(0);
    await expect(beside("Held for review")).toHaveCount(0);
    await expect(beside("Left out")).toHaveText(
      "Left out4Left out by a reviewer3",
    );
    await checkEachWidth(page, width);
    expect(imports().failures).toEqual([]);
  });
}

test("#2579 goes on with the first new held row, and shows none once values are hidden in another tab", async ({
  context,
  page,
}) => {
  test.setTimeout(480_000);
  knownPeople(imports());
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    fileOf(["Fresh", ...Array.from({ length: 203 }, () => "Held" as const)]),
  );
  await confirmEach(page);
  await button(page, "Add 1 person").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finish();

  const review = page.getByRole("region", { name: "Held rows you can review" });
  const more = review.getByRole("button", { name: "Show more rows" });

  const leaveOut = (row: number) =>
    review.getByRole("button", { name: `Leave out row ${row}`, exact: true });

  const everyRow = review.getByRole("button", { name: /^Leave out row/ });

  const showMoreAfter = async (row: number) => {
    await leaveOut(row).focus();
    await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
  };

  const switchIn = (tab: Page) =>
    tab.getByRole("switch", { name: "Hide values" });

  await expect(everyRow).toHaveCount(100, { timeout: 30_000 });
  await showMoreAfter(102);
  await expect(everyRow).toHaveCount(200);
  await expect(bringInChoice(review, 103)).toBeFocused();
  await expect(bringInChoice(review, 103)).toBeInViewport();
  await expect(more).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(leaveOut(103)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(bringInChoice(review, 104)).toBeFocused();

  const second = await context.newPage();
  await second.goto(page.url());
  await switchIn(second).click();
  await expect(switchIn(second)).toBeChecked();
  await expect(second.locator("main")).toContainText(
    "Values are hidden on every Data Tools page",
  );
  await expect(everyRow).toHaveCount(200);

  await page.bringToFront();
  await showMoreAfter(202);
  await expect(
    review.getByText(
      "Values are hidden. Switch Hide values off to review these rows.",
    ),
  ).toBeVisible();
  await expect(everyRow).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/Held\d|now-only@/);
  await expect(heading(page, "Held rows you can review")).toBeFocused();
  await check(page);
  await picture(page, "held-rows-hidden-in-another-tab");

  await switchIn(second).click();
  await expect(switchIn(second)).not.toBeChecked();
  await expect(switchIn(second)).toBeEnabled();

  const release = Promise.withResolvers<null>();

  await page.route(
    page.url(),
    async (route) => {
      await release.promise;
      await route.fallback();
    },
    { times: 1 },
  );

  try {
    await switchIn(page).click();
    await expect(switchIn(page)).toBeChecked();
    await expect(switchIn(page)).toBeDisabled({ timeout: 5000 });
    await expect(switchIn(page)).toBeFocused();
  } finally {
    release.resolve(null);
  }

  await expect(switchIn(page)).toBeEnabled();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(everyRow).toHaveCount(0);
  await switchIn(page).click();
  await expect(switchIn(page)).not.toBeChecked();
  await expect(everyRow).toHaveCount(100);
  await expect(leaveOut(3)).toBeVisible();
  expect(imports().failures).toEqual([]);
});

test("lets a second import wait for the first, and starts it by itself", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, "first.csv", manyPeople(150));
  await confirmEach(page);
  await button(page, "Add 150 people").click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();

  await startImport(page);
  await giveFile(
    page,
    "second.csv",
    "First name,Last Name,Email\nBea,Reyes,bea@example.org",
  );
  await confirmEach(page);
  await press(page, button(page, "Add 1 person"));

  const waits = page.getByText(/^Waiting to start, after .* People import/);
  const hide = page.getByRole("switch", { name: "Hide values" });

  await expect(waits).toBeVisible();
  await expect(waits).toContainText("Grace Field's People import");
  await expect(button(page, "Add 1 person")).toHaveCount(0);
  await checkEachWidth(page, 1280);
  await hide.click();
  await expect(waits).toContainText("another person's People import");
  await page.reload();
  await expect(waits).toBeVisible();
  await expect(waits).toContainText("another person's People import");
  await hide.click();
  await expect(waits).toContainText("Grace Field's People import");

  await imports().finishPart();
  await imports().finishPart();
  expect(imports().people.size).toBe(150);
  await expect(waits).toHaveCount(0);

  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("1");
  expect(imports().people.size).toBe(151);
});

test("checks the rows again when the check is too old, and says what changed", async ({
  page,
}) => {
  test.setTimeout(360_000);
  const width = page.viewportSize()?.width ?? 1280;
  const own = imports();
  knownPeople(own);
  own.limit("imports.run", new Date("2027-06-30T10:00:00.000Z"));
  await startImport(page);
  await giveFile(page, "people.csv", fileOf(["Fresh", "Fresh", "Same"]));
  await confirmEach(page);
  await expect(
    page.getByText(
      "Your access to start imports ends on 30 June 2027, 5:00 PM Indochina Time.",
    ),
  ).toBeVisible();

  const importId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await own.world.agePlan(importId, 25);
  own.answers.match = leavesOut(personName("Fresh", 2), own.answers.match);

  await press(page, button(page, "Add 2 people"));

  const needed = page
    .locator("p")
    .filter({ hasText: "This import hasn't started." });

  await expect(needed).toBeVisible();
  await expect(heading(page, "Review and import")).toBeFocused();
  await checkEachWidth(page, width);
  expect(own.people.size).toBe(0);

  await own.finishChecks();
  await expect(
    page
      .getByRole("list", { name: "What changed since the last check" })
      .getByRole("listitem"),
  ).toHaveText(["New: 2 before, 1 now", "Left out: 0 before, 1 now"]);
  await expect(needed).toHaveCount(0);
  await checkEachWidth(page, width);

  await press(page, button(page, "Add 1 person"));
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await own.finish();
  await expect(counted(page, "Added")).toHaveText("1");
  expect(own.failures).toEqual([]);
});

test("downloads the rows that did not come in from Results, and takes them in a new import", async ({
  page,
}) => {
  test.setTimeout(300_000);
  knownPeople(imports());
  imports().answers.next = refusesNew("Fresh3x");
  imports().crm.hooks.answer = refusesFillIn;

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    fileOf(["Fresh", "Fresh", "Filled", "Gone", "Held"]),
  );
  await confirmEach(page);
  await page.getByRole("button", { name: /^Add 2 people/ }).click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("1");

  const others = page.getByRole("region", {
    name: "Rows this import didn't add or change",
    exact: true,
  });

  await expect(others.getByRole("listitem")).toHaveText([
    "Left out1",
    /^Held for review1These rows can be reviewed until \d{1,2} \w{3} \d{4}, \d{2}:\d{2} [A-Z][A-Za-z ]+\. Rows that are still held then are left out\.$/,
  ]);

  const download = button(page, "Download 4 rows");
  await expect(
    page.getByText(
      "Includes rows that weren't saved, were left out or are held for review.",
    ),
  ).toBeVisible();
  await picture(page, "rows-that-did-not-come-in");

  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    download.click(),
  ]);

  expect(file.suggestedFilename()).toBe("import-rows.xlsx");

  const rows = await rowsOf(await readFile(await file.path()), undefined, {
    headerRow: 0,
  });

  const unsaved =
    "This row wasn't saved, or only a part of it was. Check it in a new import.";

  const cells = rows.map((row) => row.cells);

  expect(cells).toEqual([
    ["First name", "Last Name", "Email", "Shoe size", "Reason"],
    ["Fresh3x", "Reyes", "fresh3x@file.example.org", "38", unsaved],
    ["Filled4x", "Reyes", "filled4x@file.example.org", "38", unsaved],
    ["Gone5x", "Reyes", "gone5x@file.example.org", "38", "Left out"],
    ["Held6x", "Reyes", "held6x@file.example.org", "38", "Held for review"],
  ]);
  expect(imports().downloadAudits).toEqual([
    {
      userId: "11111111-1111-1111-1111-111111111111",
      action: "import_rows_downloaded",
      resource: "import",
      resourceId: imports().startedImport().id,
      facts: { rowCount: 4, heldCount: 1, planRevision: 1 },
    },
  ]);
  await page.getByRole("switch", { name: "Hide values" }).click();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(download).toHaveCount(0);
  await page.getByRole("switch", { name: "Hide values" }).click();
  await expect(download).toBeVisible();

  imports().answers.next = undefined;
  imports().crm.hooks.answer = undefined;
  await startImport(page);
  await giveFile(
    page,
    "corrected.csv",
    cells
      .slice(0, 3)
      .map((row) => row.slice(0, -1).join(","))
      .join("\n"),
  );
  await confirmEach(page);
  await page.getByRole("button", { name: /^Add 1 person/ }).click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("1");
  await expect(counted(page, "Filled in")).toHaveText("1");
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
  expect(imports().failures).toEqual([]);
});

test("downloads one list or all results with the keyboard, and asks for the password first", async ({
  page,
}) => {
  test.setTimeout(300_000);
  knownPeople(imports());
  opensEverybody(imports());
  imports().mayExport();
  imports().answers.next = refusesNew("Fresh3x");

  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    fileOf(["Fresh", "Fresh", "Filled", "Gone"]),
  );
  await confirmEach(page);
  await page.getByRole("button", { name: /^Add 2 people/ }).click();
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await imports().finish();
  await expect(counted(page, "Filled in")).toHaveText("1");

  const results = page.getByRole("region", {
    name: "Download the results",
    exact: true,
  });

  const which = results.getByRole("combobox", { name: "Which results?" });
  const excel = button(page, "Download for Excel");
  const commas = button(page, "Download as CSV");
  await expect(which).toContainText("All results");
  await picture(page, "results-as-a-file");

  const downloaded = async (from: Locator) => {
    const [file] = await Promise.all([
      page.waitForEvent("download", { timeout: 30_000 }),
      press(page, from),
    ]);

    return {
      name: file.suggestedFilename(),
      bytes: await readFile(await file.path()),
    };
  };

  const everything = await downloaded(excel);
  expect(everything.name).toBe("import-results.xlsx");

  const rows = await rowsOf(everything.bytes, undefined, { headerRow: 0 });
  const link: unknown = expect.stringMatching(/\/crm\/people\/[\da-f-]{36}$/u);

  expect(rows.map(({ cells }) => cells)).toEqual([
    ["Row", "Result", "Details", "Person", "Link"],
    ["2", "Added", "", "Fresh2x", link],
    [
      "3",
      "Not added",
      "This row wasn't saved, or only a part of it was. Check it in a new import.",
    ],
    ["4", "Filled in", "", "Known in Asym", link],
  ]);

  await press(page, which);
  await expect(page.getByRole("option")).toHaveText([
    "All results",
    "Added",
    "Not added",
    "Filled in",
  ]);
  await pressUntil(
    page,
    "ArrowDown",
    async () =>
      await hasFocus(page.getByRole("option", { name: "Added", exact: true })),
    5,
  );
  await page.keyboard.press("Enter");
  await expect(which).toContainText(/^Added/u);
  await expect(which).toBeFocused();

  imports().permissions.setBudget(
    async () => await Promise.resolve("step_up" as const),
  );
  await page.route("**/api/admin/staff-session/password", async (route) => {
    imports().permissions.setBudget(
      async () => await Promise.resolve("within" as const),
    );
    await route.fulfill({ json: { ok: true } });
  });
  await press(page, commas);

  const proof = page.getByRole("dialog", { name: "Confirm your identity" });
  await proof.getByLabel("Current password").fill("a password");
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Done" })
    .press("Enter");
  await expect(commas).toBeFocused();
  await expect(
    results.getByText("We need to check that it's you."),
  ).toBeVisible();
  await picture(page, "results-after-the-password");

  const one = await downloaded(commas);
  expect(one.name).toBe("import-results.csv");
  expect(csvIn(one.bytes)).toEqual([
    ["Row", "Result", "Details", "Person", "Link"],
    ["2", "Added", "", "Fresh2x", link],
  ]);
  await expect(results.getByRole("alert")).toHaveCount(0);

  const requestId: unknown = expect.any(String);

  expect(imports().downloadAudits).toMatchObject([
    {
      action: "import_results_downloaded",
      facts: { rowCount: 3, planRevision: 1, requestId },
    },
    {
      action: "import_results_downloaded",
      facts: { rowCount: 1, planRevision: 1, requestId },
    },
  ]);
  await page.getByRole("switch", { name: "Hide values" }).click();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(results).toHaveCount(0);
  expect(imports().failures).toEqual([]);
});

test("offers no Confirm while a row needs fixing, and takes another file", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    "First name,Last name,Email\nAna,,ana@example.org\nBen,Okoro,",
  );
  await confirmEach(page);
  await page.getByRole("link", { name: "1 row needs fixing" }).click();
  await expect(heading(page, "Needs fixing")).toBeFocused();
  await expect(page.getByRole("grid", { name: "Problem cells" })).toContainText(
    "A required value is missing.",
  );
  await expect(
    button(
      page,
      "All like this. Leave out all rows with this problem in Last name, column 2",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Add / })).toHaveCount(0);
  await check(page);

  await button(page, "Choose another file").click();
  await expect(heading(page, "Choose your file")).toBeFocused();
  await giveFile(
    page,
    "people.csv",
    "First name,Last name,Email\nAna,Reyes,ana@example.org\nBen,Okoro,",
  );
  await confirmEach(page);
  await expect(button(page, "Add 2 people")).toBeVisible();
});

test("hides the values of the file, its name and the name of the import", async ({
  page,
}) => {
  await startImport(page);
  await giveFile(page, FILE_NAME, FILE);
  await expect(page.getByText(/ana@example\.org/)).toBeVisible();

  await page.getByRole("switch", { name: "Hide values" }).click();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(page.getByText("File name hidden")).toBeVisible();
  await expect(page.getByText("1 value. Values hidden.")).toBeVisible();
  const hiddenRows = page.getByText("4 values. Values hidden.");
  await expect(hiddenRows).toHaveCount(4);
  await expect(hiddenRows.first()).toBeVisible();

  const shown = await page.content();

  for (const value of ["ana@example.org", "Okoro", "Lindqvist", "Müller"]) {
    expect(shown).not.toContain(value);
  }

  await check(page);
});

test("sends a part only after the other origin permits the PUT preflight", async ({
  page,
}) => {
  const { origin, results, requests } = await checkPartCors(page);

  const preflight = {
    origin,
    method: "OPTIONS",
    requestedMethod: "PUT",
    requestedHeaders: "content-type",
    bytes: 0,
  };

  expect(results).toEqual([false, true]);
  expect(requests).toEqual([
    { ...preflight, denied: true },
    { ...preflight, denied: false },
    { origin, method: "PUT", denied: false, bytes: 3 },
  ]);
});

test("sends a large file in parts, over a lost connection, and gives it up on Cancel", async ({
  page,
}) => {
  test.setTimeout(900_000);

  const people = manyPeople(80_000)
    .split("\n")
    .map((row, index) => `${row},${index === 0 ? "Notes" : "n".repeat(80)}`)
    .join("\n");

  await startImport(page);
  await picture(page, "choose");

  const passOn = imports().holdNext("PUT part", 1);
  await input(page).setInputFiles(csv("people.csv", people));
  await expect(page.getByText(/^4\.2 MB of 9\.3 MB sent\./)).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "Sending your file" }),
  ).toHaveAttribute("aria-valuenow", "44");
  await picture(page, "sending");

  await expect
    .poll(() => imports().asked.filter((name) => name === "PUT part"))
    .toHaveLength(2);

  const partsSent = () =>
    imports().parts.map(({ byteLength, status }) => [byteLength, status]);

  const cancelled = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.endsWith("/file"),
  );

  await press(page, button(page, "Cancel"));
  await expect(button(page, "Choose a file")).toBeFocused();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect((await cancelled).status()).toBe(200);
  expect(imports().asked).toContain("DELETE file");
  passOn();
  await expect.poll(partsSent).toEqual([
    [4_194_304, 200],
    [4_194_304, 403],
  ]);

  imports().asked.length = 0;
  imports().calls.length = 0;
  imports().parts.length = 0;
  imports().loseAnswerTo("PUT part");
  imports().loseAnswerTo("PUT file");
  await input(page).setInputFiles(csv("people.csv", people));
  await expect(heading(page, "Which row names your columns?")).toBeFocused();
  expect(partsSent()).toEqual([
    [4_194_304, 200],
    [4_194_304, 200],
    [949_212, 200],
  ]);

  for (const { headers } of imports().parts) {
    expect(headers).toMatchObject({
      "content-type": "application/octet-stream",
    });
    expect(headers).not.toHaveProperty("cookie");
    expect(headers).not.toHaveProperty("referer");
    expect(headers).not.toHaveProperty("authorization");
  }

  expect(imports().asked.filter((name) => name === "POST file")).toHaveLength(
    1,
  );
  await expect(
    page.getByRole("region", { name: "What we found in your file" }),
  ).toContainText("80,001");
  await page.getByRole("radio", { name: "Row 1", exact: true }).click();
  await expect(
    page.getByText("80,000 rows to add below this row."),
  ).toBeVisible();
  expect(imports().failures).toEqual([]);
});

test("waits for the File safety check, and asks about the letters before the columns", async ({
  page,
}) => {
  test.setTimeout(900_000);
  imports().holdFiles();
  imports().say("checking");
  await startImport(page);
  await input(page).setInputFiles(csv("Zoë.csv", windows1252(LETTERS_FILE)));
  await expect(heading(page, "Your file")).toBeFocused();
  await expect(
    page.getByText("This file is waiting for the File safety check."),
  ).toBeVisible();
  await expect(step(page, "File")).toContainText("Checking file");
  await expect(step(page, "Columns")).toContainText(
    "First we need to read your file.",
  );
  await picture(page, "waiting");
  await page.reload();
  await expect(
    page.getByText("This file is waiting for the File safety check."),
  ).toBeVisible();

  imports().say("clean");
  await imports().finishFiles();
  await expect(heading(page, "Do these letters look right?")).toBeVisible();
  await expect(page.getByText("Müller", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await picture(page, "letters");
  await press(page, button(page, "Yes, they look right"));
  await expect(heading(page, "Which row names your columns?")).toBeFocused();
  await expect(page.getByRole("radio", { name: "Row 1" })).toBeVisible();
  await picture(page, "read");
  await chooseColumns(page);
  expect(imports().failures).toEqual([]);
});

test("explains how to split a file with too many rows", async ({ page }) => {
  test.setTimeout(900_000);
  await startImport(page);
  await expect(
    page.getByText(/Up to 100,000 rows below the header row/),
  ).toBeVisible();
  const content = `First name,Last name\n${"Ana,Reyes\n".repeat(100_010)}`;
  await input(page).setInputFiles(csv("people.csv", content));
  await expect(
    page.getByText(
      "This file has more than 100,000 rows below the header row.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Split the list into smaller files without splitting up households.",
    ),
  ).toBeVisible();
  await expect(statusBadge(page)).toHaveText("Draft");
  await expect(step(page, "File")).toContainText("Needs fixing");
  await expect(step(page, "Columns")).toContainText("Not yet");
  await expect(button(page, "Choose another file")).toBeVisible();
  await page.addStyleTag({
    content:
      '.tsqd-parent-container, [aria-label^="Open TanStack Devtools"] { display: none !important; }',
  });
  await picture(page, "too-many-rows");
  await button(page, "Choose another file").click();
  await giveFile(page, "fewer-people.csv", FILE);
  await expect(statusBadge(page)).toHaveText("Checking file");
  expect(imports().failures).toEqual([]);
});

test("keeps a harmful file on the page with one next step, and takes another one", async ({
  page,
}) => {
  test.setTimeout(900_000);
  imports().say("infected");
  await startImport(page);
  await input(page).setInputFiles(csv("people.csv", FILE));
  await expect(
    page.getByText(
      "The File safety check found something harmful in this file.",
    ),
  ).toBeVisible();
  await expect(page.getByText("people.csv")).toBeVisible();
  await expect(step(page, "File")).toContainText("Needs fixing");
  await expect(step(page, "Columns")).toContainText("Not yet");
  expect(imports().calls).not.toContain("read");
  await picture(page, "infected");

  imports().say("clean");
  await press(page, button(page, "Choose another file"));
  await expect(heading(page, "Choose your file")).toBeFocused();
  await giveFile(page, "clean.csv", FILE);
  await expect(page.getByText("clean.csv")).toBeVisible();
  expect(imports().failures).toEqual([]);
});

test("asks what separates the values, and reads the file again with the answer", async ({
  page,
}) => {
  test.setTimeout(900_000);
  await startImport(page);
  await input(page).setInputFiles(csv("names.csv", "Name\nAna\nBen"));
  await expect(
    page.getByText("We couldn't tell what separates the values in this file."),
  ).toBeVisible();
  await picture(page, "separator");
  await tabTo(page, page.getByRole("radio", { name: "Comma" }));
  await page.keyboard.press("Space");
  await expect(page.getByRole("region", { name: "First rows" })).toContainText(
    "Ana",
  );
  await picture(page, "other-separator");
  await press(page, button(page, "Read the file with this separator"));
  await expect(page.getByRole("radio", { name: "Row 1" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "What we found in your file" }),
  ).toContainText("Columns1");
  expect(imports().failures).toEqual([]);
});

for (const width of [1280, 320]) {
  test(`names the system of the IDs and links a possible duplicate with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    const known = knownPeople(imports());
    imports().offer(FIELDS_WITH_ID);
    const secret = "D-4711-private";
    const addresses: string[] = [];
    page.on("request", (request) => {
      addresses.push(request.url());
    });

    const content = fileWithIds(
      `Fresh2x,Reyes,fresh@example.org,${secret}`,
      "Mailbox3x,Okoro,mailbox@example.org,",
    );

    await startImport(page);
    await giveFile(page, "people.csv", content);
    await chooseColumns(page);
    await press(page, button(page, "Check the rows"));

    const name = page.getByRole("textbox", { name: "Name of the system" });
    await expect(name).toBeFocused();
    await expect(page.getByText("Enter the name of the system.")).toBeVisible();
    await checkEachWidth(page, width);
    await name.fill("SiteStacker");
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();

    await press(page, page.getByRole("link", { name: /^Needs your decision/ }));
    await press(
      page,
      page.getByRole("button", { name: /^Add as a new person/ }).first(),
    );
    await press(
      page,
      page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Add as a new person" }),
    );
    await expect(groupCount(page, "New")).toHaveText("New2");
    await press(page, button(page, "Add 2 people"));
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(counted(page, "Added")).toHaveText("2");
    await press(page, button(page, "Show each row"));

    const link = page.getByRole("link", { name: "Look at both records" });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", /\/duplicates\/[0-9a-f-]+$/);
    await tabTo(page, link);
    await checkEachWidth(page, width);

    known.hide("Mailbox3x");
    await page.reload();
    await press(page, button(page, "Show each row"));
    await expect(
      page
        .getByRole("list", { name: "Added", exact: true })
        .getByRole("listitem"),
    ).toHaveCount(1);
    await expect(link).toHaveCount(0);
    await expect(counted(page, "Added")).toHaveText("2");
    expect(addresses.join(" ")).not.toContain(secret);
    expect(imports().failures).toEqual([]);

    await startImport(page);
    await giveFile(page, "people.csv", content);
    await chooseColumns(page);
    await expect(
      page.getByRole("radio", { name: "Sitestacker" }),
    ).not.toBeChecked();
    await checkEachWidth(page, width);
  });
}

const CELLS = [
  "Contact ID,Name,Birthday,Phone,ZIP,Gets mail,Reference,SSN",
  "00123,Ana Reyes,03/04/2019,555 010 0199,02134-1000,No,A-1,900-12-3456",
  `456,Ben Okoro,05/06/2020,+44 20 7946 0018,00501,Yes,${CARD},900-23-4567`,
  "00789,Cora Lindqvist,N/A,555 010 0142,30301,No,A-3,900-34-5678",
].join("\n");

async function shot(page: Page, name: string) {
  const folder = process.env.PEOPLE_IMPORT_PICTURES;

  if (folder !== undefined) {
    await page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
  }
}

async function checkEachLook(page: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate((isDark) => {
      document.documentElement.classList.toggle("dark", isDark);
    }, colorScheme === "dark");
    await waitForMotionToEnd(page.locator("html"));

    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await check(page);
      await shot(page, `${name}-${width}-${colorScheme}`);
    }

    const root = page.locator("html");
    await root.evaluate((html) => {
      html.style.fontSize = "200%";
    });

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await check(page);
      await shot(page, `${name}-${width}-200-${colorScheme}`);
    }

    await root.evaluate((html) => {
      html.style.fontSize = "";
    });
  }

  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => {
    document.documentElement.classList.remove("dark");
  });
}

test("offers the field of a column whose heading may not be shown", async ({
  page,
}) => {
  test.setTimeout(240_000);
  imports().offer([
    {
      key: "class_year",
      label: "Class of 2025",
      cardinality: "single",
      kind: "text",
      required: false,
    },
  ]);
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    "Class of 2025,SSN\nNorth,900-12-3456\nSouth,900-12-3457",
  );
  await expect(page.getByText("900-12-345")).toHaveCount(0);
  await page.getByRole("radio", { name: "Row 1", exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();

  const use = column(page, "Column 1").getByRole("radio", {
    name: "Use as Class of 2025",
    exact: true,
  });

  await press(page, use, "Space");
  await expect(use).toBeChecked();
  await check(page);
  await press(page, button(page, "Check the rows"));
  await expect(heading(page, "Review and import")).toBeFocused();
  await expect(groupCount(page, "New")).toHaveText("New2");
  expect(imports().failures).toEqual([]);
});

test("sets the rules of each column with the keyboard, and plans by them", async ({
  page,
}) => {
  test.setTimeout(480_000);
  imports().offer(FIELDS);
  await startImport(page);
  await giveFile(page, "people.csv", CELLS);
  await expect(page.getByText(CARD)).toHaveCount(0);
  await expect(page.getByText("900-12-3456")).toHaveCount(0);
  await page.getByRole("radio", { name: "Row 1", exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();
  await expect(step(page, "File")).toContainText("Needs fixing");
  await expect(
    page.getByText("This column's name says it holds Social Security numbers."),
  ).toBeVisible();

  for (const name of [
    "Contact ID",
    "Name",
    "Birthday",
    "Phone",
    "ZIP",
    "Gets mail",
  ]) {
    await press(
      page,
      page.getByRole("radio", { name: `Use as ${name}`, exact: true }),
      "Space",
    );
  }

  const reference = column(page, "Reference");

  await press(
    page,
    reference.getByRole("radio", { name: "This is something else" }),
    "Space",
  );
  await expect(
    reference.getByText("Row 3 holds a value that looks like a card number."),
  ).toBeVisible();

  await press(page, button(page, "Check the rows"));
  await expect(page.getByRole("radio", { name: "Day first" })).toBeFocused();
  await expect(
    page.getByText("03/04/2019 is read as 3 April 2019"),
  ).toBeVisible();
  await checkEachLook(page, "columns");
  await press(page, page.getByRole("radio", { name: "Day first" }), "Space");

  await press(page, button(page, "Check the rows"));

  const country = page.getByRole("combobox", {
    name: /^Country of these phone numbers/,
  });

  await expect(country).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Keny");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(country).toContainText("Kenya");
  await expect(country).toBeFocused();

  await press(page, button(page, "Check the rows"));

  const reason = page.getByRole("textbox", { name: "Why it's something else" });

  await expect(reason).toBeFocused();
  await page.keyboard.type("Our own order numbers");

  const birthday = column(page, "Birthday");

  await press(
    page,
    birthday.getByRole("button", { name: "Treat as blank", exact: true }),
  );
  await press(
    page,
    birthday.getByRole("checkbox", { name: "N/A", exact: true }),
    "Space",
  );
  await checkEachLook(page, "columns-filled");

  const hide = page.getByRole("switch", { name: "Hide values" });

  await hide.click();
  await expect(reference.getByText("Reason hidden")).toBeVisible();
  expect(await page.content()).not.toContain("Our own order numbers");
  await expect(page.getByRole("radio", { name: "Day first" })).toBeChecked();
  await expect(
    birthday.getByRole("button", { name: "Treat as blank: 1 chosen" }),
  ).toBeVisible();
  await checkEachLook(page, "columns-hidden");
  await hide.click();
  await expect(reason).toHaveValue("Our own order numbers");
  await expect(country).toContainText("Kenya");

  await press(page, step(page, "Columns").getByRole("button"), "ArrowLeft");
  await expect(step(page, "File").getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");

  const report = page.getByRole("region", { name: "IDs that need fixing" });

  await expect(report).toContainText(
    "Row 3 holds an ID that lost its leading zeros: the full IDs have 5 digits.",
  );
  await checkEachLook(page, "file");
  await press(page, step(page, "File").getByRole("button"), "ArrowRight");
  await expect(step(page, "Columns").getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Confirm your columns")).toBeVisible();
  expect(imports().failures).toEqual([]);
});

const SUGGESTED = "Suggested — review required";

async function pickField(page: Page, name: string, field: string) {
  const card = column(page, name);

  await pressRadio(page, card.getByRole("radio", { name: /^Choose / }));
  await press(page, card.getByRole("combobox", { name: /^Field in Asym/ }));
  await page.keyboard.type(field);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(card.getByText("Chosen by you")).toBeVisible();
}

test("keeps affirmative restrictions when setting blanks on a chosen field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  imports().offer(PERSON);
  await startImport(page);
  await giveFile(
    page,
    "people.csv",
    "first_name,last_name,Preference\nAna,Reyes,yes\nBen,Okoro,No",
  );
  await page.getByRole("radio", { name: "Row 1", exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();
  await pressRadio(
    page,
    page.getByRole("radio", { name: "Use as First name" }),
  );
  await pressRadio(page, page.getByRole("radio", { name: "Use as Last name" }));
  await pickField(page, "Preference", "No mail");

  const preference = column(page, "Preference");
  const other = preference.getByRole("textbox", { name: "Other text" });
  await press(page, preference.getByRole("button", { name: "Treat as blank" }));
  await expect(other).toHaveCount(0);
  await expect(preference.getByRole("checkbox", { name: "Yes" })).toHaveCount(
    0,
  );
  await expect(preference.getByRole("checkbox", { name: "X" })).toHaveCount(0);
  await press(page, preference.getByRole("checkbox", { name: "No" }), "Space");
  await press(page, button(page, "Check the rows"));
  await expect(heading(page, "Review and import")).toBeFocused();
  await press(
    page,
    step(page, "Review and import").getByRole("button"),
    "ArrowLeft",
  );
  await expect(step(page, "Columns").getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Confirm your columns")).toBeFocused();
  await expect(other).toHaveCount(0);
  await expect(preference.getByRole("checkbox", { name: "No" })).toBeChecked();
  const importId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  const saved = await preparedOf(imports(), importId);
  expect(saved.columns[2]).toMatchObject({
    field: "no_mail",
    rules: { blankTokens: ["No"] },
  });
  await check(page);
  expect(imports().failures).toEqual([]);
});

for (const { width, look } of [
  { width: 1280, look: checkEachLook },
  { width: 320, look: check },
]) {
  test(`decides about each column with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width, height: 800 });
    imports().offer(PERSON);
    await startImport(page);
    await giveFile(page, "people.csv", OTHER_FILE);
    await page.getByRole("radio", { name: "Row 1", exact: true }).click();
    await button(page, "Use this row").click();
    await expect(heading(page, "Confirm your columns")).toBeFocused();

    await expect(cards(page)).toHaveCount(6);
    await expect(column(page, "First name").getByRole("listitem")).toHaveText([
      "Ana",
      "Ben",
      "Cy",
    ]);
    await expect(
      column(page, "First name").getByText("Same name"),
    ).toBeVisible();
    await expect(page.getByText(SUGGESTED, { exact: true })).toHaveCount(3);
    await expect(beforeNext(page).getByRole("listitem")).toHaveText([
      "Confirm the field, choose another or leave out: First name, Surname, E-mail Address, and Blod type.",
      "Choose a field or leave out: Shoe size and Notes.",
      "No column is used for First name and Last name.",
    ]);
    await expect(button(page, "Check the rows")).toHaveAccessibleDescription(
      /Confirm the field.*First name.*Blod type.*Choose a field or leave out.*Shoe size and Notes/u,
    );
    await expect(button(page, "Check the rows")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await press(page, button(page, "Check the rows"));
    await expect(column(page, "First name").locator(":focus")).toHaveCount(1);
    await expect(heading(page, "Confirm your columns")).toBeVisible();

    await look(page, "2560-open");

    await press(
      page,
      column(page, "First name").getByRole("radio", {
        name: "Use as First name",
      }),
      "Space",
    );
    await press(
      page,
      column(page, "Surname").getByRole("radio", { name: "Use as Last name" }),
      "Space",
    );
    await pickField(page, "E-mail Address", "Email");

    await press(page, button(page, "Leave out several columns"));

    const several = page.getByRole("group", {
      name: "Leave out several columns",
    });

    await press(page, button(page, "Select all undecided columns"));

    for (const name of ["Blod type", "Shoe size", "Notes"]) {
      const box = several.getByRole("checkbox", { name, exact: true });

      await expect(box).toBeChecked();
      await press(page, box, "Space");
      await expect(box).not.toBeChecked();
      await press(page, box, "Space");
      await expect(box).toBeChecked();
    }

    await pressRadio(page, several.getByRole("radio", { name: REASON }));

    await look(page, "2560-several");

    await press(page, button(page, "Leave these columns out"));
    await expect(button(page, "Check the rows")).toBeFocused();
    await expect(beforeNext(page)).toHaveCount(0);

    for (const name of ["Blod type", "Shoe size", "Notes"]) {
      await expect(
        column(page, name).getByRole("radio", { name: REASON }),
      ).toBeChecked();
    }

    await pickField(page, "Notes", "Last name");
    await expect(beforeNext(page)).toContainText(
      "Surname and Notes both use Last name.",
    );

    await look(page, "2560-twice");

    await leaveOutWithKeyboard(page, "Notes");

    imports().answers.mayEdit = (field) => field !== "email";
    await press(page, button(page, "Check the rows"));
    await expect(
      page.getByText(
        "You can't edit the field that was chosen for this column.",
      ),
    ).toBeVisible();
    imports().answers.mayEdit = undefined;
    await page.reload();
    await expect(heading(page, "Confirm your columns")).toBeVisible();

    for (const use of await page
      .getByRole("radio", { name: /^Use as (?!Blood)/ })
      .all()) {
      await use.click();
    }

    await leaveOutTheRest(page);
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();

    imports().answers.mayEdit = (field) => field !== "email";
    await page.reload();

    const notWritten = page.getByRole("region", {
      name: "Fields that aren't written",
    });

    await expect(notWritten.getByRole("listitem")).toHaveText([
      "Won't be written: you can't edit Email",
    ]);
    await expect(
      page
        .getByRole("region", { name: "Columns left out" })
        .getByRole("listitem"),
    ).toContainText([`Blod type: ${REASON}`]);

    await look(page, "2560-review");

    await press(page, button(page, "Add 4 people"));
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(counted(page, "Added")).toHaveText("4");
    await expect(notWritten.getByRole("listitem")).toHaveText([
      "Not written: Email. The person who confirmed this import can't edit it.",
    ]);
    await check(page);
    expect(imports().failures).toEqual([]);
  });
}

const excel = (name: string, content: Uint8Array) => ({
  name,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: Buffer.from(content),
});

const WHICH_SHEET = "Which sheet holds the rows to import?";

const sheetChoice = (page: Page, name: string | RegExp) =>
  page
    .getByRole("radiogroup", { name: WHICH_SHEET })
    .getByRole("radio", { name });

for (const width of [1280, 768, 390, 320]) {
  test(`imports the chosen sheet of an Excel file with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await tabTo(page, button(page, "Choose a file"));
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (
      await chooser
    ).setFiles(excel("members.xlsx", workbook(THREE_SHEETS)));

    const sheets = page.getByRole("radiogroup", { name: WHICH_SHEET });

    const rowQuestion = page.getByRole("radiogroup", {
      name: "Which row names your columns?",
    });

    await expect(sheets.getByRole("radio")).toHaveCount(3);
    await expect(sheets.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(sheets).toContainText("Hidden in the file");
    await expect(rowQuestion).toHaveCount(0);
    await expect(page.getByText("Nothing to import here")).toHaveCount(0);
    await check(page);

    await press(page, button(page, "Read this sheet"));
    await expect(page.getByText("Choose a sheet.").first()).toBeVisible();
    await expect(sheetChoice(page, "Read me")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(sheetChoice(page, "Members 😀 2027")).toBeChecked();
    await press(page, button(page, "Read this sheet"));

    await expect(rowQuestion).toBeVisible();
    await expect(
      page.getByRole("region", { name: "What we found" }),
    ).toContainText("Members 😀 2027");
    await check(page);
    await page.reload();
    await expect(sheetChoice(page, "Members 😀 2027")).toBeChecked();
    await tabTo(page, page.getByRole("radio", { name: "Row 1", exact: true }));
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("radio", { name: "Row 3", exact: true }),
    ).toBeChecked();
    await press(page, button(page, "Use this row"));
    await expect(heading(page, "Confirm your columns")).toBeFocused();

    await press(page, step(page, "Columns").getByRole("button"), "ArrowLeft");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("Another sheet means you confirm your columns again."),
    ).toBeVisible();
    await expect(button(page, "Read this sheet")).toHaveCount(0);
    await tabTo(page, sheetChoice(page, "Members 😀 2027"));
    await page.keyboard.press("ArrowUp");
    await expect(sheetChoice(page, /^Old list/)).toBeChecked();
    await expect(rowQuestion).toHaveCount(0);
    await press(page, button(page, "Read this sheet"));
    await expect(
      page.getByRole("region", { name: "What we found" }),
    ).toContainText("Old list");
    await expect(step(page, "Columns")).toContainText(
      "First confirm the row that names your columns.",
    );

    await tabTo(page, sheetChoice(page, /^Old list/));
    await page.keyboard.press("ArrowDown");
    await press(page, button(page, "Read this sheet"));
    await expect(
      page.getByRole("region", { name: "What we found" }),
    ).toContainText("Members 😀 2027");
    await confirmEach(page, "Row 3");
    await expect(groupCount(page, "New")).toHaveText("New98");
    await check(page);
    expect(imports().failures).toEqual([]);
  });
}

test("shows the sheets and what an Excel file holds at every width", async ({
  page,
}) => {
  test.setTimeout(480_000);
  await startImport(page);
  await page.mouse.move(0, 0);
  await checkEachLook(page, "excel-choose");
  await input(page).setInputFiles(
    excel(
      "members.xlsx",
      workbook({
        sheets: [
          {
            name: "AVeryLongNameWithoutAnySpace123",
            rows: `${sheetRows([SHEET_NAMES, ...sheetPeople(2)])}<row r="4"><c r="A4"><f>B2</f><v>1</v></c></row>`,
          },
          { name: "Old list", state: "hidden", rows: sheetRows([["Old"]]) },
        ],
      }),
    ),
  );
  await expect(sheetChoice(page, /^AVery/)).toBeVisible();
  await checkEachLook(page, "excel-sheets");
  await sheetChoice(page, /^AVery/).click();
  await button(page, "Read this sheet").click();
  await page.mouse.move(0, 0);
  await expect(page.getByText(/^1 cell holds a formula/)).toBeVisible();
  await checkEachLook(page, "excel-read");
  expect(imports().failures).toEqual([]);
});

for (const width of [1280, 768, 320]) {
  test(`#2567 corrects and replaces problem cells by keyboard at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      "First name,Last name,Email\nAna,Reyes,a@b@org\nBen,Okoro,c@b@org",
    );
    await confirmEach(page);
    await press(page, page.getByRole("link", { name: "2 rows need fixing" }));
    await expect(heading(page, "Needs fixing")).toBeFocused();
    await check(page);
    await press(page, page.getByRole("gridcell", { name: "a@b@org" }));
    await page.keyboard.press("Control+a");
    await page.keyboard.type("ana@example.org");
    await page.keyboard.press("Enter");
    const savedCell = page.getByRole("gridcell", { name: "ana@example.org" });
    await expect(savedCell).toBeFocused();
    await expect(savedCell).toBeInViewport({ ratio: 1 });
    await shot(page, `saved-cell-${width}`);
    await tabTo(page, page.getByRole("textbox", { name: "Find", exact: true }));
    await page.keyboard.type("@b@");
    await tabTo(page, page.getByRole("textbox", { name: "Replace with" }));
    await page.keyboard.type("@");
    await press(page, button(page, "Count changes"));
    await press(page, button(page, "Replace in 1 cell"));
    await expect(page.getByRole("gridcell", { name: "c@org" })).toBeVisible();
    await check(page);
    await press(page, button(page, "Check the rows again"));
    await expect(button(page, "Add 2 people")).toBeVisible();
  });
}

test("follows an import after a change of access and expands a long file name", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const name = "รายชื่อผู้สนับสนุนเดือนพฤษภาคม-รายชื่อผู้สนับสนุน-2026.csv";

  const line =
    "You can follow this import. Preparing and confirming need Data Tools Manage access.";

  await startImport(page);
  await expect(page.getByText(line)).toHaveCount(0);
  await giveFile(page, name, FILE);

  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const show = button(page, "Show full file name");
    await expect(show).toBeVisible();
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    await show.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await check(page);
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await shot(page, `2566-name-${width}`);
    await button(page, "Shorten file name").click();
  }

  await confirmEach(page, "Row 2");
  await expect(button(page, "Add 3 people")).toBeVisible();
  await imports().become("view");
  await page.reload();
  await expect(page.getByText(line)).toBeVisible();
  await expect(page.getByText("Started by Grace Field")).toBeVisible();
  await expect(groupCount(page, "New")).toHaveText("New3");
  await expect(button(page, "Add 3 people")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^New3/ })).toHaveCount(0);
  expect(await page.content()).not.toMatch(/รายชื่อ|ana@example|Shoe size/);

  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await check(page);
    await shot(page, `2566-follow-${width}`);
  }

  await press(page, button(page, "Request access"));
  await expect(page.getByText("Your request was sent.").first()).toBeVisible();
  const importUrl = page.url();
  await page.goto(tenantPath(TENANTS.demo, VALUES_TAB.href));
  await expect(
    page.getByRole("list", { name: "Requests" }).getByRole("listitem"),
  ).toHaveText(["Request Data Tools Manage access"]);

  await page.goto(importUrl);
  await expect(page.getByText(line)).toBeVisible();
  await imports().rightsUnavailable();
  await press(page, button(page, "Request access"));
  await expect(
    page
      .locator("main")
      .getByText("We couldn't send your request. Try again in a few minutes."),
  ).toBeVisible();
  await imports().become("manage");
  await press(page, button(page, "Request access"));
  await expect(button(page, "Add 3 people")).toBeVisible();
  await expect(page.getByText("Your request was sent.")).toHaveCount(0);
});

const useAs = (page: Page, field: string) =>
  page.getByRole("radio", { name: `Use as ${field}`, exact: true });

const saysSaved = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Your choices are saved." });

const doneBy = (page: Page) =>
  page.getByRole("list", { name: "Who did what", exact: true });

const askedFor = (name: ServedImports["asked"][number]) =>
  imports().asked.filter((asked) => asked === name).length;

async function fromTop(page: Page, name: string) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await shot(page, name);
}

test("keeps the unsaved value choice when another preparer decides first", async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const own = imports();
  await own.seatAt(page, FIRST_PERSON);
  await chooseFrequency(page);
  const context = await browser.newContext();
  await hideNextDevOverlay(context);
  const second = await context.newPage();
  await openAs(second, baseURL(), "manage", {
    startedImport: own.startedImport(),
  });
  await own.seatAt(second, SECOND_PERSON);
  await second.goto(page.url());

  const choice = (visitor: Page) =>
    visitor.getByRole("combobox", { name: "Match Every month in Frequency" });

  await expect(choice(second)).toBeVisible();
  const release = own.holdNext("PATCH values");

  try {
    await choice(page).click();
    await page.getByRole("option", { name: "Monthly", exact: true }).click();
    await expect.poll(() => askedFor("PATCH values")).toBe(1);
    await choice(second).click();
    await second
      .getByRole("option", { name: "Quarterly", exact: true })
      .click();
    await expect(choice(second)).toContainText("Quarterly");
  } finally {
    release();
  }

  await expect(changedByMaria(page)).toBeVisible();
  await expect(button(page, "Save my choices")).toBeVisible();
  await expect(choice(page)).toContainText("Monthly");
  await press(page, button(page, "Show the saved choices"));
  await expect(choice(page)).toContainText("Quarterly");
  expect(askedFor("PATCH values")).toBe(2);
  await context.close();
});

for (const width of [1280, 768, 390]) {
  test(`keeps a refused separator after another read at ${width} px`, async ({
    browser,
    page,
  }) => {
    test.setTimeout(420_000);
    const own = imports();
    await own.seatAt(page, FIRST_PERSON);
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await giveFile(
      page,
      "people.csv",
      "First name,Last name,Email\nAna,Reyes,ana@example.org",
    );

    const context = await browser.newContext({
      viewport: { width, height: 800 },
    });

    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());

    const tab = (visit: Page) =>
      visit.getByRole("radio", { name: "Tab", exact: true });

    await expect(tab(second)).toBeVisible();
    const mine = page.getByRole("radio", { name: "Semicolon", exact: true });
    const letGo = own.holdNext("PATCH header-row");

    try {
      await pressRadio(page, mine);
      await expect.poll(() => askedFor("PATCH header-row")).toBe(1);
      await tab(second).click();
      await expect(saysSaved(second)).toBeVisible();
      const read = button(second, "Read the file with this separator");
      await read.click();
      await expect(read).toHaveCount(0);
      await expect(tab(second)).toBeChecked();
    } finally {
      letGo();
      await context.close();
    }

    const earlier = page.getByRole("region", {
      name: "Your earlier file choice",
    });

    await expect(earlier).toContainText("Semicolon");
    await expect(tab(page)).toBeChecked();
    await expect(mine).not.toBeChecked();
    await check(page);
    await fromTop(page, `2566-earlier-file-${width}`);
    await press(page, button(page, "Use my file choice again"));
    await expect(saysSaved(page)).toBeVisible();
    await expect(mine).toBeChecked();
    await expect(earlier).toHaveCount(0);
    await page.reload();
    await expect(mine).toBeChecked();
  });

  test(`keeps the choices of two people on one draft at ${width} px`, async ({
    browser,
    page,
  }) => {
    test.setTimeout(420_000);
    const own = imports();
    await own.seatAt(page, FIRST_PERSON);
    await page.setViewportSize({ width, height: 800 });
    await startImport(page);
    await giveFile(page, "people.csv", FILE);
    await pressRadio(
      page,
      page.getByRole("radio", { name: "Row 2", exact: true }),
    );
    await expect(saysSaved(page)).toBeVisible();

    const context = await browser.newContext({
      viewport: { width, height: 800 },
    });

    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());
    await expect(
      second.getByRole("radio", { name: "Row 2", exact: true }),
    ).toBeChecked();
    await press(second, button(second, "Use this row"));
    await expect(heading(second, "Confirm your columns")).toBeFocused();
    await page.reload();
    await expect(heading(page, "Confirm your columns")).toBeVisible();

    const letGo = own.holdNext("PATCH columns");
    await pressRadio(page, useAs(page, "First name"));
    await expect.poll(() => askedFor("PATCH columns")).toBe(1);
    await pressRadio(second, useAs(second, "Last name"));
    await expect(saysSaved(second)).toBeVisible();
    letGo();

    await expect(changedByMaria(page)).toBeVisible();
    await expect(
      page
        .getByRole("alert")
        .getByText("Your choices are still here, but they aren't saved."),
    ).toBeVisible();
    await expect(useAs(page, "First name")).toBeChecked();
    await expect(useAs(page, "Last name")).toBeChecked();
    await expect(useAs(second, "First name")).not.toBeChecked();
    await expect(saysSaved(page)).toHaveCount(0);
    await check(page);
    await fromTop(page, `2566-late-${width}`);

    await press(page, button(page, "Save my choices"));
    await expect(saysSaved(page)).toBeVisible();
    await expect(button(page, "Save my choices")).toHaveCount(0);
    await expect(useAs(second, "First name")).toBeChecked();

    await pressRadio(second, useAs(second, "Email"));
    await expect(saysSaved(second)).toBeVisible();
    await page.reload();

    for (const field of ["First name", "Last name", "Email"]) {
      await expect(useAs(page, field)).toBeChecked();
    }

    await leaveOutWithKeyboard(page, "Shoe size");
    await expect(saysSaved(page)).toBeVisible();
    await press(page, button(page, "Check the rows"));
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(button(page, "Add 3 people")).toBeVisible();
    await expect(doneBy(page).getByRole("listitem")).toHaveCount(3);
    await expect(doneBy(page)).toContainText(
      `${FIRST_PERSON}: Checked the rows`,
    );
    await press(page, button(page, "Earlier steps"));
    await expect(
      page.getByRole("list", { name: "Earlier steps", exact: true }),
    ).toContainText(`${SECOND_PERSON}: Confirmed the header row`);
    await check(page);
    await fromTop(page, `2566-steps-${width}`);

    await second.reload();
    await step(second, "File").getByRole("button").click();
    await pressRadio(
      second,
      second.getByRole("radio", { name: "Row 1", exact: true }),
    );
    await expect(saysSaved(second)).toBeVisible();
    await page.reload();
    await expect(
      page.getByText(
        "The row of names or the separator was changed after this check.",
      ),
    ).toBeVisible();
    await expect(button(page, "Finish the File step")).toBeVisible();
    await expect(button(page, "Add 3 people")).toHaveCount(0);
    await check(page);
    await fromTop(page, `2566-reading-${width}`);
    await press(page, button(page, "Go back to what was checked"));
    await expect(button(page, "Add 3 people")).toBeVisible();
    await expect(heading(page, "Review and import")).toBeFocused();
    await expect(button(page, "Finish the File step")).toHaveCount(0);

    await second.reload();
    await expect(button(second, "Add 3 people")).toBeVisible();
    const checks = askedFor("POST plan");
    await step(second, "Columns").getByRole("button").click();
    await expect(heading(second, "Confirm your columns")).toBeFocused();
    await press(second, button(second, "Check the rows"));
    await expect(button(second, "Add 3 people")).toBeVisible();
    expect(askedFor("POST plan")).toBe(checks);
    await expect(second.getByText(/^Asym built this review again/)).toHaveCount(
      0,
    );

    await step(second, "Columns").getByRole("button").click();
    await expect(heading(second, "Confirm your columns")).toBeFocused();
    await leaveOutWithKeyboard(second, "Email");
    await expect(saysSaved(second)).toBeVisible();
    await press(second, button(second, "Check the rows"));

    const why = "Asym built this review again because the columns changed.";
    await expect(second.getByText(why, { exact: true })).toBeVisible();
    await expect(button(second, "Add 3 people")).toBeVisible();
    await check(second);
    await fromTop(second, `2566-again-${width}`);

    await press(page, button(page, "Add 3 people"));
    await expect(changedByMaria(page)).toBeVisible();
    await expect(page.getByText(why, { exact: true })).toBeVisible();
    await expect(button(page, "Add 3 people")).toBeVisible();
    await check(page);
    await fromTop(page, `2566-late-confirm-${width}`);
    expect(own.people.size).toBe(0);
    expect(own.failures).toEqual([]);
    await context.close();
  });
}

const nameSystem = async (page: Page) => {
  await page
    .getByRole("textbox", { name: "Name of the system" })
    .fill("Spring");
};

const chooseSystem = async (page: Page) => {
  await pressRadio(page, page.getByRole("radio", { name: "Spring" }));
};

async function checkNamedFile(
  page: Page,
  content: string,
  saySystem = nameSystem,
) {
  await startImport(page);
  await giveFile(page, "people.csv", content);
  await chooseColumns(page);
  await press(page, button(page, "Check the rows"));
  await saySystem(page);
  await press(page, button(page, "Check the rows"));
}

test("#2569 hides the household and address evidence in Review", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const own = imports();
  own.offer([
    ...FIELDS_WITH_ID,
    {
      key: "household",
      label: "Household ID",
      kind: "household_id",
      cardinality: "single",
      required: false,
    },
  ]);
  Object.assign(own.owners, {
    addressClaims: async () =>
      await Promise.resolve([
        { row: 2, claims: [] },
        { row: 3, claims: ["legacy_payer"] },
      ]),
  });
  await checkNamedFile(
    page,
    [
      "First name,Last name,Email,Donor ID,Household ID",
      "Ana,Li,x@e.org,1,H1",
      "Ana,Lee,x@e.org,2,H1",
    ].join("\n"),
  );
  await press(page, page.getByRole("link", { name: /^New/ }));
  const evidence = page.getByText("This person pays an active recurring gift.");
  const household = page.getByText(/likely spouses/);
  await expect(evidence).toBeVisible();
  await expect(household).toBeVisible();
  const hide = page.getByRole("switch", { name: "Hide values" });
  await press(page, hide, "Space");
  await expect(hide).toBeChecked();
  await expect(heading(page, "Row 3")).toBeVisible();
  await expect(evidence).toHaveCount(0);
  await expect(household).toHaveCount(0);
  await check(page);
  await press(page, hide, "Space");
  await expect(evidence).toBeVisible();
  await expect(household).toBeVisible();
  expect(own.failures).toEqual([]);
});

function matchFirstRowOnly(own: ServedImports) {
  own.answers.match = ({ row }) =>
    row === 2
      ? { match: "uncertain", reason: "uncertain_match" }
      : { match: "none" };
}

test("#2569 follows the skipped repeat from the workbook to the right row in Results", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const own = imports();
  own.offer(FIELDS_WITH_ID);
  matchFirstRowOnly(own);
  await checkNamedFile(
    page,
    fileWithIds(
      "Ana,Reyes,x@e.org,1",
      "Ben,Lin,y@e.org,1",
      "Ana,Reyes,x@e.org,",
      "Ana,Reyes,x@e.org,",
    ),
  );
  await press(page, page.getByRole("link", { name: /^Needs your decision/ }));
  await press(
    page,
    page
      .getByRole("group", { name: "Your decision: Row 2" })
      .getByRole("button", { name: "Leave out" }),
  );
  await expect(groupCount(page, "Left out")).toHaveText("Left out1");
  own.answers.mayEdit = (field) => field !== "constituent_id";
  await page.reload();
  await expect(
    page.getByText("Won't be written: you can't edit Donor ID"),
  ).toBeVisible();
  await press(page, button(page, "Add 2 people"));
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await own.finish();
  await expect(counted(page, "Added")).toHaveText("2");
  own.answers.mayEdit = undefined;
  await page.reload();

  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "Download 2 rows").click(),
  ]);

  const rows = await rowsOf(await readFile(await file.path()), undefined, {
    headerRow: 0,
  });

  expect(rows.at(-1)?.cells.at(-1)).toBe(
    "This person came in from another row. Check the other row in Results.",
  );

  const skipped = page
    .getByRole("list", { name: "Not added" })
    .getByRole("listitem");

  await expect(skipped).toContainText("This person came in from row 4.");
  await press(page, button(page, "Show each row"));

  const added = page
    .getByRole("list", { name: "Added", exact: true })
    .getByRole("listitem");

  await expect(added).toHaveCount(2);
  await expect(added.last()).toContainText("Row 4");
  await check(page);
  expect(own.failures).toEqual([]);
});

test("#2569 chooses a shared address by keyboard and sees another member change it", async ({
  page,
  browser,
}) => {
  test.setTimeout(360_000);
  const own = imports();
  await own.seatAt(page, FIRST_PERSON);
  own.offer(FIELDS_WITH_ID);
  await checkNamedFile(
    page,
    fileWithIds("Ana,Reyes,home@example.org,A", "Ben,Liu,home@example.org,B"),
  );
  await press(page, page.getByRole("link", { name: /^Needs your decision/ }));

  const card = (visitor: Page, row: number) =>
    visitor
      .getByRole("listitem")
      .filter({
        has: visitor.getByRole("heading", { name: `Row ${row}`, exact: true }),
      })
      .last();

  const keep = card(page, 3).getByRole("button", {
    name: "This person keeps the address",
  });

  await expect(keep).toBeVisible();
  await expect(button(page, "Add 2 people")).toHaveCount(0);
  await checkEachWidth(page, 1280);

  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 880 });
    await check(page);
    await page.screenshot({
      path: test.info().outputPath(`same-file-${width}.png`),
      fullPage: true,
    });
  }

  await press(page, keep);
  await expect(groupCount(page, "New")).toHaveText("New2");
  await press(page, page.getByRole("link", { name: /^New/ }));
  await page.reload();
  const change = "Give the address to this person";
  await expect(card(page, 2)).toContainText(/Row\s*3\s*keeps it/);
  const context = await browser.newContext();

  try {
    await hideNextDevOverlay(context);
    const second = await context.newPage();
    await openAs(second, baseURL(), "manage", {
      startedImport: own.startedImport(),
    });
    await own.seatAt(second, SECOND_PERSON);
    await second.goto(page.url());
    await press(second, card(second, 2).getByRole("button", { name: change }));
    await expect(card(second, 3)).toContainText(/Row\s*2\s*keeps it/);
  } finally {
    await context.close();
  }

  await press(page, card(page, 2).getByRole("button", { name: change }));
  await expect(card(page, 2)).toContainText(
    "Somebody changed this in the meantime.",
  );
  await expect(card(page, 2)).toContainText("Keeps the email address");
  await check(page);
  await press(page, button(page, "Add 2 people"));
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await own.finish();
  await expect(counted(page, "Added")).toHaveText("2");
  await press(page, button(page, "Show each row"));
  await expect(
    page.getByText(
      "Added without the email address, which another row in your file also has.",
      { exact: true },
    ),
  ).toBeVisible();
  await check(page);
  expect(own.failures).toEqual([]);
});

test("#2598 restores by keyboard whom an Import reversal archived when the same file comes again", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const own = imports();
  own.matchBySourceId();
  opensEverybody(own);
  own.offer(FIELDS_WITH_ID);

  const content = fileWithIds(
    "Ana,Reyes,ana@example.org,A",
    "Ben,Liu,ben@example.org,B",
    "Cara,Diaz,cara@example.org,C",
  );

  await checkNamedFile(page, content);
  await press(page, button(page, "Add 3 people"));
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await own.finish();
  await expect(counted(page, "Added")).toHaveText("3");

  const archived = [...own.people.values()].slice(0, 2);

  for (const id of archived) {
    own.crm.archive(id, "import_reversal");
  }

  const isArchived = (id: string) => own.crm.archived.has(id);
  const restore = "Restore the person in Asym";

  const card = page.getByRole("group", {
    name: "An Import reversal archived this person.",
  });

  await checkNamedFile(page, content, chooseSystem);
  await expect(groupCount(page, "Needs your decision")).toContainText("2");
  await press(page, page.getByRole("link", { name: /^Needs your decision/ }));
  await expect(card.getByRole("button")).toHaveText([
    `${restore}: 2 rows`,
    "Leave out: 2 rows",
  ]);
  await expect(page.getByRole("group", { name: /^Your decision/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: /^(Add|Update) / }),
  ).toHaveCount(0);
  await checkEachWidth(page, 1280);
  await picture(page, "restore-offered");

  await press(page, button(page, `${restore}: 2 rows`));
  await press(
    page,
    page
      .getByRole("alertdialog", { name: "Decide 2 rows?" })
      .getByRole("button", { name: restore }),
  );
  await expect(
    page.getByRole("main").getByText("2 rows decided.", { exact: true }),
  ).toBeVisible();
  expect(archived.map(isArchived)).toEqual([true, true]);

  await press(page, page.getByRole("link", { name: /^Will be filled in/ }));
  await expect(page.getByText(`2 rows decided: ${restore}.`)).toBeVisible();
  await expect(card.getByRole("button")).toHaveText(["Leave out: 2 rows"]);
  await expect(
    page.getByText("2 archived people will be restored."),
  ).toBeVisible();
  await picture(page, "restore-decided");

  await press(page, button(page, "Update 2 people"));
  await expect(page.getByText("You can leave this page.")).toBeVisible();
  await own.finish();
  await expect(counted(page, "Filled in")).toHaveText("2");
  await press(page, button(page, "Show each row"));
  await expect(
    page.getByText("Restored: an Import reversal had archived this person."),
  ).toHaveCount(2);
  await picture(page, "restore-results");

  expect(archived.map(isArchived)).toEqual([false, false]);
  expect(own.people.size).toBe(3);
  expect(own.failures).toEqual([]);
});

const DAY = 86_400_000;

for (const width of [1280, 390]) {
  test(`#2598 prepares, confirms, stops and finishes an Import reversal with the keyboard at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width, height: 800 });
    await openAsAdmin(page);
    imports().answers.sight = (id) => ({
      sight: "seen",
      label: `Person ${[...imports().people.values()].indexOf(id) + 1}`,
      now: [],
    });
    await startImport(page);
    await giveFile(page, "people.csv", manyPeople(3));
    await confirmEach(page);
    await button(page, "Add 3 people").click();
    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await imports().finish();
    await expect(ending(page, "This import is finished.")).toBeVisible();

    const { id: importId } = imports().startedImport();
    const today = imports().permissions.ports.now().getTime();

    const world = projectionWorld({
      importId,
      tenantId: TENANTS.demo,
      deadline: new Date(today + 30 * DAY).toISOString(),
    });

    imports().connectReversal(world);
    await page.reload();

    const part = page.getByRole("region", { name: "Import reversal" });
    await expect(part).toBeVisible();

    const until = page.getByText(
      /^You can reverse this import until .+ \(in 30 days\)\.$/,
    );

    await expect(until).toBeVisible();
    await listen(page);
    await shot(page, `reversal-offered-${width}`);
    await press(page, button(page, "Prepare reversal"));
    await expect(part).toContainText("Preparing the import reversal…");
    await expect(heading(page, "Import reversal")).toBeFocused();
    await check(page);
    await shot(page, `reversal-preparing-${width}`);

    const records = [...imports().people.values()];

    const items = [
      ...records.map((record) => restored(record)),
      ...records.map((record) =>
        restored(record, { field: "email", empties: true }),
      ),
      ...records.map((record) => kept(record, "edited")),
      ...records.map((record) =>
        kept(record, "never_removed", {
          family: "protections",
          target: "kept",
        }),
      ),
      owned("gift_batches", "batch", "00000000-0000-4000-8000-0000000000b1"),
    ];

    world.prepared(items, {
      expires_at: new Date(today + DAY).toISOString(),
    });
    await expect(part).toContainText("3 values will become empty again.");
    await expect(
      page.locator('[data-slot="badge"]', { hasText: "Reversal prepared" }),
    ).toBeVisible();
    await expect
      .poll(async () => (await heardOn(page)).join(" "))
      .toContain("Reversal prepared. Can be reversed now: 6 items.");

    await press(page, button(page, "Show each item"));
    await expect(part.getByText("We never remove restrictions")).toHaveCount(3);
    await expect(
      part.getByRole("link", { name: "Open in Contributions" }),
    ).toBeVisible();
    await check(page);
    await shot(page, `reversal-items-${width}`);

    const group = part.getByRole("combobox", { name: "Group" });
    await press(page, group);
    await page.getByRole("option", { name: "Can be reversed now" }).click();
    await expect(part.getByText("We never remove restrictions")).toHaveCount(0);
    await expect(part.getByText("Becomes empty again")).toHaveCount(3);
    await checkEachWidth(page, width);

    const confirm = page.getByRole("button", {
      name: "Restore 6 values",
      description:
        "Once you confirm, you can't resume this import or review its held rows. We'll check each item again.",
    });

    const badge = page.locator("[data-reversal]");
    const heard = async () => (await heardOn(page)).join(" ");

    const after = (checked: number, left = 0) =>
      items.map((item, index) =>
        index < checked
          ? {
              ...item,
              outcome:
                index < left ? ("edited" as const) : ("restored" as const),
            }
          : item,
      );

    await expect(until).toBeVisible();
    await press(page, confirm);
    await expect(confirm).toHaveCount(0);
    await expect(heading(page, "Import reversal")).toBeFocused();
    await expect(badge).toHaveText("Reversing");
    await expect(until).toHaveCount(0);

    const bar = part.getByRole("progressbar", {
      name: "Progress of the import reversal",
    });

    await expect(bar).toHaveAttribute("aria-valuenow", "0");
    await expect.poll(heard).toContain("Reversing. 0 of 6 items checked.");
    await check(page);
    await shot(page, `reversal-running-${width}`);

    world.confirmed(after(3), {}, 5);
    await expect(part).toContainText("3 of 6 items checked. 3 changed.");
    await expect(bar).toHaveAttribute("aria-valuenow", "50");
    await press(page, button(page, "Stop"));
    await expect(part).toContainText("Stopping…");
    await expect(button(page, "Stop")).toHaveCount(0);

    world.confirmed(after(3), { state: "stopped", cause: "asked" }, 7);
    await expect(part).toContainText(
      "Stopped. Items already reversed stay reversed.",
    );
    await expect(part).toContainText("Values restored: 3");
    await expect(badge).toHaveText("Partly reversed");
    await check(page);
    await shot(page, `reversal-stopped-${width}`);
    await press(page, button(page, "Resume"));
    await expect(bar).toBeVisible();
    await expect(heading(page, "Import reversal")).toBeFocused();

    world.confirmed(after(6, 1), { state: "finished_left" }, 12);

    const result = part.getByRole("group", {
      name: "Finished with items left as they are",
    });

    await expect(result).toContainText("Values restored: 5");
    await expect(result).toContainText(
      "Left as they are because something changed: 1",
    );
    await expect(badge).toHaveText("Partly reversed");
    await expect
      .poll(heard)
      .toContain("Finished with items left as they are. Values restored: 5.");
    await checkEachWidth(page, width);
    await check(page);
    await shot(page, `reversal-finished-${width}`);
  });
}
