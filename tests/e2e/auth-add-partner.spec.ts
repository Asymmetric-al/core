import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { z } from "zod";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  collectReads,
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
const PARTNERS = /^\/api\/missionary\/donors$/;

const first = {
  name: `Lost Answer Partner ${tag}`,
  phone: "",
  location: "Kampala",
};

const second = {
  name: `Second Partner ${tag}`,
  phone: "555 0100",
  location: "Nairobi",
};

let worker: Person | null = null;

const donorListSchema = z.object({
  donors: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      phone: z.string(),
      is_anonymous: z.boolean(),
    }),
  ),
});

const addedPartnerSchema = z.object({ donorId: z.string() });

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("Needs the local stack's database.");
  }

  return env;
}

function requireWorker() {
  if (!worker) {
    throw new Error("Expected missionary partner worker fixture");
  }

  return worker;
}

function requireFirstDonor(donors: readonly { id: string }[]) {
  const firstDonor = donors[0];

  if (!firstDonor) {
    throw new Error("Expected at least one stored donor");
  }

  return firstDonor;
}

function createLoseTheAnswerRoute(lost: number[]) {
  return async (route: Route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();

      return;
    }

    const reached = await route.fetch();
    lost.push(reached.status());
    await route.abort("failed");
  };
}

function onMissionaryProject() {
  return test.info().project.name === "auth-mail-missionary";
}

async function stored() {
  const currentWorker = requireWorker();

  return await withOwner(requireEnv(), async (db) => {
    const donors = await db.query<{
      id: string;
      name: string;
      email: string | null;
    }>(
      "select id::text, name, email from public.donors where tenant_id = $1 and missionary_id = $2 order by name",
      [DEMO, currentWorker.userId],
    );

    const logs = await db.query<{ n: number }>(
      "select count(*)::int n from public.crm_command_logs where tenant_id = $1 and actor_user_id = $2 and action = 'missionary.partner.create'",
      [DEMO, currentWorker.userId],
    );

    const logRow = logs.rows[0];

    if (!logRow) {
      throw new Error("Missing crm_command_logs count row");
    }

    return { donors: donors.rows, logs: logRow.n };
  });
}

async function fill(page: Page, partner: typeof first) {
  const dialog = page.getByRole("dialog", { name: "Add partner" });
  await expect(dialog).toBeVisible({ timeout: 120_000 });
  await expect(dialog.getByLabel("Email")).toHaveCount(0);
  await dialog.getByLabel("Name").fill(partner.name);

  if (partner.phone) {
    await dialog.getByLabel("Phone").fill(partner.phone);
  }

  const kind = dialog.getByRole("combobox", { name: "Who is this partner?" });
  await expect(kind).toContainText("Choose one");

  const frequency = dialog.getByRole("combobox", {
    name: "Expected giving frequency",
  });

  await expect(frequency).toContainText("Choose one");
  await frequency.click();
  await page
    .getByRole("option", { name: "Irregular or not known", exact: true })
    .click();
  await dialog.getByLabel("Location").fill(partner.location);

  if (partner === first) {
    await expect(
      dialog.getByRole("button", { name: "Add Partner", exact: true }),
    ).toBeEnabled();
    await dialog.getByLabel("Location").press("Enter");
    await expect(dialog.getByText("Choose who this partner is")).toBeVisible();
    await expect(kind).toHaveAttribute("aria-invalid", "true");
    await expect(kind).toBeFocused();
  }

  await kind.click();
  await page
    .getByRole("option", {
      name: partner === first ? "Person" : "I don't know yet",
      exact: true,
    })
    .click();

  return dialog;
}

async function addNamedPartner(name: string) {
  const partner = randomUUID();
  await withOwner(requireEnv(), async (db) => {
    await db.query(
      "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
      [partner, DEMO, name],
    );
    await db.query(
      `insert into public.donors (id, tenant_id, party_id, name, missionary_id, ministry_assignment_id, giving_preferences)
       select $1, $2, $1, $3, $4, id, '{"defaultAnonymousToRecipient": false}'::jsonb
         from public.missionaries where tenant_id = $2 and party_id = $5`,
      [partner, DEMO, name, requireWorker().userId, workerParty],
    );
  });

  return partner;
}

