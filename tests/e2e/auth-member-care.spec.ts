import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  documentScopeHeaders,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const subjectId = randomUUID();
let subjectFullName = "";
let subjectPerson: Person | null = null;
let careWorker: Person | null = null;
let dualStaff: Person | null = null;

const directoryResponseSchema = z.array(z.looseObject({ id: z.string() }));

function requirePerson(person: Person | null, label: string): Person {
  if (!person) {
    throw new Error(`Expected ${label} fixture person`);
  }

  return person;
}

function requireBaseURL(): string {
  const baseURL = test.info().project.use.baseURL;

  if (!baseURL) {
    throw new Error("Member Care journeys require a project baseURL");
  }

  return baseURL;
}

async function seedHistory(worker: Person, other: Person) {
  if (!env?.dbUrl) {
    throw new Error(
      "Member Care journeys require the local Auth/PostgREST database",
    );
  }

  await withOwner(env, async (db) => {
    const scope = [DEMO, subjectId, worker.userId];

    await db.query(
      `insert into public.member_care_activities
           (tenant_id, missionary_id, author_user_id, type, title, description, occurred_at)
         select $1, $2, $3, 'pastoral_note', title, label || n, '2020-01-01T00:00:00.123456Z'
           from generate_series(1, 51) n
           cross join (values (null, 'Archived contact '), ('Care thread update', 'Archived update ')) entries(title, label)`,
      scope,
    );
    await db.query(
      `insert into public.member_care_private_notes
           (tenant_id, missionary_id, author_user_id, content, created_at)
         select $1, $2, case when n = 0 then $4::uuid else $3::uuid end, 'Archived note ' || n, '2020-01-01'
           from generate_series(0, 51) n`,
      [...scope, other.userId],
    );
    await db.query(
      `insert into public.member_care_goals
           (tenant_id, missionary_id, updated_by, title, updated_at)
         select $1, $2, $3, 'Archived goal ' || n, '2020-01-01' from generate_series(1, 51) n`,
      scope,
    );
    await db.query(
      `insert into public.member_care_requirements
           (tenant_id, missionary_id, updated_by, activity_type, interval_days, notes, updated_at)
         select $1, $2, $3, 'check_in', 30, 'Archived schedule ' || n, '2020-01-01' from generate_series(1, 51) n`,
      scope,
    );
  });
}

