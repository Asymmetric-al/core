import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForOverlayOpen } from "./helpers/overlay";
import {
  createPerson,
  DEMO,
  deletePerson,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { UNKNOWN_ANSWER_MESSAGE } from "../../packages/database/command-keys";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const workerParty = randomUUID();
const partner = { id: randomUUID(), name: `Quiet Partner ${tag}` };
const TASKS = "**/api/missionary/tasks";

let worker: Person | null = null;

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("Needs the local stack's database.");
  }

  return env;
}

function requireWorker() {
  if (!worker) {
    throw new Error("Expected the missionary of these journeys");
  }

  return worker;
}

function onMissionaryProject() {
  return test.info().project.name === "auth-mail-missionary";
}

interface StoredTask {
  id: string;
  title: string;
  status: string;
  row_version: number;
}

async function storedTasks(): Promise<StoredTask[]> {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<StoredTask>(
      `select id::text, title, status::text, row_version
         from public.missionary_tasks
        where tenant_id = $1 and ministry_assignment_id = $2 and deleted_at is null
        order by title`,
      [DEMO, workerParty],
    );

    return rows;
  });
}

async function statusOf(title: string) {
  return (await storedTasks()).find((task) => task.title === title)?.status;
}

async function changeElsewhere(title: string) {
  await withOwner(requireEnv(), (db) =>
    db.query(
      "update public.missionary_tasks set description = 'Changed in another place' where tenant_id = $1 and ministry_assignment_id = $2 and title = $3",
      [DEMO, workerParty, title],
    ),
  );
}

async function addTask(page: Page, title: string) {
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create Task" });
  await dialog.getByRole("textbox", { name: /Title/ }).fill(title);
  await dialog.getByRole("button", { name: "Create Task" }).click();

  return dialog;
}

async function addSavedTask(page: Page, title: string) {
  const dialog = await addTask(page, title);
  await expect(dialog).toBeHidden();
  await expect(actions(page, title)).toBeVisible();
}

const actions = (page: Page, title: string) =>
  page.getByRole("button", { name: `Actions for ${title}` });

const column = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

async function openTasks(page: Page) {
  await page.goto(`/${DEMO}/tasks`);
  await expect(
    page.getByRole("heading", { name: "Tasks", level: 1 }),
  ).toBeVisible();
  await expect(column(page, "To do")).toBeVisible();
}

function createLoseTheAnswerRoute(reached: number[]) {
  return async (route: Route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();

      return;
    }

    reached.push((await route.fetch()).status());
    await route.abort("failed");
  };
}

async function expectNoAxeViolations(page: Page, area: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .include(area)
    .analyze();

  expect(
    violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ html }) => html),
    })),
  ).toEqual([]);
}

function tabStorage(page: Page) {
  return page.evaluate(() =>
    JSON.stringify(Object.entries(window.sessionStorage)),
  );
}

