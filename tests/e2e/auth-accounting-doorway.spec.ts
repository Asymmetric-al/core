import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import type {
  BookChanges,
  SetOfBooks,
} from "../../packages/api/src/admin/accounting/book-changes-answer";
import type { AccountingConnection } from "../../packages/api/src/admin/accounting/connection-answer";
import { accountingBooksAnswerSchema } from "../../packages/api/src/admin/accounting/answer";
import { correctionSetupAnswerSchema } from "../../packages/api/src/admin/accounting/corrections-answer";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForMotionToEnd } from "./helpers/overlay";
import { PAYOUTS, placePayouts, removePayouts } from "./helpers/payouts";
import {
  createPerson,
  deletePerson,
  DEMO,
  SECOND,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { proveStaffPassword } from "./helpers/staff-proof";
import {
  capturePayout,
  expectPayoutTotalsInSight,
  expectPayoutUsable,
  followPayoutLink,
  payoutRows,
  signInForPayouts,
} from "./payout-journeys";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_ACCOUNTING_SCREENSHOT_DIR;
let finance: Person | null = null;
let development: Person | null = null;
let booksFinance: Person | null = null;

function requirePerson(person: Person | null) {
  if (!person) {
    throw new Error("Expected the accounting fixture person");
  }

  return person;
}

async function signInPerson(page: Page, person: Person | null) {
  const { email, password } = requirePerson(person);
  await signIn(page, email, password);
}

async function demoEntity() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ id: string; name: string }>(
      "select id, coalesce(nullif(btrim(legal_name), ''), name) as name from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    expect(rows).toHaveLength(1);

    return rows[0] ?? { id: "", name: "" };
  });
}

async function storedRoots() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ legal_entity_id: string }>(
      "select legal_entity_id from public.accounting_roots where tenant_id = $1",
      [DEMO],
    );

    return rows.map((row) => row.legal_entity_id);
  });
}

async function storedPolicies() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{
      version: number;
      choices: { refunds: string; lost_disputes: string };
      reason: string | null;
    }>(
      "select version::int, content::jsonb -> 'choices' as choices, reason from private.accounting_policy_versions where tenant_id = $1 order by version",
      [DEMO],
    );

    return rows;
  });
}

async function storedBooks() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{
      preparations: number;
      decisions: string[];
      destinations: number;
    }>(
      `select
         (select count(*)::int from private.accounting_native_preparations where tenant_id = $1) as preparations,
         (select coalesce(array_agg(outcome::text), '{}') from private.accounting_native_decisions where tenant_id = $1) as decisions,
         (select count(*)::int from private.accounting_destinations where tenant_id = $1) as destinations`,
      [SECOND],
    );

    return rows[0];
  });
}

async function storedAccounts() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{ chart: unknown }>(
      `select content::jsonb #> '{answers,chart}' as chart
         from private.accounting_native_preparations
        where tenant_id = $1
        order by preparation desc
        limit 1`,
      [SECOND],
    );

    return rows[0]?.chart;
  });
}

const LONG_NAME =
  "Wilhelmina Featherstonehaugh-Montgomery and the Upper Valley Team";

const PUBLIC_NAME = "Friend of the Valley";
const WITHHELD_NAME = "Hidden Fieldname";
const WATER_FUND = "Clean Water for the villages of the upper valley";

interface Placed {
  parties: string[];
  missionaries: string[];
  funds: string[];
}

let placed: Placed | null = null;

async function prepareMissionaries() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const ids: Placed = { parties: [], missionaries: [], funds: [] };
    await db.query(
      `insert into private.accounting_native_preparations
         (tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date, content,
          content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id)
       select tenant_id, legal_entity_id, preparation + 1, fiscal_year_first_month, opening_date, content,
              content_sha256, clock_timestamp(), attested_by, attested_by_assignment_id, gen_random_uuid()
         from private.accounting_native_preparations where tenant_id = $1
        order by preparation desc limit 1`,
      [SECOND],
    );

    for (const [name, alias, level] of [
      [LONG_NAME, null, "standard"],
      [WITHHELD_NAME, PUBLIC_NAME, "restricted"],
    ]) {
      const party = randomUUID();
      const missionary = randomUUID();
      ids.parties.push(party);
      ids.missionaries.push(missionary);
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
         values ($1, $2, $3, $4, $5, 'manual')`,
        [party, SECOND, name, alias, level],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id)
         select $1, $2, $3, legal_entity_id from public.accounting_roots where tenant_id = $2`,
        [missionary, SECOND, party],
      );
    }

    for (const [name, restriction] of [
      ["General Ministry", "unrestricted"],
      [WATER_FUND, "purpose_restricted"],
    ]) {
      const fund = randomUUID();
      ids.funds.push(fund);
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, public_visibility, restriction_class)
         select $1, $2, legal_entity_id, $3, 'hidden', $4 from public.accounting_roots where tenant_id = $2`,
        [fund, SECOND, name, restriction],
      );
    }

    return ids;
  });
}

async function storedMappings() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{
      version: number;
      reason: string | null;
      funds: string[];
    }>(
      `select v.version::int, v.reason,
              array(select f.name from private.accounting_mapping_assignments a
                      join public.funds f on f.id = a.fund_id
                     where a.tenant_id = v.tenant_id and a.version = v.version
                     order by f.name) as funds
         from private.accounting_mapping_versions v where v.tenant_id = $1 order by v.version`,
      [SECOND],
    );

    return rows;
  });
}

const TERMS_FUND = "Wells for the villages of the upper valley";

const TERMS_WORDS = `${TERMS_FUND}\n<b>Every gift</b> digs wells in the north.`;

const WORDLESS_FUND = "Relief for families";
const PLACED_FUND = "Books for schools";

interface PlacedGifts {
  funds: string[];
  gifts: string[];
}

let placedGifts: PlacedGifts | null = null;

async function placeGiftsUnderTerms() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const ids: PlacedGifts = { funds: [], gifts: [] };
    await db.query("begin");

    for (const [name, words, allocation, amounts] of [
      [TERMS_FUND, TERMS_WORDS, "as_intake", [120_050, 2550]],
      [WORDLESS_FUND, null, "as_intake", [4000]],
      [PLACED_FUND, null, "changed_in_review", [1500]],
    ] as const) {
      const fund = randomUUID();
      ids.funds.push(fund);
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, public_visibility)
         select $1, $2, legal_entity_id, $3, 'hidden' from public.accounting_roots where tenant_id = $2`,
        [fund, DEMO, name],
      );
      await db.query("set constraints all immediate");
      await db.query("set local session_replication_role = replica");

      for (const amount of amounts) {
        const gift = randomUUID();
        ids.gifts.push(gift);
        await db.query(
          `insert into public.posted_gifts
             (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
              fee_cover_amount_cents, currency, gift_date, recorded_outside_asym, receipt_eligibility,
              posted_by_mode, staged_gift_id, donation_id, payment_account_binding_id)
           select $1::uuid, $2, $1::uuid::text, 'online_intake', gen_random_uuid(), legal_entity_id, $3,
                  0, 'usd', '2026-12-01', false, 'eligible', 'human',
                  gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
             from public.accounting_roots where tenant_id = $2`,
          [gift, DEMO, amount],
        );
        await db.query(
          `insert into public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount, purpose_snapshot)
           select $1, $2, legal_entity_id, 'usd', 1, $3, $4, jsonb_build_object(
                    'version', 1,
                    'identity', jsonb_build_object('kind', 'fund', 'fund_id', $3::uuid,
                      'fund_kind', 'organization', 'missionary_id', null),
                    'monthly_signup_terms', 'not_applicable',
                    'allocation', jsonb_build_object('state', $6::text),
                    'donor_terms', case when $5::text is null
                      then jsonb_build_object('state', 'not_captured')
                      else jsonb_build_object('state', 'captured', 'text', $5::text,
                        'digest', encode(sha256(convert_to($5, 'UTF8')), 'hex')) end)
             from public.accounting_roots where tenant_id = $1`,
          [DEMO, gift, fund, amount, words, allocation],
        );
      }

      await db.query("set local session_replication_role = origin");
    }

    await db.query("commit");

    return ids;
  });
}

