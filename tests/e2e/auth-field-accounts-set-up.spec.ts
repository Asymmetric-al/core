import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { Client } from "pg";
import { z } from "zod";

import type { JsonObject } from "../../packages/database/types/json";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  documentScopeHeaders,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_FIELD_ACCOUNTS_SCREENSHOT_DIR;
const API = "/api/admin/field-accounts";
const OPENING = `${API}/opening`;
const READINESS = `${API}/readiness`;
const COMPARISON = `${API}/opening-shadow`;
const FIELD_ACCOUNTS = `/${DEMO}/field-accounts`;
const SET_UP = `${FIELD_ACCOUNTS}/set-up`;
const TEAM = `Coastal field ${runTag}`;
const WATER = `Clean water ${runTag}`;
const ROOF = `New roof ${runTag}`;

const READ_ONLY =
  "Read-only comparison - no balances, reservations, obligations, statements, messages, accounting releases, payroll drafts, reimbursements, provider writes, or external feeds will be created.";

const WORKING_TABLES = [
  "field_account_opening_shadow_lines",
  "field_account_opening_shadow_gifts",
];

const KEPT_TABLES = [
  "field_account_opening_shadow_results",
  "field_account_opening_shadows",
  "field_account_opening_manifest_positions",
  "field_account_opening_manifests",
  "field_support_sources",
  "field_accounts",
  "field_support_assignments",
  "field_account_assessment_policies",
  "field_account_default_currencies",
];

const factsSchema = z.object({
  entity: z.string(),
  feeCover: z.string(),
  worker: z.string(),
  donation: z.string(),
});

type Facts = z.infer<typeof factsSchema> & {
  water: string;
  roof: string;
  assignment: string;
};

type Line = { amount: number; fund?: string; worker?: string; fee?: boolean };

let finance: Person | null = null;
let colleague: Person | null = null;
let development: Person | null = null;
let facts: Facts | null = null;
const funds: string[] = [];
const gifts: string[] = [];

function stack() {
  if (!env?.dbUrl) {
    throw new Error("This journey needs the local stack");
  }

  return env;
}

function known() {
  if (!facts) {
    throw new Error("Expected the facts that the journey begins with");
  }

  return facts;
}

async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the person of this journey");
  }

  await signIn(page, person.email, person.password);
}

async function removeKept(
  db: Client,
  schema: "private" | "public",
  table: string,
  column: string,
  ids: readonly string[],
  guard = `${table}_no_mutate`,
) {
  await db.query(`alter table ${schema}.${table} disable trigger ${guard}`);
  await db.query(
    `delete from ${schema}.${table} where ${column} = any($1::uuid[])`,
    [ids],
  );
  await db.query(
    `alter table ${schema}.${table} enable always trigger ${guard}`,
  );
}

async function removeGifts(ids: readonly string[]) {
  await withOwner(stack(), async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await removeKept(
      db,
      "public",
      "posted_gift_successors",
      "posted_gift_id",
      ids,
    );
    await removeKept(db, "public", "posted_gift_lines", "posted_gift_id", ids);
    await removeKept(db, "public", "posted_gifts", "id", ids);
    await db.query("commit");
  });
}

async function removeFieldAccounts() {
  await withOwner(stack(), async (db) => {
    await db.query("begin");

    for (const table of WORKING_TABLES) {
      await db.query(`delete from private.${table} where tenant_id = $1`, [
        DEMO,
      ]);
    }

    await removeKept(
      db,
      "private",
      "field_account_readiness_manifests",
      "tenant_id",
      [DEMO],
      "field_account_readiness_no_mutate",
    );

    for (const table of KEPT_TABLES) {
      await removeKept(db, "private", table, "tenant_id", [DEMO]);
    }

    await db.query("commit");
  });
}

async function removeFunds() {
  await withOwner(stack(), async (db) => {
    await db.query(
      "delete from public.giving_target_entity_locks where fund_id = any($1::uuid[])",
      [funds],
    );
    await db.query("delete from public.funds where id = any($1::uuid[])", [
      funds,
    ]);
  });
}

