import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { workbook } from "../unit/acceptance/issue-2087/harness";
import { fileOf, knownPeople } from "../unit/acceptance/issue-2561/people";
import { NAMES } from "../unit/acceptance/issue-2562/list-world";
import type { Seed } from "../unit/acceptance/issue-2562/list-world";
import { THREE_SHEETS } from "../unit/acceptance/issue-2564/harness";
import {
  FIELDS as FIELDS_WITH_ID,
  fileOf as fileWithIds,
} from "../unit/acceptance/issue-2569/people";
import { openAs } from "./helpers/data-tools";
import type { Persona } from "./helpers/data-tools";
import {
  controls,
  expectErrorOn,
  expectNoErrorOn,
  smallControls,
  watchAssistant,
} from "./helpers/data-tools-looks";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { csv, manyPeople, serveImports } from "./helpers/people-import";
import type { ServedImports } from "./helpers/people-import";
import { TENANTS, tenantPath } from "./helpers/tenant-address";

const expect = baseExpect.configure({ timeout: 90_000 });

const LIST = tenantPath(TENANTS.demo, "/data-tools/imports");
const LOAD_FAILED = "This page couldn't load. Your import is safe.";
const NO_FIT = "No field in Asym fits";

const PEOPLE = [
  "First name,Last Name,Email,Shoe size",
  "Anabel,Reyes,anabel@example.org,EU 38",
  "Benedict,Okoro,benedict@example.org,EU 41",
  "Cyrus,Haddad,cyrus@example.org,",
].join("\n");

const PROBLEMS =
  "First name,Last name,Email\nAna,Reyes,a@b@org\nBen,Okoro,ben@example.org";

const AROUND_IT = [
  "Imports",
  "Switch",
  "Remembered mappings",
  "Fixture values",
  "Hide values",
];

let served: ServedImports | undefined;

function baseURL(): string {
  const url = test.info().project.use.baseURL;

  if (url === undefined) {
    throw new Error("The project has no base URL.");
  }

  return url;
}

async function serve(page: Page, persona: Persona = "manage") {
  await openAs(page, baseURL(), persona);
  served = await serveImports(page, baseURL(), persona);

  return served;
}

test.beforeEach(async ({ context }) => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  test.setTimeout(600_000);
  await hideNextDevOverlay(context);
});

test.afterEach(async () => {
  const failures = served?.failures ?? [];
  await served?.close();
  served = undefined;
  expect(failures).toEqual([]);
});

const main = (page: Page) => page.locator("main");

const heading = (page: Page, name: string) =>
  main(page).getByRole("heading", { name, exact: true });

const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });

const radio = (page: Page, name: string) =>
  main(page).getByRole("radio", { name, exact: true });

const nameField = (page: Page) =>
  main(page).getByRole("textbox", { name: "Import name", exact: true });

const words = (page: Page, text: string) =>
  main(page).getByText(text, { exact: true });

const column = (page: Page, name: string) =>
  main(page).getByRole("group", { name, exact: true });

const steps = (page: Page) =>
  main(page).getByRole("navigation", { name: "Steps of this import" });

const step = (page: Page, name: string) =>
  steps(page).getByRole("button", { name: new RegExp(`^${name}`) });

const hideValues = (page: Page) =>
  main(page).getByRole("switch", { name: "Hide values" });

const groupCount = (page: Page, name: string) =>
  main(page)
    .getByRole("region", { name: "What this import will do" })
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });

async function valuesOn(page: Page, content: string) {
  const typed = await page
    .locator("input, textarea")
    .evaluateAll((fields: HTMLInputElement[]) =>
      fields.map(({ value }) => value),
    );

  const shown = [await page.content(), ...typed].join("\n");

  const values = content
    .split("\n")
    .slice(1)
    .flatMap((line) => line.split(","));

  return values.filter((value) => value !== "" && shown.includes(value));
}

async function startImport(page: Page) {
  await page.goto(`${LIST}/new?kind=people_import`);
  await expect(radio(page, "People import")).toBeChecked();
  await button(page, "Start this import").click();
  await expect(heading(page, "Choose your file")).toBeVisible();
}

const input = (page: Page) => main(page).locator('input[type="file"]');

