import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Locator, Page } from "@playwright/test";

import { authMailPorts } from "../../../scripts/e2e/auth-mail-ports.mjs";
import { readAuthMailEnv } from "./auth-mail";
import { waitForMotionToEnd } from "./overlay";
import { DEMO, signIn, withOwner } from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

export const env = readAuthMailEnv();
const screenshots = process.env.E2E_FIELD_ACCOUNTS_SCREENSHOT_DIR;
export const API = "/api/admin/field-accounts";
export const SUPPORT_ASSIGNMENTS = `${API}/support-assignments`;
export const SUPPORT_UPDATES = `${API}/support-updates`;
export const PEOPLE = `${API}/people`;
export const OWN_SUPPORT = "/api/missionary/support";
export const missionaryURL = `http://localhost:${authMailPorts().missionary}`;
export const OWN_NOT_STARTED = "Your support account hasn’t started yet";

export const UNCHANGED =
  "Responsibilities and notification preferences stay the same.";

export const SUPPORT_SOURCES = `${API}/support-sources`;
export const PUBLICATION = `${API}/publication`;
export const EXPENSE_PROGRAM = `${API}/expense-program`;
export const SUBMITTED_EXPENSES = `${API}/expenses`;
export const REIMBURSEMENTS = `${API}/reimbursements`;
export const OWN_EXPENSES = "/api/missionary/expenses";
export const NOT_STARTED = "Field Accounts haven’t started yet";

export const TABLES = [
  "field_records_results",
  "field_records_choices",
  "field_records_impacts",
  "field_records_hold_releases",
  "field_records_holds",
  "field_account_opening_manifest_positions",
  "field_account_opening_manifests",
  "field_account_assessment_determinations",
  "field_account_close_items",
  "field_account_close_lines",
  "field_account_closes",
  "field_account_cadences",
  "field_account_ingestion",
  "field_account_provider_dates",
  "field_account_entries",
  "field_account_coverage",
  "field_account_occurrences",
  "reimbursement_payment_coverage",
  "external_payment_occurrences",
  "reimbursement_handoff_coverage",
  "reimbursement_execution_claims",
  "reimbursement_package_items",
  "reimbursement_packages",
  "reimbursement_obligations",
  "approved_expense_snapshots",
  "expense_card_findings",
  "expense_decisions",
  "expense_draft_closures",
  "expense_submissions",
  "expense_claim_items",
  "expense_claim_versions",
  "expense_claims",
  "field_support_update_choices",
  "field_account_publications",
  "expense_program_versions",
  "field_support_participant_ends",
  "field_support_participants",
  "field_support_sources",
  "field_accounts",
  "field_support_assignments",
  "field_account_assessment_policies",
  "field_account_default_currencies",
];

export async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the Field Accounts fixture person");
  }

  await signIn(page, person.email, person.password);
}

export async function confirmIdentity(page: Page, person: Person | null) {
  const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
  await expect(prompt.getByLabel("Current password")).toBeFocused();
  await page.keyboard.type(person?.password ?? "");
  await page.keyboard.press("Enter");

  const done = page
    .getByRole("dialog", { name: "Identity confirmed" })
    .getByRole("button", { name: "Done" });

  await expect(done).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(done).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(done).toBeHidden();
}

export async function rejectPartialTime(
  form: Locator,
  label: "Starts" | "Ends",
  submit: Locator,
) {
  const field = form.getByLabel(label);

  const incomplete = () =>
    field.evaluate((input: HTMLInputElement) => input.validity.badInput);

  await field.press("1");
  await expect(field).toHaveValue("");
  expect(await incomplete()).toBe(true);
  await submit.press("Enter");
  await expect(
    form.getByRole("link", {
      name: "Enter a complete date and time or clear the field.",
    }),
  ).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.press("Backspace");
  await expect(field).toHaveValue("");
  expect(await incomplete()).toBe(false);
  await submit.focus();
}

