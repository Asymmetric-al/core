import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  readAuthMailEnv,
  waitForHydratedControl,
  warmUpRoutes,
} from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  documentScopeHeaders,
  DEMO,
  SECOND,
  ORGANIZATION_NAME,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { trackDocumentLoads } from "./helpers/tenant-address";

declare global {
  interface Window {
    __tenantDoc?: boolean;
  }
}

interface DualState {
  person: Person | null;
}

const env = readAuthMailEnv();
const donors = [randomUUID(), randomUUID()];
const noteTitle = `Local CRM note ${randomUUID()}`;
const dualState: DualState = { person: null };

function requireEnv() {
  if (!env?.dbUrl) {
    throw new Error("CRM journeys require the local Auth/PostgREST database");
  }

  return env;
}

function requireDual() {
  if (!dualState.person) {
    throw new Error("Expected dual-tenant CRM staff fixture");
  }

  return dualState.person;
}

async function markDocument(page: Page) {
  await page.evaluate(() => {
    window.__tenantDoc = true;
  });
}

async function documentMarked(page: Page) {
  return await page.evaluate(() => window.__tenantDoc === true);
}

async function expectSurfaceDataSources(page: Page, surfacePath: string) {
  if (surfacePath === "/crm/relationships") {
    await expect(
      page
        .getByRole("group", { name: "Data sources" })
        .getByText("Mission Control"),
    ).toBeVisible();
  }
}

async function signInForTenantSearch(
  page: Page,
  person: "demoAdmin" | "twoTenants",
) {
  if (person === "demoAdmin") {
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

    return;
  }

  const dualPerson = requireDual();
  await signIn(page, dualPerson.email, dualPerson.password);
  await expect(page).toHaveURL(/\/choose-organization/);
  await page
    .getByRole("link", {
      name: `${ORGANIZATION_NAME[SECOND]}: Development`,
    })
    .click();
}

const CRM_LOCAL_SURFACES = [
  {
    path: "/crm/notes",
    tab: "",
    heading: "CRM Notes",
    emptyState: /No CRM notes/i,
    rows: [],
    reason: "",
  },
  {
    path: "/crm/relationships",
    tab: "?tab=commitments",
    heading: "CRM relationships",
    emptyState: /No commitments/,
    rows: [],
    reason: " (commitments only)",
  },
] as const;

