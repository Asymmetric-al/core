import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { workbook } from "../unit/acceptance/issue-2087/harness";
import { fileOf, knownPeople } from "../unit/acceptance/issue-2561/people";
import type { Seed } from "../unit/acceptance/issue-2562/list-world";
import { THREE_SHEETS } from "../unit/acceptance/issue-2564/harness";
import {
  FIELDS as FIELDS_WITH_ID,
  fileOf as fileWithIds,
} from "../unit/acceptance/issue-2569/people";
import { openAs } from "./helpers/data-tools";
import type { Persona } from "./helpers/data-tools";
import {
  expectErrorOn,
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
  "Ana,Reyes,ana@example.org,38",
  "Ben,Okoro,ben@example.org,41",
  "Cy,Lindqvist,cy@example.org,",
].join("\n");

const PROBLEMS =
  "First name,Last name,Email\nAna,Reyes,a@b@org\nBen,Okoro,ben@example.org";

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
  await decideColumns(page);
  await checkRows(page);
  await expect(groupCount(page, "New")).toHaveText("New3");

  await own.endSession();
  await meetSignIn(page);
  await own.signInAgain();
  await openFromList(page, own);
  await expect(heading(page, "Review and import")).toBeVisible();
  await expect(groupCount(page, "New")).toHaveText("New3");
  await step(page, "Columns").click();

  for (const field of ["First name", "Last name", "Email"]) {
    await expect(radio(page, `Use as ${field}`)).toBeChecked();
  }

  await expect(
    column(page, "Shoe size").getByRole("radio", { name: NO_FIT }),
  ).toBeChecked();
  expect(own.people.size).toBe(0);
});

test("shows a View holder how an import goes, and no action", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  await own.seedList(listed(own));
  const address = page.url();

  const expectNoAction = async () => {
    await expect(
      main(page)
        .getByRole("button")
        .and(page.locator(":not([data-slot=stepper-trigger])")),
    ).toHaveCount(0);
    await expect(main(page).getByRole("radio")).toHaveCount(0);
    await expect(main(page).getByRole("textbox")).toHaveCount(0);
    await expect(input(page)).toHaveCount(0);
  };

  await own.become("view");
  await page.goto(address);
  await expect(
    words(page, "Someone in your ministry is preparing this import."),
  ).toBeVisible();
  await expectNoAction();

  await own.become("manage");
  await page.goto(address);
  await reachReview(page, manyPeople(150));
  await own.become("view");
  await page.goto(LIST);
  await expect(
    main(page).getByRole("link", { name: own.startedImport().name }),
  ).toBeVisible();
  await expect(
    main(page).getByRole("link", { name: "New import" }),
  ).toHaveCount(0);
  await openFromList(page, own);
  await expect(groupCount(page, "New")).toHaveText("New150");
  await expectNoAction();
  expect(await page.content()).not.toContain("ana1@example.org");

  await own.become("manage");
  await page.goto(address);
  await button(page, "Add 150 people").click();
  await expect(words(page, "You can leave this page.")).toBeVisible();
  await own.become("view");
  await page.goto(address);
  await expect(words(page, "0 of 150 rows finished")).toBeVisible();
  await expectNoAction();
  await own.become("manage");
  await own.finish();
  await own.become("view");
  await page.goto(address);
  await expect(words(page, "150 of 150 rows finished")).toBeVisible();
  expect(await page.content()).not.toContain("ana1@example.org");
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
  await expect(
    words(page, "You don't have permission to start this import."),
  ).toBeVisible();
  await expect(
    words(page, "Ask a person who may start imports."),
  ).toBeVisible();
  await expect(main(page).getByRole("button", { name: /^Add / })).toHaveCount(
    0,
  );
  expect(own.asked).not.toContain("POST confirm");
});