async function addFund(name: string) {
  const id = randomUUID();
  funds.push(id);
  await withOwner(stack(), (db) =>
    db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, public_visibility)
       select $1, tenant_id, id, $3, 'hidden' from public.legal_entities where tenant_id = $2`,
      [id, DEMO, name],
    ),
  );

  return id;
}

async function readFacts() {
  return await withOwner(stack(), async (db) => {
    const { rows } = await db.query(
      `select e.id as entity,
              (select id from public.funds where tenant_id = $1 and is_reserved_fee_cover) as "feeCover",
              (select min(id::text) from public.missionaries where tenant_id = $1) as worker,
              (select min(id::text) from public.donations where tenant_id = $1) as donation
         from public.legal_entities e where e.tenant_id = $1`,
      [DEMO],
    );

    expect(rows).toHaveLength(1);

    return factsSchema.parse(rows[0]);
  });
}

async function postGift(lines: readonly Line[], donation?: string) {
  const id = randomUUID();
  gifts.push(id);
  await withOwner(stack(), async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.posted_gifts
         (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
          currency, gift_date, receipt_eligibility, posted_by_mode, donation_id)
       select $1::uuid, e.tenant_id, 'manual:' || $1::uuid::text, 'manual',
              (select min(id::text)::uuid from public.donors where tenant_id = e.tenant_id),
              e.id, $3, 'usd', '2024-03-10', 'eligible', 'human', $4
         from public.legal_entities e where e.tenant_id = $2`,
      [
        id,
        DEMO,
        lines.reduce((sum, line) => sum + line.amount, 0),
        donation ?? null,
      ],
    );
    await db.query(
      `insert into public.posted_gift_lines
         (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id,
          missionary_id, is_fee_cover, amount)
       select e.tenant_id, $1, e.id, 'usd', l.place, (l.line ->> 'fund')::uuid,
              (l.line ->> 'worker')::uuid, coalesce((l.line ->> 'fee')::boolean, false),
              (l.line ->> 'amount')::bigint
         from public.legal_entities e,
              jsonb_array_elements($3::jsonb) with ordinality as l(line, place)
        where e.tenant_id = $2`,
      [id, DEMO, JSON.stringify(lines)],
    );
    await db.query("commit");
  });

  return id;
}

