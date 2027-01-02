import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import { waitForMotionToEnd, waitForOverlayOpen } from "./helpers/overlay";

import {
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import { coreMailFor } from "./helpers/auth-mail-core";
import {
  createPerson,
  deletePerson,
  DEMO,
  documentScopeHeaders,
  nextRead,
  SECOND,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { proveStaffPassword } from "./helpers/staff-proof";
import { requireValue } from "./helpers/require-value";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const partyId = randomUUID();
const workerId = randomUUID();
const workerName = `Worker Wren ${runTag}`;
const legalName = `Legal Placeholder ${runTag}`;
const alias = `Alias ${runTag}`;

const NOT_PERMITTED =
  "Only staff with the Restrict publication permission can change these settings.";

const PAGE_CONTENT = ':has(> [data-slot="page-shell-header"])';
let careStaff: Person | null = null;
const ZERO_REASON = `Reviewed for the zero count ${runTag}`;
const addedName = `Worker Plover ${runTag}`;
const addedLegal = `Legal Placeholder Two ${runTag}`;
const confirmedParties: { partyId: string; updatedAt: string }[] = [];
const COUNT_READ = /^\/api\/admin\/workers\/unreviewed-count$/;
const COULD_NOT_CHECK = "Couldn't check workers' security levels.";
const donorParty = randomUUID();
const noContact = uniqueTestEmail(`wr-no-contact-${runTag}`);
const bounced = uniqueTestEmail(`wr-bounced-${runTag}`);
const failing = uniqueTestEmail(`wr-failing-${runTag}`);

const NOT_MAILED = {
  do_not_contact:
    "The invitation was created, but no email was sent: a donor with this address asked your organization not to contact them. Revoke it, and invite again once that request is lifted.",
  suppressed:
    "The invitation was created, but no email was sent: mail to this address bounced, was reported as spam, or was blocked by your organization. Revoke it, and invite again once the address can receive mail.",
  unavailable:
    "The invitation was created, but we couldn’t confirm its email was sent. Revoke it and invite again in a few minutes.",
} as const;

const NOT_MAILED_TITLE = {
  do_not_contact: "Invitation not sent",
  suppressed: "Invitation not sent",
  unavailable: "Invitation created",
} as const;

const unreviewedCountSchema = z.object({ count: z.number() });

function requireEnv() {
  return requireValue(env, "auth-mail environment");
}

async function tabToTarget(page: Page, target: Locator, maxSteps: number) {
  for (let step = 0; step < maxSteps; step += 1) {
    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      break;
    }

    await page.keyboard.press("Tab");
  }
}

async function selectDemoLegalEntityIfShown(dialog: Locator) {
  const entityChoice = dialog.getByRole("radiogroup", {
    name: "Legal entity",
  });

  if (await entityChoice.isVisible()) {
    await entityChoice
      .getByRole("radio", { name: "GiveHope Demo Organization" })
      .check();
  }
}

async function expectAccessible(page: Page, scope?: string) {
  await waitForMotionToEnd(page.locator("html"));

  const builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);

  const results = await (scope ? builder.include(scope) : builder).analyze();

  const serious = results.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );

  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
}

async function expectAccessibleDialog(page: Page) {
  await waitForOverlayOpen(page.getByRole("dialog"));
  await expectAccessible(page, '[role="dialog"]');
}

function unreviewedSummary(page: Page) {
  return page.getByRole("link", {
    name: /^Security level unreviewed: \d+ workers?$/,
  });
}

async function unreviewedCount(page: Page) {
  const read = await nextRead(page, COUNT_READ, () => page.goto(`/${DEMO}`));
  expect(read.status).toBe(200);
  const { count } = unreviewedCountSchema.parse(read.json);
  expect(Number.isInteger(count) && count >= 0).toBe(true);
  expect(
    count,
    "Home renders a zero as it renders a count still loading, as nothing, so a zero on a newly loaded Home shows nothing to check: a journey reaches zero on a Home that already shows the summary (W6)",
  ).toBeGreaterThan(0);
  await expect(unreviewedSummary(page)).toHaveText(
    `Security level unreviewed: ${count === 1 ? "1 worker" : `${count} workers`}`,
  );

  return count;
}