test.describe("CRM on the caller's session", () => {
  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("CRM journeys require the local Auth/PostgREST database");
    }

    const baseURL = test.info().project.use.baseURL;

    if (!baseURL) {
      throw new Error("CRM journeys require a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      "/choose-organization",
      `/${DEMO}/crm`,
      `/${SECOND}/crm/notes`,
      `/${SECOND}/crm/relationships`,
      "/api/admin/crm/parties",
      "/api/admin/crm/notes",
      "/api/admin/crm/relationships",
    ]);
    dualState.person = await createPerson(
      env,
      "crm-staff",
      [DEMO, SECOND].map((tenantId) => ({
        role: "staff" as const,
        tenantId,
        staffRole: "development" as const,
        admin: true,
      })),
    );
    await withOwner(env, (db) =>
      db.query(
        "insert into public.donors (id,tenant_id,party_id,name,updated_at) values ($1,$3,public.donor_party_for_insert($3,null,'Alice Johnson',null),'Alice Johnson',now()),($2,$3,public.donor_party_for_insert($3,null,'Frank Miller',null),'Frank Miller',now())",
        [...donors, DEMO],
      ),
    );
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    await withOwner(env, async (db) => {
      await db.query(
        "delete from public.crm_command_logs where tenant_id=$1 and resource_id in (select id::text from public.crm_notes where tenant_id=$1 and title=$2)",
        [SECOND, noteTitle],
      );
      await db.query(
        "delete from public.crm_notes where tenant_id=$1 and title=$2",
        [SECOND, noteTitle],
      );
      await db.query("delete from public.donors where id=any($1::uuid[])", [
        donors,
      ]);
    });
    await deletePerson(env, dualState.person);
  });

  test.describe("Local CRM notes and relationships", () => {
    for (const {
      emptyState,
      heading,
      path,
      tab,
      rows: expectedRows,
      reason,
    } of CRM_LOCAL_SURFACES) {
      test(`${heading} (${path}) loads local Asym Postgres data without overlay${reason}`, async ({
        page,
      }) => {
        await signIn(page, SEEDED.morgan.email, SEEDED_PASSWORD);

        const rows = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/admin${path}` &&
            response.request().method() === "GET",
        );

        await page.goto(`/${SECOND}${path}${tab}`);
        const reply = await rows;
        expect(reply.status()).toBe(200);
        expect(await reply.json()).toMatchObject({
          configured: true,
          mode: "local",
          rows: expectedRows,
        });
        await page.waitForLoadState("domcontentloaded");

        await expect(page.locator("#__next_error__")).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: /Mission Control/i }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: heading }),
        ).toBeVisible();
        await expect(page.getByText(emptyState).first()).toBeVisible({
          timeout: 120_000,
        });

        await expectSurfaceDataSources(page, path);

        await expect(page.getByText("Twenty CRM", { exact: true })).toHaveCount(
          0,
        );
        await expect(
          page.getByText("Twenty-backed", { exact: true }),
        ).toHaveCount(0);
      });
    }

    test("authorized staff can create a local CRM note that remains readable", async ({
      page,
    }) => {
      await signIn(page, SEEDED.morgan.email, SEEDED_PASSWORD);
      await page.goto(`/${SECOND}/crm/notes`);
      await page.waitForLoadState("domcontentloaded");

      const uniqueTitle = noteTitle;
      await page.getByLabel("Title").fill(uniqueTitle);
      await page.getByLabel("Body").fill("Authoritative Asym Postgres note.");
      await page.getByRole("button", { name: "Save note" }).click();

      await expect(page.getByText("CRM note saved")).toBeVisible();
      await expect(page.getByRole("cell", { name: uniqueTitle })).toBeVisible();
      await expect(page.getByText("Queued for Twenty")).toHaveCount(0);
    });

    test("staff without the administrator flag are refused a restricted note and nothing is written", async ({
      page,
    }) => {
      const title = `Restricted CRM note ${randomUUID()}`;

      const activeEnv = requireEnv();

      const staff = await createPerson(activeEnv, "crm-plain-staff", [
        {
          role: "staff",
          tenantId: SECOND,
          staffRole: "development",
          admin: false,
        },
      ]);

      try {
        await signIn(page, staff.email, staff.password);
        await page.goto(`/${SECOND}/crm/notes`);
        await expect(
          page.getByRole("heading", { name: "CRM Notes" }),
        ).toBeVisible();
        const headers = await documentScopeHeaders(page);
        expect(headers).toEqual({
          "x-asym-tenant": SECOND,
          "x-asym-assignment": staff.rows[`${SECOND}:staff`],
        });

        const reply = await page.evaluate(
          async ({ scope, note }) => {
            const response = await fetch("/api/admin/crm/notes", {
              body: JSON.stringify(note),
              credentials: "same-origin",
              headers: {
                ...scope,
                Accept: "application/json",
                "Content-Type": "application/json",
                "Idempotency-Key": crypto.randomUUID(),
              },
              method: "POST",
            });

            return { status: response.status, text: await response.text() };
          },
          {
            scope: headers,
            note: { title, body: "Pastoral detail.", visibility: "restricted" },
          },
        );

        expect(reply.status).toBe(403);
        expect(reply.text).toContain("tenant-administrator flag");

        const written = await withOwner(activeEnv, (db) =>
          db.query(
            "select (select count(*) from public.crm_notes where title=$1)::int as notes, (select count(*) from public.crm_command_logs where actor_user_id=$2)::int as logs",
            [title, staff.userId],
          ),
        );

        expect(written.rows).toEqual([{ notes: 0, logs: 0 }]);
      } finally {
        await deletePerson(activeEnv, staff);
      }
    });
  });

  test.describe("CRM table interactions", () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
    });

    test("search filters records and clearing shows rows again", async ({
      page,
    }) => {
      await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
      await page.goto(`/${DEMO}/crm`);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator("#__next_error__")).toHaveCount(0);

      const search = page.getByRole("searchbox", {
        name: "Search CRM records",
      });

      await expect(search).toBeVisible();

      const alice = page
        .getByRole("button", { name: /Alice Johnson/i })
        .first();

      await expect(alice).toBeVisible();
      const missing = "__no_such_contact__";

      const [filtered] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());

          return (
            url.pathname === "/api/admin/crm/parties" &&
            url.searchParams.get("q") === missing
          );
        }),
        search.fill(missing),
      ]);

      expect(filtered.status()).toBe(200);
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("q") === missing,
      );
      await expect(page.getByText("No matching records")).toBeVisible();

      await page
        .getByRole("button", { name: "Clear search", exact: true })
        .click();
      await expect(search).toHaveValue("");
      await expect(page).toHaveURL((url) => !url.searchParams.has("q"));
      await expect(alice).toBeVisible();
    });

    test("shows every loaded record without client pagination", async ({
      page,
    }) => {
      await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
      await page.goto(`/${DEMO}/crm`);
      await page.waitForLoadState("domcontentloaded");

      const records = page.getByRole("region", { name: "CRM records" });
      await expect(
        records.getByRole("button", { name: /Alice Johnson/i }).first(),
      ).toBeVisible();
      await expect(page.getByText(/^Page \d+ of \d+$/)).toHaveCount(0);
      await expect(
        records.getByRole("button", { name: /Frank Miller/i }).first(),
      ).toBeAttached();
    });
  });

  for (const [person, tenant] of [
    ["demoAdmin", DEMO],
    ["twoTenants", SECOND],
  ] as const) {
    test(`changing the CRM search keeps the document and its tenant address (${person})`, async ({
      page,
    }) => {
      await signInForTenantSearch(page, person);

      const crm = `/${tenant}/crm`;

      const initialRecords = page.waitForResponse((response) => {
        const url = new URL(response.url());

        return (
          url.pathname === "/api/admin/crm/parties" &&
          response.request().method() === "GET"
        );
      });

      await page.goto(crm);
      await expect(page.locator("[data-tenant-scope]")).toHaveAttribute(
        "data-tenant-scope",
        `/${tenant}`,
        { timeout: 90_000 },
      );

      const search = page.getByRole("searchbox", {
        name: "Search CRM records",
      });

      await expect(search).toBeVisible();
      expect((await initialRecords).status()).toBe(200);
      await expect(
        page.getByRole("region", { name: "CRM records" }),
      ).toBeVisible();
      const documents = trackDocumentLoads(page);
      await markDocument(page);

      const [filtered] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());

          return (
            url.pathname === "/api/admin/crm/parties" &&
            url.searchParams.get("q") === "__no_such_contact__"
          );
        }),
        search.fill("__no_such_contact__"),
      ]);

      expect(filtered.status()).toBe(200);
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === crm &&
          url.searchParams.get("q") === "__no_such_contact__",
      );
      await expect(page.getByText("No matching records")).toBeVisible();

      expect(documents).toEqual([]);
      expect(await documentMarked(page)).toBe(true);
      await expect(search).toHaveValue("__no_such_contact__");
      await expect(page.locator("[data-tenant-scope]")).toHaveAttribute(
        "data-tenant-scope",
        `/${tenant}`,
      );
    });
  }
});

async function seededOrganization() {
  const owner = requireEnv();

  const record = await withOwner(owner, async (db) => {
    const { rows } = await db.query<{ id: string; party_id: string }>(
      `select d.id,d.party_id from public.donors d join public.parties p on (p.tenant_id,p.id)=(d.tenant_id,d.party_id)
      where p.tenant_id=$1 and p.display_name='Parker Diaz'`,
      [DEMO],
    );

    return rows[0];
  });

  if (!record) {
    throw new Error("Expected the seeded organization");
  }

  return record;
}

async function seededPartyId(displayName: string) {
  const owner = requireEnv();

  const record = await withOwner(owner, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `select id from public.parties where tenant_id=$1 and display_name=$2`,
      [DEMO, displayName],
    );

    return rows[0];
  });

  if (!record) {
    throw new Error(`Expected seeded party ${displayName}`);
  }

  return record.id;
}

test("Cmd-K finds a misspelled record with the keyboard and resolves recents again", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Real local admin sessions only.",
  );

  const record = await seededOrganization();
  const householdId = await seededPartyId("Oak Street Household");

  await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
  await page.goto(`/${DEMO}/`);

  const button = page.getByRole("button", {
    name: "Search pages and records in Mission Control",
  });

  await waitForHydratedControl(button);
  await button.focus();
  await page.keyboard.press("ControlOrMeta+k");

  const input = page.getByRole("combobox", {
    name: "Search Mission Control pages and records",
  });

  await expect(input).toBeFocused();
  await input.fill("Diaz");
  const option = page.getByRole("option", { name: "Parker Diaz" });
  await expect(option).toBeInViewport();
  await input.fill("Praker");
  await expect(option).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Organizations" }),
  ).toBeVisible();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/${DEMO}/crm` &&
      url.searchParams.get("donor") === record.id,
  );
  await page.goto(`/${DEMO}/`);
  await waitForHydratedControl(button);

  const recent = page.waitForResponse(
    (response) =>
      new URL(response.url()).searchParams.get("recent") === record.party_id,
  );

  await button.click();
  expect((await recent).status()).toBe(200);
  await expect(
    page.getByRole("option", { name: /Parker Diaz.*Recent/ }),
  ).toBeVisible();
  await input.fill("Walker");
  await expect(
    page.getByRole("option", { name: /Riley Walker.*Archived/ }),
  ).toBeVisible();
  await input.fill("Oak Street");
  const household = page.getByRole("option", { name: "Oak Street Household" });
  await expect(household).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Oak Street Family" }),
  ).toHaveCount(0);
  await household.click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/${DEMO}/crm/relationships` &&
      url.searchParams.get("party") === householdId,
  );
  await expect(
    page.getByRole("heading", { level: 2, name: "Oak Street Household" }),
  ).toBeVisible();
});

test("opening a record from the CRM list puts it first in Cmd-K recent records and a household opens its relationships", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Real local admin sessions only.",
  );

  const householdId = await seededPartyId("Oak Street Household");

  await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
  await page.goto(`/${DEMO}/crm`);

  const records = page.getByRole("region", {
    name: "CRM records",
    exact: true,
  });

  const donorButtons = records.locator("button[data-grid-row-primary]");
  await expect(donorButtons.first()).toBeVisible();

  const firstDonorName = (
    (await donorButtons.nth(0).getAttribute("title")) ?? ""
  ).trim();

  const secondDonorName = (
    (await donorButtons.nth(1).getAttribute("title")) ?? ""
  ).trim();

  expect(firstDonorName).toBeTruthy();
  expect(secondDonorName).toBeTruthy();
  expect(secondDonorName).not.toBe(firstDonorName);

  await donorButtons.nth(0).click();
  await expect(
    page.getByRole("button", { name: "Close CRM record details" }),
  ).toBeVisible();
  await expect(page).toHaveURL(
    (url) => url.pathname === `/${DEMO}/crm` && url.searchParams.has("donor"),
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await donorButtons.nth(1).click();
  await expect(
    page.getByRole("button", { name: "Close CRM record details" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const stored = await page.evaluate(() => {
    const entries: string[] = [];

    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);

      if (key?.startsWith("asym.crm.recent::")) {
        entries.push(window.localStorage.getItem(key) ?? "");
      }
    }

    return entries;
  });

  expect(stored.length).toBeGreaterThan(0);

  for (const raw of stored) {
    expect(raw.toLowerCase()).not.toContain(firstDonorName.toLowerCase());
    expect(raw.toLowerCase()).not.toContain(secondDonorName.toLowerCase());
  }

  const paletteButton = page.getByRole("button", {
    name: "Search pages and records in Mission Control",
  });

  await waitForHydratedControl(paletteButton);
  await paletteButton.click();

  const recentGroup = page.getByRole("group", { name: "Recent records" });
  await expect(recentGroup).toBeVisible();
  await expect(recentGroup.getByRole("option").first()).toContainText(
    secondDonorName,
  );
  await expect(recentGroup.getByRole("option").nth(1)).toContainText(
    firstDonorName,
  );

  const input = page.getByRole("combobox", {
    name: "Search Mission Control pages and records",
  });

  await input.fill("Oak Street");
  const household = page.getByRole("option", { name: "Oak Street Household" });
  await expect(household).toBeVisible();
  await household.click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/${DEMO}/crm/relationships` &&
      url.searchParams.get("party") === householdId,
  );
  await expect(
    page.getByRole("heading", { level: 2, name: "Oak Street Household" }),
  ).toBeVisible();
});

