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
  SUPPORT_ASSIGNMENTS,
  SUPPORT_UPDATES,
  addWorker,
  capture,
  confirmIdentity,
  demoEntityName,
  env,
  expectFitsAndAccessible,
  missionaryURL,
  missionaryView,
  openMissionary,
  removeSupportAssignments,
  removeWorker,
  seedAssignmentWithAccess,
  showsWell,
  signInPerson,
  tabTo,
  turnExpenses,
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
const workerId = randomUUID();
let finance: Person | null = null;
let missionary: Person | null = null;
let outsider: Person | null = null;

test.describe("AL-1153, AL-1139 and AL-1161: Field Accounts publication and support updates", () => {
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

    finance = await createPerson(env, `pub-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    missionary = await createPerson(env, `pub-sup-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    outsider = await createPerson(env, `pub-out-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);
    await addWorker(workerId, missionary);
    await removeSupportAssignments();
    await seedAssignmentWithAccess(
      finance,
      missionary,
      workerId,
      `Coastal field ${runTag}`,
    );
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/field-accounts`,
      API,
      SUPPORT_ASSIGNMENTS,
      PEOPLE,
      SUPPORT_UPDATES,
      EXPENSE_PROGRAM,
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
  });

  test("finance changes which updates a person gets by keyboard alone at 320 pixels, and sees who reviews expenses apart from them", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const main = page.getByRole("main");

    const person = main
      .getByRole("region", { name: /^People & access/u })
      .getByRole("listitem");

    const openPeople = async () => {
      await main.getByRole("button", { name: /^People & access/u }).focus();
      await page.keyboard.press("Enter");
      await expect(person).toContainText("Can use the Support Workspace");
    };

    await openPeople();
    await expect(person).toContainText("No notifications yet");
    await expect(
      person.getByText("A gift arrives: in the app and by email", {
        exact: true,
      }),
    ).toBeVisible();

    const name = `Change updates for ${missionary?.name}`;
    const change = person.getByRole("button", { name });
    await tabTo(page, change);
    await page.keyboard.press("Enter");

    const form = person.getByRole("form", { name });
    await expect(form.getByRole("heading", { name })).toBeFocused();

    const byEmail = form
      .getByRole("group", { name: "A gift arrives" })
      .getByRole("checkbox", { name: "By email" });

    await tabTo(page, byEmail);
    await page.keyboard.press("Space");
    await expect(byEmail).not.toBeChecked();
    await expect(
      form.getByText("No balance moves. No closed history changes."),
    ).toBeVisible();
    await showsWell(page, "people-updates");
    await tabTo(page, form.getByRole("button", { name: "Save" }));

    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === SUPPORT_UPDATES,
    );

    await page.keyboard.press("Enter");
    expect((await answered).status()).toBe(200);
    await expect(person.getByRole("status")).toHaveText(
      `The updates for ${missionary?.name} are saved.`,
    );
    await expect(change).toBeFocused();

    await turnExpenses(page, finance, "on");
    await page.goto(`/${DEMO}/field-accounts`);
    await openPeople();
    await expect(
      person.getByText("A gift arrives: in the app", { exact: true }),
    ).toBeVisible();
    await expect(person).toContainText("Associated with this support balance");
    await expect(
      main.getByRole("region", { name: /^Responsibilities for/u }),
    ).toContainText(`${finance?.name} reviews.`);
    await expect(person).toHaveCount(1);
    await expect(person).not.toContainText(finance?.name ?? "");
    await expectFitsAndAccessible(page);
    await capture(page, "people-responsibilities-320");
    await turnExpenses(page, finance, "off");
  });

  test("finance reviews and saves a prospective missionary view by keyboard at 320 pixels", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const section = page.getByRole("region", {
      name: "What missionaries can see",
    });

    const opener = section.getByRole("button", {
      name: "Choose missionary view",
    });

    await opener.focus();
    await page.keyboard.press("Enter");
    const only = section.getByRole("button", { name: "Activity only" });
    await page.keyboard.press("Tab");
    await expect(only).toBeFocused();
    await page.keyboard.press("Space");
    await expect(only).toHaveAttribute("aria-pressed", "true");
    await expect(
      section.getByText(/recent gifts and reversals only/iu),
    ).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(section.getByText(/plus the support balance/u)).toBeVisible();
    await expectFitsAndAccessible(page);
    const save = section.getByRole("button", { name: "Save view" });
    await tabTo(page, save);
    await page.keyboard.press("Enter");
    await confirmIdentity(page, finance);
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(section.getByText("Missionary view saved.")).toBeVisible();
    await expect(
      section.getByRole("button", { name: "Change missionary view" }),
    ).toBeFocused();
    await expect(
      section.getByText(/Balance and activity · Since/u),
    ).toBeVisible();
    await expect(page.getByText(NOT_STARTED)).toBeVisible();
  });

  test("finance turns the missionary view off and on again by keyboard at 320 pixels, and the account goes and comes back", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    const own = await openMissionary(browser, missionary);
    const link = own.getByRole("link", { name: "Support account" });
    await expect(link).toBeVisible();
    await own.goto(`/${DEMO}/support`);
    await expect(own.getByText(OWN_NOT_STARTED)).toBeVisible();

    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/field-accounts`);

    const section = page.getByRole("region", {
      name: "What missionaries can see",
    });

    const opener = section.getByRole("button", {
      name: "Change missionary view",
    });

    const save = section.getByRole("button", { name: "Save view" });

    const chooseView = async (name: string) => {
      await opener.focus();
      await page.keyboard.press("Enter");
      const choice = section.getByRole("button", { name });
      await tabTo(page, choice);
      await page.keyboard.press("Space");
      await expect(choice).toHaveAttribute("aria-pressed", "true");
    };

    await chooseView("Nothing");
    await expect(
      section.getByText(/No menu link, page, activity or balance/u),
    ).toBeVisible();
    await expectFitsAndAccessible(page);
    await capture(page, "missionary-view-off-320");
    await tabTo(page, save);
    await page.keyboard.press("Enter");
    await confirmIdentity(page, finance);
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(section.getByText("Missionary view saved.")).toBeVisible();
    await expect(section.getByText(/^Nothing · Since/u)).toBeVisible();
    await expect(opener).toBeFocused();

    await own.reload();
    await expect(
      own.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(own).not.toHaveTitle(/support/iu);
    await expect(link).toHaveCount(0);

    const other = await openMissionary(browser, outsider);
    expect(await missionaryView(own, "support")).toEqual(
      await missionaryView(other, "support"),
    );
    await other.context().close();

    await chooseView("Balance and activity");
    await tabTo(page, save);
    await page.keyboard.press("Enter");
    await expect(
      section.getByText(/^Balance and activity · Since/u),
    ).toBeVisible();
    await own.goto(`/${DEMO}/support`);
    await expect(own.getByText(OWN_NOT_STARTED)).toBeVisible();
    await expect(link).toBeVisible();
    await own.context().close();
  });

  test("the missionary reads published activity and balance, including details and right-to-left layout", async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const own = await openMissionary(browser, missionary);
    await own.goto(`/${DEMO}/support`);
    await expect(own.getByText(OWN_NOT_STARTED)).toBeVisible();

    const recorded = {
      fieldAccountId: "account",
      legalEntityName: await demoEntityName(),
      currency: "usd",
      exponent: 2,
      status: "published",
      activity: [
        {
          kind: "gift_reversal",
          occurredOn: "2026-12-11",
          amountMinor: "-2500",
          supporter: null,
        },
        {
          kind: "gift",
          occurredOn: "2026-12-10",
          amountMinor: "10000",
          supporter: "Ada Safe",
        },
      ],
    };

    const respond = async (withBalance: boolean) => {
      await own.route(`**${OWN_SUPPORT}`, async (route) => {
        const live = await route.fetch();
        expect(live.status()).toBe(200);
        expect(live.headers()["cache-control"]).toContain("no-store");
        expect(await live.json()).toMatchObject({
          state: "found",
          accounts: [{ status: "not_started" }],
        });
        await route.fulfill({
          response: live,
          json: {
            state: "found",
            observedAt: "2026-12-12T12:00:00Z",
            accounts: [
              withBalance
                ? {
                    ...recorded,
                    balance: { amountMinor: "7500", pendingCount: "1" },
                  }
                : recorded,
            ],
          },
        });
      });
      await own.reload();
      await expect(own.getByText("Gift reversal")).toBeVisible();
      await expect(own.getByText("Private supporter")).toBeVisible();
      await own.unroute(`**${OWN_SUPPORT}`);
    };

    await respond(false);

    const detail = own
      .locator("summary")
      .filter({ hasText: "View details" })
      .first();

    await detail.focus();
    await own.keyboard.press("Enter");
    await expect(
      own.getByText(/The original gift stays on record/u),
    ).toBeVisible();
    await own.keyboard.press("Space");
    await expect(
      own.getByText(/The original gift stays on record/u),
    ).toBeHidden();
    await expect(own.locator("#workspace-content")).not.toContainText(
      /balance|still being checked/iu,
    );
    await expectFitsAndAccessible(own, "#workspace-content");
    await respond(true);
    await expect(
      own.getByText("Support balance", { exact: true }),
    ).toBeVisible();
    await expect(own.getByText(/1 gift is still being checked/u)).toBeVisible();
    await own.evaluate(() =>
      document.documentElement.setAttribute("dir", "rtl"),
    );
    await expect(own.getByText(/1 gift is still being checked/u)).toHaveCSS(
      "direction",
      "ltr",
    );
    await expectFitsAndAccessible(own, "#workspace-content");
    await capture(own, "recorded-support-rtl-320");
    await own.evaluate(() =>
      document.documentElement.setAttribute("dir", "ltr"),
    );
    await own.context().close();
  });
});
