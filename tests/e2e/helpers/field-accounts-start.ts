import { randomUUID } from "node:crypto";

import { z } from "zod";
import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { removeTenantsAndLogins } from "../../unit/acceptance/issue-2681/money-proofs-lane-harness";
import { readAuthMailEnv, warmUpRoutes } from "./auth-mail";
import type { AuthMailEnv } from "./auth-mail";
import {
  createPerson,
  deletePerson,
  documentScopeHeaders,
  signIn,
  withOwner,
} from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const API = "/api/admin/field-accounts";
const START = `${API}/start`;
const donorId = randomUUID();
const fundId = randomUUID();
const label = "Practice field team";
const tenant = randomUUID();
const legalEntityId = randomUUID();
const marker = `Practice schedule for ${tenant}`;
const ACCOUNTS = `/${tenant}/field-accounts`;
const SETUP = `${ACCOUNTS}/set-up`;

async function organization(env: AuthMailEnv) {
  await withOwner(env, async (db) => {
    const { rows } = await db.query(
      "SELECT private.environment_kind() AS environment",
    );

    expect(rows).toEqual([{ environment: "disposable" }]);
    await db.query("BEGIN");
    await db.query(
      "INSERT INTO public.tenants (id,name,slug) VALUES ($1::uuid,'Practice organization',$1::uuid::text)",
      [tenant],
    );
    await db.query(
      "INSERT INTO public.legal_entities (tenant_id,id,name,country_code,currency,legal_name,tax_time_zone) VALUES ($1,$2,'Practice','US','usd','Practice Organization','America/Chicago')",
      [tenant, legalEntityId],
    );
    await db.query(
      "INSERT INTO public.funds (id,tenant_id,legal_entity_id,name,public_visibility) VALUES ($1,$2,$3,'Practice water project','hidden')",
      [fundId, tenant, legalEntityId],
    );
    await db.query(
      `WITH party AS (INSERT INTO public.parties (tenant_id,display_name)
        VALUES ($1,'Practice donor') RETURNING id)
       INSERT INTO public.donors (id,tenant_id,party_id,name)
       SELECT $2,$1,id,'Practice donor' FROM party`,
      [tenant, donorId],
    );
    await db.query(
      `INSERT INTO private.field_records_schedules
         (purpose, starts_from, jurisdiction, version, period_unit, floor_length, keep_lengths, kept_because,
          use_limits, copies, sources, reviewed_by, reviewed_on, review_due_on, effective_from, earlier_results)
       SELECT p.purpose,p.starts_from,'US',1,'year',7,ARRAY[7],$1,'Practice only','Practice copies',
              ARRAY['Practice source'],'Practice reviewer','2000-01-01','2999-01-01','2000-01-01','keep'
         FROM private.field_records_purposes AS p
        WHERE p.purpose NOT IN ('expense_program','expense_claim','reimbursement_payment',
                                'reimbursement_package','support_publication','support_notice_choice')
          AND NOT EXISTS (SELECT FROM private.field_records_schedules AS s WHERE s.jurisdiction='US' AND s.purpose=p.purpose)`,
      [marker],
    );
    await db.query("COMMIT");
  });
}

async function cleanup(env: AuthMailEnv, who: Person | null) {
  await withOwner(env, async (db) => {
    await removeTenantsAndLogins(db, { tenants: [tenant], users: [] });
    await db.query("BEGIN");
    await db.query(
      "ALTER TABLE private.field_records_schedules DISABLE TRIGGER field_records_schedules_no_mutate",
    );
    await db.query(
      "DELETE FROM private.field_records_schedules WHERE kept_because=$1",
      [marker],
    );
    await db.query(
      "ALTER TABLE private.field_records_schedules ENABLE ALWAYS TRIGGER field_records_schedules_no_mutate",
    );
    await db.query("COMMIT");
  });
  await deletePerson(env, who);
}

