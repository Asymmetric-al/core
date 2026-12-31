import { randomUUID } from "node:crypto";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import {
  createPerson,
  deletePerson,
  DEMO,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";

const DEMO_PAIR_CASEY = "a6060000-0000-0000-0000-0000000000c1";
const DEMO_PAIR_REESE = "a6060000-0000-0000-0000-0000000000c2";
const UNKNOWN_PAIR_ID = "00000000-0000-4000-8000-000000000000";

const RAW_SIGNAL_KEYS = [
  "people_search",
  "people_import",
  "name_phone",
  "same_mailbox",
  "first_name_differs",
  "account_claim_other_party",
];

const donorDetailWarningsSchema = z.object({
  duplicateWarnings: z.array(
    z.object({
      id: z.string(),
      candidateId: z.string(),
      candidateLabel: z.string(),
      reason: z.string(),
    }),
  ),
  duplicateWarningsTruncated: z.boolean(),
});

const navigation = (page: Page) =>
  page.getByRole("navigation", { name: "CRM lists" });

const owner = async (page: Page) =>
  await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

function localStack() {
  const env = readAuthMailEnv();

  if (!env?.dbUrl) {
    throw new Error("CRM duplicate journeys require the local database.");
  }

  return env;
}

test.describe("CRM duplicate comparison on the caller’s session", () => {
  test.beforeAll(async ({ baseURL }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Only staff compare duplicates.",
    );

    if (!baseURL) {
      throw new Error("Missing admin address.");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/crm`,
      `/${DEMO}/crm/duplicates`,
      `/${DEMO}/crm/duplicates/${DEMO_PAIR_CASEY}`,
      "/api/admin/crm/duplicates",
    ]);
  });

  test.beforeEach(async ({ context }) => {
    await hideNextDevOverlay(context);
  });

  test("navigates from CRM, shows real reasons for both demo pairs, compares side by side without mutations, and shows neutral 404", async ({
    page,
  }) => {
    const env = localStack();

    const beforeCount = await withOwner(env, async (db) => {
      const result = await db.query<{ count: string }>(
        "select count(*)::text as count from public.donor_merge_candidates where tenant_id = $1 and status = 'open'",
        [DEMO],
      );

      return Number(result.rows[0]?.count ?? 0);
    });

    await owner(page);
    await page.goto(`/${DEMO}/crm`);

    const navLinks = await navigation(page).getByRole("link").allTextContents();

    const trimmedNav = navLinks.map((text) => text.trim());
    const relIndex = trimmedNav.indexOf("Relationships");
    expect(relIndex).toBeGreaterThan(-1);
    expect(trimmedNav[relIndex + 1]).toBe("Duplicates");

    await navigation(page)
      .getByRole("link", { name: "Duplicates", exact: true })
      .click();

    await expect(
      page.getByRole("heading", { level: 1, name: "Possible duplicates" }),
    ).toBeVisible();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/${DEMO}/crm/duplicates` &&
        url.searchParams.get("confidence") === "all",
    );

    const listRegion = page.getByRole("region", {
      name: "Possible duplicate pairs",
    });

    await expect(
      listRegion.getByText("Casey Brooks", { exact: true }),
    ).toBeVisible();
    await expect(
      listRegion.getByText("Casey J. Brooks", { exact: true }),
    ).toBeVisible();
    await expect(
      listRegion.getByText("Reese Carter Church", { exact: true }),
    ).toBeVisible();
    await expect(listRegion.getByText("Same name and phone")).toHaveCount(2);
    await expect(listRegion.getByText("Other reason")).toHaveCount(0);

    const listHtml = await listRegion.innerHTML();

    for (const rawKey of RAW_SIGNAL_KEYS) {
      expect(listHtml).not.toContain(rawKey);
    }

    await page.getByRole("button", { name: "Search now" }).click();
    await expect(
      page
        .locator("main")
        .getByText(
          /Duplicate search is currently turned off\.|No new possible duplicates found|Found \d+ possible duplicate|already running/,
        ),
    ).toBeVisible();

    await listRegion
      .getByRole("link", { name: /Compare Casey Brooks and Casey J\. Brooks/ })
      .click();

    await expect(page).toHaveURL(
      (url) => url.pathname === `/${DEMO}/crm/duplicates/${DEMO_PAIR_CASEY}`,
    );
    await expect(
      navigation(page).getByRole("link", { name: "Duplicates", exact: true }),
    ).toHaveAttribute("aria-current", "page");

    await expect(
      page.getByText("This page only compares. Nothing is changed here."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /merge/i })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /not a duplicate/i }),
    ).toHaveCount(0);

    const onlyDiff = page.getByRole("switch", { name: "Only differences" });
    await expect(onlyDiff).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("grid")).toHaveCount(1);
    await expect(page.getByText("Differs").first()).toBeVisible();
    await expect(
      page.getByText("Same name and phone").filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      page.getByText("Other reason").filter({ visible: true }),
    ).toHaveCount(0);

    await expect(
      page.getByText(/\d+ fields? (?:is|are) the same or not filled in\./),
    ).toBeVisible();

    const showAllBtn = page.getByRole("button", { name: "Show all fields" });
    await expect(showAllBtn).toBeVisible();
    await showAllBtn.click();
    await expect(onlyDiff).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("grid")).toHaveCount(1);

    await expect(
      page.getByRole("rowheader", { name: /Number of gifts/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("rowheader", { name: /First gift/i }),
    ).toHaveCount(0);
    await expect(
      page.getByText("The date of the first gift isn't shown yet."),
    ).toBeVisible();

    const compareHtml = await page.locator("main").innerHTML();
    expect(compareHtml).not.toMatch(/giving readers|current reader/i);

    for (const rawKey of RAW_SIGNAL_KEYS) {
      expect(compareHtml).not.toContain(rawKey);
    }

    await expect(
      page.getByRole("link", { name: /View relationships/i }).first(),
    ).toHaveAttribute(
      "href",
      new RegExp(`^/${DEMO}/crm/relationships\\?party=`),
    );

    await page.goto(`/${DEMO}/crm/duplicates/${DEMO_PAIR_REESE}`);
    await expect(
      page.getByText("Same name and phone").filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      page.getByText("Other reason").filter({ visible: true }),
    ).toHaveCount(0);

    await page.goto(`/${DEMO}/crm/duplicates/${UNKNOWN_PAIR_ID}`);
    await expect(
      page.getByText("This possible duplicate pair isn't available."),
    ).toBeVisible();

    const afterCount = await withOwner(env, async (db) => {
      const result = await db.query<{ count: string }>(
        "select count(*)::text as count from public.donor_merge_candidates where tenant_id = $1 and status = 'open'",
        [DEMO],
      );

      return Number(result.rows[0]?.count ?? 0);
    });

    expect(afterCount).toBe(beforeCount);
  });

  test("keyboard navigation keeps focused fields clear of the sticky header at 390px and passes accessibility at 390, 820, and 1440px", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await owner(page);
    await page.goto(`/${DEMO}/crm/duplicates`);
    await expect(
      page.getByRole("region", { name: "Possible duplicate pairs" }),
    ).toBeVisible();

    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      const { violations } = await new AxeBuilder({ page })
        .include("main")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(
        violations.map((v) => ({
          id: v.id,
          targets: v.nodes.map((n) => n.target),
        })),
        `list ${width}px`,
      ).toEqual([]);
    }

    await page.goto(`/${DEMO}/crm/duplicates/${DEMO_PAIR_CASEY}`);
    await expect(
      page.getByRole("grid", { name: "Possible duplicate comparison" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Show all fields" }).click();
    await expect(
      page.getByRole("switch", { name: "Only differences" }),
    ).toHaveAttribute("aria-checked", "false");

    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      const smallTargets = await page.evaluate(() => {
        const main = document.querySelector("main");

        if (!main) {
          return [];
        }

        const results: { text: string; width: number; height: number }[] = [];

        for (const el of main.querySelectorAll<HTMLElement>(
          "a, button, [role='switch']",
        )) {
          const hitEl = el.matches("[role='switch']")
            ? (el.closest("label") ?? el)
            : el;

          const rect = hitEl.getBoundingClientRect();

          if (
            rect.width > 0 &&
            rect.height > 0 &&
            (rect.height < 24 || rect.width < 24)
          ) {
            results.push({
              text: hitEl.textContent?.trim() ?? "",
              width: rect.width,
              height: rect.height,
            });
          }
        }

        return results;
      });

      expect(smallTargets, `target sizes ${width}px`).toEqual([]);

      const { violations } = await new AxeBuilder({ page })
        .include("main")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(
        violations.map((v) => ({
          id: v.id,
          targets: v.nodes.map((n) => n.target),
        })),
        `comparison ${width}px`,
      ).toEqual([]);
    }

    await page.setViewportSize({ width: 390, height: 700 });

    const firstCell = page.locator(
      '[data-compare-cell][data-compare-row="0"][data-compare-col="0"]',
    );

    await firstCell.focus();

    const checkNotObscured = async (label: string) => {
      const geometry = await page.evaluate(() => {
        const active = document.activeElement;

        const header = document.querySelector<HTMLElement>(
          '[role="grid"][aria-label="Possible duplicate comparison"] [role="rowgroup"]',
        );

        if (!(active instanceof HTMLElement) || !header) {
          return null;
        }

        const activeRect = active.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();

        return {
          row: active.dataset.compareRow ?? null,
          col: active.dataset.compareCol ?? null,
          activeTop: activeRect.top,
          headerBottom: headerRect.bottom,
        };
      });

      expect(geometry, label).not.toBeNull();
      expect(geometry?.activeTop ?? -1, label).toBeGreaterThanOrEqual(
        (geometry?.headerBottom ?? 0) - 1,
      );
    };

    await checkNotObscured("initial row 0");
    await page.keyboard.press("ArrowRight");
    await checkNotObscured("ArrowRight to col 1");

    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press("ArrowDown");
      await checkNotObscured(`ArrowDown step ${step + 1}`);
    }

    await page.keyboard.press("End");
    await checkNotObscured("End to last row");
    await page.keyboard.press("ArrowLeft");
    await checkNotObscured("ArrowLeft at bottom");

    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press("ArrowUp");
      await checkNotObscured(`ArrowUp step ${step + 1}`);
    }

    await page.keyboard.press("Home");
    await checkNotObscured("Home back to top");

    await page.keyboard.press("Shift+ArrowDown");
    await expect(firstCell).toBeFocused();

    const relCell = page
      .locator("[data-compare-cell]")
      .filter({ has: page.getByRole("link", { name: /View relationships/i }) })
      .first();

    await relCell.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/${DEMO}/crm/relationships\\?party=`),
    );
  });

  test("handles case-folded names, Mobile-vs-Work shared phones, filtered empty state, Back history, and long/RTL wrapping with axe target-size", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const env = localStack();

    const casePairId = randomUUID();
    const longRtlPairId = randomUUID();
    const partyIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const donorIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

    const longName =
      "Alexandria-Bartholomew-Christopher-Montgomery-Wellington-Fitzgerald-Kensington-Longname";

    const rtlName =
      "عبدالرحمن بن محمد العبدالله الهاشمي القحطاني التميمي الشريف";

    try {
      await withOwner(env, async (db) => {
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, lifecycle_status)
           values
             ($1, $5, 'Maria Lopez', 'person', 'staff', 'active'),
             ($2, $5, 'MARIA   LOPEZ', 'person', 'staff', 'active'),
             ($3, $5, $6, 'person', 'staff', 'active'),
             ($4, $5, $7, 'person', 'staff', 'active')`,
          [
            partyIds[0],
            partyIds[1],
            partyIds[2],
            partyIds[3],
            DEMO,
            longName,
            rtlName,
          ],
        );

        await db.query(
          `insert into public.donors (id, tenant_id, party_id, name, type, status, email, phone, mobile, work_phone, website)
           values
             ($1, $5, $6, 'Maria Lopez', 'individual', 'active', 'maria-a@example.test', '555-900-1111', '(555) 234-5678', null, 'https://www.maria.example.org/'),
             ($2, $5, $7, 'MARIA   LOPEZ', 'individual', 'active', 'maria-b@example.test', null, null, '+1 555-234-5678', 'http://maria.example.org'),
             ($3, $5, $8, $10, 'individual', 'active', 'long@example.test', '+1-555-234-9000', null, null, null),
             ($4, $5, $9, $11, 'individual', 'active', 'rtl@example.test', '+1-555-234-9000', null, null, null)`,
          [
            donorIds[0],
            donorIds[1],
            donorIds[2],
            donorIds[3],
            DEMO,
            partyIds[0],
            partyIds[1],
            partyIds[2],
            partyIds[3],
            longName,
            rtlName,
          ],
        );

        await db.query(
          `insert into public.donor_merge_candidates
             (id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals)
           values
             ($1, $3, $4, $5, 'possible', 'open', '["people_search","same_name","same_phone"]'::jsonb),
             ($2, $3, $6, $7, 'possible', 'open', '["people_search","same_phone"]'::jsonb)`,
          [
            casePairId,
            longRtlPairId,
            DEMO,
            donorIds[0],
            donorIds[1],
            donorIds[2],
            donorIds[3],
          ],
        );
      });

      await owner(page);
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(`/${DEMO}/crm/duplicates`);
      await expect(
        page.getByRole("region", { name: "Possible duplicate pairs" }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Low", exact: true }).click();
      await expect(
        page.getByText("No pairs match these filters."),
      ).toBeVisible();
      await expect(page.getByText("No possible duplicates.")).toHaveCount(0);
      await page.getByRole("button", { name: "Clear filters" }).click();
      await expect(
        page.getByRole("region", { name: "Possible duplicate pairs" }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Possible", exact: true }).click();
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("confidence") === "possible",
      );

      await page.getByRole("button", { name: "People", exact: true }).click();
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get("confidence") === "possible" &&
          url.searchParams.get("kind") === "person",
      );

      await page.goBack();
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === `/${DEMO}/crm/duplicates` &&
          url.searchParams.get("confidence") === "possible" &&
          url.searchParams.get("kind") === null,
      );

      await page.getByRole("button", { name: "People", exact: true }).click();
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get("confidence") === "possible" &&
          url.searchParams.get("kind") === "person",
      );

      const mariaLink = page.getByRole("link", {
        name: /Compare Maria Lopez and MARIA\s+LOPEZ/,
      });

      await expect(mariaLink).toHaveAttribute(
        "href",
        `/${DEMO}/crm/duplicates/${casePairId}?confidence=possible&kind=person`,
      );
      await mariaLink.click();

      await expect(page).toHaveURL(
        (url) =>
          url.pathname === `/${DEMO}/crm/duplicates/${casePairId}` &&
          url.searchParams.get("confidence") === "possible" &&
          url.searchParams.get("kind") === "person",
      );

      const phoneRow = page
        .getByRole("rowheader", { name: /Phone numbers/i })
        .locator("xpath=..");

      await expect(phoneRow.getByText("One number in common")).toBeVisible();
      await expect(phoneRow.getByText("Mobile")).toBeVisible();
      await expect(phoneRow.getByText("Work")).toBeVisible();
      await expect(phoneRow.getByText("also in the other record")).toHaveCount(
        2,
      );

      await page.getByRole("button", { name: "Show all fields" }).click();

      const nameRow = page
        .getByRole("rowheader", { name: /^Name/i })
        .locator("xpath=..");

      await expect(
        nameRow.getByText("Same, written differently"),
      ).toBeVisible();

      const websiteRow = page
        .getByRole("rowheader", { name: /^Website/i })
        .locator("xpath=..");

      await expect(
        websiteRow.getByText("Same, written differently"),
      ).toBeVisible();

      await page
        .getByRole("link", { name: /Back to possible duplicates/i })
        .click();

      await expect(page).toHaveURL(
        (url) =>
          url.pathname === `/${DEMO}/crm/duplicates` &&
          url.searchParams.get("confidence") === "possible" &&
          url.searchParams.get("kind") === "person",
      );

      await page.goto(`/${DEMO}/crm/duplicates/${longRtlPairId}`);
      await expect(
        page.getByRole("grid", { name: "Possible duplicate comparison" }),
      ).toBeVisible();

      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
          `long/RTL horizontal overflow ${width}px`,
        ).toBeLessThanOrEqual(width);

        const headerClipped = await page.evaluate(() => {
          const spans = document.querySelectorAll<HTMLElement>(
            '[role="columnheader"] a span',
          );

          return [...spans].some((el) => el.scrollWidth > el.clientWidth + 1);
        });

        expect(headerClipped, `header wrap ${width}px`).toBe(false);

        const { violations } = await new AxeBuilder({ page })
          .include("main")
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();

        expect(
          violations.map((v) => ({
            id: v.id,
            targets: v.nodes.map((n) => n.target),
          })),
          `long/RTL axe ${width}px`,
        ).toEqual([]);
      }
    } finally {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.donor_merge_candidates where id = any($1::uuid[])",
          [[casePairId, longRtlPairId]],
        );
        await db.query(
          "delete from public.donors where tenant_id = $1 and id = any($2::uuid[])",
          [DEMO, donorIds],
        );
        await db.query(
          "delete from public.parties where tenant_id = $1 and id = any($2::uuid[])",
          [DEMO, partyIds],
        );
      });
    }
  });

  test("keeps the donor detail route duplicate warning cut unchanged by a hidden pair and refuses non-staff", async ({
    page,
    browser,
    baseURL,
  }) => {
    const env = localStack();
    const anchorPartyId = randomUUID();
    const anchorDonorId = randomUUID();
    const partyIds: string[] = [anchorPartyId];
    const donorIds: string[] = [anchorDonorId];

    const candidateIds = Array.from(
      { length: 12 },
      (_, index) =>
        `51400000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    );

    const hiddenCandidateId = candidateIds[9] ?? randomUUID();
    const eleventhVisibleCandidateId = candidateIds[11] ?? randomUUID();

    const missionary = await createPerson(env, "crm-dup-missionary", [
      { role: "missionary", tenantId: DEMO },
    ]);

    const nonStaffPage = await browser.newPage({ baseURL });

    try {
      await withOwner(env, async (db) => {
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, lifecycle_status)
           values ($1, $2, 'Cut Anchor Person', 'person', 'staff', 'active')`,
          [anchorPartyId, DEMO],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, name, type, status)
           values ($1, $2, $3, 'Cut Anchor Person', 'individual', 'active')`,
          [anchorDonorId, DEMO, anchorPartyId],
        );

        const visibleOrder = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11];

        for (const slot of visibleOrder) {
          const pId = randomUUID();
          const dId = randomUUID();
          partyIds.push(pId);
          donorIds.push(dId);

          await db.query(
            `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, lifecycle_status)
             values ($1, $2, $3, 'person', 'staff', 'active')`,
            [pId, DEMO, `Visible Cut ${slot}`],
          );
          await db.query(
            `insert into public.donors (id, tenant_id, party_id, name, type, status)
             values ($1, $2, $3, $4, 'individual', 'active')`,
            [dId, DEMO, pId, `Visible Cut ${slot}`],
          );
          await db.query(
            `insert into public.donor_merge_candidates
               (id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at)
             values ($1, $2, $3, $4, 'possible', 'open', '["same_phone"]'::jsonb,
               '2030-01-01'::timestamptz - $5::integer * interval '1 second')`,
            [candidateIds[slot], DEMO, anchorDonorId, dId, slot],
          );
        }

        const hiddenPartyId = randomUUID();
        const hiddenDonorId = randomUUID();
        partyIds.push(hiddenPartyId);
        donorIds.push(hiddenDonorId);

        await db.query(
          `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, lifecycle_status, security_level, public_alias)
           values ($1, $2, 'Protected Cut Person', 'person', 'staff', 'active', 'restricted', 'Field Cut Alias')`,
          [hiddenPartyId, DEMO],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, name, type, status)
           values ($1, $2, $3, 'Protected Cut Person', 'individual', 'active')`,
          [hiddenDonorId, DEMO, hiddenPartyId],
        );
        await db.query(
          `insert into public.donor_merge_candidates
             (id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at)
           values ($1, $2, $3, $4, 'possible', 'open', '["same_mailbox"]'::jsonb,
             '2030-01-01'::timestamptz - interval '9 seconds')`,
          [hiddenCandidateId, DEMO, anchorDonorId, hiddenDonorId],
        );
      });

      await owner(page);
      await page.goto(`/${DEMO}/crm/duplicates`);

      const readDetailWarnings = async () => {
        const res = await page.request.get(
          `/api/admin/crm/records/${anchorDonorId}`,
        );

        expect(res.status()).toBe(200);

        return donorDetailWarningsSchema.parse(await res.json());
      };

      const moreWithHidden = await readDetailWarnings();
      expect(moreWithHidden.duplicateWarnings).toHaveLength(10);
      expect(moreWithHidden.duplicateWarningsTruncated).toBe(true);
      expect(moreWithHidden.duplicateWarnings.map((entry) => entry.id)).toEqual(
        candidateIds.filter((id) => id !== hiddenCandidateId).slice(0, 10),
      );

      await withOwner(env, (db) =>
        db.query("delete from public.donor_merge_candidates where id = $1", [
          hiddenCandidateId,
        ]),
      );

      const moreWithoutHidden = await readDetailWarnings();
      expect(moreWithoutHidden).toEqual(moreWithHidden);

      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.donor_merge_candidates where id = $1",
          [eleventhVisibleCandidateId],
        );

        const hiddenDonorId = donorIds.at(-1);
        await db.query(
          `insert into public.donor_merge_candidates
             (id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at)
           values ($1, $2, $3, $4, 'possible', 'open', '["same_mailbox"]'::jsonb,
             '2030-01-01'::timestamptz - interval '9 seconds')`,
          [hiddenCandidateId, DEMO, anchorDonorId, hiddenDonorId],
        );
      });

      const exactTenWithHidden = await readDetailWarnings();
      expect(exactTenWithHidden.duplicateWarnings).toHaveLength(10);
      expect(exactTenWithHidden.duplicateWarningsTruncated).toBe(false);

      await signIn(nonStaffPage, missionary.email, missionary.password);
      await nonStaffPage.goto(`/${DEMO}/crm/duplicates`);
      await expect(nonStaffPage).toHaveURL(/\/no-access/);

      const refused = await nonStaffPage.request.get(
        "/api/admin/crm/duplicates",
        {
          headers: {
            "x-asym-tenant": DEMO,
            "x-asym-assignment": missionary.rows[`${DEMO}:missionary`] ?? "",
          },
        },
      );

      expect([401, 403]).toContain(refused.status());
    } finally {
      await nonStaffPage.close();
      await deletePerson(env, missionary);
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.donor_merge_candidates where id = any($1::uuid[])",
          [candidateIds],
        );
        await db.query(
          "delete from public.donors where tenant_id = $1 and id = any($2::uuid[])",
          [DEMO, donorIds],
        );
        await db.query(
          "delete from public.parties where tenant_id = $1 and id = any($2::uuid[])",
          [DEMO, partyIds],
        );
      });
    }
  });
});
