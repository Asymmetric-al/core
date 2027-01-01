import { plantRecordsSchedule } from "./helpers/records-schedule";
import type { RecordsSchedule } from "./helpers/records-schedule";
import type { Page, Locator } from "@playwright/test";
import { withDisclosingCycles } from "./helpers/support-cycle-disclosures";
import { startSupportCycles } from "./helpers/support-cycles";
import type { SupportCycles } from "./helpers/support-cycles";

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
  showsWell,
  tabTo,
  warmUpSignedIn,
} from "./helpers/field-accounts-doorway";
import {
  withOwner,
  createPerson,
  deletePerson,
  DEMO,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const RECORDS = `${API}/records`;
const OPENING = `${API}/opening`;
const SET_UP = `/${DEMO}/field-accounts/set-up`;

const CYCLES = `${API}/cycles`;

async function pressByKeyboard(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

const runTag = randomUUID().slice(0, 6);
let finance: Person | null = null;
let development: Person | null = null;
let missionary: Person | null = null;
let outsider: Person | null = null;
let supportCycles: SupportCycles | null = null;
let recordsSchedule: RecordsSchedule | null = null;
const workerId = randomUUID();

async function reviewWorker() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  await withOwner(env, async (db) => {
    await db.query(
      "update public.parties set security_level_source = 'manual' where id = $1",
      [workerId],
    );
  });
}

async function holdsOnRecord() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{
      basis: string;
      reference: string;
      reason: string | null;
    }>(
      `select h.basis, h.reference, r.reason
         from private.field_records_holds as h
         left join private.field_records_hold_releases as r
           on r.tenant_id = h.tenant_id and r.legal_entity_id = h.legal_entity_id
          and r.hold_id = h.id
        where h.tenant_id = $1`,
      [DEMO],
    );

    return rows;
  });
}

const setupOf = (page: Page) =>
  page.getByRole("main").getByRole("region", {
    name: "Your setup",
    exact: true,
  });

const savesOpening = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === OPENING,
  );

async function giftsToPost() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ gifts: string; firstDay: string }>(
      `select count(*)::text as gifts, min(gift_date)::text as "firstDay" from public.donations d
        where tenant_id = $1 and status = 'completed'
          and not exists (select 1 from public.posted_gifts g where g.donation_id = d.id)`,
      [DEMO],
    );

    return rows[0] ?? { gifts: "", firstDay: "" };
  });
}

async function openingsKept() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ state: string }>(
      "select state from private.field_account_opening_manifests where tenant_id = $1 order by version",
      [DEMO],
    );

    return rows.map(({ state }) => state);
  });
}

async function setStaffRole(
  person: Person | null,
  staffRole: "development" | "finance",
) {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  await withOwner(env, (db) =>
    db.query(
      "update authz.memberships set staff_role = $3 where tenant_id = $1 and user_id = $2",
      [DEMO, person?.userId, staffRole],
    ),
  );
}

async function choose(page: Page, option: Locator) {
  await tabTo(page, option);
  await page.keyboard.press("Space");
  await expect(option).toBeChecked();
}

