import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { z } from "zod";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForOverlayOpen } from "./helpers/overlay";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

import {
  startCaseFromHandover,
  cleanUpHandover,
  prepareHandover,
  expectAccessible as expectHandoverAccessible,
} from "./support-handover";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const workerId = randomUUID();
const workerPage = `/${DEMO}/care/directory/${workerId}`;
const purpose = `Support after a loss ${runTag}`;
const firstNote = `We spoke for an hour ${runTag}`;
const fileName = `Letter ${runTag}.pdf`;
const fileBytes = Buffer.from("%PDF-1.7\nA letter\n%%EOF\n");
const nothing = "You are not on a sealed case for this person.";
const directReason = "Wyn cannot be reached and the family is asking for help.";
const reviewsPath = "/api/admin/member-care/emergency-access/reviews";

const noticeWords =
  "Emergency access was used in Member Care. Read why and review it.";

const people = new Map<string, Person>();

function person(label: string): Person {
  const found = people.get(label);

  if (!found) {
    throw new Error(`Expected the ${label} fixture person`);
  }

  return found;
}

async function openAs(browser: Browser, label: string) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });

  const page = await context.newPage();
  await signIn(page, person(label).email, person(label).password);

  return page;
}

async function forgetFreshSignIn(label: string) {
  if (!env) {
    throw new Error("Sealed care needs the local stack");
  }

  await withOwner(env, (db) =>
    db.query(
      "delete from private.staff_session_proofs where session_id in (select id from auth.sessions where user_id = $1)",
      [person(label).userId],
    ),
  );
}