test.describe("Member Care on the caller's session (D-18, AL-2678: the subject missionary names its own Party, its login is linked to it as the migration's backfill links it, and the link and Party are removed before the login)", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error(
        "Member Care journeys require the local Auth/PostgREST database",
      );
    }

    const createdSubject = await createPerson(env, `mc-subject-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);

    subjectPerson = createdSubject;
    subjectFullName = createdSubject.name;
    await withOwner(env, async (db) => {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [subjectId, DEMO, subjectFullName],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, health_status, manual_attention, party_id)
         select $1, tenant_id, $2, $3, id, 'healthy', false, $1
           from public.legal_entities
          where tenant_id = $4`,
        [subjectId, createdSubject.userId, `Nairobi ${runTag}`, DEMO],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
        [DEMO, createdSubject.userId, subjectId],
      );
    });

    careWorker = await createPerson(env, `mc-worker-${runTag}`, [
      {
        role: "staff",
        tenantId: DEMO,
        staffRole: "member_care",
        admin: false,
      },
    ]);

    dualStaff = await createPerson(env, `mc-dual-${runTag}`, [
      {
        role: "staff",
        tenantId: DEMO,
        staffRole: "finance",
        admin: false,
      },
      {
        role: "staff",
        tenantId: DEMO,
        staffRole: "member_care",
        admin: false,
      },
    ]);

    const baseURL = requireBaseURL();
    await warmUpRoutes(baseURL, [
      "/login",
      "/choose-organization",
      `/${DEMO}`,
      `/${DEMO}/care`,
      `/${DEMO}/care/directory`,
      `/${DEMO}/care/directory/${subjectId}`,
      "/api/admin/member-care/dashboard",
      "/api/admin/member-care/directory",
    ]);
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    await withOwner(env, async (db) => {
      await db.query(
        "delete from public.member_care_private_notes where missionary_id = $1",
        [subjectId],
      );
      await db.query(
        "delete from public.member_care_activities where missionary_id = $1",
        [subjectId],
      );
      await db.query(
        "delete from public.member_care_goals where missionary_id = $1",
        [subjectId],
      );
      await db.query(
        "delete from public.member_care_requirements where missionary_id = $1",
        [subjectId],
      );
      await db.query(
        "delete from public.giving_target_entity_locks where missionary_id = $1",
        [subjectId],
      );
      await db.query("delete from public.account_links where party_id = $1", [
        subjectId,
      ]);
      await db.query("delete from public.missionaries where id = $1", [
        subjectId,
      ]);
      await db.query("delete from public.parties where id = $1", [subjectId]);
    });
    await deletePerson(env, careWorker);
    await deletePerson(env, dualStaff);
    await deletePerson(env, subjectPerson);
  });

  test("backfilled development administrator sees no Care nav and receives no-access state on Care routes", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await page.goto(`/${DEMO}`);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Mission Control/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Member Care", exact: true }),
    ).toHaveCount(0);

    await page.goto(`/${DEMO}/care`);
    await page.waitForLoadState("domcontentloaded");
    const careNote = page.getByRole("note");
    await expect(careNote).toBeVisible();
    await expect(careNote).toContainText(/No access to Member Care/i);
    await expect(page.getByText(/Check your connection/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );

    await page.getByRole("link", { name: "Go to home" }).click();
    await expect(page).toHaveURL(new RegExp(`/${DEMO}/?$`));

    await page.goto(`/${DEMO}/care/directory`);
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("note")).toBeVisible();
    await expect(page.getByText(subjectFullName)).toHaveCount(0);

    const headers = await documentScopeHeaders(page);

    const directoryReply = await page.request.get(
      "/api/admin/member-care/directory",
      { headers },
    );

    expect(directoryReply.status()).toBe(403);
  });

  test("non-admin member_care worker sees Care nav, reads dashboard and directory, executes all six writes, and passes direct directory API check", async ({
    page,
  }) => {
    const activeCareWorker = requirePerson(careWorker, "member care worker");
    await signIn(page, activeCareWorker.email, activeCareWorker.password);
    await page.goto(`/${DEMO}`);
    await page.waitForLoadState("domcontentloaded");

    const careNavLink = page
      .getByRole("link", { name: "Member Care", exact: true })
      .first();

    await expect(careNavLink).toBeVisible();

    const [dashboardReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/dashboard" &&
          response.request().method() === "GET",
      ),
      careNavLink.click(),
    ]);

    expect(dashboardReply.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/${DEMO}/care$`));
    await expect(page.locator("#__next_error__")).toHaveCount(0);
    await expect(page.getByRole("note")).toHaveCount(0);

    const headers = await documentScopeHeaders(page);

    const directDirectory = await page.request.get(
      "/api/admin/member-care/directory",
      { headers },
    );

    expect(directDirectory.status()).toBe(200);
    expect(directDirectory.headers()["x-directory-limit"]).toBe("250");
    expect(Number(directDirectory.headers()["x-total-count"])).toBeGreaterThan(
      0,
    );

    const directoryJson = directoryResponseSchema.parse(
      await directDirectory.json(),
    );

    expect(directoryJson.some((row) => row.id === subjectId)).toBe(true);

    await page.goto(`/${DEMO}/care/directory`);

    const subjectLink = page
      .getByRole("region", { name: "Care directory", exact: true })
      .getByRole("link", { name: new RegExp(subjectFullName) })
      .first();

    await expect(subjectLink).toBeVisible();

    await subjectLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/${DEMO}/care/directory/${subjectId}$`),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: subjectFullName }),
    ).toBeVisible();

    const signals = page.getByRole("region", { name: "Health signals" });
    await expect(signals).toContainText("match the default of 50");
    await expect(signals.getByRole("meter")).toHaveCount(0);

    const [attentionReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/attention" &&
          response.request().method() === "PATCH",
      ),
      page.getByRole("button", { name: "Flag for attention" }).click(),
    ]);

    expect(attentionReply.status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Clear attention flag" }),
    ).toBeVisible();
    const details = page.getByRole("region", { name: "Details", exact: true });
    await expect(details.getByText("Flagged")).toBeVisible();
    await expect(details.getByText("Healthy")).toBeVisible();
    await expect(signals).toContainText("match the default of 50");

    const contactText = `Contact check-in ${runTag}`;
    await page.getByRole("button", { name: "Log contact" }).click();
    await page.getByLabel("Contact note").fill(contactText);

    const [activityReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/activity" &&
          response.request().method() === "POST",
      ),
      page
        .getByRole("dialog")
        .getByRole("button", { name: "Log contact" })
        .click(),
    ]);

    expect(activityReply.status()).toBe(201);
    await expect(page.getByText(contactText)).toBeVisible();

    const threadText = `Thread note ${runTag}`;
    await page.getByRole("tab", { name: "Care thread" }).click();
    const threadBox = page.getByRole("textbox", { name: "Care thread update" });
    await expect(threadBox).toBeVisible();
    await threadBox.click();
    await page.keyboard.type(threadText);

    const [threadReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/thread" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Post update" }).click(),
    ]);

    expect(threadReply.status()).toBe(201);
    await expect(page.getByText(threadText)).toBeVisible();

    const goalTitle = `Monthly call goal ${runTag}`;
    await page.getByRole("tab", { name: "Care plan" }).click();
    await page.getByLabel("Add a goal").fill(goalTitle);

    const [goalReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/admin/member-care/goals" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Add goal" }).click(),
    ]);

    expect(goalReply.status()).toBe(200);
    await expect(page.getByText(goalTitle)).toBeVisible();

    const scheduleNote = `Home assignment rhythm ${runTag}`;
    await page.getByLabel("Every (days)").fill("21");
    await page.getByLabel("Note (optional)").fill(scheduleNote);

    const [requirementReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/requirements" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: /^(Add|Update) schedule$/ }).click(),
    ]);

    expect(requirementReply.status()).toBe(200);
    await expect(page.getByText(/Every 21 days/)).toBeVisible();
    await expect(page.getByText(scheduleNote)).toBeVisible();

    const privateNoteText = `Private care journal ${runTag}`;
    await page.getByRole("tab", { name: "Private notes" }).click();
    const privateBox = page.getByRole("textbox", { name: "Private care note" });
    await expect(privateBox).toBeVisible();
    await privateBox.click();
    await page.keyboard.type(privateNoteText);

    const [privateNoteReply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            "/api/admin/member-care/private-notes" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Save note" }).click(),
    ]);

    expect(privateNoteReply.status()).toBe(201);
    await expect(page.getByText(privateNoteText)).toBeVisible();
  });

  test("dual-role finance and member_care user sees Care nav and rows under member_care and loses both under finance", async ({
    page,
  }) => {
    const activeDualStaff = requirePerson(dualStaff, "dual staff");
    await signIn(page, activeDualStaff.email, activeDualStaff.password);
    await expect(page).toHaveURL(/\/choose-organization/);

    await page.getByRole("link", { name: /Member care/i }).click();
    await expect(page).toHaveURL(new RegExp(`/${DEMO}~member_care/?$`));
    await expect(
      page.getByRole("link", { name: "Member Care", exact: true }).first(),
    ).toBeVisible();

    await page.goto(`/${DEMO}~member_care/care/directory`);
    await expect(
      page
        .getByRole("region", { name: "Care directory", exact: true })
        .getByRole("link", { name: new RegExp(subjectFullName) })
        .first(),
    ).toBeVisible();

    await page.goto(`/${DEMO}~finance`);
    await page.waitForLoadState("domcontentloaded");
    await expect(
      page.getByRole("link", { name: "Member Care", exact: true }),
    ).toHaveCount(0);

    await page.goto(`/${DEMO}~finance/care/directory`);
    await page.waitForLoadState("domcontentloaded");
    await expect(
      page
        .locator('[data-slot="sidebar"]')
        .getByRole("link", { name: "Member Care", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("note")).toBeVisible();
    await expect(page.getByRole("note")).toContainText(
      /No access to Member Care/i,
    );
    await expect(page.getByText(subjectFullName)).toHaveCount(0);

    const financeHeaders = await documentScopeHeaders(page);

    const refusedDir = await page.request.get(
      "/api/admin/member-care/directory",
      { headers: financeHeaders },
    );

    expect(refusedDir.status()).toBe(403);

    await page.goto(`/${DEMO}~member_care/care/directory`);
    await expect(
      page
        .locator('[data-slot="sidebar"]')
        .getByRole("link", { name: "Member Care", exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Care directory", exact: true })
        .getByRole("link", { name: new RegExp(subjectFullName) })
        .first(),
    ).toBeVisible();
  });

  test("opens all older profile rows across matching timestamps and keeps another author's notes private", async ({
    page,
  }) => {
    const worker = requirePerson(careWorker, "member care worker");
    const other = requirePerson(dualStaff, "second member care worker");

    await seedHistory(worker, other);
    await signIn(page, worker.email, worker.password);
    await page.goto(`/${DEMO}/care/directory/${subjectId}`);

    for (const [tab, list, label] of [
      ["Activity", "activity", "contact"],
      ["Care thread", "thread updates", "update"],
      ["Private notes", "private notes", "note"],
      ["Care plan", "goals", "goal"],
      ["Care plan", "schedules", "schedule"],
    ] as const) {
      await page.getByRole("tab", { name: tab }).click();
      const more = page.getByRole("button", { name: `Load more ${list}` });
      await more.press("Enter");
      await expect(more).toHaveCount(0);
      await expect(
        page
          .getByRole("tabpanel")
          .getByText(new RegExp(`Archived ${label} [0-9]+$`)),
      ).toHaveCount(51);
      await expect(
        page.getByText("Archived note 0", { exact: true }),
      ).toHaveCount(0);
    }
  });
});