test("Cmd-K returns archives and omits merged recent IDs even with a protected survivor", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Real local admin sessions only.",
  );
  const owner = requireEnv();
  const archived = randomUUID();
  const reversed = randomUUID();
  const merged = randomUUID();
  const survivor = randomUUID();
  const withheld = randomUUID();
  const middle = randomUUID();
  const predecessor = randomUUID();
  const ids = [reversed, merged, middle, archived, predecessor];
  const term = `Woodfield ${randomUUID()}`;
  await withOwner(owner, (db) =>
    db.query(
      `insert into public.parties (tenant_id,id,party_kind,party_kind_source,display_name,lifecycle_status,import_archived_at,merged_into_party_id,security_level,public_alias)
    values ($1,$2,'person','staff',$5,'archived',null,null,default,null),
           ($1,$3,'person','staff',$5,'active',now(),null,default,null),
           ($1,$4,'person','staff',$5,'active',null,$2,default,null),
           ($1,$6,'person','staff',$5,'active',null,null,'restricted','Safe alias'),
           ($1,$7,'person','staff',$5,'active',null,null,default,null),
           ($1,$8,'person','staff',$5,'active',null,$7,default,null),
           ($1,$9,'person','staff',$5,'active',null,null,'restricted','Former alias')`,
      [
        DEMO,
        archived,
        reversed,
        merged,
        term,
        survivor,
        middle,
        predecessor,
        withheld,
      ],
    ),
  );

  try {
    await withOwner(owner, async (db) => {
      await db.query("begin");
      await db.query(
        "alter table public.parties disable trigger parties_alias_check",
      );
      await db.query(
        "update public.parties set public_alias=null where tenant_id=$1 and id=$2",
        [DEMO, withheld],
      );
      await db.query(
        "alter table public.parties enable trigger parties_alias_check",
      );
      await db.query(
        "update public.parties set merged_into_party_id=$1 where tenant_id=$2 and id=$3",
        [survivor, DEMO, middle],
      );
      await db.query("commit");
    });
    await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);
    await page.goto(`/${DEMO}/`);
    const headers = await documentScopeHeaders(page);

    const aliases = await page.request.get(
      `/api/admin/crm/search?recent=${survivor.toUpperCase()},${withheld}`,
      { headers },
    );

    expect(aliases.status()).toBe(200);
    expect(await aliases.json()).toMatchObject({
      groups: [
        {
          kind: "people",
          records: [
            {
              id: survivor,
              displayName: "Safe alias",
              donorId: null,
              workerId: null,
              canOpenList: false,
              isRecent: true,
            },
          ],
        },
      ],
    });

    const recent = ids.join(",");

    for (const params of [
      new URLSearchParams({ recent }),
      new URLSearchParams({ q: term, recent }),
    ]) {
      const response = await page.request.get(
        `/api/admin/crm/search?${params}`,
        { headers },
      );

      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({
        groups: [
          {
            kind: "people",
            records: [reversed, archived].map((id) => ({
              id,
              lifecycleStatus: "archived",
              isRecent: true,
            })),
          },
        ],
      });
    }
  } finally {
    await withOwner(owner, (db) =>
      db.query(
        "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
        [DEMO, [...ids, survivor, withheld]],
      ),
    );
  }
});