export async function press(page: Page, button: Locator) {
  await expect(button).toBeEnabled();

  for (let step = 0; step < 64; step += 1) {
    if (await button.evaluate((node) => node === document.activeElement)) {
      break;
    }

    await page.keyboard.press("Tab");
  }

  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
}

async function prepare(page: Page) {
  const response = await page.request.post(`${API}/support-assignments`, {
    headers: {
      ...(await documentScopeHeaders(page)),
      Origin: new URL(page.url()).origin,
    },
    data: {
      legalEntityId,
      label,
      currency: "usd",
      currencyVersion: 0,
      confirmCurrency: true,
      commandId: randomUUID(),
    },
  });

  expect(response.status(), await response.text()).toBe(200);

  const { supportAssignmentId } = z
    .object({ supportAssignmentId: z.guid() })
    .parse(await response.json());

  const link = await page.request.post(`${API}/support-sources`, {
    headers: {
      ...(await documentScopeHeaders(page)),
      Origin: new URL(page.url()).origin,
    },
    data: {
      legalEntityId,
      supportAssignmentId,
      sources: [{ kind: "fund", id: fundId, version: 0 }],
      commandId: randomUUID(),
    },
  });

  expect(link.status(), await link.text()).toBe(200);
  await page.reload();

  const setup = page.getByRole("region", { name: "Your setup", exact: true });
  const day = setup.getByLabel("First day");
  await day.focus();
  await page.keyboard.type("03012026");
  await expect(day).toHaveValue("2026-03-01");
  await press(page, setup.getByRole("button", { name: "Review", exact: true }));
  const confirmation = setup.getByRole("checkbox");
  await confirmation.focus();
  await page.keyboard.press("Space");
  await press(page, setup.getByRole("button", { name: "Prepare the opening" }));
  await press(page, page.getByRole("button", { name: "Compare now" }));
  await expect(
    page.getByRole("status").filter({ hasText: "The figures match." }),
  ).toBeVisible();
}

export async function accessible(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBe(0);

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
}

function localStack(baseURL: string | undefined) {
  const env = readAuthMailEnv();

  if (!env?.dbUrl || !baseURL) {
    throw new Error("The practice journey needs an isolated local stack");
  }

  return { env, address: baseURL };
}

interface PracticeOpening {
  env: AuthMailEnv;
  tenant: string;
  legalEntityId: string;
  donorId: string;
  fundId: string;
  label: string;
  who: Person;
  accounts: string;
  setup: string;
  start: Locator;
  review: Locator;
}

export async function withPracticeOpening(
  page: Page,
  baseURL: string | undefined,
  run: (practice: PracticeOpening) => Promise<void>,
) {
  const { env, address } = localStack(baseURL);

  await organization(env);
  let who: Person | null = null;

  try {
    who = await createPerson(env, "practice-start", [
      { role: "staff", staffRole: "finance", admin: false, tenantId: tenant },
    ]);
    await warmUpRoutes(address, [
      "/login",
      ACCOUNTS,
      SETUP,
      API,
      `${API}/support-assignments`,
      `${API}/support-sources`,
      `${API}/opening`,
      `${API}/opening/review`,
      `${API}/opening-shadow`,
      `${API}/opening-shadow/continue`,
      `${API}/readiness`,
      START,
    ]);
    await page.setViewportSize({ width: 320, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page, who.email, who.password);
    await page.goto(SETUP);
    await prepare(page);

    const review = page.getByRole("region", {
      name: "Review and start",
      exact: true,
    });

    const start = review.getByRole("button", {
      name: "Start USD Field Accounts on March 1, 2026",
    });

    await expect(start).toHaveCount(0);
    await press(page, review.getByRole("button", { name: "Save this review" }));
    await expect(review).toContainText("Review saved");
    await expect(start).toBeVisible();
    await run({
      env,
      tenant,
      legalEntityId,
      donorId,
      fundId,
      label,
      who,
      setup: SETUP,
      accounts: ACCOUNTS,
      start,
      review,
    });
  } finally {
    await cleanup(env, who);
  }
}