async function removeGiftsUnderTerms() {
  const ids = placedGifts;

  if (!env?.dbUrl || !ids) {
    return;
  }

  await withOwner(env, async (db) => {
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
        [ids.gifts],
      );
      await db.query(
        `alter table public.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query("set local session_replication_role = origin");
    await db.query("delete from public.funds where id = any($1::uuid[])", [
      ids.funds,
    ]);
    await db.query("commit");
  });
  placedGifts = null;
}

async function storedDecisions() {
  if (!env) {
    throw new Error("The accounting journey needs the local stack");
  }

  return await withOwner(env, async (db) => {
    const { rows } = await db.query<{
      version: number;
      donor_restriction: string;
      support_condition: string;
      held_as: string;
      ends_by: string | null;
      reason: string;
    }>(
      `select version::int, donor_restriction, support_condition, held_as, ends_by, reason
         from private.accounting_terms_decisions where tenant_id = $1 order by decided_at`,
      [DEMO],
    );

    return rows;
  });
}

async function removePlaced() {
  const ids = placed;

  if (!env?.dbUrl || !ids) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("delete from public.funds where id = any($1::uuid[])", [
      ids.funds,
    ]);
    await db.query(
      "delete from public.missionaries where id = any($1::uuid[])",
      [ids.missionaries],
    );
    await db.query("delete from public.parties where id = any($1::uuid[])", [
      ids.parties,
    ]);
  });
  placed = null;
}

async function expectAccessible(page: Page) {
  await waitForMotionToEnd(page.locator("html"));

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
}

const KEPT_TABLES = [
  "accounting_terms_decisions",
  "accounting_mapping_assignments",
  "accounting_mapping_versions",
  "accounting_destinations",
  "accounting_native_decisions",
  "accounting_native_preparations",
  "accounting_policy_versions",
] as const;

async function removeRoots() {
  if (env?.dbUrl) {
    await withOwner(env, async (db) => {
      await db.query("begin");

      for (const table of KEPT_TABLES) {
        await db.query(
          `alter table private.${table} disable trigger ${table}_no_mutate`,
        );
        await db.query(
          `delete from private.${table} where tenant_id = any($1::uuid[])`,
          [[DEMO, SECOND]],
        );
        await db.query(
          `alter table private.${table} enable always trigger ${table}_no_mutate`,
        );
      }

      await db.query(
        "delete from public.accounting_roots where tenant_id = any($1::uuid[])",
        [[DEMO, SECOND]],
      );
      await db.query("commit");
    });
  }
}

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

const expectWholeTitle = async (page: Page, title: string) => {
  const shown = page
    .locator('[data-slot="alert-title"]')
    .filter({ hasText: title });

  await expect(shown).toBeVisible();
  expect(
    await shown.evaluate(
      (element) =>
        element.scrollWidth <= element.clientWidth &&
        element.scrollHeight <= element.clientHeight,
    ),
    title,
  ).toBe(true);
};

const cutOff = (part: Locator) =>
  part.evaluate((element) => {
    const box = element.parentElement ?? element;

    return (
      element.scrollWidth > element.clientWidth ||
      box.scrollWidth > box.clientWidth
    );
  });

async function capture(page: Page, name: string, part?: Locator) {
  if (!screenshots) {
    return;
  }

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const [device, width, height] of [
      ["desktop", 1280, 1100],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(
        page.getByRole("heading", { level: 1, name: "Accounting" }),
      ).toBeVisible();

      const path = `${screenshots}/${name}-${device}-${colorScheme}.png`;

      await (part
        ? part.screenshot({ path })
        : page.screenshot({ path, fullPage: true }));
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function captureNarrow(name: string, part: Locator) {
  if (screenshots) {
    await part.screenshot({ path: `${screenshots}/${name}-narrow-light.png` });
  }
}

const STAND_IN = "https://appcenter.intuit.com/connect/oauth2";

const RETURNED = {
  code: "stand-in-code",
  state: "stand-in-state".padEnd(43, "-"),
  realmId: "9130350000000347",
};

function connectionStandIn({ id, name }: { id: string; name: string }) {
  const company = {
    provider: "quickbooks_online",
    environment: "sandbox",
    companyName: `${name} and its affiliated ministries, operating account`,
    companyIdEnding: "0347",
    country: "US",
    currency: "USD",
  } as const;

  const connection: AccountingConnection = {
    legalEntityId: id,
    legalEntityName: name,
    canConnect: true,
    providers: ["quickbooks_online"],
    connection: null,
    candidate: null,
    choice: null,
  };

  return {
    answer: () => ({ state: "found", connection }),
    review: () => {
      connection.candidate = {
        ...company,
        attemptId: randomUUID(),
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
        replacesSequence: null,
      };
    },
    connect: (attemptId = connection.candidate?.attemptId ?? randomUUID()) => {
      connection.candidate = null;
      connection.connection = {
        ...company,
        id: randomUUID(),
        attemptId,
        connectedAt: new Date().toISOString(),
        connectedByName: LONG_NAME,
      };
    },
  };
}

function changeStandIn({ id, name }: { id: string; name: string }) {
  const quickBooks = connectionStandIn({ id, name });
  const attemptId = randomUUID();
  quickBooks.connect(attemptId);
  const { connection: answer } = quickBooks.answer();
  const { connection: current } = answer;

  if (!current) {
    throw new Error("The stand-in has no connected company");
  }

  const company = {
    provider: "xero",
    environment: "production",
    companyName: `${name} and its affiliated ministries in the upper valley and beyond`,
    companyIdEnding: "33cc44dd",
    country: "US",
    currency: "USD",
  } as const;

  const dayFrom = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  const old: SetOfBooks = {
    sequence: 1,
    kind: "quickbooks_online",
    state: "current",
    firstDay: null,
    untilDay: null,
    reason: null,
    decidedAt: current.connectedAt,
    decidedByName: LONG_NAME,
    company: current,
    holds: [],
  };

  const changes: BookChanges = {
    legalEntityId: id,
    legalEntityName: name,
    today: dayFrom(0),
    timeZone: "America/New_York",
    earliestDay: dayFrom(1),
    latestDay: dayFrom(92),
    currentSequence: 1,
    refusal: null,
    books: [old],
    beforeBooks: [],
    leftOut: [],
  };

  const held = (family: "gift" | "payout") => ({
    family,
    currency: "usd",
    count: 3,
    amount: 24_000,
    lateCount: 0,
    lateAmount: 0,
  });

  return {
    changes: () => ({ state: "found", changes }),
    connection: () => ({
      state: "found",
      connection: {
        ...answer,
        connection: current,
        providers: ["quickbooks_online", "xero"],
      },
    }),
    review: () => {
      const { companyName, companyIdEnding, country, currency } = company;
      answer.choice = {
        provider: company.provider,
        environment: company.environment,
        attemptId: randomUUID(),
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
        replacesSequence: 1,
        companies: [
          {
            companyName,
            companyIdEnding,
            country,
            currency,
            candidateId: randomUUID(),
          },
        ],
      };
    },
    plan: ({ firstDay, reason }: { firstDay: string; reason: string }) => {
      answer.choice = null;
      changes.refusal = "change_scheduled";
      changes.books = [
        {
          ...old,
          untilDay: firstDay,
          holds: [held("gift"), held("payout")],
        },
        {
          ...old,
          sequence: 2,
          kind: "xero",
          state: "next",
          firstDay,
          reason,
          company,
        },
      ];
    },
  };
}

const plannedMove = z.object({ firstDay: z.string(), reason: z.string() });

const XERO_STAND_IN = "https://login.xero.com/identity/connect/authorize";

function xeroStandIn({ id, name }: { id: string; name: string }) {
  const attemptId = randomUUID();
  const chosenId = randomUUID();

  const shared = {
    companyName: `${name} and its affiliated ministries in the upper valley and beyond`,
  };

  const chosen = {
    ...shared,
    companyIdEnding: "33cc44dd",
    country: "NZ",
    currency: "NZD",
  };

  const connection: AccountingConnection = {
    legalEntityId: id,
    legalEntityName: name,
    canConnect: true,
    providers: ["quickbooks_online", "xero"],
    connection: null,
    candidate: null,
    choice: null,
  };

  return {
    chosenId,
    answer: () => ({ state: "found", connection }),
    review: () => {
      connection.choice = {
        provider: "xero",
        environment: "production",
        attemptId,
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
        replacesSequence: null,
        companies: [
          {
            ...shared,
            candidateId: randomUUID(),
            companyIdEnding: "11aa22bb",
            country: "AU",
            currency: "AUD",
          },
          { ...chosen, candidateId: chosenId },
        ],
      };
    },
    connect: () => {
      connection.choice = null;
      connection.connection = {
        ...chosen,
        provider: "xero",
        environment: "production",
        id: randomUUID(),
        attemptId,
        connectedAt: new Date().toISOString(),
        connectedByName: LONG_NAME,
      };
    },
  };
}

test.describe("AL-1041: the Accounting doorway in Mission Control", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("The accounting journey needs the local stack");
    }

    await removeRoots();
    finance = await createPerson(env, `acct-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    development = await createPerson(env, `acct-dev-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    booksFinance = await createPerson(env, `acct-books-${runTag}`, [
      { role: "staff", tenantId: SECOND, staffRole: "finance", admin: false },
    ]);

    const baseURL = test.info().project.use.baseURL;

    if (!baseURL) {
      throw new Error("The accounting journey needs a baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}`,
      `/${DEMO}/accounting`,
      `/${DEMO}/accounting/reports/auditor`,
      "/api/admin/accounting",
      "/api/admin/accounting/policy",
      "/api/admin/accounting/books",
      "/api/admin/accounting/bank",
      "/api/admin/accounting/chart",
      "/api/admin/accounting/mapping",
      "/api/admin/accounting/payouts",
      "/api/admin/accounting/connection",
      "/api/admin/accounting/connection/quickbooks/callback",
      "/api/admin/accounting/connection/xero/callback",
      "/api/admin/accounting/terms",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeRoots();
    await removeGiftsUnderTerms();
    await removePlaced();
    await deletePerson(env, finance);
    await deletePerson(env, development);
    await deletePerson(env, booksFinance);
  });

  test("finance staff reach Ready for Accounting from the sidebar, choose nothing, and start setup by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const entity = await demoEntity();
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}`);
    await page.getByRole("link", { name: "Accounting", exact: true }).click();
    await expect(page).toHaveURL(/\/accounting$/);

    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: "Accounting" }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
    ).toBeVisible();
    await expect(main.getByText(entity.name, { exact: true })).toBeVisible();
    await expect(main.getByRole("combobox")).toHaveCount(0);
    await expect(main.getByRole("radiogroup")).toHaveCount(0);
    await expect(
      main.getByRole("listitem", { name: "Books: Not managed in Asym" }),
    ).toBeVisible();

    const sources = main.getByRole("list", {
      name: "What accounting can use",
    });

    for (const source of [
      "Gifts",
      "Donor credit changes",
      "Check and cash deposits",
      "Expenses and reimbursements",
    ]) {
      await expect(
        sources.getByRole("listitem", { name: `${source}: Not ready` }),
      ).toBeVisible();
    }

    await expect(sources.getByRole("listitem")).toHaveCount(4);
    await expect(sources.getByRole("button")).toHaveCount(0);
    await expect(
      main.getByRole("link", { name: "Contributions" }),
    ).toHaveAttribute("href", new RegExp(`${DEMO}/contributions$`));
    expect(await storedRoots()).toEqual([]);
    await capture(page, "not-started");

    const refresh = main.getByRole("button", { name: "Refresh" });
    const startSetup = main.getByRole("button", { name: "Start setup" });
    await refresh.focus();
    await page.keyboard.press("Tab");
    await expect(startSetup).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(
      main.getByText(/the rules for your gifts are below/),
    ).toBeVisible();
    await expect(startSetup).toHaveCount(0);
    await expect(
      main.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
    ).toBeFocused();
    await expect(
      main.getByText("Nothing is ready for accounting yet"),
    ).toBeVisible();
    expect(await storedRoots()).toEqual([entity.id]);
    await capture(page, "started");
  });

  test("finance staff review the rules for gifts and confirm them by keyboard, once they prove who they are", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const rules = page.getByRole("region", {
      name: "How your books record gifts",
    });

    const accept = rules.getByRole("checkbox", {
      name: /decide how our books are kept/,
    });

    const confirm = rules.getByRole("button", { name: "Confirm rules" });
    await expect(rules.getByText("Not confirmed yet")).toBeVisible();
    await expect(accept).not.toBeChecked();
    await capture(page, "rules-not-confirmed");

    await confirm.focus();
    await page.keyboard.press("Enter");
    const missing = rules.getByRole("link", { name: /Tick the box/ });
    await expect(missing).toBeVisible();
    await expect(
      rules
        .getByRole("alert")
        .filter({ hasText: "The rules aren’t confirmed yet" }),
    ).toBeFocused();
    await expectAccessible(page);
    await capture(page, "rules-error");
    expect(await storedPolicies()).toEqual([]);

    const refunds = rules.getByRole("radiogroup", { name: /show refunds/ });
    await refunds
      .getByRole("radio", { name: "Inside contribution income" })
      .focus();
    await page.keyboard.press("ArrowDown");
    await expect(
      refunds.getByRole("radio", { name: "On a line of their own" }),
    ).toBeChecked();
    await expect(
      rules.getByText(/A refund goes on a line of its own/),
    ).toBeVisible();
    await missing.focus();
    await page.keyboard.press("Enter");
    await expect(accept).toBeFocused();
    await page.keyboard.press("Space");
    await expect(accept).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");

    const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
    await expect(prompt).toBeVisible();
    expect(await storedPolicies()).toEqual([]);
    await prompt
      .getByLabel("Current password")
      .fill(requirePerson(finance).password);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Done" }).click();
    await confirm.press("Enter");

    await expect(rules.getByText("Confirmed", { exact: true })).toBeVisible();
    await expect(rules.getByRole("heading", { level: 2 })).toBeFocused();
    expect(await storedPolicies()).toEqual([
      {
        version: 1,
        choices: {
          refunds: "separate_reduction_line",
          lost_disputes: "within_contribution_income",
        },
        reason: null,
      },
    ]);
    await capture(page, "rules-confirmed");
  });

  test("finance staff replace the rules with a reason and still see the earlier version", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);
    await proveStaffPassword(page, requirePerson(finance).password);

    const rules = page.getByRole("region", {
      name: "How your books record gifts",
    });

    await rules.getByRole("button", { name: "Change rules" }).click();
    await rules
      .getByRole("radiogroup", { name: /disputes you lose/ })
      .getByRole("radio", { name: "On a line of their own" })
      .click();
    await expect(rules.getByText(/Lost disputes: from/)).toBeVisible();
    await expect(
      rules
        .getByRole("region", { name: "The rules you’re confirming" })
        .getByText(/A dispute you lose goes on a line of its own/),
    ).toBeVisible();
    await rules
      .getByLabel("Why are the rules changing?")
      .fill("Our accountant wants both on their own lines.");
    await rules
      .getByRole("checkbox", { name: /decide how our books are kept/ })
      .click();
    await capture(page, "rules-replacing");
    await page.setViewportSize({ width: 320, height: 800 });
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
    await rules.getByRole("button", { name: "Confirm rules" }).click();
    await expect(
      rules.getByRole("list", { name: "Earlier versions" }),
    ).toContainText("Version 1");
    await expect(
      rules.getByText(
        "Why it changed: Our accountant wants both on their own lines.",
      ),
    ).toBeVisible();
    expect(await storedPolicies()).toMatchObject([
      { version: 1, reason: null },
      {
        version: 2,
        choices: { lost_disputes: "separate_reduction_line" },
        reason: "Our accountant wants both on their own lines.",
      },
    ]);
    await capture(page, "rules-replaced");
  });

  test("finance staff decide the terms of a gift by keyboard, change that decision, and see both", async ({
    page,
  }) => {
    placedGifts = await placeGiftsUnderTerms();
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const terms = page.getByRole("region", { name: "Donor terms" });

    const open = terms
      .getByRole("listitem")
      .filter({ hasText: TERMS_FUND })
      .first();

    const save = terms.getByRole("button", { name: "Save decision" });
    await expect(terms.getByRole("heading", { level: 3 })).toHaveText([
      "To decide",
      "Gifts your team placed",
    ]);
    await expect(terms.getByRole("blockquote")).toHaveText(TERMS_WORDS);
    await expect(terms.getByRole("blockquote").locator("b")).toHaveCount(0);
    await expect(
      open.getByText("2 gifts are waiting: $1,226.00"),
    ).toBeVisible();
    await expect(terms.getByText("No words saved")).toBeVisible();
    await expect(terms.getByText(/can’t be decided here/)).toHaveCount(0);
    await expect(terms.getByText("1 to decide: $15.00.")).toBeVisible();
    await expect(terms.getByRole("radio")).toHaveCount(0);
    await expectAccessible(page);
    await capture(page, "terms-to-decide", terms);

    await open.getByRole("button", { name: "Decide" }).press("Enter");
    await expect(
      terms.getByText(`How should your books treat gifts to ${TERMS_FUND}?`),
    ).toBeFocused();
    await expect(terms.getByRole("radio")).toHaveCount(6);
    await expect(terms.getByRole("radio", { checked: true })).toHaveCount(0);
    await save.press("Enter");
    await expect(
      terms
        .getByRole("alert")
        .filter({ hasText: "Your decision isn’t saved yet" }),
    ).toBeFocused();
    await expectAccessible(page);
    await capture(page, "terms-answers-missing", terms);

    const restricted = terms.getByRole("radiogroup", {
      name: /restrict this money/,
    });

    await terms
      .getByRole("link", { name: /whether the donor restricted/ })
      .press("Enter");
    await page.keyboard.press("Space");
    await expect(
      restricted.getByRole("radio", { name: "Yes, with donor restrictions" }),
    ).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await expect(
      terms.getByRole("radio", { name: "No, it’s unconditional" }),
    ).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect(
      terms.getByRole("radio", { name: "Your organization’s own" }),
    ).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect(
      terms
        .getByRole("radiogroup", { name: "How does the restriction end?" })
        .getByRole("radio", {
          name: "When you spend it for what the donor asked",
          exact: true,
        }),
    ).toBeChecked();
    await page.keyboard.press("Tab");
    await page.keyboard.type("The words name one use.");
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    await capture(page, "terms-answered", terms);
    await page.keyboard.press("Enter");

    const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
    await expect(prompt).toBeVisible();
    expect(await storedDecisions()).toEqual([]);
    await prompt
      .getByLabel("Current password")
      .fill(requirePerson(finance).password);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Done" }).click();
    await save.press("Enter");
    await expect(terms.getByText("Your decision is saved")).toBeVisible();
    await expect(terms.getByRole("heading", { level: 2 })).toBeFocused();
    expect(await storedDecisions()).toEqual([
      {
        version: 1,
        donor_restriction: "with_donor_restrictions",
        support_condition: "unconditional",
        held_as: "own",
        ends_by: "purpose",
        reason: "The words name one use.",
      },
    ]);
    await expect(terms.getByRole("heading", { level: 3 })).toHaveText([
      "To decide",
      "Decided",
      "Gifts your team placed",
    ]);
    await expectAccessible(page);
    await capture(page, "terms-decided", terms);

    await page.setViewportSize({ width: 320, height: 800 });
    await open.getByRole("button", { name: "Change decision" }).click();
    await expect(terms.getByRole("radio", { checked: true })).toHaveCount(0);
    await terms
      .getByRole("radio", { name: "No, without donor restrictions" })
      .click();
    await terms.getByRole("radio", { name: "Yes, it’s conditional" }).click();
    await terms.getByRole("radio", { name: "Your organization’s own" }).click();
    await expect(
      terms.getByText(/not as income, until the condition is met/),
    ).toBeVisible();
    await terms.getByRole("textbox").fill("Our accountant read them again.");
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
    await capture(page, "terms-changing", terms);
    await page.setViewportSize({ width: 320, height: 800 });
    await save.click();
    await terms.getByText("Earlier decisions (1)").click();
    await expect(terms.getByText("Why: The words name one use.")).toBeVisible();
    expect(await storedDecisions()).toMatchObject([
      { version: 1, reason: "The words name one use." },
      { version: 2, support_condition: "conditional", ends_by: null },
    ]);
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);

    await captureNarrow("terms-history", terms);
    await capture(page, "terms-history", terms);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    expect(await cutOff(terms)).toBe(false);
    expect(
      await terms
        .getByText("Your decision is saved")
        .evaluate((title) => title.scrollHeight > title.clientHeight),
    ).toBe(false);
    await expectNoSidewaysScroll(page);
    await capture(page, "terms-large-text", terms);
  });

  test("finance staff decide a gift that the team placed, by keyboard, and see that it is decided", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const gifts = page.getByRole("region", { name: "Gifts your team placed" });
    const save = gifts.getByRole("button", { name: "Save decision" });
    await gifts
      .getByRole("button", { name: `Show the gifts in ${PLACED_FUND}` })
      .press("Enter");
    await gifts
      .getByRole("checkbox", { name: "December 1, 2026, $15.00" })
      .press("Space");
    await expect(gifts.getByRole("status")).toHaveText("1 ticked: $15.00");
    await expectAccessible(page);
    await capture(page, "placed-ticked", gifts);

    await gifts.getByRole("button", { name: "Decide" }).press("Enter");
    await expect(
      gifts.getByText(
        `How should your books treat the one you ticked in ${PLACED_FUND}?`,
      ),
    ).toBeFocused();
    await expect(gifts.getByRole("radio", { checked: true })).toHaveCount(0);
    await gifts
      .getByRole("radio", { name: "No, your organization placed it here" })
      .click();
    await gifts.getByRole("radio", { name: "No, it’s unconditional" }).click();
    await gifts.getByRole("radio", { name: "Your organization’s own" }).click();
    await gifts.getByRole("textbox").fill("We placed it there ourselves.");
    await capture(page, "placed-answered", gifts);
    await save.press("Enter");

    const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
    await expect(prompt).toBeVisible();
    await prompt
      .getByLabel("Current password")
      .fill(requirePerson(finance).password);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Done" }).click();
    await save.press("Enter");
    await expect(gifts.getByText("Your decision is saved")).toBeVisible();
    await expect(gifts.getByRole("heading", { level: 4 })).toBeFocused();
    await expect(gifts.getByText("All of these decided")).toBeVisible();
    expect((await storedDecisions()).at(-1)).toEqual({
      version: 1,
      donor_restriction: "without_donor_restrictions",
      support_condition: "unconditional",
      held_as: "own",
      ends_by: null,
      reason: "We placed it there ourselves.",
    });

    await page.setViewportSize({ width: 320, height: 800 });
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
    await captureNarrow("placed-decided", gifts);
  });

  test("an organization that already has gifts reads why its books can't open from nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const books = page.getByRole("region", {
      name: "Where your books are kept",
    });

    await expect(
      books.getByText("Not managed in Asym", { exact: true }),
    ).toBeVisible();
    await expect(books.getByText(/^Asym already holds/u)).toBeVisible();
    await expect(books.getByRole("button")).toHaveCount(1);
    await expect(
      books.getByRole("button", { name: "Prepare opening balances" }),
    ).toBeVisible();
    await capture(page, "books-refused");
  });

  test("finance staff prepare books by keyboard, read that they can't start yet, and abandon them", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, booksFinance);
    await page.goto(`/${SECOND}/accounting`);
    await page.getByRole("button", { name: "Start setup" }).press("Enter");

    const books = page.getByRole("region", {
      name: "Where your books are kept",
    });

    const heading = books.getByRole("heading", { level: 2 });

    const prepare = books.getByRole("button", {
      name: "Prepare books in Asym",
    });

    await expect(
      books.getByText("Not managed in Asym", { exact: true }),
    ).toBeVisible();
    await expect(books.getByText(/can’t start them yet/)).toBeVisible();
    await capture(page, "books-not-managed");
    await prepare.press("Enter");
    await expect(heading).toBeFocused();

    const save = books.getByRole("button", { name: "Save preparation" });
    await save.press("Enter");

    const problems = books
      .getByRole("alert")
      .filter({ has: page.locator("a") });

    await expect(problems).toBeFocused();
    await expect(problems.getByRole("link")).toHaveCount(7);
    await expectAccessible(page);
    await capture(page, "books-problems");
    expect(await storedBooks()).toEqual({
      preparations: 0,
      decisions: [],
      destinations: 0,
    });

    await problems.getByRole("link").first().press("Enter");
    await expect(
      books
        .getByRole("radiogroup", { name: /already have books/ })
        .getByRole("radio")
        .first(),
    ).toBeFocused();

    for (const [question, answer] of [
      [/already have books/, "No, it never kept books"],
      [/accounting basis/, "Accrual"],
      [/Which currency/, "U.S. dollars"],
      [/hold, owe or expect/, "No"],
      [/have field offices/, "No field offices"],
    ] as const) {
      await books
        .getByRole("radiogroup", { name: question })
        .getByRole("radio", { name: answer, exact: true })
        .press("Space");
    }

    await books.getByRole("combobox").press("Enter");
    await page.getByRole("option", { name: "January" }).press("Enter");
    await books
      .getByRole("radiogroup", { name: /should the books open/ })
      .getByRole("radio")
      .first()
      .press("Space");
    await books.getByRole("checkbox").press("Space");
    await expect(books.getByRole("alert")).toHaveCount(0);
    await books
      .getByRole("button", { name: "Change numbers and names" })
      .press("Enter");

    const bank = books.getByRole("group", { name: "Bank account" });
    await bank.getByLabel("Number").fill("1005");
    await bank.getByLabel("Name").focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Everyday bank account");
    await expect(books.getByRole("checkbox")).not.toBeChecked();
    await books.getByRole("checkbox").press("Space");
    await capture(page, "books-preparing");
    await save.press("Enter");

    await expect(books.getByText("These books can’t start yet")).toBeVisible();
    await expect(
      books.getByText(/Confirm the rules for your books first/),
    ).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(
      books.getByText("Not managed in Asym", { exact: true }),
    ).toBeVisible();
    await expect(
      books.getByRole("button", { name: "Approve and start" }),
    ).toHaveCount(0);
    expect(await storedBooks()).toEqual({
      preparations: 1,
      decisions: [],
      destinations: 0,
    });
    await expect(
      books.getByRole("list", { name: "Assets" }).getByRole("listitem").first(),
    ).toContainText("Everyday bank account");
    expect(await storedAccounts()).toContainEqual({
      account_role: "bank",
      number: "1005",
      name: "Everyday bank account",
    });

    const rules = page.getByRole("region", {
      name: "How your books record gifts",
    });

    const fees = rules.getByRole("combobox", {
      name: "Which fund pays what your payment processor charges?",
    });

    await expect(fees).toHaveAccessibleDescription(
      /Gifts stay whole in their own funds/,
    );
    await fees.press("Enter");
    await expect(
      page.getByRole("option", { name: "Not decided yet" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fees).toBeFocused();
    await expect(
      rules.getByRole("radiogroup", { name: /processing fees/i }),
    ).toHaveCount(0);

    const borrowing = rules.getByRole("radiogroup", {
      name: "May one fund borrow from another?",
    });

    const requireApproval = borrowing.getByRole("radio", {
      name: "Yes, when somebody authorizes each loan",
    });

    await requireApproval.press("Space");
    await expect(requireApproval).toBeChecked();
    await expect(requireApproval).toBeFocused();
    await rules
      .getByRole("radiogroup", { name: /unexplained difference/ })
      .getByRole("radio", { name: "Yes, up to an amount" })
      .press("Space");
    await rules.getByRole("button", { name: "Confirm rules" }).press("Enter");
    await rules.getByRole("link", { name: /Enter an amount/ }).press("Enter");
    await expect(
      rules.getByLabel("Largest difference in U.S. dollars"),
    ).toBeFocused();
    await page.keyboard.type("25.00");
    await expect(rules.getByText("Yes, up to $25.00")).toBeVisible();
    await expect(requireApproval).toBeChecked();
    await expectAccessible(page);
    await capture(page, "books-prepared");

    const corrections = page.getByRole("region", {
      name: "When something changes later",
    });

    await proveStaffPassword(page, requirePerson(booksFinance).password);

    const confirmCorrections = corrections.getByRole("button", {
      name: "Confirm rules",
    });

    await confirmCorrections.press("Enter");

    const unanswered = corrections
      .getByRole("alert")
      .filter({ hasText: "Can’t be confirmed yet" });

    await expect(unanswered).toBeFocused();
    await expect(unanswered.getByRole("link")).toHaveCount(2);
    await unanswered.getByRole("link").first().press("Enter");

    const hardClosed = corrections.getByRole("radiogroup", {
      name: /hard closed/,
    });

    await expect(hardClosed.getByRole("radio").first()).toBeFocused();
    await page.route("**/policy/corrections?**", async (route) => {
      const response = await route.fetch({ maxRetries: 2 });
      const answer = correctionSetupAnswerSchema.parse(await response.json());

      if (answer.state !== "found") {
        await route.fulfill({ response, json: answer });

        return;
      }

      const chosen = {
        status: "choose",
        because: "later_fiscal_year",
        treatments: ["first_open_month", "reopen_own_month"],
        recommended: "first_open_month",
        firstOpenMonth: "2026-11-01",
        accountingEffectiveDate: null,
      };

      await route.fulfill({
        response,
        json: {
          ...answer,
          setup: {
            ...answer.setup,
            preview: ["refund_hard_closed", "refund_before_opening"].map(
              (example) => ({
                example,
                happenedOn: "2026-09-30",
                active: chosen,
                proposed: chosen,
              }),
            ),
          },
        },
      });
    });
    await page.keyboard.press("Space");
    await corrections
      .getByRole("radiogroup", { name: /before your books began/ })
      .getByRole("radio")
      .first()
      .press("Space");
    await expect(
      corrections.getByText(/A person decides and says why/).first(),
    ).toBeVisible();
    await expectAccessible(page);
    await capture(page, "corrections-asked", corrections);
    await page.setViewportSize({ width: 320, height: 800 });
    await expectNoSidewaysScroll(page);
    expect(await cutOff(corrections)).toBe(false);
    await expectWholeTitle(page, "Can’t be confirmed yet");
    await corrections.getByRole("checkbox").press("Space");
    await page.route("**/policy/corrections", (route) => route.abort());
    await confirmCorrections.press("Enter");
    await expectWholeTitle(page, "No answer came back");
    await expect(confirmCorrections).toBeFocused();
    await page.unroute("**/policy/corrections");
    await page.setViewportSize({ width: 1280, height: 900 });
    await confirmCorrections.press("Enter");
    await expect(corrections.getByText(/^Version 1, confirmed/)).toBeVisible();
    await expect(corrections.getByRole("heading", { level: 2 })).toBeFocused();
    await page.unroute("**/policy/corrections?**");
    await expectAccessible(page);
    await capture(page, "corrections-confirmed", corrections);

    const abandon = books.getByRole("button", { name: "Abandon preparation" });
    await abandon.press("Enter");
    const reason = books.getByRole("textbox");
    await expect(reason).toBeFocused();
    await abandon.press("Enter");

    const missing = books
      .getByRole("alert")
      .filter({ hasText: "Something is missing" });

    await expect(missing).toBeFocused();
    await missing.getByRole("link").press("Enter");
    await expect(reason).toBeFocused();
    await page.keyboard.type("We chose another opening date.");
    await expect(reason).toHaveValue("We chose another opening date.");
    await capture(page, "books-abandoning");
    await page.setViewportSize({ width: 320, height: 800 });
    await expectNoSidewaysScroll(page);
    await abandon.press("Enter");
    await expect(
      books.getByRole("list", { name: "Abandoned preparations" }),
    ).toContainText("We chose another opening date.");
    await expect(heading).toBeFocused();
    await expect(prepare).toBeVisible();
    expect(await storedBooks()).toEqual({
      preparations: 1,
      decisions: ["abandoned"],
      destinations: 0,
    });
    await expectAccessible(page);
    await capture(page, "books-abandoned");
  });

  test("finance staff choose the fund of a missionary by keyboard, and a withheld name stays withheld", async ({
    page,
  }) => {
    placed = await prepareMissionaries();
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, booksFinance);
    await page.goto(`/${SECOND}/accounting`);

    const funds = page.getByRole("region", {
      name: "Funds for your missionaries",
    });

    const review = funds.getByRole("button", {
      name: "Review and use this mapping",
    });

    const choose = funds.getByRole("combobox", {
      name: `Fund for ${LONG_NAME}`,
    });

    await expect(
      funds.getByText("Confirm your gift rules first"),
    ).toBeVisible();
    await expect(review).toHaveCount(0);
    await expect(funds.getByRole("combobox")).toHaveCount(0);
    await capture(page, "mapping-rules-first", funds);

    await proveStaffPassword(page, requirePerson(booksFinance).password);

    const rules = page.getByRole("region", {
      name: "How your books record gifts",
    });

    await rules.getByRole("checkbox").press("Space");
    await rules.getByRole("button", { name: "Confirm rules" }).press("Enter");
    await expect(choose).toBeVisible();
    await expect(funds.getByText(PUBLIC_NAME, { exact: true })).toBeVisible();
    await expect(page.getByText(WITHHELD_NAME)).toHaveCount(0);
    await expectAccessible(page);
    await capture(page, "mapping-needs-funds", funds);

    const search = funds.getByRole("searchbox");
    await search.fill(WITHHELD_NAME);
    await expect(funds.getByText("No missionary has that name.")).toBeVisible();
    await search.fill("upper valley");
    await expect(funds.getByRole("listitem")).toHaveCount(1);
    await choose.press("Enter");
    await page.keyboard.type(WATER_FUND);

    const water = page.getByRole("option", { name: WATER_FUND });
    await expect(water).toHaveCount(1);
    expect(await cutOff(water.getByText(WATER_FUND))).toBe(false);
    await capture(page, "mapping-choosing");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(funds.getByText("For a specific purpose")).toBeVisible();
    await search.fill("");
    await review.press("Enter");
    await expect(funds.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(funds.getByText(LONG_NAME)).toBeVisible();
    await expectAccessible(page);
    await capture(page, "mapping-review", funds);
    expect(await storedMappings()).toEqual([]);

    await funds
      .getByRole("button", { name: "Use this mapping" })
      .press("Enter");
    await expect(funds.getByText(/Version 1, used since/)).toBeVisible();
    await expect(funds.getByRole("heading", { level: 2 })).toBeFocused();
    expect(await storedMappings()).toEqual([
      { version: 1, reason: null, funds: [WATER_FUND] },
    ]);
    await capture(page, "mapping-used", funds);

    await page.setViewportSize({ width: 320, height: 800 });
    await funds
      .getByRole("combobox", { name: `Fund for ${PUBLIC_NAME}` })
      .click();
    await page.getByRole("option", { name: /General Ministry/ }).click();
    await review.click();
    await expectNoSidewaysScroll(page);
    await funds.getByRole("button", { name: "Use this mapping" }).click();
    await expect(
      funds.getByRole("alert").filter({ hasText: "Check the reason" }),
    ).toBeFocused();
    await expectAccessible(page);
    await capture(page, "mapping-reason-missing", funds);
    await funds.getByRole("textbox").fill("Our board agreed on this fund.");
    await funds.getByRole("button", { name: "Use this mapping" }).click();
    await expect(
      funds.getByRole("list", { name: "Earlier versions" }),
    ).toContainText("Version 1");
    await expect(page.getByText(WITHHELD_NAME)).toHaveCount(0);
    expect(await storedMappings()).toMatchObject([
      { version: 1 },
      {
        version: 2,
        reason: "Our board agreed on this fund.",
        funds: [WATER_FUND, "General Ministry"].toSorted(),
      },
    ]);
    await expectAccessible(page);
    await expectNoSidewaysScroll(page);
    await capture(page, "mapping-ready", funds);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expect(choose).toBeVisible();
    expect(await cutOff(funds)).toBe(false);
    await expectNoSidewaysScroll(page);
    await capture(page, "mapping-large-text", funds);
  });

  test("connecting QuickBooks or Xero isn't available yet, and the page says so", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const outside = page.getByRole("region", {
      name: "QuickBooks Online or Xero",
    });

    await expect(outside.getByText("Not available yet")).toBeVisible();
    await expect(outside.getByRole("button")).toHaveCount(0);
    await capture(page, "connection-off", outside);
  });

  test("finance staff sign in at a stand-in for QuickBooks, come back to a clean address, and connect the company they checked by keyboard", async ({
    page,
  }) => {
    test.setTimeout(360_000);

    const entity = await demoEntity();
    const connection = connectionStandIn(entity);
    const asked: string[] = [];
    await page.route("**/api/admin/accounting/connection", (route) =>
      route.fulfill({ json: connection.answer() }),
    );
    await page.route("**/api/admin/accounting/connection/begin", (route) =>
      route.fulfill({
        json: {
          outcome: "applied",
          authorizationUrl: `${STAND_IN}?state=${RETURNED.state}`,
        },
      }),
    );
    await page.route("**/api/admin/accounting/connection/confirm", (route) => {
      connection.connect();

      return route.fulfill({
        json: {
          outcome: "applied",
          legalEntityId: entity.id,
          connectionId: randomUUID(),
        },
      });
    });
    await page.route(`${STAND_IN}**`, (route) => {
      const back = new URL(
        "/api/admin/accounting/connection/quickbooks/callback",
        page.url(),
      );

      back.search = new URLSearchParams(RETURNED).toString();

      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>Stand-in</title><a href="${back.href.replaceAll("&", "&amp;")}">Allow</a>`,
      });
    });
    page.on("request", (request) => asked.push(request.url()));

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const quickbooks = page.getByRole("region", { name: "QuickBooks Online" });
    const heading = quickbooks.getByRole("heading", { level: 2 });
    await quickbooks
      .getByRole("button", { name: "Sign in to QuickBooks" })
      .press("Enter");
    await page.getByRole("link", { name: "Allow" }).press("Enter");

    await expect(page).toHaveURL(new RegExp(`/${DEMO}[^/]*/accounting$`, "u"));
    await expect(heading).toBeFocused();
    await expect(
      quickbooks.getByText("Connecting QuickBooks Online isn’t available yet."),
    ).toBeVisible();

    const callback = asked.findIndex((url) => url.includes("realmId="));
    expect(callback).toBeGreaterThan(-1);
    expect(
      asked
        .slice(callback + 1)
        .filter((url) =>
          Object.values(RETURNED).some((value) => url.includes(value)),
        ),
    ).toEqual([]);

    connection.review();
    await page.goto(`/${DEMO}/accounting?connect=review`);
    await expect(page).toHaveURL(new RegExp(`/${DEMO}[^/]*/accounting$`, "u"));
    await expect(heading).toBeFocused();
    await expect(quickbooks.getByText("Ends in 0347")).toBeVisible();
    await expect(
      quickbooks.getByText("Test company, not your real books"),
    ).toBeVisible();
    await expect(
      quickbooks.getByText(entity.name, { exact: true }),
    ).toBeVisible();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
    }

    await capture(page, "connection-review", quickbooks);
    await heading.focus();
    await page.keyboard.press("Tab");
    await expect(
      quickbooks.getByRole("button", { name: "Connect this company" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(
      quickbooks.getByText("Connected, setup not finished"),
    ).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(quickbooks.getByRole("button")).toHaveCount(0);
    await expectAccessible(page);
    await capture(page, "connection-connected", quickbooks);
  });

  test("finance staff sign in at a stand-in for Xero, choose one of its organizations by keyboard, and connect that one", async ({
    page,
  }) => {
    test.setTimeout(360_000);

    const entity = await demoEntity();
    const connection = xeroStandIn(entity);
    const sent: unknown[] = [];
    await page.route("**/api/admin/accounting/connection", (route) =>
      route.fulfill({ json: connection.answer() }),
    );
    await page.route("**/api/admin/accounting/connection/begin", (route) => {
      sent.push(route.request().postDataJSON());

      return route.fulfill({
        json: {
          outcome: "applied",
          authorizationUrl: `${XERO_STAND_IN}?state=${RETURNED.state}`,
        },
      });
    });
    await page.route("**/api/admin/accounting/connection/confirm", (route) => {
      sent.push(route.request().postDataJSON());
      connection.connect();

      return route.fulfill({
        json: {
          outcome: "applied",
          legalEntityId: entity.id,
          connectionId: randomUUID(),
        },
      });
    });
    await page.route(`${XERO_STAND_IN}**`, (route) => {
      const back = new URL(
        "/api/admin/accounting/connection/xero/callback",
        page.url(),
      );

      back.search = new URLSearchParams({
        code: RETURNED.code,
        state: RETURNED.state,
      }).toString();

      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>Stand-in</title><a href="${back.href.replaceAll("&", "&amp;")}">Allow</a>`,
      });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const either = page.getByRole("region", {
      name: "QuickBooks Online or Xero",
    });

    await expect(
      either.getByRole("button", { name: "Sign in to QuickBooks" }),
    ).toBeVisible();
    await capture(page, "connection-either", either);
    await either
      .getByRole("button", { name: "Sign in to Xero" })
      .press("Enter");
    await page.getByRole("link", { name: "Allow" }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/${DEMO}[^/]*/accounting$`, "u"));
    await expect(either.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(
      either.getByText("Connecting Xero isn’t available yet."),
    ).toBeVisible();

    connection.review();
    await page.goto(`/${DEMO}/accounting?connect=review&provider=xero`);
    await expect(page).toHaveURL(new RegExp(`/${DEMO}[^/]*/accounting$`, "u"));

    const xero = page.getByRole("region", { name: "Xero", exact: true });

    const heading = xero.getByRole("heading", {
      name: "Choose the Xero organization",
    });

    const radios = xero.getByRole("radio");
    await expect(heading).toBeFocused();
    await expect(radios).toHaveCount(2);
    await expect(xero.getByRole("radio", { checked: true })).toHaveCount(0);

    const connect = xero.getByRole("button", {
      name: "Connect this organization",
    });

    await connect.click();
    await expect(
      xero.getByText("Choose an organization.", { exact: true }),
    ).toBeVisible();
    await expect(xero.getByRole("radiogroup")).toHaveAccessibleDescription(
      "Choose an organization.",
    );
    await expect(radios.first()).toBeFocused();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
    }

    await page.goto(`/${DEMO}/accounting?connect=review&provider=xero`);
    await expect(heading).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(radios.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(radios.nth(1)).toBeChecked();
    await expect(
      xero.getByText("Ends in 33cc44dd", { exact: true }),
    ).toBeVisible();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);

      for (const part of await xero.locator("label, dd, button").all()) {
        expect(await cutOff(part), (await part.textContent()) ?? "").toBe(
          false,
        );
      }
    }

    await capture(page, "connection-choice", xero);
    await page.keyboard.press("Tab");
    await expect(connect).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(xero.getByText("Connected, setup not finished")).toBeVisible();
    await expect(xero.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(
      xero.getByText("Ends in 33cc44dd", { exact: true }),
    ).toBeVisible();
    await expect(xero.getByRole("button")).toHaveCount(0);
    expect(sent).toEqual([
      { legalEntityId: entity.id, provider: "xero" },
      expect.objectContaining({
        provider: "xero",
        candidateId: connection.chosenId,
      }),
    ]);
    await expectAccessible(page);
  });

  test("finance staff plan the move of their books to another company by keyboard, and see both sets of books", async ({
    page,
  }) => {
    test.setTimeout(360_000);

    const entity = await demoEntity();
    const books = changeStandIn(entity);
    const sent: { firstDay: string; reason: string }[] = [];
    await page.route("**/api/admin/accounting/books", async (route) => {
      const response = await route.fetch();
      const real = accountingBooksAnswerSchema.parse(await response.json());

      await route.fulfill({
        response,
        json:
          real.state === "found"
            ? {
                ...real,
                books: {
                  ...real.books,
                  state: "external",
                  kind: "quickbooks_online",
                  refusal: "external_books_current",
                  preparations: [],
                },
              }
            : real,
      });
    });
    await page.route("**/api/admin/accounting/connection", (route) =>
      route.fulfill({ json: books.connection() }),
    );
    await page.route("**/api/admin/accounting/connection/changes", (route) =>
      route.fulfill({ json: books.changes() }),
    );
    await page.route("**/api/admin/accounting/connection/confirm", (route) => {
      const { firstDay, reason } = plannedMove.parse(
        route.request().postDataJSON(),
      );

      sent.push({ firstDay, reason });
      books.plan({ firstDay, reason });

      return route.fulfill({
        json: {
          outcome: "applied",
          legalEntityId: entity.id,
          connectionId: randomUUID(),
        },
      });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting`);

    const outside = page.getByRole("region", { name: "QuickBooks Online" });

    const move = outside.getByRole("heading", {
      name: "Move these books to another company",
    });

    await expect(
      outside.getByRole("button", { name: "Sign in to Xero" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Your sets of books" }),
    ).toHaveCount(0);
    await capture(page, "change-offered", outside);

    books.review();
    await page.goto(`/${DEMO}/accounting?connect=review&provider=xero`);
    await expect(move).toBeFocused();

    const day = outside.getByLabel("First day of the new books");
    const reason = outside.getByLabel("Why do the books move?");
    const plan = outside.getByRole("button", { name: "Plan this change" });
    await plan.press("Enter");
    await expect(reason).toBeFocused();
    await expect(reason).toHaveAccessibleDescription("Say why the books move.");

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
    }

    await capture(page, "change-review", outside);

    const firstDay = await day.inputValue();
    expect(firstDay).toMatch(/-01$/u);
    await reason.fill("One set of books for all our ministries.");
    await page.keyboard.press("Tab");
    await expect(plan).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(move).toBeFocused();
    await expect(outside.getByRole("button")).toHaveCount(0);
    expect(sent).toEqual([
      { firstDay, reason: "One set of books for all our ministries." },
    ]);

    const sets = page.getByRole("region", { name: "Your sets of books" });
    await expect(sets.getByRole("listitem")).toHaveCount(2);
    await expect(sets.getByText("Planned")).toBeVisible();

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
    }

    await capture(page, "sets-of-books", sets);
    await capture(page, "change-planned", outside);
  });

  test("every message about a QuickBooks sign-in shows its whole title at 320 pixels", async ({
    page,
  }) => {
    test.setTimeout(360_000);

    const entity = await demoEntity();
    let connection = connectionStandIn(entity);
    let confirm: "refused" | "lost" | "overtaken" | "unseen" = "refused";
    let readable = true;
    await page.route("**/api/admin/accounting/connection", (route) =>
      readable
        ? route.fulfill({ json: connection.answer() })
        : route.fulfill({ status: 500, json: { error: "Down" } }),
    );
    await page.route("**/api/admin/accounting/connection/begin", (route) =>
      route.abort(),
    );
    await page.route("**/api/admin/accounting/connection/confirm", (route) => {
      if (confirm === "refused") {
        return route.fulfill({
          status: 409,
          headers: { "x-asym-route-refusal": "1" },
          json: { code: "destination_conflict", error: "Choose another." },
        });
      }

      if (confirm === "unseen") {
        readable = false;

        return route.fulfill({
          json: {
            outcome: "applied",
            legalEntityId: entity.id,
            connectionId: randomUUID(),
          },
        });
      }

      if (confirm === "overtaken") {
        connection.connect(randomUUID());
      }

      return route.abort();
    });

    await page.setViewportSize({ width: 320, height: 800 });
    await signInPerson(page, finance);

    const open = async (result = "") => {
      await page.goto(`/${DEMO}/accounting${result && `?connect=${result}`}`);
    };

    for (const [result, title] of [
      ["declined", "The sign-in wasn’t used"],
      ["review", "This sign-in is over"],
      ["replay", "This sign-in is over"],
      ["unavailable", "The sign-in isn’t confirmed"],
    ] as const) {
      await open(result);
      await expectWholeTitle(page, title);
    }

    await page.getByRole("button", { name: "Sign in to QuickBooks" }).click();
    await expectWholeTitle(page, "The sign-in didn’t start");

    for (const [how, title] of [
      ["refused", "The connection wasn’t made"],
      ["lost", "Connection not confirmed"],
      ["overtaken", "Another one is connected"],
      ["unseen", "The connection was made"],
    ] as const) {
      confirm = how;
      connection = connectionStandIn(entity);
      connection.review();
      await open();
      await page.getByRole("button", { name: "Connect this company" }).click();
      await expectWholeTitle(page, title);
    }

    await expectAccessible(page);
    await expectNoSidewaysScroll(page);

    await open();
    await expectWholeTitle(page, "This section couldn’t load");

    await page.route("**/api/admin/accounting/books", (route) =>
      route.fulfill({ status: 500, json: { error: "Down" } }),
    );
    await open("review");
    await expectWholeTitle(page, "The sign-in isn’t shown yet");
    await expect(
      page.getByRole("group", { name: "The sign-in isn’t shown yet" }),
    ).toBeFocused();
    await expectAccessible(page);
    await expectNoSidewaysScroll(page);
  });

  test("the page has no accessibility violation and no sideways scroll at 320 pixels", async ({
    page,
  }) => {
    await signInPerson(page, finance);

    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${DEMO}/accounting`);
      await expect(
        page.getByRole("list", { name: "Accounting records" }),
      ).toBeVisible();
      await expect(
        page.getByRole("list", { name: "Earlier versions" }),
      ).toBeVisible();
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
    }
  });

  test("staff without the capability get no link, no page and no answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, development);
    await page.goto(`/${DEMO}`);
    await expect(
      page.getByRole("link", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Accounting", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${DEMO}/accounting`);
    await expect(page.getByText("No access to Accounting")).toBeVisible();
    await expect(page.getByText("Ready for Accounting")).toHaveCount(0);
    await page.goto(`/${DEMO}/accounting/reports/auditor`);
    await expect(page.getByText("No access to Accounting")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Before you send it" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Download the file/ }),
    ).toHaveCount(0);
  });

  test("finance staff can read the auditor page on a narrow screen and return to Accounting by keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}/accounting/reports/auditor`);
    await expect(
      page.getByRole("heading", { name: "Before you send it" }),
    ).toBeVisible();
    await expect(page.getByText("Asym doesn’t keep these books")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Download the file/ }),
    ).toHaveCount(0);
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
    await page.getByRole("link", { name: "Back to Accounting" }).press("Enter");
    await expect(
      page.getByRole("list", { name: "Accounting records" }),
    ).toBeVisible();
  });
});

