import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  readAuthMailEnv,
  removeDonorPortalFixture,
  seedDonorPortalFixture,
  warmUpRoutes,
} from "./helpers/auth-mail";
import {
  createPerson,
  DEMO,
  deletePerson,
  nextRead,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const workerParty = randomUUID();
const METRICS = /^\/api\/missionaries\/[^/]+\/metrics$/;

const named = {
  id: randomUUID(),
  name: `Wells Giver ${tag}`,
  phone: `555 01 ${tag}`,
};

const hidden = { id: randomUUID(), name: `Quiet Giver ${tag}`, phone: "" };

const GIFTS = [
  { id: randomUUID(), giver: named, cents: 4200, daysAgo: 5, unnamed: false },
  { id: randomUUID(), giver: named, cents: 3100, daysAgo: 420, unnamed: false },
  { id: randomUUID(), giver: hidden, cents: 7700, daysAgo: 6, unnamed: true },
];

let worker: Person | null = null;
let donor: Person | null = null;

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("Needs the local stack's database.");
  }

  return { ...env, dbUrl: env.dbUrl };
}

function requirePerson(person: Person | null) {
  if (!person) {
    throw new Error("Expected the person of this journey");
  }

  return person;
}

const onProject = (app: string) =>
  test.info().project.name === `auth-mail-${app}`;

async function placeWorker(person: Person) {
  await withOwner(requireEnv(), async (db) => {
    await db.query("begin");
    await db.query(
      `with party as (insert into public.parties (id, tenant_id, display_name) values ($1, $2, $4) returning id)
       insert into public.missionaries (id, tenant_id, profile_id, location, legal_entity_id, party_id)
       select $1, tenant_id, $3, 'Field', id, (select id from party) from public.legal_entities where tenant_id = $2`,
      [workerParty, DEMO, person.userId, `Named Givers Worker ${tag}`],
    );
    await db.query(
      "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
      [DEMO, person.userId, workerParty],
    );

    for (const { id, name, phone } of [named, hidden]) {
      await db.query(
        `insert into public.donors (id, tenant_id, party_id, name, email, phone, do_not_email)
         values ($1, $2, public.donor_party_for_insert($2, null, $3, null), $3, $4, $5, true)`,
        [id, DEMO, name, `${id}@example.test`, phone],
      );
    }

    await db.query("set constraints all immediate");
    await db.query("set local session_replication_role = replica");

    for (const { id, giver, cents, daysAgo, unnamed } of GIFTS) {
      await db.query(
        `insert into public.posted_gifts
           (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
            currency, gift_date, receipt_eligibility, posted_by_mode, is_anonymous,
            staged_gift_id, donation_id, payment_account_binding_id)
         select $1::uuid, $2, $1::uuid::text, 'online_intake', $3, id, $4, 'usd',
                current_date - $5::integer, 'eligible', 'human', $6,
                gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
           from public.legal_entities where tenant_id = $2`,
        [id, DEMO, giver.id, cents, daysAgo, unnamed],
      );
      await db.query(
        `insert into public.posted_gift_lines
           (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, missionary_id, amount)
         select $1, $2, id, 'usd', 1, $3, $4 from public.legal_entities where tenant_id = $1`,
        [DEMO, id, workerParty, cents],
      );
    }

    await db.query("commit");
  });
}

async function removeWorker(person: Person) {
  await withOwner(requireEnv(), async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");

    for (const [table, column] of [
      ["posted_gift_lines", "posted_gift_id"],
      ["posted_gifts", "id"],
    ]) {
      await db.query(
        `alter table public.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(
        `delete from public.${table} where ${column} = any($1::uuid[])`,
        [GIFTS.map((gift) => gift.id)],
      );
      await db.query(
        `alter table public.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("set local session_replication_role = origin");

    const donors = await db.query<{ party_id: string | null }>(
      "delete from public.donors where tenant_id = $1 and id = any($2::uuid[]) returning party_id",
      [DEMO, [named.id, hidden.id]],
    );

    await db.query(
      "delete from public.account_links where tenant_id = $1 and user_id = $2",
      [DEMO, person.userId],
    );
    await db.query(
      "delete from public.missionaries where tenant_id = $1 and id = $2",
      [DEMO, workerParty],
    );
    await db.query("delete from public.parties where id = any($1::uuid[])", [
      [workerParty, ...donors.rows.map((row) => row.party_id).filter(Boolean)],
    ]);
    await db.query("commit");
  });
}

async function storedPreference(person: Person) {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{ hides: string | null }>(
      "select giving_preferences ->> 'defaultAnonymousToRecipient' as hides from public.donors where tenant_id = $1 and id = $2",
      [DEMO, person.userId],
    );

    return rows[0]?.hides ?? null;
  });
}

async function expectHiddenGiverNowhere(page: Page) {
  const html = await page.content();
  expect(html).not.toContain(hidden.name);
  expect(html).not.toContain(hidden.id);
}