async function followStatuses(partner: string) {
  return await withOwner(requireEnv(), async (db) => {
    const { rows } = await db.query<{ status: string }>(
      "select status from public.follows where tenant_id = $1 and donor_id = $2",
      [DEMO, partner],
    );

    return rows.map((row) => row.status);
  });
}

function partnerPosts(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/missionary/donors" &&
      response.request().method() === "POST",
    { timeout: 120_000 },
  );
}

test.beforeAll(async () => {
  const { project } = test.info();

  if (!env?.dbUrl || !onMissionaryProject() || !project.use.baseURL) {
    return;
  }

  const createdWorker = await createPerson(env, "partners", [
    { role: "missionary", tenantId: DEMO },
  ]);

  worker = createdWorker;
  await withOwner(env, async (db) => {
    await db.query(
      `with party as (insert into public.parties (id, tenant_id, display_name) values ($1, $2, $4) returning id)
       insert into public.missionaries (tenant_id, profile_id, location, legal_entity_id, party_id)
       select tenant_id, $3, 'Field', id, (select id from party) from public.legal_entities where tenant_id = $2`,
      [workerParty, DEMO, createdWorker.userId, `Partner Worker ${tag}`],
    );
    await db.query(
      "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
      [DEMO, createdWorker.userId, workerParty],
    );
  });
  await warmUpRoutes(project.use.baseURL, [
    "/login",
    `/${DEMO}`,
    `/${DEMO}/donors`,
    "/api/missionary/donors",
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !worker) {
    return;
  }

  const currentWorker = worker;

  await withOwner(env, async (db) => {
    await db.query(
      "delete from public.follows where tenant_id = $1 and ministry_assignment_id in (select id from public.missionaries where tenant_id = $1 and party_id = $2)",
      [DEMO, workerParty],
    );

    const donors = await db.query<{ party_id: string | null }>(
      "delete from public.donors where tenant_id = $1 and missionary_id = $2 returning party_id",
      [DEMO, currentWorker.userId],
    );

    await db.query(
      "delete from public.crm_command_logs where tenant_id = $1 and actor_user_id = $2",
      [DEMO, currentWorker.userId],
    );
    await db.query(
      "delete from public.account_links where tenant_id = $1 and user_id = $2",
      [DEMO, currentWorker.userId],
    );
    await db.query(
      "delete from public.missionaries where tenant_id = $1 and party_id = $2",
      [DEMO, workerParty],
    );
    await db.query("delete from public.parties where id = any($1::uuid[])", [
      [workerParty, ...donors.rows.map((row) => row.party_id).filter(Boolean)],
    ]);
  });
  await deletePerson(env, currentWorker);
});

test.describe("Add Partner in the missionary workspace (AL-2678 WP5 rest; fix round F1 and F7: a name and a phone, no e-mail, and the adding missionary sees the partner named)", () => {
  test.beforeEach(() => {
    test.skip(!onMissionaryProject(), "The missionary workspace only.");
    test.skip(!env?.dbUrl, "Needs the local stack's database.");
  });

  test("adds a partner from both of the Partners page's buttons, and a retry from the other button after a lost answer returns the partner already stored instead of a second one", async ({
    page,
  }) => {
    const currentWorker = requireWorker();
    await signIn(page, currentWorker.email, currentWorker.password);

    const before = await nextRead(page, PARTNERS, () =>
      page.goto(`/${DEMO}/donors`),
    );

    expect(before.status).toBe(200);
    expect(donorListSchema.parse(before.json).donors).toEqual([]);

    const buttons = page.getByRole("button", {
      name: "Add partner",
      exact: true,
    });

    await expect(buttons).toHaveCount(2, { timeout: 120_000 });

    const lost: number[] = [];
    const loseTheAnswer = createLoseTheAnswerRoute(lost);

    await page.route("**/api/missionary/donors", loseTheAnswer);
    await buttons.first().click();
    let dialog = await fill(page, first);
    await dialog
      .getByRole("button", { name: "Add Partner", exact: true })
      .click();
    await expect(
      page.getByText("We couldn't confirm the partner was added."),
    ).toBeVisible({ timeout: 120_000 });
    expect(lost).toEqual([201]);
    await page.unroute("**/api/missionary/donors", loseTheAnswer);
    const afterLost = await stored();
    expect(afterLost.donors.map((donor) => donor.name)).toEqual([first.name]);
    expect(afterLost.logs).toBe(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await buttons.last().click();
    dialog = await fill(page, first);
    const retried = partnerPosts(page);
    await dialog
      .getByRole("button", { name: "Add Partner", exact: true })
      .click();
    const retry = await retried;
    expect(retry.status()).toBe(200);
    expect(await retry.json()).toMatchObject({
      donorId: requireFirstDonor(afterLost.donors).id,
      duplicate: true,
    });
    await expect(page.getByText("Partner added successfully")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(await stored()).toEqual(afterLost);

    await buttons.first().click();
    dialog = await fill(page, second);
    const added = partnerPosts(page);

    const reads = collectReads(page, PARTNERS);
    await dialog
      .getByRole("button", { name: "Add Partner", exact: true })
      .click();
    const addition = await added;
    expect(addition.status()).toBe(201);
    const { donorId } = addedPartnerSchema.parse(await addition.json());

    const after = await stored();
    expect(after.donors.map((donor) => [donor.name, donor.email])).toEqual([
      [first.name, null],
      [second.name, null],
    ]);
    expect(after.logs).toBe(2);

    const listWithAddition = () =>
      reads
        .map((read) => donorListSchema.safeParse(read.json).data?.donors ?? [])
        .find((donors) => donors.some((donor) => donor.id === donorId)) ?? [];

    await expect
      .poll(() => listWithAddition().length, {
        message: "the page reads a list that holds the added partner",
        timeout: 120_000,
      })
      .toBeGreaterThan(0);

    expect(
      reads.filter(({ status }) => status >= 400),
      "no list the page asked for was refused or failed",
    ).toEqual([]);

    const rows = listWithAddition();

    expect(rows.map((donor) => donor.id).sort()).toEqual(
      after.donors.map((donor) => donor.id).sort(),
    );
    expect(
      rows.map(({ name, email, phone, is_anonymous }) => ({
        name,
        email,
        phone,
        is_anonymous,
      })),
    ).toEqual([
      { name: first.name, email: "", phone: "", is_anonymous: false },
      {
        name: second.name,
        email: "",
        phone: second.phone,
        is_anonymous: false,
      },
    ]);
    await page.getByText(first.name).first().click();
    await expect(page.getByText("Person", { exact: true })).toBeVisible();
    await page.getByText(second.name).first().click();
    await expect(
      page.getByText("Kind not known", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(second.name).first()).toBeVisible();
    await expect(page.getByText("Anonymous partner")).toHaveCount(0);
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
  });

  test("removes a partner from the partners-only updates, still says so after a reload, and lets them back in", async ({
    page,
  }) => {
    const currentWorker = requireWorker();
    const name = `Reading Partner ${tag}`;
    const partner = await addNamedPartner(name);
    await signIn(page, currentWorker.email, currentWorker.password);
    await page.goto(`/${DEMO}/donors`);

    const standing = page.getByText("Removed from partners-only updates");

    const openPartner = async () => {
      await page.getByText(name).first().click();
      await expect(page.getByRole("heading", { name })).toBeVisible();
    };

    const choose = async (item: string) => {
      await page.getByRole("button", { name: "Partner actions" }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };

    await openPartner();
    await expect(standing).toHaveCount(0);
    await choose("Remove from partners-only updates");
    await page
      .getByRole("alertdialog", {
        name: `Remove ${name} from your partners-only updates?`,
      })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(standing).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(followStatuses(partner)).resolves.toEqual(["removed"]);

    await page.reload();
    await openPartner();
    await expect(standing).toBeVisible();
    await choose("Let back into partners-only updates");
    await expect(standing).toHaveCount(0);
    await expect(followStatuses(partner)).resolves.toEqual([]);
  });
});