async function backHomeAtZero(page: Page) {
  const { promise: held, resolve: answer }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  const countRead = (url: URL) => COUNT_READ.test(url.pathname);
  await page.route(countRead, async (route) => {
    await held;
    await route.continue();
  });

  try {
    const read = await nextRead(page, COUNT_READ, async () => {
      await page
        .getByRole("link", { name: "Home", exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(
        (address) => address.pathname === `/${DEMO}`,
      );
      await expect(
        unreviewedSummary(page),
        "back on Home in the same document, the summary keeps the count it holds while it asks again; a reloaded page holds none and shows nothing",
      ).toHaveText("Security level unreviewed: 1 worker");
      answer();
    });

    expect(read.status, "the count Home asked for again").toBe(200);
    expect(read.json, "the count Home asked for again").toEqual({ count: 0 });
    await expect(
      unreviewedSummary(page),
      "the summary goes once Home holds the zero",
    ).toHaveCount(0);
    await expect(
      page.getByText(COULD_NOT_CHECK),
      "the summary went for the zero, not for a failed read",
    ).toHaveCount(0);
  } finally {
    answer();
    await page.unroute(countRead);
  }
}

async function openRecord(page: Page) {
  await page.goto(`/${DEMO}/workers/${workerId}`);
  await expect(
    page.getByRole("heading", { level: 1, name: workerName }),
  ).toBeVisible();
  await waitForHydratedForm(page);
}

function sameOrigin(page: Page) {
  return { origin: new URL(page.url()).origin };
}

async function submitDialog(
  page: Page,
  action: string,
  submit: string,
  path = `/api/admin/workers/${workerId}/${action}`,
) {
  const dialog = page.getByRole("dialog");

  const [reply] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path &&
        response.request().method() === "POST",
    ),
    dialog.getByRole("button", { name: submit }).click(),
  ]);

  return reply;
}