export async function capture(page: Page, name: string) {
  if (screenshots) {
    await page.screenshot({
      path: `${screenshots}/${name}.png`,
      fullPage: true,
    });
  }
}

export async function demoEntityName() {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ name: string }>(
      "select coalesce(nullif(btrim(legal_name), ''), name) as name from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    expect(rows).toHaveLength(1);

    return rows[0]?.name ?? "";
  });
}

export async function removeSupportAssignments() {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("begin");
    await db.query(
      "delete from authz.assignment_support_grants where tenant_id = $1",
      [DEMO],
    );

    for (const table of TABLES) {
      await db.query(
        `alter table private.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(`delete from private.${table} where tenant_id = $1`, [
        DEMO,
      ]);
      await db.query(
        `alter table private.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("commit");
  });
}

export async function addWorker(workerId: string, person: Person) {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  await withOwner(env, async (db) => {
    await db.query("begin");
    await db.query(
      `with party as (
         insert into public.parties (id, tenant_id, display_name)
         values ($1, $2, $4) returning id)
       insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, party_id)
       select $1, tenant_id, $3, 'Lisbon', id, (select id from party)
         from public.legal_entities where tenant_id = $2`,
      [workerId, DEMO, person.userId, person.name],
    );
    await db.query(
      `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
       values ($1, $2, $3, 'profile_backfill')`,
      [DEMO, person.userId, workerId],
    );
    await db.query("commit");
  });
}

export async function removeWorker(workerId: string) {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("delete from public.account_links where party_id = $1", [
      workerId,
    ]);
    await db.query("delete from public.missionaries where id = $1", [workerId]);
    await db.query("delete from public.parties where id = $1", [workerId]);
  });
}

export async function publishDemoEntity(
  finance: Person | null,
  profile: "activity_only" | "balance_and_activity" = "balance_and_activity",
) {
  if (!env || !finance) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  await withOwner(env, async (db) => {
    await db.query(
      `insert into private.field_account_publications (
         tenant_id, legal_entity_id, version, profile, effective_at,
         recorded_by, recorded_by_assignment_id, command_id
       )
       select $1, le.id,
              coalesce((select max(v.version) from private.field_account_publications v
                         where v.tenant_id = $1 and v.legal_entity_id = le.id), 0) + 1,
              $2, clock_timestamp(), $3, m.id, $4
         from public.legal_entities le
         join authz.memberships m on m.tenant_id = $1 and m.user_id = $3 and m.is_active
        where le.tenant_id = $1
        limit 1`,
      [DEMO, profile, finance.userId, randomUUID()],
    );
  });
}

export async function seedAssignmentWithAccess(
  finance: Person,
  missionary: Person,
  workerId: string,
  label: string,
) {
  if (!env) {
    throw new Error("The Field Accounts journey needs the local stack");
  }

  await withOwner(env, async (db) => {
    await db.query("begin");
    const assignmentId = randomUUID();

    await db.query(
      `with le as (
         select id from public.legal_entities where tenant_id = $1 limit 1
       ), fin as (
         select id from authz.memberships where tenant_id = $1 and user_id = $2 and is_active limit 1
       ), mis as (
         select id from authz.memberships where tenant_id = $1 and user_id = $3 and is_active limit 1
       ), cur as (
         insert into private.field_account_default_currencies
           (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by, confirmed_by_assignment_id, command_id)
         select $1, le.id, 1, 'usd', clock_timestamp(), $2, fin.id, $6 from le, fin
         on conflict do nothing
       ), sa as (
         insert into private.field_support_assignments
           (id, tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id)
         select $4, $1, le.id, $5, clock_timestamp(), $2, fin.id, $7 from le, fin
         returning id, legal_entity_id
       ), acct as (
         insert into private.field_accounts
           (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
         select $1, sa.legal_entity_id, sa.id, 'usd', 1 from sa
       ), part as (
         insert into private.field_support_participants
           (tenant_id, legal_entity_id, support_assignment_id, party_id, starts_at, command_id, recorded_at, recorded_by, recorded_by_assignment_id)
         select $1, sa.legal_entity_id, sa.id, $8, clock_timestamp(), $9, clock_timestamp(), $2, fin.id from sa, fin
       )
       insert into authz.assignment_support_grants
         (tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by)
       select $1, mis.id, sa.legal_entity_id, sa.id, clock_timestamp(), $2 from sa, mis`,
      [
        DEMO,
        finance.userId,
        missionary.userId,
        assignmentId,
        label,
        randomUUID(),
        randomUUID(),
        workerId,
        randomUUID(),
      ],
    );
    await db.query("commit");
  });
}