async function moveWithoutMoney(gift: string, fund: string) {
  await withOwner(stack(), async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.posted_gift_successors
         (tenant_id, posted_gift_id, revision, command_id, command_digest, action,
          posted_gift_line_id, previous_fund_id, fund_id, reason, actor_user_id,
          actor_assignment_id)
       select tenant_id, posted_gift_id, 1, gen_random_uuid(), decode(repeat('01', 32), 'hex'),
              'fund_correction', id, fund_id, $2, 'Meant for the new roof', gen_random_uuid(),
              gen_random_uuid()
         from public.posted_gift_lines where posted_gift_id = $1`,
      [gift, fund],
    );
    await db.query("commit");
  });
}

async function send(page: Page, route: string, data: JsonObject) {
  const answer = await page.request.post(route, {
    headers: {
      ...(await documentScopeHeaders(page)),
      Origin: new URL(page.url()).origin,
    },
    data: { ...data, commandId: randomUUID() },
  });

  expect(answer.status(), await answer.text()).toBe(200);
  const body: unknown = await answer.json();

  return body;
}

const linkFund = async (
  page: Page,
  { entity, assignment }: Pick<Facts, "entity" | "assignment">,
  id: string,
) =>
  await send(page, `${API}/support-sources`, {
    legalEntityId: entity,
    supportAssignmentId: assignment,
    sources: [{ kind: "fund", id, version: 0 }],
  });

const sectionOf = (
  page: Page,
  name: "Your setup" | "Checks" | "Try and compare" | "Review and start",
) => page.getByRole("main").getByRole("region", { name, exact: true });

const noteIn = (section: Locator, name: string) =>
  section.getByRole("note", { name, exact: true });

const wordsOf = async (list: Locator) =>
  await list
    .locator("dl > div")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.children].map((part) => part.textContent.trim()),
      ),
    );

async function expectTotals(
  section: Locator,
  [all, counted, leftOut, notPlaced]: readonly [string, string, string, string],
) {
  await expect
    .poll(
      async () =>
        await wordsOf(section.getByRole("group", { name: "Totals in USD" })),
    )
    .toEqual([
      ["All posted gifts since the first day", all],
      ["Counted for field accounts", counted],
      ["Left out, each with a reason", leftOut],
      ["Couldn’t be placed", notPlaced],
    ]);
  await expect(
    section.getByText("The last three add up to all gifts."),
  ).toBeVisible();
}

async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 60; step += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
}

async function press(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

async function compare(
  page: Page,
  action: "Compare now" | "Compare again" | "Continue the comparison",
  outcome: "The figures match." | "The figures differ.",
) {
  const section = sectionOf(page, "Try and compare");
  await press(page, section.getByRole("button", { name: action, exact: true }));
  await expect(section.getByRole("status")).toHaveText(outcome);
  await expect(
    section.getByRole("button", { name: "Compare again", exact: true }),
  ).toBeFocused();
}

async function expectFitsAndAccessible(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
}

async function showsWell(page: Page, name: string) {
  const before = page.viewportSize() ?? { width: 1280, height: 900 };

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitsAndAccessible(page);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/set-up-${name}-${width}-${colorScheme}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize(before);
}

test.describe("AL-1218 and AL-1219: finance sets up Field Accounts and compares them with Giving", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!baseURL) {
      throw new Error("This journey needs the address of Mission Control");
    }

    const people = ["fin", "col", "dev"].map(
      async (label) =>
        await createPerson(stack(), `set-up-${label}-${runTag}`, [
          {
            role: "staff",
            tenantId: DEMO,
            staffRole: label === "dev" ? "development" : "finance",
            admin: false,
          },
        ]),
    );

    [finance = null, colleague = null, development = null] =
      await Promise.all(people);
    await removeFieldAccounts();
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      FIELD_ACCOUNTS,
      SET_UP,
      API,
      OPENING,
      `${OPENING}/review`,
      `${OPENING}/withdraw`,
      READINESS,
      COMPARISON,
      `${COMPARISON}/continue`,
    ]);

    const found = await readFacts();
    const [water, roof] = [await addFund(WATER), await addFund(ROOF)];
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await signInPerson(page, finance);
    await page.goto(SET_UP, { timeout: 300_000 });

    const { supportAssignmentId } = z
      .object({ supportAssignmentId: z.string() })
      .parse(
        await send(page, `${API}/support-assignments`, {
          legalEntityId: found.entity,
          label: TEAM,
          currency: "usd",
          currencyVersion: 0,
          confirmCurrency: true,
        }),
      );

    facts = { ...found, water, roof, assignment: supportAssignmentId };
    await linkFund(page, facts, water);
    await context.close();
    await postGift([
      { amount: 12_000, fund: water },
      { amount: 500, fund: found.feeCover, fee: true },
    ]);
    await postGift([{ amount: 4500, fund: roof }]);
    await postGift([{ amount: 2000, worker: found.worker }]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeFieldAccounts();
    await removeGifts(gifts);
    await removeFunds();
    await deletePerson(env, finance);
    await deletePerson(env, colleague);
    await deletePerson(env, development);
  });

  test("finance prepares an opening and compares it with the posted gifts, by keyboard alone at 320 pixels", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 900 });
    await signInPerson(page, finance);
    await page.goto(FIELD_ACCOUNTS);
    await press(
      page,
      page.getByRole("main").getByRole("link", {
        name: "Set up Field Accounts",
        exact: true,
      }),
    );
    await expect(page).toHaveURL(/\/field-accounts\/set-up$/u);

    const setup = sectionOf(page, "Your setup");
    const comparison = sectionOf(page, "Try and compare");
    await expect(
      comparison.getByText(READ_ONLY, { exact: true }),
    ).toBeVisible();
    await expect(
      comparison.getByText(
        "No opening is prepared. Prepare one under Your setup first.",
      ),
    ).toBeVisible();
    await expect(comparison.getByRole("button")).toHaveCount(0);
    await showsWell(page, "nothing-prepared");

    const day = setup.getByLabel("First day");
    await tabTo(page, day);
    await page.keyboard.type("01012024");
    await expect(day).toHaveValue("2024-01-01");
    await press(page, setup.getByRole("button", { name: "Review" }));

    const review = setup.getByRole("region", {
      name: "What this opening says",
    });

    await expect(review).toContainText("1 field account begins at zero");
    await tabTo(page, review.getByRole("checkbox"));
    await page.keyboard.press("Space");
    await press(
      page,
      review.getByRole("button", { name: "Prepare the opening" }),
    );
    await expect(setup.getByRole("status")).toHaveText(
      "The opening is prepared. Preparing it doesn’t start the accounts.",
    );

    await compare(page, "Compare now", "The figures match.");
    await expect(noteIn(comparison, "The figures match")).toContainText(
      "This starts nothing.",
    );
    await expect(noteIn(comparison, "Not a live result")).toBeVisible();
    await expect(
      comparison.getByRole("group", { name: "What was compared" }),
    ).toContainText("3 posted gifts with 4 lines");
    await expectTotals(comparison, ["$190.00", "$120.00", "$70.00", "$0.00"]);

    const accounts = comparison.getByRole("group", { name: "Field accounts" });
    await expect(accounts).toContainText(TEAM);
    await expect(accounts).toContainText(
      "Opens at $0.00. Gifts since the first day: $120.00.",
    );
    await expect(accounts).toContainText("Same as Giving.");

    const reasons = comparison
      .getByRole("group", { name: "Left out, by reason" })
      .getByRole("listitem");

    await expect(
      reasons.filter({ hasText: "For workers without a field account" }),
    ).toContainText("$20.00, 1 line");
    await expect(
      reasons
        .filter({ hasText: "For funds that aren’t linked to a field account" })
        .first(),
    ).toContainText(`${ROOF}: $45.00, 1 line`);
    await expect(
      reasons.filter({ hasText: "Fees that donors covered" }).first(),
    ).toContainText("$5.00, 1 line");
    await press(page, comparison.locator("summary"));
    await expect(comparison.getByText("Result fingerprint")).toBeVisible();
    const startReview = sectionOf(page, "Review and start");
    await expect(sectionOf(page, "Checks")).toContainText("Qualified review");
    await expect(startReview).toContainText("Practice data");
    await press(
      page,
      startReview.getByRole("button", { name: "Save this review" }),
    );
    await expect(startReview).toContainText("Review saved");
    await expect(
      startReview.getByRole("button", { name: /start/iu }),
    ).toHaveCount(0);
    await showsWell(page, "figures-match");

    await page.reload();
    await expect(startReview).toContainText("Review saved");
    await expect(noteIn(comparison, "The figures match")).toBeVisible();
    await expectTotals(comparison, ["$190.00", "$120.00", "$70.00", "$0.00"]);
    await page.goto(FIELD_ACCOUNTS);
    await expect(
      page.getByRole("heading", { name: "Field Accounts haven’t started yet" }),
    ).toBeVisible();
  });

  test("a colleague goes on where a comparison stopped when its page was closed", async ({
    browser,
    page,
  }) => {
    await signInPerson(page, finance);
    await page.goto(SET_UP);
    let continued = false;
    let interrupted = false;

    await page.route(`**${COMPARISON}/continue`, async (route) => {
      if (continued) {
        await route.abort("connectionclosed");
        interrupted = true;

        return;
      }

      continued = true;
      await route.continue();
    });

    const mine = sectionOf(page, "Try and compare");
    await press(page, mine.getByRole("button", { name: "Compare again" }));
    await expect(mine.getByText("3 of 3 gifts")).toBeVisible();
    await expect.poll(() => interrupted).toBe(true);
    await page.close();

    const context = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
      viewport: { width: 1280, height: 900 },
    });

    const theirs = await context.newPage();
    await signInPerson(theirs, colleague);
    await theirs.goto(SET_UP);

    const section = sectionOf(theirs, "Try and compare");
    await expect(
      section.getByText("This comparison isn’t finished."),
    ).toBeVisible();
    await expect(section.getByText("3 of 3 gifts")).toBeVisible();
    await expect(noteIn(section, "The figures match")).toHaveCount(0);
    await showsWell(theirs, "unfinished");
    await compare(theirs, "Continue the comparison", "The figures match.");
    await press(theirs, section.locator("summary"));
    await expect(section.getByText("Version 2", { exact: true })).toBeVisible();
    await context.close();
  });

  test("a later gift and a changed link each ask for a new comparison", async ({
    page,
  }) => {
    const { water, roof } = known();
    await postGift([{ amount: 3000, fund: water }]);
    await signInPerson(page, finance);
    await page.goto(SET_UP);

    const section = sectionOf(page, "Try and compare");
    await expect(
      section.getByText(
        "1 gift was posted or changed after this comparison, so the result doesn’t show it as it is now. Compare again to include that.",
      ),
    ).toBeVisible();
    await expectTotals(section, ["$190.00", "$120.00", "$70.00", "$0.00"]);
    await compare(page, "Compare again", "The figures match.");
    await expectTotals(section, ["$220.00", "$150.00", "$70.00", "$0.00"]);

    await linkFund(page, known(), roof);
    await page.reload();

    const outOfDate = noteIn(section, "This result is out of date");
    await expect(outOfDate).toContainText(
      "A fund or worker counts for a field account differently now.",
    );
    await expect(outOfDate).toContainText(
      "Compare again before you rely on it.",
    );
    await showsWell(page, "out-of-date");
    await compare(page, "Compare again", "The figures match.");
    await expect(outOfDate).toHaveCount(0);
    await expectTotals(section, ["$220.00", "$195.00", "$25.00", "$0.00"]);
  });

  test("a gift that can’t be placed is shown with its cause and its page, and can’t be waved through", async ({
    page,
  }) => {
    const { water, roof, donation } = known();
    const broken = await postGift([{ amount: 7500, fund: water }], donation);
    await moveWithoutMoney(broken, roof);

    await signInPerson(page, finance);
    await page.goto(SET_UP);

    const section = sectionOf(page, "Try and compare");
    await compare(page, "Compare again", "The figures differ.");

    const note = noteIn(section, "The figures differ");
    await expect(note).toContainText("1 gift couldn’t be placed.");
    await expect(note).toContainText(
      "Field Accounts can’t start on this result, and a difference can’t be accepted here.",
    );
    await expect(note).not.toContainText("a fault in Asym");
    await expectTotals(section, ["$295.00", "$195.00", "$25.00", "$75.00"]);
    await expect(
      section.getByRole("group", { name: "Field accounts", exact: true }),
    ).toContainText(
      "Giving has $270.00. The missing $75.00 is in gifts that couldn’t be placed.",
    );

    const notPlaced = section.getByRole("group", {
      name: "Gifts that couldn’t be placed",
    });

    await expect(notPlaced).toContainText(
      "A change of fund was recorded only in part.",
    );
    await expect(section.getByRole("button")).toHaveText(["Compare again"]);
    await expect(section.getByRole("checkbox")).toHaveCount(0);
    await showsWell(page, "figures-differ");
    await press(
      page,
      notPlaced.getByRole("link", { name: "Gift of March 10, 2024" }),
    );
    await expect(page).toHaveURL(
      new RegExp(`/contributions.*${donation}`, "u"),
    );

    await removeGifts([broken]);
    await page.goto(SET_UP);
    await compare(page, "Compare again", "The figures match.");
    await expect(notPlaced).toHaveCount(0);
    await expectTotals(section, ["$220.00", "$195.00", "$25.00", "$0.00"]);
  });

  test("a discarded opening takes the comparison with it", async ({ page }) => {
    await signInPerson(page, finance);
    await page.goto(SET_UP);

    const setup = sectionOf(page, "Your setup");
    const section = sectionOf(page, "Try and compare");
    await press(
      page,
      setup.getByRole("button", { name: "Discard this opening" }),
    );

    const discard = page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Discard", exact: true });

    await press(page, discard);
    await expect(setup.getByRole("status")).toHaveText(
      "The opening is discarded.",
    );
    await expect(noteIn(section, "This result is out of date")).toContainText(
      "The prepared opening was replaced or discarded.",
    );
    await expect(
      section.getByText(
        "No opening is prepared. Prepare one under Your setup first.",
      ),
    ).toBeVisible();
    await expect(section.getByRole("button")).toHaveCount(0);
    await expect(sectionOf(page, "Review and start")).toContainText(
      "Review out of date",
    );
    await expectFitsAndAccessible(page);
  });

  test("staff without the right see no way in, no page and no answer", async ({
    page,
  }) => {
    const { entity } = known();
    const scope = `legalEntityId=${entity}&currency=usd`;
    const asked: string[] = [];
    await signInPerson(page, development);
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(API)) {
        asked.push(request.url());
      }
    });
    await page.goto(FIELD_ACCOUNTS);
    await expect(page.getByText("No access to Field Accounts")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Set up Field Accounts" }),
    ).toHaveCount(0);
    await page.goto(SET_UP);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(
      /opening|your setup|try and compare/iu,
    );
    expect(asked).toEqual([]);

    const headers = {
      ...(await documentScopeHeaders(page)),
      Origin: new URL(page.url()).origin,
    };

    for (const route of [
      OPENING,
      `${OPENING}/review?${scope}&throughDate=2024-01-01`,
      `${READINESS}?${scope}`,
      `${COMPARISON}?${scope}`,
    ]) {
      const answer = await page.request.get(route, { headers });
      expect(answer.status(), route).toBe(403);
    }

    for (const route of [
      OPENING,
      `${OPENING}/withdraw`,
      READINESS,
      COMPARISON,
      `${COMPARISON}/continue`,
    ]) {
      const answer = await page.request.post(route, { headers, data: {} });
      expect(answer.status(), route).toBe(403);
    }
  });
});
