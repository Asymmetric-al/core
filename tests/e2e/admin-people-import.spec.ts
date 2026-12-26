import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { FILE } from "../unit/acceptance/issue-2557/harness";
import { LETTERS_FILE, windows1252 } from "../unit/acceptance/issue-2558/files";
import { CARD, FIELDS } from "../unit/acceptance/issue-2559/harness";
import { fileOf, knownPeople } from "../unit/acceptance/issue-2561/people";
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
import { workbook } from "../unit/acceptance/issue-2087/harness";
import {
  FIELDS as FIELDS_WITH_ID,
  fileOf as fileWithIds,
} from "../unit/acceptance/issue-2569/people";
import { openAs } from "./helpers/data-tools";
import { checkPartCors } from "./helpers/import-part-cors";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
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

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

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

async function tabTo(page: Page, target: Locator, steps = 90) {
  await expect(target).toBeVisible();

  for (let pressed = 0; pressed < steps; pressed += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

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

async function chooseColumns(page: Page, row = "Row 1") {
  await page.getByRole("radio", { name: row, exact: true }).click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeFocused();

  for (const use of await page.getByRole("radio", { name: /^Use as/ }).all()) {
    await use.click();
  }
}

async function confirmEach(page: Page, row = "Row 1") {
  await chooseColumns(page, row);
  await button(page, "Check the rows").click();
  await expect(heading(page, "Review and import")).toBeFocused();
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
    await expect(page.getByText("Shoe size")).toBeVisible();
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
    await press(page, button(page, "Add 3 people"));

    await expect(page.getByText("You can leave this page.")).toBeVisible();
    await expect(
      page.getByText("0 of 3 rows finished", { exact: true }),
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
    await expect(counted(page, "Still to do")).toHaveText("0");

    const others = page.getByRole("region", {
      name: "Rows this import didn't add",
    });

    await expect(others.getByRole("listitem")).toHaveText([
      "No change1",
      "Left out2",
      "Held for review1",
    ]);
    await others.scrollIntoViewIfNeeded();
    await check(page);
    expect(imports().failures).toEqual([]);
  });
}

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
    page.getByText("100 of 150 rows finished", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("100 of 150 rows finished", { exact: true }),
  ).toBeVisible();
  await imports().finish();
  await expect(counted(page, "Added")).toHaveText("150");
  expect(imports().people.size).toBe(150);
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
  await expect(
    page.getByRole("list", { name: "Needs fixing" }).getByRole("listitem"),
  ).toContainText("Last name: A required value is missing.");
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
  await expect(
    page.getByText("5 values. Values hidden.").first(),
  ).toBeVisible();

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

const column = (page: Page, name: string) =>
  page.locator("[data-column]").filter({ has: page.getByText(name).first() });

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

    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await check(page);
      await shot(page, `${name}-${width}-${colorScheme}`);
    }

    await page.setViewportSize({ width: 1280, height: 800 });

    const root = page.locator("html");
    await root.evaluate((html) => {
      html.style.fontSize = "200%";
    });
    await check(page);
    await shot(page, `${name}-200-${colorScheme}`);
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
