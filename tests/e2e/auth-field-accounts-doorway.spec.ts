import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";

import { warmUpRoutes } from "./helpers/auth-mail";
import {
  API,
  EXPENSE_PROGRAM,
  NOT_STARTED,
  OWN_NOT_STARTED,
  OWN_SUPPORT,
  PEOPLE,
  PUBLICATION,
  REIMBURSEMENTS,
  SUBMITTED_EXPENSES,
  SUPPORT_ASSIGNMENTS,
  SUPPORT_SOURCES,
  SUPPORT_UPDATES,
  UNCHANGED,
  addWorker,
  capture,
  confirmIdentity,
  demoEntityName,
  env,
  expectFitsAndAccessible,
  missionaryURL,
  missionaryView,
  openMissionary,
  publishDemoEntity,
  rejectPartialTime,
  removeSupportAssignments,
  removeWorker,
  signInPerson,
  tabTo,
  warmUpSignedIn,
} from "./helpers/field-accounts-doorway";
import {
  createPerson,
  deletePerson,
  DEMO,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const runTag = randomUUID().slice(0, 6);
let finance: Person | null = null;
let development: Person | null = null;
let missionary: Person | null = null;
let outsider: Person | null = null;
const workerId = randomUUID();

test.describe("AL-1134, AL-1136, AL-1137, AL-1144 and AL-1184: the Field Accounts doorway in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(1_500_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error("The Field Accounts journey needs the local stack");
    }

    finance = await createPerson(env, `field-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `field-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    missionary = await createPerson(env, `support-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    outsider = await createPerson(env, `outside-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    await addWorker(workerId, missionary);
    await removeSupportAssignments();
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/field-accounts`,
      API,
      SUPPORT_ASSIGNMENTS,
      PEOPLE,
      SUPPORT_UPDATES,
      SUPPORT_SOURCES,
      EXPENSE_PROGRAM,
      SUBMITTED_EXPENSES,
      `${REIMBURSEMENTS}?section=ready`,
      `${REIMBURSEMENTS}/packages`,
      PUBLICATION,
    ]);
    await warmUpRoutes(missionaryURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/support`,
      OWN_SUPPORT,
    ]);
    await warmUpSignedIn(browser, baseURL, finance, [
      `/${DEMO}/field-accounts`,
      `/${DEMO}/contributions`,
      `/${DEMO}/settings`,
      `/${DEMO}/settings/expenses`,
    ]);
    await warmUpSignedIn(browser, missionaryURL, missionary, [
      `/${DEMO}/support`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeSupportAssignments();
    await removeWorker(workerId);
    await deletePerson(env, missionary);
    await deletePerson(env, outsider);
    await deletePerson(env, finance);
    await deletePerson(env, development);
  });

  test("finance staff open Field Accounts from the sidebar and use it by keyboard alone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}`);

    const link = page.getByRole("link", {
      name: "Field Accounts",
      exact: true,
    });

    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/field-accounts$/);

    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: "Field Accounts" }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { level: 2, name: NOT_STARTED }),
    ).toBeVisible();
    await expect(main.getByText("No support assignments yet")).toBeVisible();

    const refresh = main.getByRole("button", { name: "Refresh" });
    const contributions = main.getByRole("link", { name: "Contributions" });
    await expect(
      main.getByRole("button", { name: "Choose missionary view" }),
    ).toBeVisible();
    await expect(main.getByRole("button")).toHaveCount(3);
    await expect(refresh).toBeEnabled();
    await refresh.focus();
    await expect(refresh).toBeFocused();

    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === API,
    );

    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(contributions).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${DEMO}/contributions$`));
  });

  test("the page fits and has no accessibility violation at each width, light and dark", async ({
    page,
  }) => {
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle("dark", dark),
        colorScheme === "dark",
      );

      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.getByText(NOT_STARTED)).toBeVisible();
        await expect(
          page.getByText("No support assignments yet"),
        ).toBeVisible();
        await expectFitsAndAccessible(page);

        await capture(page, `not-started-${width}-${colorScheme}`);
      }
    }
  });

  test("finance staff confirm the currency and create a support assignment by keyboard alone", async ({
    page,
  }) => {
    const label = `Coastal field ${runTag}`;
    const entity = await demoEntityName();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");

    const open = main.getByRole("button", {
      name: "Create support assignment",
    });

    await open.focus();
    await page.keyboard.press("Enter");

    const form = main.getByRole("form", { name: "New support assignment" });
    await expect(
      form.getByRole("heading", { name: "New support assignment" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await expect(
      form.getByText(
        "Shown to finance staff and administrators only. You can’t rename it later.",
      ),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(
      form.getByRole("alert").filter({ hasText: "wasn’t created" }),
    ).toBeFocused();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `create-problems-${width}`);
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await form.getByRole("textbox", { name: "Name" }).focus();
    await page.keyboard.type(label);
    await page.keyboard.press("Tab");

    const currency = form.getByRole("checkbox", {
      name: `Use USD for the Field Accounts of ${entity}`,
    });

    await expect(currency).toBeFocused();
    await page.keyboard.press("Space");
    await expect(currency).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(
      form.getByRole("button", { name: "Create", exact: true }),
    ).toBeFocused();

    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === SUPPORT_ASSIGNMENTS,
    );

    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(
      main.getByRole("heading", { level: 2, name: "Support Assignments" }),
    ).toBeFocused();
    await expect(
      main.getByText("Support assignment created with its field account."),
    ).toBeVisible();

    const item = main
      .getByRole("list", { name: "Support Assignments" })
      .getByRole("listitem");

    await expect(item).toHaveCount(1);
    await expect(item).toContainText(label);
    await expect(item).toContainText(entity);
    await expect(item).toContainText("Field account in USD");
    await expect(main.getByText(NOT_STARTED)).toBeVisible();
    await expect(page).not.toHaveTitle(new RegExp(label, "u"));
    expect(page.url()).not.toContain(runTag);

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `created-${width}`);
    }
  });

  test("a second support assignment asks for no currency, and a name already used is refused", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    await main
      .getByRole("button", { name: "Create support assignment" })
      .click();
    await expect(
      main.getByText(/Its field account will use USD/u),
    ).toBeVisible();
    await expect(main.getByRole("checkbox")).toHaveCount(0);
    await main
      .getByRole("textbox", { name: "Name" })
      .fill(` COASTAL FIELD ${runTag} `);
    await main.getByRole("button", { name: "Create", exact: true }).click();

    const refusal = main
      .getByRole("form", { name: "New support assignment" })
      .getByRole("alert");

    await expect(refusal).toContainText(
      "already has a support assignment with this name",
    );
    await expect(refusal).toBeFocused();
    await expectFitsAndAccessible(page);
    await capture(page, "name-taken-320");
    await main.getByRole("button", { name: "Cancel" }).click();
    await expect(
      main.getByRole("button", { name: "Create support assignment" }),
    ).toBeFocused();
    await expect(
      main
        .getByRole("list", { name: "Support Assignments" })
        .getByRole("listitem"),
    ).toHaveCount(1);
  });

  test("finance staff choose what counts for a support assignment, and stop it, with the keyboard", async ({
    page,
  }) => {
    const label = `Coastal field ${runTag}`;
    const entity = await demoEntityName();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");

    const uncounted = main.getByRole("list", {
      name: `Counts nowhere: ${entity}`,
    });

    await expect(uncounted.getByRole("listitem").first()).toBeVisible();
    await main
      .getByRole("button", { name: `Gifts that count here for ${label}` })
      .focus();
    await page.keyboard.press("Enter");

    const panel = main.getByRole("group", {
      name: `Gifts that count for ${label}`,
    });

    await expect(
      panel.getByText("No missionary or fund counts here now."),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Add missionaries and funds" })
      .focus();
    await page.keyboard.press("Enter");

    const form = main.getByRole("form", { name: `Add to ${label}` });
    await expect(
      form.getByRole("heading", { name: `Add to ${label}` }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      form.getByRole("searchbox", { name: "Find a missionary or fund" }),
    ).toBeFocused();

    const choice = form.getByRole("checkbox").first();
    await expect(choice).toBeVisible();
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toBeChecked();
    await expect(form.getByText(/^Nothing is counted yet\./u)).toBeVisible();
    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes(API)) {
        saves.push(request.url());
      }
    });
    await page.keyboard.press("Enter");
    await form
      .getByRole("searchbox", { name: "Find a missionary or fund" })
      .focus();
    await page.keyboard.press("Enter");
    await expect(choice).toBeChecked();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `choose-sources-${width}`);
    }

    expect(saves).toEqual([]);
    await form.getByRole("button", { name: "Save", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeFocused();
    expect(saves).toHaveLength(1);
    await expect(panel.getByRole("status").first()).toContainText("Saved.");

    const stop = panel.getByRole("button", { name: /^Stop counting /u });
    await expect(stop.first()).toBeVisible();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `counted-sources-${width}`);
    }

    const before = await stop.count();
    await stop.first().focus();
    await page.keyboard.press("Enter");

    const question = page.getByRole("alertdialog");
    await expect(question).toBeVisible();
    await capture(page, "stop-counting-320");
    await page.setViewportSize({ width: 320, height: 256 });
    await expect
      .poll(async () => {
        const box = await question.boundingBox();

        return box !== null && box.y >= 0 && box.y + box.height <= 256;
      })
      .toBe(true);
    await question
      .getByRole("button", { name: "Stop counting", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      question.getByRole("button", { name: "Stop counting", exact: true }),
    ).toBeInViewport({ ratio: 0.95 });
    await page.setViewportSize({ width: 320, height: 900 });
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(stop.first()).toBeFocused();
    await page.keyboard.press("Enter");
    await question
      .getByRole("button", { name: "Stop counting", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(question).toBeHidden();
    await expect(stop).toHaveCount(before - 1);
    await expect(panel).toBeFocused();
  });

  test("finance adds a person by keyboard alone at 320 pixels", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    const opener = main.getByRole("button", { name: /^People & access/u });
    const label = await main.getByText("Field account in USD").boundingBox();
    const action = await opener.boundingBox();
    expect(action?.y).toBeGreaterThan(label?.y ?? Infinity);
    expect(label?.width).toBeGreaterThan(200);
    await opener.focus();
    await page.keyboard.press("Enter");

    const panel = main.getByRole("region", { name: /^People & access/u });
    await expect(panel.getByText("Nobody has been added yet")).toBeVisible();
    await panel.getByRole("button", { name: "Add a person" }).focus();
    await page.keyboard.press("Enter");

    const form = panel.getByRole("form", { name: "Add a person" });
    await expect(
      form.getByRole("heading", { name: "Add a person" }),
    ).toBeFocused();

    const picker = form.getByRole("combobox", { name: "Missionary" });
    await expect(picker).toContainText("Choose a missionary");
    await page.keyboard.press("Tab");
    await expect(picker).toBeFocused();
    await page.keyboard.press("Enter");

    const option = page.getByRole("option", { name: missionary?.name });
    await expect(option).toBeVisible();
    await page.keyboard.type(missionary?.name ?? "");
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(picker).toContainText(missionary?.name ?? "");
    await expect(picker).toBeFocused();
    await page.keyboard.press("Tab");

    const associated = form.getByRole("checkbox", {
      name: "Associated with this support balance",
    });

    await expect(associated).toBeFocused();
    await page.keyboard.press("Space");
    await expect(associated).toBeChecked();

    const mayUse = form.getByRole("checkbox", {
      name: "Can use the Support Workspace",
    });

    await mayUse.focus();
    await page.keyboard.press("Space");
    await expect(mayUse).toBeChecked();
    await expect(form.getByText(UNCHANGED)).toBeVisible();
    await expect(
      form.getByText("No balance moves. No closed history changes."),
    ).toBeVisible();
    await expectFitsAndAccessible(page);
    await capture(page, "people-add-320");
    await page.keyboard.press("Tab");
    const save = form.getByRole("button", { name: "Save" });
    await expect(save).toBeFocused();
    await rejectPartialTime(form, "Starts", save);

    const posted = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === PEOPLE,
      );

    const refused = posted();
    await page.keyboard.press("Enter");
    expect((await refused).status()).toBe(403);
    await confirmIdentity(page, finance);
    await expect(save).toBeFocused();
    await expect(save).toBeEnabled();
    await expect(associated).toBeChecked();
    await expect(mayUse).toBeChecked();
    await capture(page, "people-confirmed-320");

    const answered = posted();
    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(
      panel.getByRole("heading", { name: /^People & access/u }),
    ).toBeFocused();

    const person = panel.getByRole("listitem");
    await expect(person).toHaveCount(1);
    await expect(person).toContainText(missionary?.name ?? "");
    await expect(person).toContainText("Associated with this support balance");
    await expect(person).toContainText("Can use the Support Workspace");

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `people-${width}`);
    }
  });

  test("the missionary finds their support account from the menu, and loses it when access ends", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    await publishDemoEntity(finance);

    const own = await openMissionary(browser, missionary);
    await own.getByRole("link", { name: "Support account" }).click();
    await expect(own).toHaveURL(/\/support$/u);
    await expect(own.getByText(OWN_NOT_STARTED)).toBeVisible();
    await expect(own.getByText(await demoEntityName())).toBeVisible();
    await expect(own.getByText(`Coastal field ${runTag}`)).toHaveCount(0);
    await expect(own).toHaveTitle("Support account | Missionary Dashboard");
    await own.goBack();
    await expect(own).not.toHaveURL(/\/support$/u);
    await expect(own).not.toHaveTitle(/support/iu);
    await own.goForward();
    await expect(own).toHaveTitle("Support account | Missionary Dashboard");
    await expect(own.getByText(OWN_NOT_STARTED)).toBeVisible();

    for (const width of [1280, 320]) {
      await own.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(own, "#workspace-content");
      await capture(own, `own-support-${width}`);
    }

    await own.setViewportSize({ width: 1280, height: 900 });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    await main.getByRole("button", { name: /^People & access/u }).click();

    const panel = main.getByRole("region", { name: /^People & access/u });
    await panel.getByRole("button", { name: /^End association/u }).click();
    await expect(
      panel.getByText("Ending this doesn’t change what they can see."),
    ).toBeVisible();
    await expect(panel.getByText(UNCHANGED)).toBeVisible();
    await expectFitsAndAccessible(page);
    await capture(page, "people-end-320");
    await panel
      .getByRole("button", { name: "Withdraw access", exact: true })
      .click();

    const withdraw = panel
      .getByRole("form")
      .getByRole("button", { name: "Withdraw access", exact: true });

    await expect(panel.getByRole("form").getByText(UNCHANGED)).toBeVisible();
    await withdraw.click();
    await confirmIdentity(page, finance);
    await withdraw.click();
    await expect(panel.getByRole("listitem")).toContainText(
      "No workspace access",
    );
    await expect(panel.getByRole("listitem")).toContainText(
      "Associated with this support balance",
    );
    await own.reload();
    await expect(
      own.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(own).not.toHaveTitle(/support/iu);
    await expect(
      own.getByRole("link", { name: "Support account" }),
    ).toHaveCount(0);
    await own.context().close();

    await panel.getByRole("button", { name: /^End association/u }).click();
    const endForm = panel.getByRole("form");
    await endForm.getByRole("radio", { name: "No longer takes part" }).click();
    const end = endForm.getByRole("button", { name: "End association" });
    await rejectPartialTime(endForm, "Ends", end);
    await end.press("Enter");
    await expect(panel.getByRole("status")).toHaveText(
      `The association of ${missionary?.name} has ended.`,
    );
  });

  test("finance staff turn expenses on and off by keyboard alone at 320 pixels, and a missionary sees no trace", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    const own = await openMissionary(browser, missionary);
    const before = await missionaryView(own, "expenses");
    expect(before.trace).toBe(false);
    expect(before.menu).toContain("Partners");
    expect(before.menu.join(" ")).not.toMatch(/expense/iu);
    await expect(missionaryView(own, "support")).resolves.toEqual(before);

    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/settings`);
    const main = page.getByRole("main");
    await tabTo(page, main.getByRole("link", { name: /^Expenses/u }));
    await page.keyboard.press("Enter");
    await expect(
      main.getByRole("heading", { level: 1, name: "Expenses" }),
    ).toBeVisible();
    await expect(main.getByText("Off.", { exact: true })).toBeVisible();
    await expectFitsAndAccessible(page);
    await capture(page, "expenses-off-320");

    const turnOn = main.getByRole("button", { name: "Turn on" });
    await tabTo(page, turnOn);
    await page.keyboard.press("Enter");
    const missing = main.getByRole("link", { name: "Choose who reviews." });
    await expect(missing).toBeVisible();
    await expectFitsAndAccessible(page);
    await capture(page, "expenses-missing-320");
    await page.keyboard.press("Tab");
    await expect(missing).toBeFocused();
    await page.keyboard.press("Enter");
    const reviewer = main.getByRole("combobox", { name: "Reviewer" });
    await expect(reviewer).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expect(reviewer).not.toContainText("Choose a person");
    await tabTo(page, turnOn);
    await page.keyboard.press("Enter");
    await expect(
      main.getByRole("status").filter({ hasText: "Saved" }),
    ).toBeFocused();
    await expect(main.getByText(/^These settings began on/u)).toBeVisible();

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);
      await capture(page, `expenses-on-${width}`);
    }

    await expect(missionaryView(own, "expenses")).resolves.toEqual(before);
    await own.context().close();

    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, main.getByRole("button", { name: "Turn off" }));
    await page.keyboard.press("Enter");
    const question = page.getByRole("alertdialog");
    await expect(question).toBeVisible();
    await tabTo(page, question.getByRole("button", { name: "Turn off" }));
    await page.keyboard.press("Enter");
    await expect(main.getByText("Off.", { exact: true })).toBeVisible();
    await expect(
      main.getByRole("status").filter({ hasText: "Saved" }),
    ).toBeFocused();
  });

  test("a missionary without access gets no menu entry, and the page answers not found", async ({
    browser,
  }) => {
    const own = await openMissionary(browser, outsider);
    await expect(
      own.getByRole("link", { name: "Partners", exact: true }),
    ).toBeVisible();

    const answered = own.waitForResponse(
      async (response) =>
        new URL(response.url()).pathname === OWN_SUPPORT &&
        response.status() === 200 &&
        (await response.text().catch(() => "")) === '{"state":"not_found"}',
    );

    await own.goto(`/${DEMO}/support`);
    await answered;
    await expect(
      own.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeVisible();
    await expect(own).not.toHaveTitle(/support/iu);
    await expect(
      own.getByRole("link", { name: "Support account" }),
    ).toHaveCount(0);
    await expectFitsAndAccessible(own, "#workspace-content");
    await capture(own, "own-support-not-found");
    await own.context().close();
  });

  test("staff without the right get no link, and the page asks the server nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, development);
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(API)) {
        asked.push(request.url());
      }
    });
    await page.goto(`/${DEMO}`);
    await expect(
      page.getByRole("link", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Field Accounts", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${DEMO}/field-accounts`);
    await expect(page.getByText("No access to Field Accounts")).toBeVisible();
    await expect(page.getByText(NOT_STARTED)).toHaveCount(0);
    await page.goto(`/${DEMO}/settings/expenses`);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(page.getByText(/support assignment|reviewer/iu)).toHaveCount(
      0,
    );

    for (const address of ["expenses", "reimbursements"]) {
      await page.goto(`/${DEMO}/field-accounts/${address}`);
      await expect(
        page.getByRole("heading", { name: "Page not found" }),
      ).toBeVisible();
    }

    expect(asked).toEqual([]);

    for (const route of [
      API,
      SUPPORT_ASSIGNMENTS,
      PEOPLE,
      SUPPORT_UPDATES,
      SUPPORT_SOURCES,
      EXPENSE_PROGRAM,
      SUBMITTED_EXPENSES,
      `${REIMBURSEMENTS}?section=ready`,
      `${REIMBURSEMENTS}/packages`,
      PUBLICATION,
    ]) {
      expect(
        await page.evaluate(async (url) => (await fetch(url)).status, route),
      ).toBe(403);
    }
  });
});