test.beforeAll(async () => {
  const { project } = test.info();

  if (!env?.dbUrl || !onMissionaryProject() || !project.use.baseURL) {
    return;
  }

  const created = await createPerson(env, "independent", [
    { role: "missionary", tenantId: DEMO },
  ]);

  worker = created;
  await withOwner(env, async (db) => {
    await db.query(
      `with party as (insert into public.parties (id, tenant_id, display_name) values ($1, $2, $4) returning id)
       insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, party_id)
       select $1, tenant_id, $3, 'Field', id, (select id from party) from public.legal_entities where tenant_id = $2`,
      [workerParty, DEMO, created.userId, `Independent Worker ${tag}`],
    );
    await db.query(
      "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
      [DEMO, created.userId, workerParty],
    );
    await db.query(
      `insert into public.donors (id, tenant_id, party_id, name, email, ministry_assignment_id, giving_preferences)
       values ($1, $2, public.donor_party_for_insert($2, null, $3, null), $3, $4, $5, '{"defaultAnonymousToRecipient": false}'::jsonb)`,
      [
        partner.id,
        DEMO,
        partner.name,
        `${partner.id}@example.test`,
        workerParty,
      ],
    );
  });
  await warmUpRoutes(project.use.baseURL, [
    "/login",
    `/${DEMO}`,
    `/${DEMO}/donors`,
    `/${DEMO}/tasks`,
    "/api/missionary/tasks",
    "/api/missionary/tasks/counts",
    `/api/missionary/tasks/${randomUUID()}`,
    `/api/missionary/tasks/receipts/${randomUUID()}`,
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !worker) {
    return;
  }

  const { userId } = worker;

  await withOwner(env, async (db) => {
    await db.query(
      "delete from public.missionary_tasks where tenant_id = $1 and ministry_assignment_id = $2",
      [DEMO, workerParty],
    );

    const donors = await db.query<{ party_id: string | null }>(
      "delete from public.donors where tenant_id = $1 and id = $2 returning party_id",
      [DEMO, partner.id],
    );

    await db.query(
      "delete from public.account_links where tenant_id = $1 and user_id = $2",
      [DEMO, userId],
    );
    await db.query(
      "delete from public.missionaries where tenant_id = $1 and id = $2",
      [DEMO, workerParty],
    );
    await db.query("delete from public.parties where id = any($1::uuid[])", [
      [workerParty, ...donors.rows.map((row) => row.party_id).filter(Boolean)],
    ]);
  });
  await deletePerson(env, worker);
});

test.describe("a missionary's own work (AL-2334)", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!onMissionaryProject(), "The missionary workspace only.");
    test.skip(!env?.dbUrl, "Needs the local stack's database.");
    const { email, password } = requireWorker();
    await signIn(page, email, password);
  });

  test("a task made for a partner is counted on Home and found again under Tasks", async ({
    page,
  }) => {
    const title = `Write to them ${tag}`;
    await page.goto(`/${DEMO}/donors?partner=${partner.id}`);
    await page.getByRole("tab", { name: "Tasks" }).click();
    const dialog = await addTask(page, title);
    await expect(dialog).toBeHidden();
    await expect(page.getByText(title)).toBeVisible();

    await page.goto(`/${DEMO}`);
    await page.getByRole("link", { name: "1 open task", exact: true }).click();
    await expect(actions(page, title)).toBeVisible();
    await expect(page.getByText(partner.name).first()).toBeVisible();

    await page.goBack();
    await expect(
      page.getByRole("link", { name: "1 open task", exact: true }),
    ).toBeVisible();
    await page.goForward();
    await expect(actions(page, title)).toBeVisible();
  });

  test("a task whose answer was lost is found again after a reload, once, without its title in the tab's storage", async ({
    page,
  }) => {
    const title = `Lost answer ${tag}`;
    const reached: number[] = [];
    const receipts: string[] = [];
    await openTasks(page);

    const loseTheAnswer = createLoseTheAnswerRoute(reached);

    await page.route(TASKS, loseTheAnswer);
    const dialog = await addTask(page, title);
    await expect(page.getByText(UNKNOWN_ANSWER_MESSAGE)).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(reached).toEqual([201]);
    await page.unroute(TASKS, loseTheAnswer);

    const kept = await tabStorage(page);
    expect(kept).toContain("asym.missionary.pending-task-commands");
    expect(kept).not.toContain(title);
    expect(kept).not.toContain(partner.name);

    page.on("request", (request) => {
      if (request.url().includes("/api/missionary/tasks/receipts/")) {
        receipts.push(request.url());
      }
    });
    await page.reload();
    await expect(page.getByText("The task you added was saved.")).toBeVisible();
    await expect(actions(page, title)).toBeVisible();
    expect(await tabStorage(page)).not.toContain("pending-task-commands");

    expect(
      (await storedTasks()).filter((task) => task.title === title),
    ).toHaveLength(1);

    await page.reload();
    await expect(actions(page, title)).toBeVisible();
    expect(receipts).toHaveLength(1);
  });

  test("the keyboard moves a card by its menu, and focus stays on the card", async ({
    page,
  }) => {
    const title = `Move me ${tag}`;
    await openTasks(page);
    await addSavedTask(page, title);

    await actions(page, title).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Move to…" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Move task" });
    await waitForOverlayOpen(dialog);
    await expectNoAxeViolations(page, '[role="dialog"]');
    await dialog.getByRole("combobox", { name: "Column" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Waiting" }).focus();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Move task" }).focus();
    await page.keyboard.press("Enter");

    await expect(dialog).toBeHidden();
    await expectNoAxeViolations(page, "#workspace-content");
    await expect(
      column(page, "Waiting").getByRole("button", {
        name: `Actions for ${title}`,
      }),
    ).toBeFocused();
    await expect(
      page.getByText(`Moved ${title} to Waiting, position 1 of 1.`),
    ).toBeAttached();
    expect(await statusOf(title)).toBe("waiting");

    await page.reload();
    await expect(
      column(page, "Waiting").getByRole("button", {
        name: `Actions for ${title}`,
      }),
    ).toBeVisible();
  });

  test("one of several tasks changed elsewhere is named, the other is done, and another try finishes it", async ({
    page,
  }) => {
    const fine = `Bulk fine ${tag}`;
    const refused = `Bulk refused ${tag}`;
    await openTasks(page);
    await addSavedTask(page, fine);
    await addSavedTask(page, refused);

    await page.getByRole("button", { name: "List view" }).click();
    await page.getByRole("button", { name: "Select tasks" }).click();
    await page.getByRole("checkbox", { name: `Select ${fine}` }).click();
    await page.getByRole("checkbox", { name: `Select ${refused}` }).click();
    await expect(page.getByText("2 tasks selected")).toBeVisible();
    await expectNoAxeViolations(page, "#workspace-content");

    await changeElsewhere(refused);
    await page.getByRole("button", { name: "Mark done", exact: true }).click();

    const result = page
      .getByRole("alert")
      .filter({ hasText: "1 of 2 tasks marked done" });

    await expect(result).toContainText(refused);
    await expect(result).not.toContainText(fine);
    await expect(actions(page, fine)).toHaveCount(0);
    await expect(actions(page, refused)).toBeVisible();
    expect(await statusOf(fine)).toBe("completed");
    expect(await statusOf(refused)).toBe("not_started");

    const again = page.getByRole("button", { name: "Try these again" });
    await expect(again).toBeFocused();
    await again.click();
    await expect(result).toHaveCount(0);
    await expect(page.getByText("1 task marked done")).toBeVisible();
    expect(await statusOf(refused)).toBe("completed");
  });
});