test.describe("a missionary sees who gave to them by name (AL-2671)", () => {
  test.beforeAll(async () => {
    const { project } = test.info();

    if (!env?.dbUrl || !onProject("missionary") || !project.use.baseURL) {
      return;
    }

    worker = await createPerson(env, "named-givers", [
      { role: "missionary", tenantId: DEMO },
    ]);
    await placeWorker(worker);
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/donors`,
      `/${DEMO}/analytics`,
      "/api/missionary/donors",
      "/api/missionary/portal",
    ]);
  });

  test.beforeEach(async ({ page }) => {
    test.skip(!onProject("missionary"), "The missionary workspace only.");
    test.skip(!env?.dbUrl, "Needs the local stack's database.");
    const { email, password } = requirePerson(worker);
    await signIn(page, email, password);
  });

  test.afterAll(async () => {
    if (env?.dbUrl && worker) {
      await removeWorker(worker);
      await deletePerson(env, worker);
    }
  });

  test("Partners lists a giver nobody assigned, with the phone and the wish, and leaves the anonymous giver out", async ({
    page,
  }) => {
    await page.goto(`/${DEMO}/donors?partner=${named.id}`);
    await expect(
      page.getByRole("heading", { name: named.name, level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByText("Asked not to be emailed", { exact: true }).first(),
    ).toBeVisible();

    await page.getByRole("tab", { name: "Contact" }).click();
    await expect(page.getByText(named.phone).first()).toBeVisible();
    await expect(page.locator(`a[href^="mailto:"]`)).toHaveCount(0);

    await page.getByRole("tab", { name: "Tasks" }).click();
    await expect(
      page.getByText("Tasks are only for partners on your own list"),
    ).toBeVisible();
    await expectHiddenGiverNowhere(page);

    await page.goto(`/${DEMO}/donors?partner=${hidden.id}`);
    await expect(page.getByText(named.name).first()).toBeVisible();
    await expect(page.getByText(hidden.name)).toHaveCount(0);
  });

  test("Home names the giver beside the gift and shows the anonymous gift without a name", async ({
    page,
  }) => {
    await page.goto(`/${DEMO}`);
    const gifts = page.getByRole("listitem");
    await expect(gifts.filter({ hasText: named.name }).first()).toContainText(
      "$42",
    );
    const unnamed = gifts.filter({ hasText: "$77" });
    await expect(unnamed).toHaveCount(1);
    await expect(unnamed).not.toContainText(named.name);
    await expectHiddenGiverNowhere(page);
  });

  test("Analytics counts the giver who gave again, and its read never carries the anonymous giver", async ({
    page,
  }) => {
    const read = await nextRead(page, METRICS, () =>
      page.goto(`/${DEMO}/analytics`),
    );

    expect(read.status).toBe(200);
    expect(JSON.stringify(read.json)).not.toContain(hidden.id);
    expect(JSON.stringify(read.json)).not.toContain(hidden.name);
    await expect(page.getByText("1 of 1 partner")).toBeVisible();
    await expectHiddenGiverNowhere(page);
  });
});

async function openEmailChoices(page: Page) {
  const tab = page.getByRole("tab", { name: /Email/ });

  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true", {
      timeout: 2000,
    });
  }).toPass({ timeout: 30_000 });
}

test.describe("a donor's own name setting (AL-2671)", () => {
  test.beforeAll(async () => {
    const { project } = test.info();

    if (!env?.dbUrl || !onProject("donor") || !project.use.baseURL) {
      return;
    }

    donor = await createPerson(env, "name-setting", [
      { role: "donor", tenantId: DEMO },
    ]);
    await seedDonorPortalFixture(env.dbUrl, donor.userId, donor.email);
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      "/donor-dashboard/settings",
      "/api/donor/portal",
    ]);
  });

  test.afterAll(async () => {
    if (env?.dbUrl && donor) {
      await removeDonorPortalFixture(env.dbUrl, donor.userId);
      await deletePerson(env, donor);
    }
  });

  test("the settings page says what the switch does to new and earlier gifts, and keeps the choice", async ({
    page,
  }) => {
    test.skip(!onProject("donor"), "The donor portal only.");
    test.skip(!env?.dbUrl, "Needs the local stack's database.");
    const person = requirePerson(donor);
    await signIn(page, person.email, person.password);
    await page.goto("/donor-dashboard/settings");
    await openEmailChoices(page);

    const showName = page.getByRole("switch", {
      name: "Show my name on new gifts",
    });

    await expect(showName).toBeChecked();
    await expect(showName).toHaveAccessibleDescription(/staff/);
    await showName.click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await expect(showName).not.toBeChecked();
    expect(await storedPreference(person)).toBe("true");

    await page.reload();
    await openEmailChoices(page);
    await expect(showName).not.toBeChecked();
  });
});