async function sendAsOneself(page: Page, send: Locator) {
  await tabTo(page, send);

  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.startsWith(API),
  );

  await page.keyboard.press("Enter");
  expect((await refused).status()).toBe(403);
  await confirmIdentity(page, finance);
  await expect(send).toBeFocused();
  await page.keyboard.press("Enter");
}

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
      CYCLES,
      `${CYCLES}/statements`,
      OPENING,
      `${OPENING}/review`,
      `${OPENING}/withdraw`,
      RECORDS,
      `${RECORDS}/list`,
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
      `/${DEMO}/settings/records`,
      SET_UP,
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
    await recordsSchedule?.remove();
    await supportCycles?.remove();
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

  test("finance prepares how Field Accounts begin by keyboard alone at 320 pixels, and nothing starts", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    const entity = await demoEntityName();

    const { gifts, firstDay } = await giftsToPost();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);
    await pressByKeyboard(
      page,
      page.getByRole("main").getByRole("link", {
        name: "Set up Field Accounts",
        exact: true,
      }),
    );
    await expect(page).toHaveURL(/\/field-accounts\/set-up$/u);
    await expect(page).toHaveTitle(/^Set up Field Accounts/u);

    const setup = setupOf(page);
    const status = setup.getByRole("status");
    const day = setup.getByLabel("First day", { exact: true });
    await expect(setup).toContainText(entity);
    await expect(
      setup.getByText("No opening is prepared yet.", { exact: false }),
    ).toBeVisible();
    await showsWell(page, "set-up-nothing-prepared");

    await pressByKeyboard(
      page,
      setup.getByRole("button", { name: "Review", exact: true }),
    );
    await expect(status).toHaveText(
      /^An opening from this day isn’t possible yet\. \d+ reasons? (?:is|are) below\.$/u,
    );

    const inTheWay = setup.getByRole("region", {
      name: "What stands in the way",
    });

    const cause = inTheWay.getByRole("listitem", {
      name: `${gifts} earlier gifts aren’t posted yet`,
      exact: true,
    });

    await expect(cause.getByRole("term")).toHaveText([
      "Why it matters",
      "Who can clear it",
      "What to do",
      "Cleared when",
    ]);
    await showsWell(page, "set-up-in-the-way");

    await tabTo(page, day);

    for (const part of ["month", "day", "year"]) {
      await test.step(`clear the ${part}`, async () => {
        await page.keyboard.press("Delete");
        await page.keyboard.press("ArrowRight");
      });
    }

    await expect(day).toHaveValue("");
    await expect(inTheWay).toHaveCount(0);
    await pressByKeyboard(
      page,
      setup.getByRole("button", { name: "Review", exact: true }),
    );

    const refusal = setup
      .getByRole("alert")
      .filter({ hasText: "This can’t be reviewed yet" });

    await expect(refusal).toBeFocused();
    await expect(day).toHaveAccessibleDescription(/Choose a day\./u);
    await showsWell(page, "set-up-day-missing");
    await refusal.focus();
    await pressByKeyboard(
      page,
      refusal.getByRole("link", { name: "Choose a day." }),
    );
    await expect(day).toBeFocused();
    await page.keyboard.type("12012026");
    await expect(day).toHaveValue("2026-12-01");
    await page.keyboard.press("Enter");

    const earlier = inTheWay.getByRole("button", {
      name: /^Use .+ and review again$/u,
    });

    await pressByKeyboard(page, earlier);
    await expect(status).toBeFocused();
    await expect(status).toHaveText(
      "The review is finished. Nothing is saved yet.",
    );
    await expect(day).toHaveValue(firstDay);

    const review = setup.getByRole("region", {
      name: "What this opening says",
    });

    await expect(review).toContainText("1 field account begins at zero on");
    await expect(review).toContainText(
      "Asym holds no gift or payment from before the first day.",
    );

    const prepare = review.getByRole("button", { name: "Prepare the opening" });
    const stated = review.getByRole("checkbox");

    const notStated = review
      .getByRole("alert")
      .filter({ hasText: "It wasn’t saved" });

    await expect(stated).toHaveAccessibleName(/^Outside Asym, .+ at zero\.$/u);
    await pressByKeyboard(page, prepare);
    await expect(notStated).toBeFocused();
    await showsWell(page, "set-up-not-stated");
    await expect.poll(openingsKept).toEqual([]);
    await notStated.focus();
    await pressByKeyboard(
      page,
      notStated.getByRole("link", { name: "Tick the box if this is true." }),
    );
    await expect(stated).toBeFocused();
    await page.keyboard.press("Space");
    await expect(stated).toBeChecked();
    await showsWell(page, "set-up-reviewed");

    const saved = savesOpening(page);
    await pressByKeyboard(page, prepare);
    expect((await saved).status()).toBe(200);
    await expect(status).toHaveText(
      "The opening is prepared. Preparing it doesn’t start the accounts.",
    );
    await expect(status).toBeFocused();
    await expect(setup).toContainText("An opening is prepared:");
    await expect(setup).toContainText(`${finance?.name} prepared it on`);
    await expect.poll(openingsKept).toEqual(["prepared"]);
    await showsWell(page, "set-up-prepared");

    await page.reload();
    await expect(setup).toContainText("An opening is prepared:");
    await expect(day).toHaveValue(firstDay);
    await page.goto(`/${DEMO}/field-accounts`);
    await expect(page.getByText(NOT_STARTED)).toBeVisible();
  });

  test("an opening that somebody else changed, or a right that has ended, saves nothing", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(SET_UP);

    const setup = setupOf(page);
    const day = setup.getByLabel("First day", { exact: true });
    await tabTo(page, day);
    await page.keyboard.type("08152024");
    await expect(day).toHaveValue("2024-08-15");
    await page.keyboard.press("Enter");

    const review = setup.getByRole("region", {
      name: "What this opening says",
    });

    await expect(review).toContainText(
      "This opening takes the place of the one for",
    );
    await tabTo(page, review.getByRole("checkbox"));
    await page.keyboard.press("Space");

    const context = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
      viewport: { width: 320, height: 900 },
      reducedMotion: "reduce",
    });

    const colleague = await context.newPage();
    await signInPerson(colleague, finance);
    await colleague.goto(SET_UP);

    const theirs = setupOf(colleague);
    const question = colleague.getByRole("alertdialog");

    const discard = theirs.getByRole("button", {
      name: "Discard this opening",
    });

    await pressByKeyboard(colleague, discard);
    await expect(question).toBeVisible();
    await expectFitsAndAccessible(colleague, "[role=alertdialog]");
    await capture(colleague, "set-up-discard-320");
    await colleague.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(discard).toBeFocused();
    await colleague.keyboard.press("Enter");
    await pressByKeyboard(
      colleague,
      question.getByRole("button", { name: "Discard", exact: true }),
    );
    await expect(theirs.getByRole("status")).toHaveText(
      "The opening is discarded.",
    );
    await expect(theirs.getByRole("status")).toBeFocused();
    await expect(theirs).toContainText("No opening is prepared now.");
    await showsWell(colleague, "set-up-discarded");
    await context.close();

    const late = savesOpening(page);
    await pressByKeyboard(
      page,
      review.getByRole("button", { name: "Prepare it again" }),
    );
    expect((await late).status()).toBe(409);
    await expect(
      setup.getByRole("alert").filter({ hasText: "It wasn’t saved" }),
    ).toBeFocused();
    await expect(setup).toContainText("No opening is prepared now.");
    await expect.poll(openingsKept).toEqual(["prepared", "withdrawn"]);
    await showsWell(page, "set-up-overtaken");
    await pressByKeyboard(
      page,
      setup.getByRole("button", { name: "Review again", exact: true }),
    );
    await expect(review).toContainText("1 field account begins at zero on");
    await tabTo(page, review.getByRole("checkbox"));
    await page.keyboard.press("Space");

    await setStaffRole(finance, "development");

    try {
      const refused = savesOpening(page);
      await pressByKeyboard(
        page,
        review.getByRole("button", { name: "Prepare the opening" }),
      );
      expect((await refused).status()).toBe(403);
      await expect(
        page.getByRole("heading", { name: "Page not found" }),
      ).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText(
        /opening|field account|set up/iu,
      );
      await expect.poll(openingsKept).toEqual(["prepared", "withdrawn"]);
    } finally {
      await setStaffRole(finance, "finance");
    }

    await page.goto(SET_UP);
    await expect(setup).toContainText("No opening is prepared now.");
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
    await expect(
      main.getByRole("heading", { level: 2, name: NOT_STARTED }),
    ).toBeVisible();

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

  test("a support cycle names what it leaves out, keeps what people are owed apart from what they got too much, and starts no account below zero", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await withDisclosingCycles(env, async (cycles) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 320, height: 900 });
      await signInPerson(page, cycles.finance);
      await page.goto(`/${cycles.belowZero}/field-accounts/cycles`);

      const main = page.getByRole("main");
      const first = main.getByRole("region", { name: "Support cycle 1" });
      const next = main.getByRole("region", { name: "Support cycle 2" });
      const close = main.getByRole("button", { name: "Close support cycle" });

      const says = async (cycle: Locator, sentences: readonly string[]) => {
        for (const sentence of sentences) {
          await expect(cycle.getByText(sentence)).toBeVisible();
        }
      };

      const checked = (cycle: Locator) =>
        cycle.getByRole("button", { name: /^What was checked/u });

      await says(first, [
        "The starting position puts an account below zero",
        "Asym starts no account below zero, and it doesn’t set the amount to zero either.",
      ]);
      await expect(close).toHaveCount(0);
      await showsWell(page, "cycles-below-zero");

      const otherDay =
        "1 refund or dispute counts on another day than your payment processor shows.";

      const evidence = [
        "2 items were cleared, 0 on the way and 0 not in its records.",
        "1 expense approved by the end of the period and still owed to people when this was checked, $10.00 in all.",
        "1 expense approved by the end of the period for which people had got more than they were owed when this was checked, $10.00 too much in all.",
        "1 gift to a fund that counts for no support assignment, $20.00 in all.",
      ];

      await page.goto(`/${cycles.tenant}/field-accounts/cycles`);
      await expect(first).toContainText("At the end$85.00");
      await checked(first).click();
      await says(first, [otherDay, ...evidence]);
      await showsWell(page, "cycles-disclosed");
      await close.click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Close support cycle" })
        .click();
      await expect(next).toContainText("At the start$85.00");

      await cycles.countTheOtherFund();
      await page.reload();
      await expect(next).toContainText("6 items are dated before");
      await checked(next).click();
      await says(next, [
        otherDay,
        "5 items were cleared, 0 on the way and 0 not in its records.",
      ]);
      await expect(next).not.toContainText("to a fund that counts for no");

      const closed = main.getByRole("listitem", {
        name: "Support cycle 1",
        exact: true,
      });

      await checked(closed).click();
      await says(closed, evidence);
      await showsWell(page, "cycles-next-part");
    });
  });

  test("finance closes a support cycle by keyboard alone at 320 pixels, and a late gift then changes the balance but not the closed cycle", async ({
    page,
  }) => {
    test.setTimeout(900_000);

    const day = new Intl.DateTimeFormat("en-US", {
      dateStyle: "long",
      timeZone: "UTC",
    });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    await tabTo(page, main.getByRole("link", { name: "See support cycles" }));
    await page.keyboard.press("Enter");
    await expect(
      main.getByRole("heading", { level: 1, name: "Support cycles" }),
    ).toBeVisible();
    await expect(
      main
        .getByRole("region", { name: "Open cycle" })
        .getByText("Not started", { exact: true }),
    ).toBeVisible();

    const close = main.getByRole("button", { name: "Close support cycle" });
    await expect(close).toHaveCount(0);
    await expectFitsAndAccessible(page);
    await capture(page, "cycles-not-started-320");

    supportCycles = await startSupportCycles(env);
    const { startsOn, through, postGift, countGift, closes } = supportCycles;
    const first = day.format(new Date(startsOn));
    const last = day.format(new Date(through));

    const refresh = main.getByRole("button", { name: "Refresh" });
    await refresh.focus();
    await page.keyboard.press("Enter");

    const open = main.getByRole("region", { name: "Support cycle 1" });

    const question = page.getByRole("alertdialog", {
      name: "Close support cycle 1?",
    });

    await pressByKeyboard(page, close);
    await expect(question).toBeVisible();
    const gift = await postGift(10, 10_000);
    await pressByKeyboard(
      page,
      question.getByRole("button", { name: "Close support cycle" }),
    );
    await expect(main.getByRole("alert")).toBeFocused();

    const issue = open.getByRole("listitem", {
      name: "1 gift isn’t counted in full",
      exact: true,
    });

    await expect(issue).toBeVisible();
    await expect(open).toContainText("Before closing1 issue to resolve");
    await expect(open).toContainText(
      "No gifts or reversals have been counted in this cycle.",
    );
    await expect(open).toContainText(`${first} to ${last}`);
    await expect(close).toHaveCount(0);
    expect(await closes()).toEqual([]);
    await expectFitsAndAccessible(page);
    await capture(page, "cycles-held-320");
    await pressByKeyboard(
      page,
      issue.getByRole("link", { name: /^Open the gift of/u }),
    );
    await expect(page).toHaveURL(
      new RegExp(`/${DEMO}/contributions\\?gift=${gift}$`, "u"),
    );
    const detail = page.getByRole("dialog", { name: "Contribution details" });
    await expect(detail).toContainText("$100.00");
    await page.goBack();
    await expect(issue).toBeVisible();
    await countGift(gift);
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(issue).toHaveCount(0);
    await expect(
      open.getByText("Ready to close", { exact: true }),
    ).toBeVisible();
    await expect(open).toContainText(`${first} to ${last}`);
    await expect(open).toContainText("At the end$100.00");
    await tabTo(page, close);
    await page.keyboard.press("Enter");

    await expect(question).toContainText(`${first} to ${last}`);
    await expect(question).toContainText("It changes no support balance.");
    await expectFitsAndAccessible(page, "[role=alertdialog]");
    await capture(page, "cycles-question-320");
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(close).toBeFocused();
    expect(await closes()).toEqual([]);

    const checked = open.getByRole("button", { name: /^What was checked/u });
    await tabTo(page, checked);
    await page.keyboard.press("Enter");
    await expect(
      open.getByText(`Every gift and gift reversal for these accounts`),
    ).toBeVisible();
    await showsWell(page, "cycles-ready");
    await page.setViewportSize({ width: 320, height: 900 });

    await close.focus();
    await page.keyboard.press("Enter");
    await tabTo(
      page,
      question.getByRole("button", { name: "Close support cycle" }),
    );
    await page.keyboard.press("Enter");
    await expect(
      main.getByRole("status").filter({
        hasText: `Support cycle 1 is closed. Its figures through ${last} are locked.`,
      }),
    ).toBeFocused();

    const kept = [{ number: "1", closing: "10000" }];
    expect(await closes()).toEqual(kept);

    const closed = main.getByRole("listitem", {
      name: "Support cycle 1",
      exact: true,
    });

    await tabTo(
      page,
      closed.getByRole("button", { name: /^Field accounts in this cycle/u }),
    );
    await page.keyboard.press("Enter");

    const account = closed.getByRole("listitem", {
      name: `Coastal field ${runTag}`,
    });

    await expect(account).toContainText("At the end$100.00");
    await expect(account).toContainText("Support balance now$100.00");

    await countGift(await postGift(12, 2500));
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(account).toContainText("Support balance now$125.00");
    await expect(account).toContainText("At the end$100.00");
    expect(await closes()).toEqual(kept);

    const next = main.getByRole("region", { name: "Support cycle 2" });
    await expect(next).toContainText("At the start$100.00");
    await expect(next).toContainText("At the end$125.00");
    await expect(next).toContainText("1 item is dated before");
    await showsWell(page, "cycles-closed");
    await page.setViewportSize({ width: 320, height: 900 });

    await main.getByRole("radio", { name: "Every month" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(
      main.getByRole("radio", { name: "Every two weeks" }),
    ).toBeChecked();
    await tabTo(page, main.getByRole("button", { name: "Save", exact: true }));
    await page.keyboard.press("Enter");
    await expect(
      main.getByRole("status").filter({
        hasText: "Saved. Cycles that begin from now on end every two weeks.",
      }),
    ).toBeFocused();
    await expectFitsAndAccessible(page);
  });

  test("staff without the right see no support cycle and cannot read statements", async ({
    page,
  }) => {
    await signInPerson(page, development);
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(API)) {
        asked.push(request.url());
      }
    });
    await page.goto(`/${DEMO}/field-accounts/cycles`);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    expect(asked).toEqual([]);

    for (const route of [CYCLES, `${CYCLES}/statements`]) {
      expect(
        await page.evaluate(async (url) => (await fetch(url)).status, route),
      ).toBe(403);
    }
  });

  test("finance places and releases a legal hold by keyboard alone at 320 pixels, and the page promises no period that nobody has reviewed", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    const label = `Coastal field ${runTag}`;
    const posted: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());

      if (request.method() === "POST" && pathname.startsWith(RECORDS)) {
        posted.push(pathname.slice(RECORDS.length));
      }
    });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");
    await tabTo(
      page,
      main.getByRole("link", { name: "See records & exports" }),
    );
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/records$/u);
    await expect(
      main.getByRole("heading", { level: 1, name: "Records & exports" }),
    ).toBeVisible();

    const policy = main.getByRole("region", { name: "Records policy" });
    const review = main.getByRole("region", { name: "Needs records review" });
    const holds = main.getByRole("region", { name: "Legal holds" });

    const assignments = policy.getByRole("listitem", {
      name: "Support assignments",
      exact: true,
    });

    await expect(
      policy.getByText("Not ready yet", { exact: true }),
    ).toBeVisible();
    await expect(
      review.getByRole("listitem", {
        name: "No reviewed period yet",
        exact: true,
      }),
    ).toContainText("Asym keeps all of these records.");
    await expect(
      main.getByRole("button", {
        name: /change the period|record the dates/iu,
      }),
    ).toHaveCount(0);
    await expect(
      main.getByText("You can’t make a copy here yet."),
    ).toBeVisible();
    await expect(main.getByText(label).filter({ visible: true })).toHaveCount(
      0,
    );
    await showsWell(page, "records-not-ready");

    await page.setViewportSize({ width: 320, height: 900 });

    const see = assignments.getByRole("button", {
      name: "See the records of Support assignments",
    });

    await tabTo(page, see);
    await page.keyboard.press("Enter");
    const list = page.getByRole("dialog", { name: "Support assignments" });
    await expect(
      list.getByRole("listitem", { name: "Name withheld" }),
    ).toContainText(
      "Nobody has reviewed the security level of a person in it.",
    );
    await expect(list).not.toContainText(label);
    await showsWell(page, "records-list", "[role=dialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(see).toBeFocused();

    const dialog = page.getByRole("alertdialog");
    const said = main.getByRole("status");
    const open = holds.getByRole("button", { name: "Place a legal hold" });
    const place = dialog.getByRole("button", { name: "Place the hold" });
    await expect(holds).toContainText("There is no legal hold.");
    await tabTo(page, open);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByText(/^Support assignments with a protected person/u),
    ).toBeVisible();
    await tabTo(page, place);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("alert").filter({ hasText: "It wasn’t saved" }),
    ).toBeFocused();
    await expect(dialog.getByRole("alert").getByRole("link")).toHaveText([
      "Choose why the records must stay.",
      "Write a reference.",
      "Choose today or a later day.",
    ]);
    await showsWell(page, "records-hold-problems", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    expect(posted).toEqual([]);

    await reviewWorker();
    await main.getByRole("button", { name: "Refresh" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      review.getByRole("listitem", {
        name: "Nobody has reviewed a person’s security level",
      }),
    ).toHaveCount(0);

    await tabTo(page, open);
    await page.keyboard.press("Enter");
    await choose(page, dialog.getByRole("radio", { name: "Lawsuit or claim" }));
    const whose = dialog.getByRole("combobox", { name: "Support assignment" });
    await tabTo(page, whose);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: label })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(whose).toContainText(label);
    await tabTo(page, dialog.getByLabel("Reference"));
    await page.keyboard.type("Case 12");
    const lookAgain = dialog.getByLabel("Look at it again on");
    const day = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const [year, month, date] = day.slice(0, 10).split("-");
    await tabTo(page, lookAgain);
    await page.keyboard.type(`${month}${date}${year}`);
    await expect(lookAgain).toHaveValue(day.slice(0, 10));
    await sendAsOneself(page, place);
    await expect(
      said.filter({
        hasText:
          "The hold is placed. Its records stay until somebody releases it.",
      }),
    ).toBeFocused();

    const hold = holds.getByRole("listitem", {
      name: `Lawsuit or claim: all records of ${label}`,
    });

    await expect(hold).toContainText("Case 12");
    await expect(hold).toContainText(`by ${finance?.name}`);
    await expect(assignments).toContainText("Under a legal hold1");
    await showsWell(page, "records-held");

    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, hold.getByRole("button", { name: "Release" }));
    await page.keyboard.press("Enter");
    await choose(
      page,
      dialog.getByRole("radio", { name: "The matter has ended" }),
    );
    await showsWell(page, "records-release", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, dialog.getByRole("button", { name: "Release the hold" }));
    await page.keyboard.press("Enter");
    await expect(
      said.filter({ hasText: "The hold is released." }),
    ).toBeFocused();
    await expect(holds).toContainText("There is no legal hold.");
    await expect(assignments).not.toContainText("Under a legal hold");
    expect(posted).toEqual(["/holds", "/holds", "/holds/release"]);
    expect(await holdsOnRecord()).toEqual([
      { basis: "litigation", reference: "Case 12", reason: "matter_ended" },
    ]);
  });

  test("finance chooses another reviewed period by keyboard alone at 320 pixels, and the cycle that closed before keeps the day it had", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    recordsSchedule = await plantRecordsSchedule(env, "support_cycle");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/settings/records`);

    const main = page.getByRole("main");
    const policy = main.getByRole("region", { name: "Records policy" });
    const dialog = page.getByRole("alertdialog");
    const said = main.getByRole("status");

    const cycles = policy.getByRole("listitem", {
      name: "Support cycles",
      exact: true,
    });

    const keptInYears = async (years: number) => {
      const see = cycles.getByRole("button", {
        name: "See the records of Support cycles",
      });

      await tabTo(page, see);
      await page.keyboard.press("Enter");
      const list = page.getByRole("dialog", { name: "Support cycles" });

      for (const name of [
        "Support cycle 1, USD",
        `Support cycle 1, USD, Coastal field ${runTag}`,
      ]) {
        await expect(
          list.getByRole("listitem", { name, exact: true }),
        ).toContainText(
          new RegExp(
            `Its period ends on [^.]*${new Date().getUTCFullYear() + years}\\.`,
            "u",
          ),
        );
      }

      await page.keyboard.press("Escape");
      await expect(see).toBeFocused();
    };

    await expect(
      policy.getByText("Partly in use", { exact: true }),
    ).toBeVisible();
    await expect(cycles).toContainText("7 years, as recommended");
    await keptInYears(7);

    const change = cycles.getByRole("button", {
      name: "Change the period of Support cycles",
    });

    const save = dialog.getByRole("button", { name: "Save the period" });
    await tabTo(page, change);
    await page.keyboard.press("Enter");
    await choose(page, dialog.getByRole("radio", { name: /^7 years/u }));
    await tabTo(page, save);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert").getByRole("link")).toHaveText([
      "This period counts already. Choose another one.",
      "Write why.",
    ]);
    await showsWell(page, "records-period-problems", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, dialog.getByRole("radio", { name: /^7 years/u }));
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("radio", { name: "10 years" })).toBeChecked();
    await tabTo(page, dialog.getByRole("textbox", { name: "Why" }));
    await page.keyboard.type("Our auditors ask for it");
    await sendAsOneself(page, save);
    await expect(
      said.filter({
        hasText: "Saved. The period of Support cycles is now 10 years.",
      }),
    ).toBeFocused();
    await expect(cycles).toContainText(
      "10 years, chosen by your organization. Recommended: 7 years.",
    );
    await keptInYears(7);
    await showsWell(page, "records-period-chosen");

    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(
      page,
      cycles.getByRole("button", {
        name: "Record the dates of Support cycles",
      }),
    );
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText("The period of 2 records has started.");
    await showsWell(page, "records-dates", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, dialog.getByRole("button", { name: "Record the dates" }));
    await page.keyboard.press("Enter");
    await expect(
      said.filter({ hasText: "The dates of 2 records are recorded." }),
    ).toBeFocused();
    await expect(cycles).toContainText("With a recorded date2");
    await expect(
      cycles.getByRole("button", { name: /record the dates/iu }),
    ).toHaveCount(0);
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
    await page.goto(`/${DEMO}/settings/records`);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(
      page.getByText(/records policy|records review|legal hold|kept for/iu),
    ).toHaveCount(0);

    for (const address of ["expenses", "reimbursements", "cycles", "set-up"]) {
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
      CYCLES,
      `${CYCLES}/statements`,
      OPENING,
      RECORDS,
      `${RECORDS}/list`,
    ]) {
      expect(
        await page.evaluate(async (url) => (await fetch(url)).status, route),
      ).toBe(403);
    }
  });
});