test.describe("AL-1080: payouts in Mission Control", () => {
  const payoutRunTag = randomUUID().slice(0, 6);
  const PAGE = `/${DEMO}/accounting/settlements`;
  let payoutFinance: Person | null = null;
  let payoutDevelopment: Person | null = null;

  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = test.info().project.use.baseURL;

    if (!env?.dbUrl || !baseURL) {
      throw new Error(
        "The payouts journey needs the local stack and a baseURL",
      );
    }

    payoutFinance = await createPerson(env, `payouts-fin-${payoutRunTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    payoutDevelopment = await createPerson(env, `payouts-dev-${payoutRunTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    await removePayouts(env);
    await placePayouts(env, payoutFinance);
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/accounting`,
      PAGE,
      "/api/admin/accounting",
      "/api/admin/accounting/payouts",
      `/api/admin/accounting/payouts/${PAYOUTS.first.id}`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removePayouts(env);
    await deletePerson(env, payoutFinance);
    await deletePerson(env, payoutDevelopment);
  });

  test("finance staff follow two payouts from Accounting to the cent, by keyboard", async ({
    page,
  }) => {
    test.setTimeout(600_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInForPayouts(page, payoutFinance);
    await page.goto(`/${DEMO}/accounting`);
    await expect(
      page.getByRole("listitem", {
        name: "Payment processor: Only test payments read",
      }),
    ).toBeVisible();
    await followPayoutLink(page, "Payouts");

    const list = page.getByRole("list", { name: "Your payouts" });
    await expect(list.getByRole("listitem")).toHaveCount(4);
    await expect(list.getByRole("listitem").nth(0)).toContainText(
      "Doesn’t match",
    );
    await expect(list.getByRole("listitem").nth(1)).toContainText(
      "Closest bank row is $0.01 off",
    );
    await expect(list.getByRole("listitem").nth(2)).toContainText(
      "A bank row has the same amount",
    );
    await expectPayoutUsable(page);
    await capturePayout(page, "list");

    await followPayoutLink(page, /^\$167\.02/u);
    await expect(
      page.getByRole("heading", { name: "Payout of $167.02" }),
    ).toBeFocused();
    await expect(
      page.getByText(/\$7\.98 in net fees and taxes/u),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`payout=${PAYOUTS.first.id}`, "u"));
    expect(await payoutRows(page)).toEqual([
      ["Fund", "Total", "Gifts", "Refunds", "Disputes"],
      ["Clean water", "$85.00", "$85.00", "$0.00", "$0.00"],
      ["School meals", "$40.00", "$40.00", "$0.00", "$0.00"],
      ["Teacher training", "$50.00", "$50.00", "$0.00", "$0.00"],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $5.98", "", "", ""],
      ["Charged on their own", "minus $2.00", "", "", ""],
      ["All listed transactions", "$167.02", "", "", ""],
      ["This payout", "$167.02", "", "", ""],
    ]);
    await expect(
      page.getByText("One bank row near its day has the same amount."),
    ).toBeVisible();
    await expectPayoutTotalsInSight(page);
    await expectPayoutUsable(page);
    await capturePayout(page, "adds-up");

    await followPayoutLink(page, "All payouts");
    await expect(
      page.getByRole("heading", { name: "Your payouts" }),
    ).toBeFocused();
    await followPayoutLink(page, /^\$65\.92/u);
    await expect(
      page.getByRole("heading", { name: "Payout of $65.92" }),
    ).toBeFocused();
    await expect(
      page.getByText(/\$19\.08 in net fees and taxes/u),
    ).toBeVisible();
    expect(await payoutRows(page)).toEqual([
      ["Fund", "Total", "Gifts", "Refunds", "Disputes"],
      ["Clean water", "minus $6.01", "$24.99", "minus $6.00", "minus $25.00"],
      ["School meals", "$36.00", "$40.00", "minus $4.00", "$0.00"],
      ["Teacher training", "$55.01", "$55.01", "$0.00", "$0.00"],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $19.08", "", "", ""],
      ["All listed transactions", "$65.92", "", "", ""],
      ["This payout", "$65.92", "", "", ""],
    ]);
    await expect(page.getByText("$0.01 more than the payout")).toBeVisible();
    await expectPayoutUsable(page);
    await capturePayout(page, "a-cent-off");
  });

  test("a payout that doesn’t add up says so, and what isn’t a gift here is for no fund", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInForPayouts(page, payoutFinance);
    await page.goto(`${PAGE}?payout=${PAYOUTS.wrong.id}`);
    await expect(
      page.getByRole("heading", { name: "Payout of $50.00" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The listed transactions add up to $49.99, not to the payout’s $50.00.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "For posted deposits in USD, there’s no bank row near its day yet.",
      ),
    ).toBeVisible();
    expect((await payoutRows(page)).slice(1)).toEqual([
      ["For no fund"],
      [
        "No gift found (1)Taken outside Asym, not recorded here, or recorded in an older way this page doesn’t read.",
        "$51.47",
        "",
        "",
        "",
      ],
      ["Fees of the payment processor"],
      ["Taken from these transactions", "minus $1.48", "", "", ""],
      ["All listed transactions", "$49.99", "", "", ""],
      ["This payout", "$50.00", "", "", ""],
      ["Difference", "$0.01", "", "", ""],
    ]);
    await expectPayoutTotalsInSight(page);
    await expectPayoutUsable(page);
    await capturePayout(page, "does-not-match");
  });

  test("finance can check a manual transfer without attributing the balance to funds", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    await signInForPayouts(page, payoutFinance);
    await page.goto(PAGE);
    await followPayoutLink(page, /^\$38\.00/u);
    await expect(
      page.getByRole("heading", { name: "Payout of $38.00" }),
    ).toBeFocused();
    const activity = page.getByRole("region", { name: "Balance activity" });

    await expect(activity).toBeVisible();
    await expect(activity).toContainText(
      "doesn’t identify which transactions funded this payout",
    );
    await expect(page.getByRole("heading", { name: "By fund" })).toHaveCount(0);
    await expect(
      page.getByText(
        "The balance alone can’t show which fees belong to this payout.",
      ),
    ).toBeVisible();
    expect(await payoutRows(page, "Activity in the processor balance")).toEqual(
      [
        ["Kind", "Count", "Amount", "Fees", "Net"],
        ["Payment", "1", "$50.00", "$1.75", "$48.25"],
        ["Payout transfer", "1", "minus $38.00", "$0.00", "minus $38.00"],
        ["Change in balance", "2", "$12.00", "$1.75", "$10.25"],
      ],
    );
    await expectPayoutUsable(page);
  });

  test("someone without the Accounting right sees no payout", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    await signInForPayouts(page, payoutDevelopment);
    await page.goto(`${PAGE}?payout=${PAYOUTS.first.id}`);
    await expect(page.getByText("No access to Accounting")).toBeVisible();
    await expect(page.getByText("$167.02")).toHaveCount(0);

    const answer = await page.request.get(
      `/api/admin/accounting/payouts/${PAYOUTS.first.id}`,
    );

    expect(answer.status()).toBe(403);

    const manual = await page.request.get(
      `/api/admin/accounting/payouts/${PAYOUTS.manual.id}`,
    );

    expect(manual.status()).toBe(403);
    expect(await manual.text()).not.toContain("balanceWindow");
  });
});