test("keeps values hidden on the Import page and on the list until the person shows them", async ({
  page,
}) => {
  const own = await serve(page);
  await startImport(page);
  await own.seedList(listed(own));
  await giveFile(page, PEOPLE, "Familie Müller.csv");
  await expect(main(page).getByText(/ana@example\.org/)).toBeVisible();
  const { name } = own.startedImport();

  const expectHidden = async () => {
    await expect(hideValues(page)).toBeChecked();
    const shown = await main(page).innerHTML();

    for (const value of ["ana@example.org", "Okoro", "Müller", name]) {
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
  await expectHidden();
  await page.reload();
  await expect(hiddenLink).toBeVisible();
  await expectHidden();

  await hiddenLink.click();
  await expect(words(page, "File name hidden")).toBeVisible();
  await expectHidden();

  await page.goto(LIST);
  await hideValues(page).click();
  await expect(main(page).getByRole("link", { name })).toBeVisible();
  await openFromList(page, own);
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
  look: (place: string) => Promise<void>,
) {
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

  await page.goto(`${LIST}/new`);
  await button(page, "Start this import").click();
  await expect(words(page, "Choose what you want to import.")).toBeVisible();
  await look("New import");

  await startImport(page);
  await input(page).setInputFiles(csv("people.pdf", PEOPLE));
  await expect(input(page)).toHaveCount(1);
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
  await decideColumns(page);
  await look("the decided columns");
  own.holdChecks();
  await checkRows(page);
  await look("the check");
  await own.finishChecks();
  await main(page).getByRole("link", { name: "1 row needs fixing" }).click();
  await expect(main(page).getByRole("grid")).toBeVisible();
  await look("the rows that need fixing");

  await button(page, "Choose another file").click();
  await giveFile(page, fileOf(["Fresh", "Same", "Taken"]));
  await takeRow(page);
  await decideColumns(page);
  await checkRows(page);
  await own.finishChecks();
  await main(page)
    .getByRole("link", { name: "1 row needs your decision" })
    .click();
  await expect(heading(page, "Row 4")).toBeVisible();
  await look("the rows that need a decision");
  await main(page)
    .getByRole("group", { name: "Your decision: Row 4" })
    .getByRole("button", { name: "Leave out" })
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
  const { asked, offered } = watchAssistant(page);

  await visitEachStep(page, async (place) => {
    await expect(offered, place).toHaveCount(0);
  });

  expect(asked).toEqual([]);
});

test("makes each control large enough to press on the list and at each step", async ({
  page,
}) => {
  await visitEachStep(page, async (place) => {
    expect(await smallControls(page), place).toEqual([]);
  });
});

test("ties each missing answer to its question, with one next step", async ({
  page,
}) => {
  const own = await serve(page);
  own.offer(FIELDS_WITH_ID);
  await page.goto(`${LIST}/new`);
  await button(page, "Start this import").click();
  await expectErrorOn(
    main(page).getByRole("radiogroup", { name: "What do you want to import?" }),
    /Choose what you want to import\.$/,
  );

  await startImport(page);
  await input(page).setInputFiles({
    name: "members.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(workbook(THREE_SHEETS)),
  });
  await button(page, "Read this sheet").click();
  await expectErrorOn(
    main(page).getByRole("radiogroup", { name: /sheet/i }),
    /Choose a sheet\.$/,
  );

  await startImport(page);
  await giveFile(page, fileWithIds("Fresh2x,Reyes,fresh@example.org,D-1"));
  await button(page, "Use this row").click();
  await expectErrorOn(
    main(page).getByRole("radiogroup", {
      name: "Which row names your columns?",
    }),
    /Choose the row that names your columns\.$/,
  );

  await takeRow(page);
  await press(page, button(page, "Check the rows"));
  await expectErrorOn(
    column(page, "First name").getByRole("radiogroup"),
    /Confirm each column first\.$/,
  );
  await decideColumns(page);
  await press(page, button(page, "Check the rows"));
  await expectErrorOn(
    main(page).getByRole("textbox", { name: "Name of the system" }),
    /Enter the name of the system\.$/,
  );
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

  await expect(harmful).toBeVisible();
  await expect(harmful.getByRole("paragraph")).toHaveCount(2);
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
  await main(page).getByText("Row 2 details").click();

  const [happened = "", nextStep = ""] = await main(page)
    .locator("details[open] p")
    .allTextContents();

  await expect(row).toContainText(happened.replace(/^Email: /, ""));
  expect(nextStep).not.toBe("");
  await expect(row).toContainText(nextStep);
});