export async function warmUpSignedIn(
  browser: Browser,
  baseURL: string,
  person: Person,
  paths: readonly string[],
) {
  const context = await browser.newContext({ baseURL });

  try {
    const login = await context.newPage();
    await signInPerson(login, person);
    await login.close();

    const page = await context.newPage();

    for (const path of paths) {
      await page.goto(path, { timeout: 300_000 });
    }
  } finally {
    await context.close();
  }
}

export async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 60; step += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
}

export async function missionaryView(page: Page, address: string) {
  const [answer, route] = await Promise.all(
    [`/${DEMO}/${address}`, `/api/missionary/${address}`].map(async (path) => {
      const response = await page.request.get(`${missionaryURL}${path}`, {
        maxRedirects: 0,
      });

      return { status: response.status(), body: await response.text() };
    }),
  );

  await page.goto(`/${DEMO}/${address}`);
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();

  const title = await page.title();
  const content = await page.getByRole("main").textContent();

  await page.goto(`/${DEMO}`);
  await expect(
    page.getByRole("link", { name: "Partners", exact: true }),
  ).toBeVisible();

  return {
    status: answer?.status,
    trace: /expenses?[ _-]?(?:program|claim)|reviewer/iu.test(
      answer?.body ?? "",
    ),
    route: {
      ...route,
      body: route?.body
        .replaceAll(address, "address")
        .replaceAll(/__next_r=\\?"[\w-]+\\?"/gu, "__next_r"),
    },
    title,
    content,
    menu: await page
      .getByRole("navigation")
      .getByRole("link")
      .allTextContents(),
  };
}

export async function turnExpenses(
  page: Page,
  finance: Person | null,
  state: "on" | "off",
) {
  await page.goto(`/${DEMO}/settings/expenses`);
  const main = page.getByRole("main");

  if (state === "on") {
    await main.getByRole("combobox", { name: "Reviewer" }).click();
    await page.getByRole("option", { name: finance?.name }).click();
    await main.getByRole("button", { name: "Turn on" }).click();
  } else {
    await main.getByRole("button", { name: "Turn off" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Turn off" })
      .click();
  }

  await expect(
    main.getByRole("status").filter({ hasText: "Saved" }),
  ).toBeVisible();
}

export async function openMissionary(browser: Browser, person: Person | null) {
  const context = await browser.newContext({
    baseURL: missionaryURL,
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });

  const page = await context.newPage();
  await signInPerson(page, person);

  return page;
}

export async function expectFitsAndAccessible(page: Page, scope = "main") {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  const cutOff = await page
    .locator("main [data-slot=alert-title]")
    .evaluateAll((titles) =>
      titles
        .filter((title) => title.scrollHeight > title.clientHeight)
        .map((title) => title.textContent),
    );

  expect(cutOff).toEqual([]);

  const window = page.viewportSize() ?? { width: 1280, height: 900 };

  const pageHeight = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );

  await page.setViewportSize({
    width: window.width,
    height: Math.max(window.height, pageHeight),
  });

  await waitForMotionToEnd(page.locator("html"));

  const { violations } = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  await page.setViewportSize(window);
  expect(violations).toEqual([]);
}

export async function showsWell(page: Page, name: string, scope?: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page, scope);
      await capture(page, `${name}-${width}-${colorScheme}`);
    }
  }

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}
