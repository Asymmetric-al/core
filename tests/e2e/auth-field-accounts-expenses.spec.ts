import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import { z } from "zod";

import { warmUpRoutes } from "./helpers/auth-mail";
import {
  API,
  EXPENSE_PROGRAM,
  OWN_EXPENSES,
  REIMBURSEMENTS,
  SUBMITTED_EXPENSES,
  addWorker,
  capture,
  env,
  expectFitsAndAccessible,
  missionaryURL,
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

test.describe("AL-1184, AL-1185, AL-1192 and AL-1212: expenses and reimbursements", () => {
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

    finance = await createPerson(env, `exp-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    missionary = await createPerson(env, `exp-sup-${runTag}`, [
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
      EXPENSE_PROGRAM,
      SUBMITTED_EXPENSES,
      `${REIMBURSEMENTS}?section=ready`,
      `${REIMBURSEMENTS}/packages`,
    ]);
    await warmUpRoutes(missionaryURL, ["/login", `/${DEMO}`, OWN_EXPENSES]);
    await warmUpSignedIn(browser, baseURL, finance, [
      `/${DEMO}/field-accounts`,
      `/${DEMO}/settings/expenses`,
      `/${DEMO}/field-accounts/expenses`,
      `/${DEMO}/field-accounts/reimbursements`,
    ]);
    await warmUpSignedIn(browser, missionaryURL, missionary, [
      `/${DEMO}/expenses`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeSupportAssignments();
    await removeWorker(workerId);
    await deletePerson(env, missionary);
    await deletePerson(env, finance);
  });

  test("a missionary writes down 173.42 and sends it by keyboard alone at 320 pixels, and its reviewer sees it", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    await signInPerson(page, finance);
    await turnExpenses(page, finance, "on");

    const own = await openMissionary(browser, missionary);
    const content = own.locator("#workspace-content");
    const entry = own.getByRole("link", { name: "Expenses", exact: true });
    await expect(entry).toBeVisible();

    const read = own.waitForResponse(
      async (response) =>
        new URL(response.url()).pathname === OWN_EXPENSES &&
        (await response.text().catch(() => "")).includes('"choices"'),
    );

    await entry.focus();
    await own.keyboard.press("Enter");
    await expect(own).toHaveURL(/\/expenses$/u);

    const { choices } = z
      .object({ choices: z.array(z.object({ today: z.iso.date() })) })
      .parse(await (await read).json());

    const today = choices[0]?.today ?? "";
    const [year, month, day] = today.split("-");
    await expect(own).toHaveTitle("Expenses | Missionary Dashboard");
    await own.setViewportSize({ width: 320, height: 900 });
    await expect(
      content.getByText("You haven’t written down an expense yet."),
    ).toBeVisible();
    await expectFitsAndAccessible(own, "#workspace-content");
    await capture(own, "own-expenses-empty-320");
    await tabTo(own, content.getByRole("button", { name: "Add an expense" }));
    await own.keyboard.press("Enter");
    await expect(
      content.getByRole("heading", { name: "Add an expense" }),
    ).toBeFocused();

    const save = content.getByRole("button", { name: "Save and check" });
    await tabTo(own, save);
    await own.keyboard.press("Enter");
    const paidOn = content.getByLabel("Day you paid");
    await expect(paidOn).toBeFocused();
    await expect(content.getByText("Enter the day you paid.")).toBeVisible();
    await expect(content.getByText("Enter who you paid.")).toBeVisible();
    await expectFitsAndAccessible(own, "#workspace-content");
    await capture(own, "own-expense-missing-320");

    await own.keyboard.type(`${month}${day}${year}`);
    await expect(paidOn).toHaveValue(today);

    for (const [label, words] of [
      ["Who you paid", "Corner Hardware"],
      ["What it was for", "Tools for the clinic roof"],
      ["Amount in USD", "173.42"],
    ] as const) {
      await tabTo(own, content.getByLabel(label));
      await own.keyboard.type(words);
    }

    const paid = content.getByRole("checkbox", { name: "I paid this myself" });
    await tabTo(own, paid);
    await own.keyboard.press("Space");
    await expect(paid).toBeChecked();
    await tabTo(own, save);
    await own.keyboard.press("Enter");
    await expect(
      content.getByRole("heading", { name: "Check it, then send it" }),
    ).toBeFocused();
    await expect(content.getByText("$173.42")).toBeVisible();
    await showsWell(own, "own-expense-check", "#workspace-content");

    const sent: string[] = [];
    own.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === OWN_EXPENSES
      ) {
        sent.push(request.url());
      }
    });
    await tabTo(
      own,
      content.getByRole("button", { name: "Send", exact: true }),
    );
    await own.keyboard.press("Enter");
    await own.keyboard.press("Enter");
    await expect(content.getByText("Sent to your finance team.")).toBeVisible();
    await expect(
      content.getByRole("heading", { name: "Your expenses" }),
    ).toBeFocused();

    const mine = content.getByRole("listitem", { name: "Corner Hardware" });
    await expect(mine).toContainText("$173.42");
    await expect(mine).toContainText(/Sent /u);
    expect(sent).toHaveLength(1);
    await showsWell(own, "own-expenses", "#workspace-content");

    await page.goto(`/${DEMO}/field-accounts`);
    const see = page.getByRole("link", { name: "See submitted expenses" });
    await expect(see).toBeVisible();
    await see.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/field-accounts\/expenses$/u);
    const submitted = page.getByRole("listitem", { name: "Corner Hardware" });
    await expect(submitted).toContainText("$173.42");
    await expect(submitted).toContainText(missionary?.name ?? "");
    await expect(submitted).toContainText("You review this.");
    await showsWell(page, "submitted-expenses");

    await turnExpenses(page, finance, "off");
    await own.reload();
    await expect(
      content.getByText(/doesn’t take new expenses here right now/u),
    ).toBeVisible();
    await expect(mine).toContainText("$173.42");
    await own.context().close();
  });

  test("the missionary corrects 173.42 and the reviewer approves 137.42 once, by keyboard alone at 320 pixels", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    const words = "Which roof was it?";
    await signInPerson(page, finance);
    await turnExpenses(page, finance, "on");
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(`/${DEMO}/field-accounts/expenses`);

    const submitted = page.getByRole("listitem", { name: "Corner Hardware" });
    const dialog = page.getByRole("alertdialog");
    const ask = dialog.getByRole("button", { name: "Ask for information" });

    await tabTo(
      page,
      submitted.getByRole("button", { name: "Ask for information" }),
    );
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await tabTo(page, ask);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByText("Write what you need to know."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "What do you need to know?" }),
    ).toBeFocused();
    await expectFitsAndAccessible(page, "[role=alertdialog]");
    await capture(page, "expense-ask-missing-320");
    await page.keyboard.type(words);
    await tabTo(page, ask);
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        "Asked about Corner Hardware. They can answer and send it again.",
      ),
    ).toBeVisible();
    await expect(submitted).toBeFocused();
    await expect(submitted).toContainText(words);
    await showsWell(page, "submitted-expenses-asked");

    const own = await openMissionary(browser, missionary);
    const content = own.locator("#workspace-content");
    const mine = content.getByRole("listitem", { name: "Corner Hardware" });
    await own.setViewportSize({ width: 320, height: 900 });
    await own.goto(`/${DEMO}/expenses`);
    await expect(mine).toContainText(words);
    await showsWell(own, "own-expenses-asked", "#workspace-content");
    await tabTo(own, mine.getByRole("button", { name: "Change" }));
    await own.keyboard.press("Enter");
    await tabTo(own, content.getByLabel("What it was for"));
    await own.keyboard.press("End");
    await own.keyboard.type(", the big one");
    await tabTo(own, content.getByLabel("Amount in USD"));
    await own.keyboard.press("ControlOrMeta+a");
    await own.keyboard.type("137.42");
    await tabTo(own, content.getByRole("button", { name: "Save and check" }));
    await own.keyboard.press("Enter");
    await expect(
      content.getByRole("heading", { name: "Check it, then send it" }),
    ).toBeFocused();
    await expect(content.getByText("Amount to send")).toBeVisible();
    await expect(content.getByText("$137.42", { exact: true })).toBeVisible();
    await expect(content.getByText("Last amount sent")).toBeVisible();
    await expect(content.getByText("$173.42", { exact: true })).toBeVisible();
    await expectFitsAndAccessible(own, "#workspace-content");

    const refresh = page.getByRole("button", { name: "Refresh" });
    await page.setViewportSize({ width: 320, height: 900 });
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(submitted).toContainText("Last submitted $173.42");
    await expect(submitted).not.toContainText("$137.42");
    await expect(submitted).not.toContainText("the big one");
    await expect(
      submitted.getByRole("button", { name: "Approve" }),
    ).toHaveCount(0);

    await tabTo(
      own,
      content.getByRole("button", { name: "Send", exact: true }),
    );
    await own.keyboard.press("Enter");
    await expect(content.getByText("Sent to your finance team.")).toBeVisible();

    await expect(mine).toContainText("Resubmitted $137.42");
    await expect(mine).toContainText("Previously submitted $173.42.");
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(submitted).toContainText("clinic roof, the big one");
    await expect(submitted).toContainText("Resubmitted $137.42");
    await expect(submitted).toContainText("Previously submitted $173.42.");
    await expect(submitted).toContainText(
      "This replaces what they sent before.",
    );
    await tabTo(page, submitted.getByRole("button", { name: "Approve" }));
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText("No money moves");
    await showsWell(page, "expense-approve", "[role=alertdialog]");

    const approvals: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === SUBMITTED_EXPENSES
      ) {
        approvals.push(request.url());
      }
    });
    await tabTo(page, dialog.getByRole("button", { name: "Approve" }));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Approved: Corner Hardware.")).toBeVisible();
    await expect(submitted).toContainText(/owes .* \$137\.42\./u);
    await expect(submitted.getByRole("button")).toHaveCount(0);
    expect(approvals).toHaveLength(1);
    await showsWell(page, "submitted-expenses-approved");

    await own.reload();
    await expect(mine).toContainText(/owes you \$137\.42\./u);
    await expect(mine.getByRole("button")).toHaveCount(0);
    await showsWell(own, "own-expenses-approved", "#workspace-content");
    await own.context().close();
    await turnExpenses(page, finance, "off");
  });

  test("finance hands 137.42 over outside Asym and records its payment once, by keyboard alone at 320 pixels", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);
    const name = `${missionary?.name} Corner Hardware`;
    const posted: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());

      if (request.method() === "POST" && pathname.startsWith(REIMBURSEMENTS)) {
        posted.push(pathname.slice(REIMBURSEMENTS.length));
      }
    });

    await signInPerson(page, finance);
    await turnExpenses(page, finance, "on");
    await page.setViewportSize({ width: 320, height: 900 });

    const read = page.waitForResponse((response) => {
      const { pathname, search } = new URL(response.url());

      return pathname === REIMBURSEMENTS && search === "?section=ready";
    });

    await page.goto(`/${DEMO}/field-accounts`);
    const see = page.getByRole("link", { name: "See reimbursements" });
    await expect(see).toBeVisible();
    await see.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/field-accounts\/reimbursements$/u);

    const { amounts } = z
      .object({
        amounts: z.array(
          z.object({ merchant: z.string(), incurredOn: z.iso.date() }),
        ),
      })
      .parse(await (await read).json());

    const day =
      amounts.find(({ merchant }) => merchant === "Corner Hardware")
        ?.incurredOn ?? "";

    const [year, month, date] = day.split("-");
    const typedDay = `${month}${date}${year}`;

    const ready = page.getByRole("region", {
      name: "Ready for external processing",
    });

    const waiting = page.getByRole("region", {
      name: "Waiting on external process",
    });

    const recorded = page.getByRole("region", {
      name: "Payment evidence received",
    });

    const dialog = page.getByRole("alertdialog");
    const said = page.getByRole("status");
    const chosen = ready.getByRole("checkbox", { name });
    await expect(chosen).toBeVisible();
    await expect(
      page.getByRole("button", { name: /\bpay\b|send money|mark/iu }),
    ).toHaveCount(0);
    await tabTo(page, chosen);
    await page.keyboard.press("Space");
    await expect(ready.getByText("1 expense chosen, $137.42.")).toBeVisible();
    await showsWell(page, "reimbursements-ready");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(
      page,
      ready.getByRole("button", { name: "Prepare payment package" }),
    );
    await page.keyboard.press("Enter");
    await expect(
      said.filter({ hasText: "The payment package is prepared." }),
    ).toBeFocused();

    const onePackage = page.getByRole("listitem", {
      name: "Payment package 1",
    });

    await expect(onePackage).toContainText("$137.42");
    const downloading = page.waitForEvent("download");
    await tabTo(
      page,
      onePackage.getByRole("button", { name: "Download payment package" }),
    );
    await page.keyboard.press("Enter");
    const file = await downloading;
    expect(file.suggestedFilename()).toBe("reimbursement-package-1.csv");
    await expect(ready.getByRole("listitem", { name })).toBeVisible();
    await expect(waiting.getByRole("listitem")).toHaveCount(0);
    await showsWell(page, "reimbursements-package");

    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(
      page,
      onePackage.getByRole("button", { name: "Record external handoff" }),
    );
    await page.keyboard.press("Enter");

    const handOver = dialog.getByRole("button", {
      name: "Record external handoff",
    });

    await tabTo(page, handOver);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("link", { name: "Write who or what received it." }),
    ).toBeVisible();
    await showsWell(page, "reimbursements-handoff", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, dialog.getByLabel("Who or what received it"));
    await page.keyboard.type("Payroll office");
    const asFile = dialog.getByRole("radio", { name: "I sent the file" });
    await tabTo(page, asFile);
    await page.keyboard.press("Space");
    await expect(asFile).toBeChecked();
    const handedOn = dialog.getByLabel("Day of the handoff");
    await tabTo(page, handedOn);
    await page.keyboard.type(typedDay);
    await expect(handedOn).toHaveValue(day);
    await tabTo(page, handOver);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(
      said.filter({ hasText: "Recorded: payment package 1 is handed over." }),
    ).toBeFocused();
    const handed = waiting.getByRole("listitem", { name });
    await expect(handed).toContainText(
      "Payment package 1 was handed over to Payroll office",
    );
    await expect(onePackage).toHaveCount(0);
    const again = page.waitForEvent("download");
    await tabTo(
      page,
      handed.getByRole("button", { name: "Download payment package" }),
    );
    await page.keyboard.press("Enter");
    expect((await again).suggestedFilename()).toBe(
      "reimbursement-package-1.csv",
    );
    await showsWell(page, "reimbursements-waiting");

    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(
      page,
      handed.getByRole("button", { name: "Record payment confirmation" }),
    );
    await page.keyboard.press("Enter");
    const amount = dialog.getByLabel(/^Amount for Corner Hardware/u);
    await expect(amount).toHaveValue("137.42");
    await tabTo(page, amount);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("173.42");
    const paidOn = dialog.getByLabel("Day of the payment");
    await tabTo(page, paidOn);
    await page.keyboard.type(typedDay);
    await expect(paidOn).toHaveValue(day);
    await tabTo(page, dialog.getByLabel("Reference"));
    await page.keyboard.type("Transfer 1");

    const confirm = dialog.getByRole("button", {
      name: "Record payment confirmation",
    });

    await tabTo(page, confirm);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("checkbox", {
        name: "$36.00 was paid beyond what is owed",
      }),
    ).toBeVisible();
    await showsWell(page, "reimbursements-overpayment", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await tabTo(page, amount);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("137.42");
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await tabTo(page, confirm);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(
      said.filter({ hasText: "Recorded: $137.42 was paid to" }),
    ).toBeFocused();
    const paid = recorded.getByRole("listitem", { name });
    await expect(paid).toContainText("reference Transfer 1");
    await expect(paid).toContainText("Recorded by finance.");
    await expect(
      page.getByRole("button", { name: "Record payment confirmation" }),
    ).toHaveCount(0);

    const another = paid.getByRole("button", {
      name: "Record another payment",
    });

    await tabTo(page, another);
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("heading", { name: /^Record another payment to / }),
    ).toBeVisible();
    await expect(amount).toHaveValue("");
    await showsWell(page, "reimbursements-another", "[role=alertdialog]");
    await page.setViewportSize({ width: 320, height: 900 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(another).toBeFocused();
    expect(posted).toEqual(["/packages", "/packages/release", "", ""]);
    await showsWell(page, "reimbursements-recorded");

    const own = await openMissionary(browser, missionary);
    const content = own.locator("#workspace-content");
    await own.goto(`/${DEMO}/expenses`);
    await expect(
      content.getByRole("listitem", { name: "Corner Hardware" }),
    ).toContainText("Payment recorded by finance: $137.42.");
    await showsWell(own, "own-expenses-paid", "#workspace-content");
    await own.context().close();
    await turnExpenses(page, finance, "off");
  });
});