async function giveFile(page: Page, content: string, name = "people.csv") {
  await input(page).setInputFiles(csv(name, content));
  await expect(heading(page, "Which row names your columns?")).toBeVisible();
}

async function takeRow(page: Page) {
  await radio(page, "Row 1").click();
  await button(page, "Use this row").click();
  await expect(heading(page, "Confirm your columns")).toBeVisible();
}

async function decideColumns(page: Page) {
  for (const use of await main(page)
    .getByRole("radio", { name: /^Use as/ })
    .all()) {
    await use.click();
  }

  for (const each of await main(page).locator("[data-column]").all()) {
    if ((await each.getByRole("radio", { checked: true }).count()) === 0) {
      await each.getByRole("radio", { name: "Leave out" }).click();
      await each.getByRole("radio", { name: NO_FIT }).click();
    }
  }
}

async function checkRows(page: Page) {
  await button(page, "Check the rows").click();
  await expect(heading(page, "Review and import")).toBeVisible();
}

async function reachReview(page: Page, content: string) {
  await giveFile(page, content);
  await takeRow(page);
  await decideColumns(page);
  await checkRows(page);
}

async function press(page: Page, target: Locator, key = "Enter") {
  await expect(target).toBeVisible();

  for (let pressed = 0; pressed < 90; pressed += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      break;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
  await page.keyboard.press(key);
}

const listed = (own: ServedImports, more: Seed = {}): Seed => ({
  ...own.startedImport(),
  ...more,
});

async function openFromList(page: Page, own: ServedImports) {
  await page.goto(LIST);
  await main(page)
    .getByRole("link", { name: own.startedImport().name, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/${own.startedImport().id}$`));
}

async function meetSignIn(page: Page) {
  const signedOut = page.waitForResponse(/\/api\/auth\/session/);
  await page.goto(LIST);
  await expect(page).toHaveURL(/\/login\?/);
  await signedOut;

  return new URL(page.url()).searchParams.get("next") ?? "";
}

async function expectChosen(page: Page) {
  for (const field of ["First name", "Last name", "Email"]) {
    await expect(radio(page, `Use as ${field}`)).toBeChecked();
  }

  await expect(
    column(page, "Shoe size").getByRole("radio", { name: NO_FIT }),
  ).toBeChecked();
}

test("comes back through the list and after a new sign-in to the same step, with everything saved", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  await own.seedList(listed(own));
  await giveFile(page, PEOPLE);
  await takeRow(page);

  await openFromList(page, own);
  await expect(heading(page, "Confirm your columns")).toBeVisible();
  await expect(step(page, "Columns")).toHaveAttribute("aria-current", "step");
  await decideColumns(page);
  await expect(words(page, "Your choices are saved.")).toBeVisible();

  await own.endSession();
  await button(page, "Check the rows").click();
  await expect(words(page, "You're signed out.")).toBeVisible();
  await expect(words(page, "Sign in again.")).toBeVisible();
  const next = await meetSignIn(page);
  expect(next).toBe(LIST);
  await own.signInAgain();
  await page.goto(next);
  await openFromList(page, own);
  await expect(heading(page, "Confirm your columns")).toBeVisible();
  await step(page, "File").click();
  await expect(words(page, "people.csv")).toBeVisible();
  await expect(radio(page, "Row 1")).toBeChecked();
  await step(page, "Columns").click();
  await expectChosen(page);
  await checkRows(page);
  await expect(groupCount(page, "New")).toHaveText("New3");

  await own.endSession();
  await meetSignIn(page);
  await own.signInAgain();
  await openFromList(page, own);
  await expect(heading(page, "Review and import")).toBeVisible();
  await expect(groupCount(page, "New")).toHaveText("New3");
  await step(page, "Columns").click();
  await expectChosen(page);
  expect(own.people.size).toBe(0);
});

test("lets a View holder follow an import and request access without opening rows", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  await own.seedList(listed(own));
  const address = page.url();

  const file = manyPeople(150);

  const expectFollowOnly = async (withPeopleLink = false) => {
    await expect(
      words(
        page,
        "You can follow this import. Preparing and confirming need Data Tools Manage access.",
      ),
    ).toBeVisible();
    await expect(steps(page)).toHaveCount(0);
    expect(await controls(page)).toEqual([
      ...AROUND_IT,
      "Request access",
      ...(withPeopleLink ? ["View these people"] : []),
    ]);
    expect(await valuesOn(page, file)).toEqual([]);
  };

  own.limit("imports.run", new Date("2027-06-30T10:00:00.000Z"));
  await own.become("view");
  await page.goto(address);
  await expect(
    words(page, "Someone in your ministry is preparing this import."),
  ).toBeVisible();
  await expectFollowOnly();

  await own.become("manage");
  await page.goto(address);
  await giveFile(page, file);
  expect(await valuesOn(page, file)).not.toEqual([]);
  await takeRow(page);
  await decideColumns(page);
  await checkRows(page);
  await own.become("view");
  await page.goto(LIST);
  await expect(
    main(page).getByRole("link", { name: own.startedImport().name }),
  ).toBeVisible();
  await expect(main(page).locator('[href*="/new"]')).toHaveCount(0);
  await openFromList(page, own);
  await expect(groupCount(page, "New")).toHaveText("New150");
  await expectFollowOnly();

  await own.become("manage");
  await page.goto(address);
  await button(page, "Add 150 people").click();
  await expect(words(page, "You can leave this page.")).toBeVisible();
  await own.become("view");
  await page.goto(address);
  await expect(words(page, "Saving 0 of 150 rows")).toBeVisible();
  await expectFollowOnly();
  await own.become("manage");
  await own.finish();
  await own.become("view");
  await page.goto(address);
  await expect(words(page, "150 of 150 rows finished")).toBeVisible();
  await expectFollowOnly(true);
  await expect(
    main(page).getByRole("link", { name: "View these people" }),
  ).toHaveAttribute(
    "href",
    `${tenantPath(TENANTS.demo, "/crm/people")}?import=${own.startedImport().id}`,
  );
  await expect(button(page, "Show each row")).toHaveCount(0);
  await expect(main(page).getByText("Row 2", { exact: true })).toHaveCount(0);
});

test("takes a person who may only prepare to Review with the keyboard, and says why Confirm isn't there", async ({
  page,
}) => {
  const own = await serve(page, "prepareOnly");
  await page.goto(LIST);
  await press(page, main(page).getByRole("link", { name: "New import" }));
  await press(page, radio(page, "People import"), "Space");
  await press(page, button(page, "Start this import"));
  await expect(heading(page, "Choose your file")).toBeVisible();

  const chooser = page.waitForEvent("filechooser");
  await press(page, button(page, "Choose a file"));
  await (
    await chooser
  ).setFiles(
    csv("people.csv", "First name,Last name,Email\nAna,Reyes,ana@example.org"),
  );
  await expect(heading(page, "Which row names your columns?")).toBeFocused();
  await press(page, radio(page, "Row 1"), "Space");
  await press(page, button(page, "Use this row"));
  await expect(heading(page, "Confirm your columns")).toBeFocused();

  for (const field of ["First name", "Last name", "Email"]) {
    await press(page, radio(page, `Use as ${field}`), "Space");
  }

  await press(page, button(page, "Check the rows"));
  await expect(heading(page, "Review and import")).toBeFocused();
  await expect(groupCount(page, "New")).toHaveText("New1");

  const reason = main(page)
    .locator("div")
    .filter({
      has: page.locator("> p", {
        hasText: "You don't have permission to start this import.",
      }),
    })
    .last();

  await expect(reason).toHaveText(
    "You don't have permission to start this import.Ask a person who may start imports.",
  );
  await expect(
    reason.locator("xpath=following-sibling::*[1]").getByRole("button"),
  ).toHaveText(["Choose another file"]);
  expect(await controls(page)).toEqual([
    ...AROUND_IT,
    "New1",
    "Fill empty only",
    "Ignore",
    "Choose another file",
    "Discard draft",
    "Earlier steps",
  ]);
  expect(own.asked).not.toContain("POST confirm");
});

const MAPPINGS = tenantPath(TENANTS.demo, "/data-tools/remembered-mappings");

test("#2565 shows the remembered source without edit actions to View", async ({
  page,
}) => {
  const own = await serve(page);
  await own.seedMapping();
  await own.become("view");
  await page.goto(MAPPINGS);
  await expect(words(page, "Spring file").first()).toBeVisible();
  await expect(
    main(page).getByRole("button", { name: /^(?:Rename|Delete) / }),
  ).toHaveCount(0);
  await expect(
    main(page).getByRole("columnheader", { name: "Actions" }),
  ).toHaveCount(0);
  expect(own.asked).not.toContain("POST remembered-mappings");
});

for (const width of [390, 1280]) {
  test(`#2565 manages remembered mappings by keyboard at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 840 });
    const own = await serve(page);
    await own.seedMapping();
    await page.goto(MAPPINGS);
    await expect(words(page, "Spring file").first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(words(page, "Grace Field").first()).toBeVisible();

    const name = "Spring letter";
    await press(
      page,
      main(page).getByRole("button", { name: /^Rename People import/ }),
    );

    const rename = main(page).getByRole("textbox", {
      name: "Mapping name",
      exact: true,
    });

    await expect(rename).toBeFocused();
    await rename.fill(name);
    await page.keyboard.press("Enter");
    await expect(words(page, name).first()).toBeVisible();
    await page.reload();
    await expect(words(page, name).first()).toBeVisible();
    const find = main(page).getByRole("searchbox", { name: "Find a mapping" });
    await find.fill("No such list");
    await page.keyboard.press("Enter");
    await expect(words(page, "No mappings match your search.")).toBeVisible();
    expect(page.url()).toBe(new URL(MAPPINGS, baseURL()).href);
    await press(page, button(page, "Clear search"));
    const remove = button(page, `Delete ${name}`);
    await expect(remove).toBeVisible();

    const { violations } = await new AxeBuilder({ page })
      .include("main")
      .analyze();

    expect(violations).toEqual([]);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    await press(page, remove);

    await press(page, button(page, "Cancel"));
    await expect(remove).toBeFocused();
    await press(page, remove);

    const confirm = main(page).getByRole("textbox", {
      name: "Enter the mapping name",
    });

    await expect(confirm).toBeFocused();
    await confirm.fill("Other");
    await page.keyboard.press("Enter");
    await expectErrorOn(confirm, /^Enter the name shown above/);
    expect(
      own.asked.filter((key) => key === "POST remembered-mappings"),
    ).toHaveLength(1);
    await confirm.fill(name);
    await press(page, button(page, "Delete mapping"));
    await expect(words(page, "No remembered mappings yet.")).toBeVisible();
    expect(
      own.asked.filter((key) => key === "POST remembered-mappings"),
    ).toHaveLength(2);
  });
}

for (const width of [1280, 768, 390]) {
  test(`#2580 renames an import with the keyboard at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const own = await serve(page);
    await startImport(page);
    const address = page.url();
    const { name } = own.startedImport();
    const newName = `Familie Müller, ${"spring letter ".repeat(6)}2027`;

    const looks = async (picture: string) => {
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

      expect(violations).toEqual([]);
      await page.screenshot({
        path: test.info().outputPath(`${picture}-${width}.png`),
      });
    };

    await press(page, button(page, "Rename import"));
    await expect(nameField(page)).toBeFocused();
    await expect(nameField(page)).toHaveValue(name);
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await expectErrorOn(nameField(page), /^A name is needed\.$/);
    await expect(nameField(page)).toBeFocused();
    await expect(heading(page, name)).toBeVisible();
    expect(own.asked).not.toContain("POST name");
    await looks("name-needed");

    await page.keyboard.type(newName);
    await expectNoErrorOn(nameField(page), /A name is needed/);
    await page.keyboard.press("Enter");
    await expect(heading(page, newName)).toBeVisible();
    await expect(nameField(page)).toHaveCount(0);
    await expect(button(page, "Rename import")).toBeFocused();
    await expect(
      page
        .locator('[data-ui-sdk-announcer=""]')
        .filter({ hasText: "The new name is saved." }),
    ).toHaveCount(1);
    await expect(
      main(page).getByText(/^Renamed by Grace Field, \d+ \w+ \d{4}, /),
    ).toBeVisible();
    await expect(
      main(page).getByText("Started by Grace Field", { exact: true }),
    ).toBeVisible();
    await looks("name-saved");

    await own.become("view");
    await page.goto(address);
    await expect(heading(page, newName)).toBeVisible();
    await expect(main(page).getByText(/^Renamed by Grace Field/)).toBeVisible();
    await expect(button(page, "Rename import")).toHaveCount(0);

    await own.become("manage");
    await page.goto(address);
    await expect(button(page, "Rename import")).toBeVisible();
    await hideValues(page).click();
    await expect(heading(page, "Import name hidden")).toBeVisible();
    await expect(button(page, "Rename import")).toHaveCount(0);
    expect(await page.content()).not.toContain("Müller");
    expect(await page.content()).not.toContain("Grace Field");
  });
}

test("keeps values hidden on the Import page and on the list until the person shows them", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  await own.seedList(listed(own, { by: "colleague" }));
  await giveFile(page, PEOPLE, "Familie Müller.csv");
  await expect(main(page).getByText(/anabel@example\.org/)).toBeVisible();
  expect(await valuesOn(page, PEOPLE)).not.toEqual([]);
  const { name } = own.startedImport();

  const expectHidden = async () => {
    await expect(hideValues(page)).toBeChecked();
    expect(await valuesOn(page, PEOPLE)).toEqual([]);
    const shown = await page.content();

    for (const value of ["Müller", name, NAMES.colleague, "Grace Field"]) {
      expect(shown).not.toContain(value);
    }
  };

  await hideValues(page).click();
  await expect(heading(page, "Import name hidden")).toBeVisible();
  await expect(words(page, "File name hidden")).toBeVisible();
  await expectHidden();

  await main(page).getByRole("link", { name: "Imports", exact: true }).click();

  const hiddenLink = main(page).getByRole("link", {
    name: "Import name hidden",
  });

  await expect(hiddenLink).toBeVisible();
  await expect(
    main(page)
      .getByRole("table", { name: "Imports" })
      .getByRole("cell", { name: "Name not available", exact: true }),
  ).toBeVisible();
  await expectHidden();
  await main(page).getByRole("combobox", { name: "Started by" }).click();
  await expect(page.getByRole("option")).toHaveText(["Everyone"]);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(hiddenLink).toBeVisible();
  await expectHidden();

  await hiddenLink.click();
  await expect(words(page, "File name hidden")).toBeVisible();
  await expectHidden();
  await takeRow(page);
  await expectHidden();
  await decideColumns(page);
  await expectHidden();
  await checkRows(page);
  await expect(groupCount(page, "New")).toHaveText("New3");
  await expectHidden();
  await groupCount(page, "New").getByRole("link").click();
  await expect(main(page).getByText("Row 2", { exact: true })).toBeVisible();
  await expectHidden();

  await page.goto(LIST);
  await hideValues(page).click();
  await expect(main(page).getByRole("link", { name })).toBeVisible();
  await expect(words(page, NAMES.colleague)).toBeVisible();
  await openFromList(page, own);
  await step(page, "File").click();
  await expect(words(page, "Familie Müller.csv")).toBeVisible();
});

test("says the import is safe when its page fails, and the import still finishes", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  const address = page.url();
  const { name } = own.startedImport();
  await reachReview(page, manyPeople(150));
  await button(page, "Add 150 people").click();
  await expect(words(page, "You can leave this page.")).toBeVisible();
  await own.finishPart();
  await own.seedList(
    listed(own, { status: "importing", rows: 150, added: 100 }),
  );

  await own.failImportPage(true);
  await page.goto(address);
  await expect(heading(page, LOAD_FAILED)).toBeVisible();
  await expect(words(page, name)).toBeVisible();
  expect(await smallControls(page)).toEqual([]);
  await main(page)
    .getByRole("link", { name: "Go to the Imports list" })
    .click();
  await expect(main(page).getByRole("link", { name })).toBeVisible();

  await page.goto(address);
  await expect(heading(page, LOAD_FAILED)).toBeVisible();
  await own.finish();
  expect(own.people.size).toBe(150);
  await own.failImportPage(false);
  await button(page, "Try again").click();
  await expect(words(page, "150 of 150 rows finished")).toBeVisible();
  await expect(heading(page, LOAD_FAILED)).toHaveCount(0);
});

async function visitEachStep(
  page: Page,
  look: (place: string, opened?: Locator) => Promise<void>,
) {
  const lookInside = async (name: string) => {
    const opened = page.getByRole("listbox");
    await main(page).getByRole("combobox", { name, exact: true }).click();
    await expect(opened).toBeVisible();
    await look(`the choices of ${name}`, opened);
    await page.keyboard.press("Escape");
    await expect(opened).toHaveCount(0);
  };

  const own = await serve(page);
  knownPeople(own);
  await page.goto(LIST);
  await expect(
    heading(page, "Your ministry has no imports yet."),
  ).toBeVisible();
  await look("the empty list");

  await own.seedList(
    ...Array.from({ length: 30 }, () => ({ status: "draft" })),
  );
  await page.goto(LIST);
  await expect(words(page, "30 imports")).toBeVisible();
  await look("the list");

  for (const filter of ["Kind", "Status", "Started by"]) {
    await lookInside(filter);
  }

  await page.goto(`${LIST}/new`);
  await button(page, "Start this import").click();
  await expect(words(page, "Choose what you want to import.")).toBeVisible();
  await look("New import");
  await radio(page, "People import").click();
  await look("New import with a kind");

  await startImport(page);
  await button(page, "Rename import").click();
  await expect(nameField(page)).toBeVisible();
  await look("the name of an import");
  await button(page, "Cancel").click();
  await input(page).setInputFiles(csv("people.pdf", PEOPLE));
  await expect(button(page, "Choose a file")).toHaveAccessibleDescription(
    /We can't read this type of file\./,
  );
  await look("the choice of a file");

  await input(page).setInputFiles({
    name: "members.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(workbook(THREE_SHEETS)),
  });
  await expect(button(page, "Read this sheet")).toBeVisible();
  await look("the choice of a sheet");

  await step(page, "File").click();
  await button(page, "Choose another file").click();
  await giveFile(page, PROBLEMS);
  await look("the choice of a row");
  await takeRow(page);
  await look("the columns");
  await column(page, "First name")
    .getByRole("radio", { name: "Choose another field" })
    .click();
  await lookInside("Field in Asym");
  await decideColumns(page);
  await look("the decided columns");
  own.holdChecks();
  await checkRows(page);
  await look("the check");
  await own.finishChecks();
  await main(page).getByRole("link", { name: "1 row needs fixing" }).click();
  await expect(main(page).getByRole("grid")).toBeVisible();
  await look("the rows that need fixing");
  await lookInside("Column");
  await main(page)
    .getByRole("textbox", { name: "Find", exact: true })
    .fill("a@b@org");
  await expect(button(page, "Count changes")).toBeEnabled();
  await look("a value to find");
  await button(page, "Count changes").click();
  await expect(button(page, "Replace in 1 cell")).toBeEnabled();
  await look("the replacement");

  await button(page, "Choose another file").click();
  await giveFile(page, fileOf(["Fresh", "Same", "Taken", "Taken"]));
  await takeRow(page);
  await button(page, "Leave out several columns").click();
  await expect(button(page, "Leave these columns out")).toBeVisible();
  await look("several columns to leave out");
  await decideColumns(page);
  await look("a column that is left out");
  await checkRows(page);
  await own.finishChecks();
  await main(page)
    .getByRole("link", { name: "2 rows need your decision" })
    .click();
  await expect(heading(page, "Row 4")).toBeVisible();
  await look("the rows that need a decision");
  await button(page, "Leave out: 2 rows").click();
  const question = page.getByRole("alertdialog", { name: "Decide 2 rows?" });
  await expect(question).toBeVisible();
  await look("the decision about two rows", question);
  await question
    .getByRole("button", { name: "Leave out", exact: true })
    .click();
  await expect(button(page, "Add 1 person")).toBeVisible();
  await look("Review");

  await button(page, "Add 1 person").click();
  await expect(words(page, "You can leave this page.")).toBeVisible();
  await look("the running import");
  await own.finish();
  await button(page, "Show each row").click();
  await expect(
    main(page).getByRole("list", { name: "Added", exact: true }),
  ).toBeVisible();
  await look("the result");
}

test("asks no assistant and offers none on the list and at each step", async ({
  page,
}) => {
  const { asked, named, offered } = await watchAssistant(page);

  await visitEachStep(page, async (place) => {
    expect(offered(), place).toEqual([]);
  });

  expect([...named]).toEqual(
    expect.arrayContaining([
      "New import",
      "Which row names your columns?",
      "Decide 2 rows?",
      "Show each row",
    ]),
  );
  expect(offered()).toEqual([]);
  expect(asked).toEqual([]);
});

test("makes each control large enough to press on the list and at each step", async ({
  page,
}) => {
  await visitEachStep(page, async (place, opened) => {
    expect(await smallControls(page, opened), place).toEqual([]);
  });
});

test("ties each missing answer to its question, with one next step", async ({
  page,
}) => {
  const own = await serve(page);
  own.offer(FIELDS_WITH_ID);
  await page.goto(`${LIST}/new`);

  const kinds = main(page).getByRole("radiogroup", {
    name: "What do you want to import?",
  });

  await button(page, "Start this import").click();
  await expectErrorOn(kinds, /Choose what you want to import\.$/);
  await radio(page, "People import").click();
  await expectNoErrorOn(kinds, /Choose what you want to import\./);

  await startImport(page);
  await input(page).setInputFiles({
    name: "members.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(workbook(THREE_SHEETS)),
  });

  const sheets = main(page).getByRole("radiogroup", { name: /sheet/i });

  await button(page, "Read this sheet").click();
  await expectErrorOn(sheets, /Choose a sheet\.$/);
  await sheets.getByRole("radio").first().click();
  await expectNoErrorOn(sheets, /Choose a sheet\./);

  await startImport(page);
  await giveFile(page, fileWithIds("Fresh2x,Reyes,fresh@example.org,D-1"));

  const rows = main(page).getByRole("radiogroup", {
    name: "Which row names your columns?",
  });

  await button(page, "Use this row").click();
  await expectErrorOn(rows, /Choose the row that names your columns\.$/);
  await radio(page, "Row 1").click();
  await expectNoErrorOn(rows, /Choose the row that names your columns\./);

  await takeRow(page);
  const firstName = column(page, "First name").getByRole("radiogroup");
  await press(page, button(page, "Check the rows"));
  await expectErrorOn(firstName, /Confirm each column first\.$/);
  await decideColumns(page);
  await expectNoErrorOn(firstName, /Confirm each column first\./);

  const system = main(page).getByRole("textbox", {
    name: "Name of the system",
  });

  await press(page, button(page, "Check the rows"));
  await expectErrorOn(system, /Enter the name of the system\.$/);
  await system.fill("DonorPerfect");
  await expectNoErrorOn(system, /Enter the name of the system\./);
  expect(own.asked).not.toContain("POST columns");
});

test("ties what is wrong with a file to the file, with one next step", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);

  for (const name of ["people.ods", "people.pdf"]) {
    await input(page).setInputFiles(csv(name, PEOPLE));
    await expect(button(page, "Choose a file")).toHaveAccessibleDescription(
      name.endsWith(".ods")
        ? /We can't read this kind of spreadsheet file\. Save it as \.xlsx\.$/
        : /We can't read this type of file\. Choose a CSV, TSV, text or Excel \(\.xlsx\) file\.$/,
    );
  }

  own.say("infected");
  await input(page).setInputFiles(csv("people.csv", PEOPLE));

  const harmful = main(page).getByRole("alert").filter({
    hasText: "The File safety check found something harmful in this file.",
  });

  await expect(harmful).toHaveText(
    "The File safety check found something harmful in this file.Choose another file.",
  );
  await expect(harmful.locator("xpath=following-sibling::*")).toHaveCount(0);
  expect(await controls(page)).toEqual([
    ...AROUND_IT,
    "Rename import",
    "Choose another file",
    "Discard draft",
  ]);
  await expect(words(page, "people.csv")).toBeVisible();
  await expect(step(page, "File")).toContainText("Needs fixing");
});

test("says beside each wrong cell what happened and the next step", async ({
  page,
}) => {
  await serve(page);
  await startImport(page);
  await reachReview(page, PROBLEMS);
  await main(page).getByRole("link", { name: "1 row needs fixing" }).click();

  const row = main(page)
    .getByRole("grid", { name: "Problem cells" })
    .getByRole("row")
    .filter({ has: page.getByRole("gridcell", { name: "a@b@org" }) });

  await expect(row).toHaveCount(1);
  await expect(row.getByRole("gridcell").nth(3)).toHaveText(
    "One cell holds more than one email or phone number.Put each one in its own column.",
  );
  await main(page).getByText("Row 2 details").click();
  await expect(main(page).locator("details[open] p")).toHaveText([
    "Email: One cell holds more than one email or phone number.",
    "Put each one in its own column.",
  ]);
});