async function startEmergencyThroughTheDataApi(label: string) {
  if (!env) {
    throw new Error("Sealed care needs the local stack");
  }

  const { email, password, rows, userId } = person(label);
  const assignment = rows[`${DEMO}:staff`];

  if (!assignment) {
    throw new Error("Expected a staff assignment in the demo organization");
  }

  const signedIn = await fetch(
    `${env.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: { apikey: env.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
  );

  const { access_token: token } = z
    .object({ access_token: z.string() })
    .parse(await signedIn.json());

  await withOwner(env, async (db) => {
    await db.query(
      `insert into private.staff_sessions (session_id, last_seen_at)
       select id, clock_timestamp() from auth.sessions where user_id = $1
       on conflict (session_id) do update set last_seen_at = excluded.last_seen_at`,
      [userId],
    );
    await db.query(
      `insert into private.staff_session_proofs (session_id, tenant_id, proved_at, method)
       select id, $2, clock_timestamp(), 'password' from auth.sessions where user_id = $1
       on conflict do nothing`,
      [userId, DEMO],
    );
  });

  const started = await fetch(
    `${env.supabaseUrl}/rest/v1/rpc/start_sealed_care_emergency`,
    {
      method: "POST",
      headers: {
        apikey: env.anonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-asym-tenant": DEMO,
        "x-asym-assignment": assignment,
      },
      body: JSON.stringify({
        p_personnel_id: workerId,
        p_request_id: randomUUID(),
        p_reason: directReason,
      }),
    },
  );

  expect(started.status, await started.clone().text()).toBe(200);
}

function watchReviewReads(page: Page) {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === reviewsPath) {
      reads.push(request.url());
    }
  });

  return reads;
}

async function openSealedCases(page: Page) {
  await page.goto(workerPage);
  await page.getByRole("tab", { name: "Sealed cases" }).click();
}

async function expectAccessible(
  page: Page,
  name: string,
  part: "main" | '[role="dialog"]' | '[role="status"]' = "main",
) {
  if (part === '[role="dialog"]') {
    await waitForOverlayOpen(page.getByRole("dialog"));
  }

  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );

    expect(overflow, `${name} scrolls sideways at ${width}px`).toBe(0);

    const builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);

    const { violations } = await builder.include(part).analyze();

    expect(violations, `${name} at ${width}px`).toEqual([]);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
}

test.describe("Sealed Member Care cases (AL-2899)", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("Sealed care needs the local Auth/PostgREST database");
    }

    for (const label of ["lead", "counselor", "outsider"]) {
      people.set(
        label,
        await createPerson(env, `sealed-${label}-${runTag}`, [
          {
            role: "staff",
            tenantId: DEMO,
            staffRole: "member_care",
            admin: false,
          },
        ]),
      );
    }

    people.set(
      "administrator",
      await createPerson(env, `sealed-administrator-${runTag}`, [
        {
          role: "staff",
          tenantId: DEMO,
          staffRole: "development",
          admin: true,
        },
      ]),
    );

    await withOwner(env, async (db) => {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [workerId, DEMO, `Wyn Worker ${runTag}`],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id, health_status)
         select $1, tenant_id, id, $1, 'healthy' from public.legal_entities where tenant_id = $2`,
        [workerId, DEMO],
      );
    });

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("Sealed care needs a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/care`,
      workerPage,
      `/${DEMO}/care/cases/${workerId}`,
      `/api/admin/member-care/directory/${workerId}`,
      `/api/admin/member-care/directory/${workerId}/sealed-cases`,
      `/api/admin/member-care/case-files/${workerId}`,
      `/api/admin/member-care/sealed-cases/${workerId}/files`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || people.size === 0) {
      return;
    }

    await withOwner(env, async (db) => {
      const { rows } = await db.query<{ file_id: string }>(
        "select f.file_id from private.sealed_care_files f join private.sealed_care_cases c on c.id = f.case_id where c.missionary_id = $1",
        [workerId],
      );

      const stored = rows.map((row) => row.file_id);

      for (const statement of [
        "delete from private.sealed_care_log where case_id in (select id from private.sealed_care_cases where missionary_id = $1) or emergency_id in (select id from private.sealed_care_emergencies where missionary_id = $1)",
        "delete from private.sealed_care_emergency_reviews where emergency_id in (select id from private.sealed_care_emergencies where missionary_id = $1)",
        "delete from private.sealed_care_emergencies where missionary_id = $1",
        "delete from private.sealed_care_entries where case_id in (select id from private.sealed_care_cases where missionary_id = $1)",
        "delete from private.sealed_care_participants where case_id in (select id from private.sealed_care_cases where missionary_id = $1)",
        "delete from private.sealed_care_files where case_id in (select id from private.sealed_care_cases where missionary_id = $1)",
        "delete from private.sealed_care_cases where missionary_id = $1",
        "delete from public.giving_target_entity_locks where missionary_id = $1",
        "delete from public.missionaries where id = $1",
        "delete from public.parties where id = $1",
      ]) {
        await db.query(statement, [workerId]);
      }

      await db.query("begin");

      try {
        await db.query(
          "alter table private.stored_files disable trigger stored_file_is_kept",
        );
        await db.query("delete from private.stored_files where id = any($1)", [
          stored,
        ]);
        await db.query(
          "alter table private.stored_files enable always trigger stored_file_is_kept",
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");

        throw error;
      }

      await db.query(
        "delete from private.file_removals where file_id = any($1)",
        [stored],
      );
      await db.query(
        "select set_config('storage.allow_delete_query', 'true', false)",
      );
      await db.query(
        "delete from storage.objects where bucket_id = 'private-files' and split_part(name, '/', 2) = any($1)",
        [stored],
      );
    });

    for (const one of people.values()) {
      await deletePerson(env, one);
    }
  });

  test("a lead keeps a case with a colleague, an outsider sees nothing, and an emergency opens it until it ends and is reviewed", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const lead = await openAs(browser, "lead");
    await openSealedCases(lead);
    await expect(lead.getByText(nothing)).toBeVisible();
    await expectAccessible(lead, "worker-no-case");

    const start = lead.getByRole("button", { name: "Start a sealed case" });
    await start.focus();
    await lead.keyboard.press("Enter");
    await expect(lead.getByLabel("What is this case for?")).toBeFocused();
    await expectAccessible(lead, "start-case", '[role="dialog"]');
    await lead.keyboard.press("Escape");
    await expect(lead.getByRole("dialog")).toHaveCount(0);
    await expect(start).toBeFocused();
    await lead.keyboard.press("Enter");
    await lead.getByLabel("What is this case for?").fill(purpose);
    await lead.keyboard.press("Enter");
    await expect(lead).toHaveURL(/\/care\/cases\/[0-9a-f-]{36}$/);
    const caseUrl = lead.url();
    await expect(lead).toHaveTitle(/^(?!.*(?:Wyn|loss)).*$/i);
    await expect(lead.getByText(purpose)).toBeVisible();

    await lead.getByLabel("Add somebody").click();
    await lead.getByRole("option", { name: person("counselor").name }).click();
    await lead.getByRole("button", { name: "Add to case" }).click();
    await expect(
      lead.getByRole("button", {
        name: `Remove ${person("counselor").name}`,
      }),
    ).toBeVisible();

    await lead.getByLabel("New note").fill(firstNote);
    await lead.getByRole("button", { name: "Save note" }).click();
    await expect(lead.getByText(firstNote)).toBeVisible();
    await lead.getByRole("button", { name: "Correct note 1" }).click();
    await expect(lead.getByLabel("Correction of note 1")).toBeFocused();
    await lead.keyboard.type("It was half an hour.");
    await lead.getByRole("button", { name: "Save note" }).click();
    await expect(lead.getByText("Corrected by note 2")).toBeVisible();

    const addFile = lead.getByRole("button", { name: "Add a file" });
    await addFile.focus();
    await lead.keyboard.press("Enter");

    const files = lead.getByRole("dialog", { name: "Add a file to this case" });
    await expectAccessible(lead, "add-file", '[role="dialog"]');
    await lead.keyboard.press("Escape");
    await expect(files).toHaveCount(0);
    await expect(addFile).toBeFocused();
    await lead.keyboard.press("Enter");
    await files.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: "application/pdf",
      buffer: fileBytes,
    });
    await files.getByRole("button", { name: "Add file" }).press("Enter");
    await expect(files).toHaveCount(0);
    await expect(addFile).toBeFocused();

    const downloaded = lead.waitForEvent("download");
    await lead.getByRole("button", { name: `Download ${fileName}` }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe(fileName);
    const chunks: Uint8Array[] = [];

    for await (const chunk of await download.createReadStream()) {
      chunks.push(z.instanceof(Uint8Array).parse(chunk));
    }

    expect(Buffer.concat(chunks).equals(fileBytes)).toBe(true);
    await lead.getByRole("button", { name: "Show the log" }).click();
    await expect(lead.getByText(/started this case$/)).toBeVisible();
    await expect(lead.getByText(`opened the file “${fileName}”`)).toBeVisible();
    await expectAccessible(lead, "case-lead");

    const outsider = await openAs(browser, "outsider");
    await openSealedCases(outsider);
    await expect(outsider.getByText(nothing)).toBeVisible();
    await expect(outsider.getByText(purpose)).toHaveCount(0);
    await outsider.goto(caseUrl);
    await expect(
      outsider.getByText("This case is not available"),
    ).toBeVisible();
    await expectAccessible(outsider, "case-not-available");
    await outsider.goto(caseUrl.replace(/[0-9a-f-]{36}$/, randomUUID()));
    await expect(
      outsider.getByText("This case is not available"),
    ).toBeVisible();

    await outsider.goto(workerPage);
    await forgetFreshSignIn("outsider");
    await outsider.getByRole("button", { name: "More care actions" }).focus();
    await outsider.keyboard.press("Enter");
    await outsider
      .getByRole("menuitem", { name: "Emergency access…" })
      .press("Enter");

    const reason = outsider.getByLabel("Why do you need this now?");
    await expect(reason).toBeFocused();
    await outsider
      .getByRole("button", { name: "Start emergency access" })
      .click();
    await expect(reason).toHaveAttribute("aria-invalid", "true");
    await expectAccessible(outsider, "emergency-access", '[role="dialog"]');

    const words = "Wyn called in tears and nobody on the team can be reached.";
    await reason.fill(words);
    await outsider
      .getByRole("button", { name: "Start emergency access" })
      .click();

    const identity = outsider.getByRole("dialog", {
      name: "Confirm your identity",
    });

    await identity
      .getByLabel("Current password")
      .fill(person("outsider").password);
    await outsider.keyboard.press("Enter");
    await outsider.getByRole("button", { name: "Done" }).click();
    await expect(reason).toHaveValue(words);
    await outsider
      .getByRole("button", { name: "Start emergency access" })
      .click();
    await expect(outsider.getByRole("dialog")).toHaveCount(0);
    await expect(outsider.getByText("Emergency access is on")).toBeVisible();
    await expect(outsider.getByText(/^2[34] h left$/)).toBeVisible();
    await expectAccessible(outsider, "worker-emergency");
    await outsider.getByRole("tab", { name: "Sealed cases" }).click();
    await outsider.getByRole("link", { name: new RegExp(purpose) }).click();
    await expect(outsider.getByText(firstNote)).toBeVisible();
    await expect(outsider.getByLabel("New note")).toHaveCount(0);
    await expect(
      outsider.getByRole("button", { name: `Download ${fileName}` }),
    ).toBeVisible();
    await expect(
      outsider.getByRole("button", { name: "Add a file" }),
    ).toHaveCount(0);
    await expectAccessible(outsider, "case-emergency");
    await outsider.getByRole("button", { name: "End now" }).click();
    await expect(
      outsider.getByText("This case is not available"),
    ).toBeVisible();
    await expect(outsider.getByText(firstNote)).toHaveCount(0);
    await expect(outsider.getByText(fileName)).toHaveCount(0);

    const counselor = await openAs(browser, "counselor");
    await counselor.goto(`/${DEMO}/care`);

    const alert = counselor.getByRole("region", {
      name: "Emergency access to review",
    });

    await expect(alert).toContainText("nobody on the team can be reached");
    await expectAccessible(counselor, "care-review");
    await alert
      .getByRole("button", {
        name: `Review access by ${person("outsider").name}`,
      })
      .click();
    await expectAccessible(counselor, "review", '[role="dialog"]');
    await counselor
      .getByLabel("What did you find or do?")
      .fill("We spoke. Wyn is safe.");
    await counselor.getByRole("button", { name: "Mark as reviewed" }).click();
    await expect(counselor.getByRole("dialog")).toHaveCount(0);

    const followUp = counselor.getByRole("heading", { name: "Follow-up due" });

    await expect(followUp).toBeVisible();
    await expect(alert).toHaveCount(0);

    const reviews = counselor.waitForResponse(
      (response) => new URL(response.url()).pathname === reviewsPath,
    );

    await counselor.reload();
    expect((await reviews).status()).toBe(200);
    await expect(followUp).toBeVisible();
    await expect(alert).toHaveCount(0);
  });

  test("tells a colleague on another page of an emergency access, and neither the person who used it nor an administrator without Member Care access", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const colleague = await openAs(browser, "counselor");
    const user = await openAs(browser, "outsider");
    const administrator = await openAs(browser, "administrator");
    const administratorReads = watchReviewReads(administrator);

    for (const page of [colleague, user]) {
      const read = page.waitForResponse(
        (response) => new URL(response.url()).pathname === reviewsPath,
        { timeout: 300_000 },
      );

      await page.goto(`/${DEMO}/account`);
      expect((await read).status()).toBe(200);
      await expect(page.getByText(noticeWords)).toHaveCount(0);
    }

    await administrator.goto(`/${DEMO}/account`);
    await expect(
      administrator.getByRole("button", { name: /Open profile menu$/ }),
    ).toBeVisible();

    await startEmergencyThroughTheDataApi("outsider");

    const notice = colleague
      .getByRole("status")
      .filter({ hasText: noticeWords });

    const userRead = user.waitForResponse(
      (response) => new URL(response.url()).pathname === reviewsPath,
    );

    await expect(notice).toBeVisible({ timeout: 75_000 });
    await expect(notice).toHaveText(`${noticeWords}Open Member Care`);
    await expect(colleague.getByText(directReason)).toHaveCount(0);
    await expectAccessible(colleague, "emergency-notice", '[role="status"]');

    await userRead;
    await user.reload();
    await expect(
      user.getByRole("button", { name: /Open profile menu$/ }),
    ).toBeVisible();
    await expect(user.getByText(noticeWords)).toHaveCount(0);
    await administrator.reload();
    await expect(
      administrator.getByRole("button", { name: /Open profile menu$/ }),
    ).toBeVisible();
    await expect(administrator.getByText(noticeWords)).toHaveCount(0);
    expect(administratorReads).toEqual([]);

    await notice.getByRole("link", { name: "Open Member Care" }).click();
    await expect(colleague).toHaveURL(/\/care$/);
    await expect(colleague.getByText(directReason)).toBeVisible();
    await expect(notice).toHaveCount(0);
  });
});

test.describe("A Support conversation handed to Member Care (AL-2899)", () => {
  test.beforeAll(prepareHandover);

  test.afterAll(cleanUpHandover);

  test("leaves Support for good, on every open window, and reaches a carer who starts a case from it", async ({
    browser,
  }) => {
    const {
      carer,
      purpose: handoverPurpose,
      subject,
      words,
    } = await startCaseFromHandover(browser);

    await expect(carer).toHaveURL(/\/care\/cases\/[0-9a-f-]{36}$/);
    await expect(carer.getByText(handoverPurpose)).toBeVisible();
    await expectHandoverAccessible(carer, "case");
    await carer.getByRole("link", { name: new RegExp(subject) }).click();
    await expect(carer.getByText(words)).toBeVisible();
    await expect(
      carer.getByRole("link", { name: handoverPurpose }),
    ).toBeVisible();
    await expectHandoverAccessible(carer, "intake-of-case");
  });
});