test.describe("AL-2678 WP5 part 2-r2b1: the worker's record in Mission Control on real sessions", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("The worker journeys need the local stack's database");
    }

    await withOwner(env, async (db) => {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [partyId, DEMO, workerName],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, profile_id, legal_entity_id, party_id)
         select $1, tenant_id, null, id, $2 from public.legal_entities where tenant_id = $3 limit 1`,
        [workerId, partyId, DEMO],
      );
      await db.query(
        "insert into private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location) values ($1, $2, $3, 'Placeholder Country', 'Placeholder Place')",
        [partyId, DEMO, legalName],
      );
    });
    careStaff = await createPerson(env, `wr-care-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "member_care", admin: false },
    ]);
    await warmUpRoutes(
      requireValue(test.info().project.use.baseURL, "project baseURL"),
      [
        "/login",
        `/${DEMO}`,
        `/${DEMO}/workers`,
        `/${DEMO}/workers/${workerId}`,
        `/${SECOND}/workers`,
        "/api/admin/workers",
        "/api/admin/workers/unreviewed-count",
      ],
    );
  });

  const mail = coreMailFor(env, () =>
    test.info().project.name === "auth-mail-admin" && env?.dbUrl ? [DEMO] : [],
  );

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    try {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.membership_invitations where tenant_id = $1 and party_id = $2",
          [DEMO, partyId],
        );
        await db.query(
          "delete from public.donors where tenant_id = $1 and party_id = $2",
          [DEMO, donorParty],
        );
        await db.query("delete from public.parties where id = $1", [
          donorParty,
        ]);
        await db.query(
          "delete from public.email_suppressions where tenant_id = $1 and email = $2",
          [DEMO, bounced],
        );
        await db.query(
          `update public.parties as p
              set security_level_source = 'unreviewed_default', updated_at = seen.updated_at
             from unnest($2::uuid[], $3::timestamptz[]) as seen(id, updated_at)
            where p.tenant_id = $1 and p.id = seen.id and p.security_level_source = 'manual'`,
          [
            DEMO,
            confirmedParties.map((party) => party.partyId),
            confirmedParties.map((party) => party.updatedAt),
          ],
        );
        await db.query(
          "delete from public.audit_logs where tenant_id = $1 and resource_type = 'party' and details->>'reason' = $2",
          [DEMO, ZERO_REASON],
        );

        const added = (
          await db.query<{ id: string }>(
            "select id from public.parties where tenant_id = $1 and display_name = $2",
            [DEMO, addedName],
          )
        ).rows.map((row) => row.id);

        await db.query(
          "delete from public.audit_logs where resource_type = 'party' and resource_id = any($1::text[])",
          [added],
        );
        await db.query(
          "delete from private.party_restricted where party_id = any($1::uuid[])",
          [added],
        );
        await db.query(
          "delete from public.missionaries where tenant_id = $1 and party_id = any($2::uuid[])",
          [DEMO, added],
        );
        await db.query(
          "delete from public.parties where id = any($1::uuid[])",
          [added],
        );
        await db.query(
          "delete from public.audit_logs where resource_type = 'party' and resource_id = $1",
          [partyId],
        );
        await db.query(
          "delete from private.party_restricted where party_id = $1",
          [partyId],
        );
        await db.query("delete from public.missionaries where id = $1", [
          workerId,
        ]);
        await db.query("delete from public.parties where id = $1", [partyId]);
      });
    } finally {
      await deletePerson(env, careStaff);
    }
  });

  test("W1, W2: the demo owner confirms, restricts, reveals and lifts a worker, the Home count following, with no serious axe finding on either page or any dialog", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    const before = await unreviewedCount(page);
    expect(before).toBeGreaterThan(0);

    await page.goto(`/${DEMO}/workers?review=unreviewed`);
    const row = page.getByRole("row").filter({ hasText: workerName });
    await expect(row.getByText("Security level unreviewed")).toBeVisible();
    await expectAccessible(page, PAGE_CONTENT);
    await row.getByRole("link", { name: workerName }).click();
    await expect(page).toHaveURL(
      (address) =>
        address.pathname === `/${DEMO}/workers/${workerId}` &&
        address.searchParams.get("review") === "unreviewed",
    );
    await expect(
      page.getByRole("link", { name: "Unreviewed workers", exact: true }),
    ).toHaveAttribute("href", `/${DEMO}/workers?review=unreviewed`);
    await expect(
      page.getByRole("heading", { level: 1, name: workerName }),
    ).toBeVisible();
    await expect(page.getByText("Recorded, hidden")).toBeVisible();
    await expectAccessible(page, PAGE_CONTENT);

    await page
      .getByRole("button", { name: `Confirm level for ${workerName}` })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expectAccessibleDialog(page);
    await page.getByRole("dialog").getByLabel("Reason").fill("Reviewed");
    expect(
      (await submitDialog(page, "confirm", "Confirm level")).status(),
    ).toBe(200);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByText("Security level unreviewed").filter({ visible: true }),
    ).toHaveCount(0);
    expect(await unreviewedCount(page)).toBe(before - 1);

    await openRecord(page);
    await page.getByRole("button", { name: `Restrict ${workerName}` }).click();
    const restrict = page.getByRole("dialog");
    await expect(restrict.getByText("What it does not change.")).toBeVisible();
    await expectAccessibleDialog(page);
    await restrict.getByRole("radio", { name: "Restricted" }).check();
    await restrict.getByLabel("Public alias").fill(workerName);
    await restrict.getByLabel("Reason").fill("Field security");
    expect((await submitDialog(page, "restrict", "Restrict")).status()).toBe(
      400,
    );
    await expect(
      restrict.getByText("Core already uses this name for the worker", {
        exact: false,
      }),
    ).toBeVisible();
    await expect(restrict.getByLabel("Public alias")).toBeFocused();

    const pseudonym = restrict.getByRole("checkbox", {
      name: "This name is already a pseudonym.",
    });

    await expect(pseudonym).not.toBeChecked();
    await expectAccessibleDialog(page);
    await restrict.getByLabel("Public alias").fill(alias);
    await expect(pseudonym).toHaveCount(0);
    expect((await submitDialog(page, "restrict", "Restrict")).status()).toBe(
      200,
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(`Public alias: ${alias}`)).toBeVisible();

    await page.getByRole("button", { name: "Check identity access" }).click();
    await page
      .getByRole("button", { name: `Show legal name for ${workerName}` })
      .click();
    await expectAccessibleDialog(page);
    await page.getByRole("dialog").getByLabel("Reason").fill("Visa paperwork");
    expect(
      (
        await submitDialog(
          page,
          "reveal",
          "Show legal name",
          `/api/admin/worker-clearance/workers/${partyId}/reveal`,
        )
      ).status(),
    ).toBe(200);
    const shown = page.getByRole("dialog").getByText(legalName);
    await expect(shown).toBeVisible();
    await expect(
      page.locator("[data-sentry-block]").getByText(legalName),
    ).toBeVisible();
    await expectAccessibleDialog(page);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Hide" })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(legalName)).toHaveCount(0);

    await page
      .getByRole("button", { name: `Lift restriction for ${workerName}` })
      .click();
    await expectAccessibleDialog(page);
    const lift = page.getByRole("dialog");
    await lift.getByRole("radio", { name: "Standard" }).check();
    await lift.getByLabel("Reason").fill("Back home");
    expect(
      (await submitDialog(page, "lift", "Lift restriction")).status(),
    ).toBe(200);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const audit = await withOwner(requireEnv(), (db) =>
      db.query<{ action: string; details: unknown }>(
        "select action, details from public.audit_logs where resource_type = 'party' and resource_id = $1 order by created_at",
        [partyId],
      ),
    );

    expect(audit.rows.map((r) => r.action)).toEqual([
      "worker_publication_restricted",
      "worker_publication_restricted",
      "worker_identity_revealed",
      "worker_restriction_lifted",
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain(legalName);
  });

  test("W3: the record works by keyboard alone, and a dialog closed with Escape returns focus to its opener", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await openRecord(page);

    const opener = page.getByRole("button", {
      name: `Restrict ${workerName}`,
    });

    await tabToTarget(page, opener, 80);

    await expect(opener).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(opener).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const reason = dialog.getByLabel("Reason");

    await tabToTarget(page, reason, 40);

    await expect(reason).toBeFocused();
    await page.keyboard.type("Keyboard only");
    const submit = dialog.getByRole("button", { name: "Restrict" });

    await tabToTarget(page, submit, 40);

    await expect(submit).toBeFocused();

    const [reply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/admin/workers/${workerId}/restrict` &&
          response.request().method() === "POST",
      ),
      page.keyboard.press("Enter"),
    ]);

    expect(reply.status()).toBe(400);
    await expect(dialog.getByRole("alert")).toHaveText(
      "Choose what to change.",
    );
  });

  test("W4: member-care staff read the record without a control or the Legal name row, and a same-origin POST is refused 403", async ({
    page,
  }) => {
    const memberCareUser = requireValue(careStaff, "careStaff fixture");
    await signIn(page, memberCareUser.email, memberCareUser.password);
    await page.goto(`/${DEMO}/workers`);
    await expect(
      page.getByRole("row").filter({ hasText: workerName }),
    ).toBeVisible();
    await openRecord(page);
    await expect(page.getByText(NOT_PERMITTED)).toBeVisible();
    await expect(page.getByText("Legal name")).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: /Restrict|Lift|Confirm|Show legal name/,
      }),
    ).toHaveCount(0);
    const headers = await documentScopeHeaders(page);

    const refused = await page.request.post(
      `/api/admin/workers/${workerId}/reveal`,
      {
        headers: { ...headers, ...sameOrigin(page) },
        data: { reason: "Curious" },
      },
    );

    expect(refused.status()).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: NOT_PERMITTED,
      code: "NOT_PERMITTED",
    });
    expect(refused.headers()["cache-control"]).toBe("no-store");
  });

  test("W5: Harbor Light's administrator sees only Harbor Light's workers, and Give Hope's worker answers 404", async ({
    page,
  }) => {
    await signIn(page, SEEDED.morgan.email, SEEDED_PASSWORD);
    await page.goto(`/${SECOND}/workers`);
    const table = page.getByRole("table", { name: "Workers" });
    await expect(table.getByRole("link", { name: "Sam Ortiz" })).toBeVisible();
    await expect(table.getByText(workerName)).toHaveCount(0);
    await expect(table.getByText("Jordan Hale")).toHaveCount(0);
    const headers = await documentScopeHeaders(page);

    const record = await page.request.get(`/api/admin/workers/${workerId}`, {
      headers,
    });

    expect(record.status()).toBe(404);

    const reveal = await page.request.post(
      `/api/admin/workers/${workerId}/reveal`,
      { headers: { ...headers, ...sameOrigin(page) }, data: { reason: "x" } },
    );

    expect(reveal.status()).toBe(404);
    await page.goto(`/${SECOND}/workers/${workerId}`);
    await expect(
      page.getByRole("alert").filter({ hasText: "Worker not found." }),
    ).toBeVisible();
  });

  test("W6 (issue 2835, the zero count): staff follow the Home summary of 1 worker to that worker's record and confirm its level there; back on Home in the same document the summary keeps 1 worker until the count's answer and goes once it is 0, with no error in its place; it comes back as 1 worker when staff add a worker with no level (WP5 rest 2b; red on a stack without part B's migrations: the confirm's entry and create_worker are missing, 500)", async ({
    page,
  }) => {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

    const waiting = (
      await withOwner(requireEnv(), (db) =>
        db.query<{
          assignment_id: string;
          party_id: string;
          display_name: string;
          security_level: string;
          updated_at: string;
        }>(
          `select m.id as assignment_id, p.id as party_id, p.display_name, p.security_level, p.updated_at::text as updated_at
             from public.parties p
             join public.missionaries m on m.tenant_id = p.tenant_id and m.party_id = p.id
            where p.tenant_id = $1 and p.security_level_source = 'unreviewed_default'
            order by p.id`,
          [DEMO],
        ),
      )
    ).rows;

    expect(
      waiting.length,
      "the zero is reached from a Home that shows the summary",
    ).toBeGreaterThan(0);
    expect(await unreviewedCount(page)).toBe(waiting.length);
    const headers = await documentScopeHeaders(page);

    const confirmed = (row: (typeof waiting)[number]) =>
      confirmedParties.push({
        partyId: row.party_id,
        updatedAt: row.updated_at,
      });

    const last = requireValue(waiting.at(-1), "last unreviewed worker");

    for (const row of waiting.slice(0, -1)) {
      confirmed(row);

      const reply = await page.request.post(
        `/api/admin/workers/${row.assignment_id}/confirm`,
        {
          headers: { ...headers, ...sameOrigin(page) },
          data: { level: row.security_level, reason: ZERO_REASON },
        },
      );

      expect(reply.status()).toBe(200);
    }

    expect(await unreviewedCount(page)).toBe(1);

    await unreviewedSummary(page).click();
    await expect(page).toHaveURL(
      (address) =>
        address.pathname === `/${DEMO}/workers` &&
        address.searchParams.get("review") === "unreviewed",
    );
    await page
      .getByRole("row")
      .filter({ hasText: last.display_name })
      .getByRole("link", { name: last.display_name, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: last.display_name }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: `Confirm level for ${last.display_name}` })
      .click();
    const review = page.getByRole("dialog");
    await review.getByLabel("Reason").fill(ZERO_REASON);
    confirmed(last);

    const [reviewed] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/admin/workers/${last.assignment_id}/confirm` &&
          response.request().method() === "POST",
      ),
      review.getByRole("button", { name: "Confirm level" }).click(),
    ]);

    expect(reviewed.status()).toBe(200);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await backHomeAtZero(page);

    await page.goto(`/${DEMO}/workers`);
    await waitForHydratedForm(page);
    await page.getByRole("button", { name: "Add worker" }).click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByText("GiveHope Demo Organization", { exact: true }),
    ).toBeVisible();
    await expectAccessibleDialog(page);
    await dialog.getByLabel("Display name").fill(addedName);
    await dialog.getByLabel("Legal name").fill(addedLegal);
    await dialog.getByLabel("Reason").fill("New field worker");
    await expect(dialog.getByText("Loading the legal entities…")).toBeHidden();
    await expect(
      dialog.getByRole("button", { name: "Load the legal entities again" }),
    ).toHaveCount(0);

    await selectDemoLegalEntityIfShown(dialog);

    const [reply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/admin/workers" &&
          response.request().method() === "POST",
      ),
      dialog.getByRole("button", { name: "Add worker" }).click(),
    ]);

    expect(reply.status()).toBe(201);
    expect(JSON.stringify(await reply.json())).not.toContain(addedLegal);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: addedName }).first(),
    ).toBeVisible();
    expect(await unreviewedCount(page)).toBe(1);
  });

  test("W7 (AL-2681 P3b-2a): the invite dialog says why nothing was mailed: a donor's request for no contact, a suppressed address, or mail that could not be sent", async ({
    page,
  }) => {
    await withOwner(requireEnv(), async (db) => {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [donorParty, DEMO, `No Contact ${runTag}`],
      );
      await db.query(
        "insert into public.donors (tenant_id, party_id, name, email, do_not_contact) values ($1, $2, $3, $4, true)",
        [DEMO, donorParty, `No Contact ${runTag}`, noContact],
      );
      await db.query(
        "insert into public.email_suppressions (tenant_id, email, suppression_type, source) values ($1, $2, 'bounce', 'resend')",
        [DEMO, bounced],
      );
    });
    mail.stub().refuseTo.add(failing);
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await openRecord(page);
    await proveStaffPassword(page, SEEDED_PASSWORD);

    for (const [email, reason] of [
      [noContact, "do_not_contact"],
      [bounced, "suppressed"],
      [failing, "unavailable"],
    ] as const) {
      await page.getByRole("button", { name: /^Invite to sign in: / }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("E-mail address").fill(email);
      await dialog.getByLabel("Reason").fill("Sign in to your record");
      const reply = await submitDialog(page, "invite", "Create invitation");
      expect(reply.status(), reason).toBe(201);
      expect(await reply.json(), reason).toMatchObject({
        delivery: "not-mailed",
        reason,
      });
      await expect(
        dialog.getByText(NOT_MAILED_TITLE[reason], { exact: true }),
      ).toBeVisible();
      await expect(dialog.getByRole("alert")).toHaveText(NOT_MAILED[reason]);
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    expect(
      mail.stub().sent.filter((sent) => {
        const recipient = sent.body.to[0];

        return (
          recipient !== undefined &&
          [noContact, bounced, failing].includes(recipient)
        );
      }),
    ).toEqual([]);
  });

  test("W8: Add worker keeps its actions and legal entity feedback in view with a long list (UI-037)", async ({
    page,
  }) => {
    const legalEntities = Array.from({ length: 18 }, (_, index) => ({
      id: randomUUID(),
      name: `Regional Mission Organization ${index + 1}`,
    }));

    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await page.route("**/api/admin/workers/legal-entities", (route) =>
      route.fulfill({ json: { legalEntities } }),
    );
    await page.goto(`/${DEMO}/workers`);
    await waitForHydratedForm(page);

    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const opener = page.getByRole("button", { name: "Add worker" });
      await opener.click();
      const dialog = page.getByRole("dialog");
      await waitForOverlayOpen(dialog);

      const entities = dialog
        .getByRole("radiogroup", { name: "Legal entity" })
        .getByRole("radio");

      const submit = dialog.getByRole("button", { name: "Add worker" });
      const cancel = dialog.getByRole("button", { name: "Cancel" });

      await expect(entities).toHaveCount(legalEntities.length);
      await expect(submit).toBeInViewport({ ratio: 1 });
      await expect(cancel).toBeInViewport({ ratio: 1 });

      await dialog.getByLabel("Display name").fill(addedName);
      await dialog.getByLabel("Legal name").fill(addedLegal);
      const publicAlias = dialog.getByLabel("Public alias");
      await tabToTarget(page, publicAlias, 8);
      await expect(publicAlias).toBeFocused();
      await expect(publicAlias).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Tab");
      const reason = dialog.getByLabel("Reason");
      await expect(reason).toBeFocused();
      await expect(reason).toBeInViewport({ ratio: 1 });
      await page.keyboard.type("New field worker");

      await page.keyboard.press("Tab");
      await expect(entities.first()).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(submit).toBeFocused();
      await page.keyboard.press("Enter");

      await expect(entities.first()).toBeFocused();
      await expect(entities.first()).toBeInViewport({ ratio: 1 });
      await expect(
        dialog.getByText("Choose the legal entity this worker serves under."),
      ).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("ArrowUp");
      await expect(entities.last()).toBeChecked();
      await expect(entities.last()).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
  });

  async function picture(page: Page, name: string) {
    const directory = process.env.E2E_UPDATE_READERS_SCREENSHOT_DIR;

    if (directory) {
      await page.screenshot({ path: `${directory}/${name}.png` });
    }
  }

  test("AL-3534: staff find a website giver under the worker's partners-only updates, remove them and let them back in; a restricted record is not in the list, with no serious axe finding on the section or its dialog, also at phone width", async ({
    page,
  }) => {
    const giver = randomUUID();
    const hidden = randomUUID();
    const giverName = `Giver Plover ${runTag}`;
    const hiddenName = `Giver Heron ${runTag}`;
    const heading = "Who can read partners-only updates";

    const followRows = async () =>
      await withOwner(requireEnv(), async (db) => {
        const { rows } = await db.query<{ status: string }>(
          "select status from public.follows where tenant_id = $1 and donor_id = $2",
          [DEMO, giver],
        );

        return rows.map((row) => row.status);
      });

    try {
      await withOwner(requireEnv(), async (db) => {
        for (const [id, name, level] of [
          [giver, giverName, "standard"],
          [hidden, hiddenName, "restricted"],
        ]) {
          await db.query(
            "insert into public.parties (id, tenant_id, display_name, public_alias, security_level) values ($1, $2, $3, 'Alias', $4)",
            [id, DEMO, name, level],
          );
          await db.query(
            "insert into public.donors (id, tenant_id, party_id, name) values ($1, $2, $1, $3)",
            [id, DEMO, name],
          );
          await db.query(
            "insert into public.donations (tenant_id, donor_id, missionary_id, amount, status) values ($1, $2, $3, 5000, 'completed')",
            [DEMO, id, workerId],
          );
        }
      });

      const reviewer = requireValue(careStaff, "careStaff fixture");
      await signIn(page, reviewer.email, reviewer.password);
      await openRecord(page);

      const list = page.getByRole("list", { name: heading });
      const row = list.getByRole("listitem").filter({ hasText: giverName });
      const remove = page.getByRole("button", { name: `Remove ${giverName}` });

      const letBackIn = page.getByRole("button", {
        name: `Let back in ${giverName}`,
      });

      const question = page.getByRole("alertdialog");

      await expect(row).toContainText("No sign-in yet");
      await expect(list.getByRole("listitem")).toHaveCount(1);
      await expect(page.getByText(hiddenName)).toHaveCount(0);
      await page
        .getByRole("heading", { name: heading })
        .scrollIntoViewIfNeeded();
      await expectAccessible(page, PAGE_CONTENT);
      await picture(page, "9-staff-list");

      await remove.focus();
      await page.keyboard.press("Enter");
      await expect(question).toBeVisible();
      await waitForOverlayOpen(question);
      await expect(
        question.getByRole("button", { name: "Cancel" }),
      ).toBeFocused();
      await expectAccessible(page, '[role="alertdialog"]');
      await picture(page, "10-staff-question");
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      await expect(remove).toBeFocused();
      await expect(followRows()).resolves.toEqual([]);

      await page.keyboard.press("Enter");
      await question.getByRole("button", { name: "Remove" }).click();
      await expect(question).toHaveCount(0);
      await expect(row.getByText("Removed", { exact: true })).toBeVisible();
      await expect(letBackIn).toBeFocused();
      await expect(followRows()).resolves.toEqual(["removed"]);

      await page.reload();
      await expect(row.getByText("Removed", { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await letBackIn.scrollIntoViewIfNeeded();
      await expect(letBackIn).toBeInViewport({ ratio: 1 });
      await expectAccessible(page, PAGE_CONTENT);
      await picture(page, "11-staff-removed-phone");
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await expect(
        async () => await expectAccessible(page, PAGE_CONTENT),
      ).toPass({ timeout: 15_000 });
      await picture(page, "11b-staff-removed-phone-dark");

      await waitForHydratedForm(page);
      await letBackIn.click();
      await expect(remove).toBeVisible();
      await expect(followRows()).resolves.toEqual([]);

      await page.getByRole("searchbox", { name: "Find a person" }).fill("zzz");
      await expect(
        page.getByText("Nobody in this list has that name."),
      ).toBeVisible();
    } finally {
      await withOwner(requireEnv(), async (db) => {
        for (const table of ["follows", "donations"]) {
          await db.query(
            `delete from public.${table} where tenant_id = $1 and donor_id = any($2::uuid[])`,
            [DEMO, [giver, hidden]],
          );
        }

        await db.query(
          "delete from public.giving_target_entity_locks where missionary_id = $1",
          [workerId],
        );
        await db.query("delete from public.donors where id = any($1::uuid[])", [
          [giver, hidden],
        ]);
        await db.query(
          "delete from public.audit_logs where resource_type = 'donor' and resource_id = any($1::text[])",
          [[giver, hidden]],
        );
        await db.query(
          "delete from public.parties where id = any($1::uuid[])",
          [[giver, hidden]],
        );
      });
    }
  });
});
