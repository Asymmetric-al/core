import { randomUUID } from "node:crypto";
import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  SECOND,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import { trackDocumentLoads } from "./helpers/tenant-address";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";

const routes = [
  ["All records", "/crm"],
  ["People", "/crm/people"],
  ["Churches", "/crm/churches"],
  ["Organizations", "/crm/organizations"],
  ["Households", "/crm/households"],
] as const;

const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Search CRM records" });

const list = (page: Page) =>
  page.getByRole("region", { name: "CRM records", exact: true });

const navigation = (page: Page) =>
  page.getByRole("navigation", { name: "CRM lists" });

const filters = (page: Page) =>
  page.getByRole("button", { name: "Filters", exact: true });

const owner = async (page: Page) =>
  await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

function localStack() {
  const env = readAuthMailEnv();

  if (!env?.dbUrl) {
    throw new Error("CRM list journeys require the local database.");
  }

  return env;
}

async function chooseList(page: Page, name: string) {
  await navigation(page).getByRole("link", { name, exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name, exact: true }),
  ).toBeVisible();
  await expect(
    navigation(page).getByRole("link", { name, exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(list(page).getByText(/^\d+\+? records?$/)).toBeVisible();
}

test.describe("CRM lists on the caller’s session", () => {
  test.beforeAll(async ({ baseURL }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Only staff use these lists.",
    );

    if (!baseURL) {
      throw new Error("Missing admin address.");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      ...routes.map(([, path]) => `/${DEMO}${path}`),
      "/api/admin/crm/parties",
      "/api/admin/crm/parties/facets",
    ]);
  });

  test.beforeEach(async ({ context }) => {
    await hideNextDevOverlay(context);
  });

  async function checkHouseholdSearch(page: Page) {
    await owner(page);
    const views = Promise.withResolvers<boolean>();
    await page.route(
      "**/api/admin/crm/table-preferences/views?*",
      async (route) => {
        await views.promise;
        await route.continue();
      },
    );

    const box = search(page);

    const top = () =>
      box.evaluate((input) => input.getBoundingClientRect().top);

    let loadingTop: number;

    try {
      await page.goto(`/${DEMO}/crm/households`);
      await expect(page.getByText("Loading views…")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      loadingTop = await top();
    } finally {
      views.resolve(true);
    }

    await expect(
      page.getByRole("group", { name: "Saved views" }),
    ).toBeVisible();
    await expect(list(page).getByText(/^\d+ records?$/)).toBeVisible();
    expect.soft(await top()).toBeCloseTo(loadingTop, 0);

    const space = await box.evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input);
      const text = document.createElement("span");
      text.style.font = getComputedStyle(input, "::placeholder").font;
      text.style.whiteSpace = "pre";
      text.textContent = input.placeholder;
      document.body.append(text);
      const width = text.getBoundingClientRect().width;
      text.remove();

      return (
        input.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight) -
        width
      );
    });

    expect(space).toBeGreaterThanOrEqual(0);
  }

  test("keeps the household search in place and its prompt readable while views load", async ({
    page,
  }) => {
    expect(
      await page.evaluate(() => matchMedia("(pointer: fine)").matches),
    ).toBe(true);
    await checkHouseholdSearch(page);
  });

  test.describe("on a touch screen", () => {
    test.use({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
    });

    test("keeps the household search in place and its prompt readable while views load", async ({
      page,
    }) => {
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      await checkHouseholdSearch(page);
    });
  });

  test("keeps the navigation mounted, opens the donor drawer on every route and preserves the list", async ({
    page,
  }) => {
    await owner(page);
    await page.goto(`/${DEMO}/crm?view=board&status=old`);
    await expect(search(page)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /board by status/i }),
    ).toHaveCount(0);
    const mounted = await navigation(page).evaluateHandle((node) => node);

    const sameNavigation = async () =>
      await navigation(page).evaluate(
        (node, before) => node === before,
        mounted,
      );

    const documents = trackDocumentLoads(page);
    let donor = "";

    for (const [name, path] of routes.slice(0, 4)) {
      await chooseList(page, name);
      expect(await sameNavigation()).toBe(true);
      await expect(page).toHaveURL((url) => url.pathname === `/${DEMO}${path}`);
      const records = list(page);
      await expect(
        records.getByRole("columnheader", { name: /Name/ }),
      ).toHaveAttribute("aria-sort", "ascending");

      const opener = records.locator("button[data-grid-row-primary]").first();
      await opener.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: "Close CRM record details" }),
      ).toBeVisible();
      await expect(page).toHaveURL((url) => url.searchParams.has("donor"));
      donor = new URL(page.url()).searchParams.get("donor") ?? "";
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(page).toHaveURL((url) => !url.searchParams.has("donor"));
    }

    await chooseList(page, "Households");
    await expect(
      page.getByText("Search households by name.", { exact: true }),
    ).toBeVisible();
    await expect(search(page)).toHaveAttribute("placeholder", "Household name");
    expect(await sameNavigation()).toBe(true);
    await expect(
      list(page)
        .getByRole("link", { name: /Show relationships/ })
        .first(),
    ).toHaveAttribute(
      "href",
      new RegExp(`^/${DEMO}/crm/relationships[?]party=`),
    );
    expect(documents).toEqual([]);
    expect(donor).toBeTruthy();
    await page.goto(`/${DEMO}/crm/households?donor=${donor}`);
    await expect(
      page.getByRole("button", { name: "Close CRM record details" }),
    ).toBeVisible();
  });

  test("shares a filtered, sorted page with another staff member, goes back and switches organization", async ({
    page,
    browser,
    baseURL,
  }) => {
    const env = localStack();

    const person = await createPerson(
      env,
      "crm-list-staff",
      [DEMO, SECOND].map((tenantId) => ({
        tenantId,
        role: "staff" as const,
        staffRole: "development" as const,
        admin: false,
      })),
    );

    const colleague = await browser.newPage({ baseURL });
    const token = randomUUID().slice(0, 8);
    const term = `Smith, Jr. (Bob) 100% ${token}`;
    const tag = `New, (100%) ${token}`;
    const ids = Array.from({ length: 65 }, () => randomUUID());

    try {
      await withOwner(env, (db) =>
        db.query(
          `insert into public.parties(id,tenant_id,display_name,party_kind,party_kind_source,tags)
       select id,$1,$2::text||' '||lpad(n::text,2,'0'),'person','staff',array[$3::text] from unnest($4::uuid[]) with ordinality as f(id,n)`,
          [DEMO, term, tag, ids],
        ),
      );
      await owner(page);
      await page.goto(`/${DEMO}/crm/people`);
      await search(page).fill(term);
      await expect(page).toHaveURL((url) => url.searchParams.get("q") === term);
      await filters(page).click();
      await page
        .getByRole("group", { name: "Tags", exact: true })
        .getByText(tag, { exact: true })
        .click();
      await filters(page).click();
      const chip = page.getByRole("button", { name: `Remove Tags: ${tag}` });
      await expect(chip).toBeVisible();
      const header = list(page).getByRole("columnheader", { name: /Name/ });
      await header.getByRole("button").first().click();
      await expect(header).toHaveAttribute("aria-sort", "descending");
      await expect(
        list(page).getByText(`${term} 65`, { exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(header).toHaveAttribute("aria-sort", "ascending");
      await page.goForward();
      await expect(header).toHaveAttribute("aria-sort", "descending");
      await page.reload();
      await expect(chip).toBeVisible();
      await expect(search(page)).toHaveValue(term);
      const primary = list(page).locator("[data-grid-row-primary]").first();
      await primary.focus();
      await page.keyboard.press("Control+End");
      await expect(
        list(page).getByText("65 records", { exact: true }),
      ).toBeVisible();
      await list(page)
        .locator("[data-grid-row-primary]")
        .last()
        .press("Control+End");
      await expect(
        list(page).getByText(`${term} 01`, { exact: true }),
      ).toBeAttached();
      await list(page)
        .getByText(`${term} 01`, { exact: true })
        .scrollIntoViewIfNeeded();
      await expect(page).toHaveURL((url) =>
        Boolean(url.searchParams.get("after")),
      );
      const shared = page.url();
      await signIn(colleague, person.email, person.password);
      await colleague.goto(shared);
      await expect(search(colleague)).toHaveValue(term);
      await expect(
        colleague.getByRole("button", { name: `Remove Tags: ${tag}` }),
      ).toBeVisible();
      await expect(
        list(colleague).getByText(`${term} 15`, { exact: true }),
      ).toBeVisible();
      await expect(
        list(colleague).getByText(`${term} 65`, { exact: true }),
      ).toHaveCount(0);
      await colleague
        .getByRole("button", { name: "Show earlier records" })
        .click();
      await expect(
        list(colleague).getByText(`${term} 65`, { exact: true }),
      ).toBeVisible();
      await colleague.addInitScript((marker) => {
        new MutationObserver(() => {
          if (document.body?.textContent?.includes(marker)) {
            document.documentElement.dataset.stale = "true";
          }
        }).observe(document, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }, term);
      await colleague.goto(`/${SECOND}/crm/people`);
      await expect(
        list(colleague).getByText(/^\d+\+? records?$/),
      ).toBeVisible();
      await expect(colleague.locator("html")).not.toHaveAttribute(
        "data-stale",
        "true",
      );
      await expect(colleague.getByText(term)).toHaveCount(0);
    } finally {
      await colleague.close();
      await withOwner(env, (db) =>
        db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        ),
      );
      await deletePerson(env, person);
    }
  });

  test("keeps the space during a pause and sends one request and history entry for a typed date", async ({
    page,
  }) => {
    await owner(page);
    await page.goto(`/${DEMO}/crm`);
    await expect(
      list(page).locator("[data-grid-row-primary]").first(),
    ).toBeVisible();
    await search(page).fill("Jordan ");
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("q") === "Jordan",
    );
    await expect(search(page)).toHaveValue("Jordan ");
    await search(page).pressSequentially("Hale");
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("q") === "Jordan Hale",
    );
    await filters(page).click();

    const dates: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      const filter = url.searchParams.get("filter");

      if (
        url.pathname === "/api/admin/crm/parties" &&
        filter?.includes("createdAt")
      ) {
        dates.push(filter);
      }
    });

    const history = await page.evaluate(() => window.history.length);
    const date = page.getByLabel("Created after", { exact: true });
    await date.click();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("01022026", { delay: 150 });
    await expect(date).toHaveValue("2026-01-02");
    await expect(
      page.getByRole("button", { name: "Remove Created after Jan 2, 2026" }),
    ).toBeVisible();
    await expect(page).toHaveURL((url) =>
      Boolean(url.searchParams.get("filter")?.includes("2026-01-02")),
    );
    await expect.poll(() => dates.length).toBe(1);
    expect(dates[0]).toContain("2026-01-02");
    expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  });

  test("waits at twenty pages, then moves one window forward and one page back at a time", async ({
    page,
  }) => {
    test.setTimeout(600_000);
    const env = localStack();
    const term = `Window ${randomUUID().slice(0, 8)}`;
    const ids = Array.from({ length: 1051 }, () => randomUUID());

    const filter = JSON.stringify({
      and: [{ field: "tags", op: "any", value: [term] }],
    });

    const records = list(page);
    const primary = records.locator("[data-grid-row-primary]");

    const earlier = records.getByRole("button", {
      name: "Show earlier records",
    });

    const next = records.getByRole("button", { name: "Show the next records" });

    const firstVisible = () =>
      records.getByRole("table").evaluate((table) => {
        const top =
          table.querySelector("thead")?.getBoundingClientRect().bottom ?? 0;

        return [...table.querySelectorAll("[data-grid-row-primary]")]
          .find((row) => row.getBoundingClientRect().bottom > top)
          ?.getAttribute("title");
      });

    const partyRequest = (request: { url: () => string }) =>
      new URL(request.url()).pathname === "/api/admin/crm/parties";

    try {
      await withOwner(env, (db) =>
        db.query(
          `insert into public.parties(id,tenant_id,display_name,party_kind,party_kind_source,tags)
         select id,$1,$2::text||' '||lpad(n::text,4,'0'),'person','staff',array[$2::text] from unnest($3::uuid[]) with ordinality as f(id,n)`,
          [DEMO, term, ids],
        ),
      );
      await owner(page);
      let requests = 0;
      page.on("request", (request) => {
        if (partyRequest(request)) {
          requests += 1;
        }
      });
      await page.goto(`/${DEMO}/crm?filter=${encodeURIComponent(filter)}`);
      await expect(primary.first()).toHaveAttribute("title", `${term} 0001`);

      for (let count = 50; count <= 1000; count += 50) {
        await expect(
          records.getByText(`${count.toLocaleString("en-US")}+ records`, {
            exact: true,
          }),
        ).toBeVisible();
        await primary.last().press("Control+End");
      }

      await expect(records.getByText("1,000 records shown")).toBeVisible();
      await expect(next).toBeVisible();
      await expect(primary.last()).toHaveAttribute("title", `${term} 1000`);
      await expect(primary.last()).toBeInViewport();
      const before = await firstVisible();
      expect(before).toContain(term);
      await expect(
        page.waitForRequest(partyRequest, { timeout: 3000 }),
      ).rejects.toThrow(/Timeout/);
      expect(await firstVisible()).toBe(before);
      expect(requests).toBe(20);
      const previous = page.url();

      await next.click();
      await expect(primary.first()).toHaveAttribute("title", `${term} 1001`);
      await expect(primary.first()).toBeFocused();
      await expect(page).toHaveURL(
        (url) => url.href !== previous && url.searchParams.has("after"),
      );
      const shared = page.url();
      await earlier.click();
      await expect(primary.first()).toHaveAttribute("title", `${term} 0951`);
      await expect(primary.first()).toBeFocused();
      await earlier.click();
      await expect(primary.first()).toHaveAttribute("title", `${term} 0901`);
      await expect(primary.first()).toBeFocused();
      await expect(page).toHaveURL(
        (url) => url.href !== shared && url.href !== previous,
      );
      await page.goBack();
      await expect(page).toHaveURL(previous);
      await expect(primary.first()).toHaveAttribute("title", `${term} 0951`);
      await page.goto(shared);
      await page.reload();
      await expect(primary.first()).toHaveAttribute("title", `${term} 1001`);
      await earlier.click();
      await expect(primary.first()).toHaveAttribute("title", `${term} 0001`);
      await expect(primary.first()).toBeFocused();
      await expect(page).toHaveURL((url) => !url.searchParams.has("after"));
    } finally {
      await withOwner(env, (db) =>
        db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        ),
      );
    }
  });

  test("a person without CRM access cannot open the list or fetch its records", async ({
    page,
  }) => {
    const env = localStack();

    const person = await createPerson(env, "crm-list-missionary", [
      { role: "missionary", tenantId: DEMO },
    ]);

    try {
      await signIn(page, person.email, person.password);
      await page.goto(`/${DEMO}/crm/people`);
      await expect(page).toHaveURL(/\/no-access/);
      await expect(list(page)).toHaveCount(0);

      const response = await page.request.get(
        "/api/admin/crm/parties?scope=people",
        {
          headers: {
            "x-asym-tenant": DEMO,
            "x-asym-assignment": person.rows[`${DEMO}:missionary`] ?? "",
          },
        },
      );

      expect(response.status()).toBe(401);
      expect(await response.json()).toMatchObject({ error: "Unauthorized" });
    } finally {
      await deletePerson(env, person);
    }
  });

  test("saves a list by keyboard, shares its filters and protects a draft after another tab deletes the view", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(360_000);
    const env = localStack();

    const staff = await createPerson(
      env,
      "crm-view",
      [DEMO, SECOND].map((tenantId) => ({
        tenantId,
        role: "staff" as const,
        staffRole: "development" as const,
        admin: false,
      })),
    );

    const colleague = await browser.newPage({ baseURL });
    const other = await page.context().newPage();
    const title = `My area ${randomUUID().slice(0, 8)}`;
    const draft = `${title} copy`;

    try {
      await signIn(page, staff.email, staff.password);
      await page.goto(`/${DEMO}/crm/people`);
      const trigger = page.getByRole("button", { name: /List views/ });
      await expect(trigger).toHaveText("Active people");
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("menuitem", { name: /Use for everyone/ }),
      ).toHaveCount(0);
      await page
        .getByRole("menuitemradio", { name: "Recently changed" })
        .press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(
        list(page).getByRole("columnheader", { name: /Updated/ }),
      ).toHaveAttribute("aria-sort", "descending");

      const updatedSort = list(page)
        .getByRole("columnheader", { name: /Updated/ })
        .getByRole("button")
        .first();

      await expect(updatedSort).toBeEnabled();
      await updatedSort.press("Enter");
      await expect(page.getByText("Changed", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Clear filters", exact: true }),
      ).toHaveCount(0);
      await page
        .getByRole("button", { name: "Save as new", exact: true })
        .press("Enter");
      await expect(
        page.getByRole("textbox", { name: "View name" }),
      ).toBeFocused();
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      await expect(trigger).toHaveText(title);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get("sort") === "lastTouchAt:asc" &&
          Boolean(url.searchParams.get("filter")),
      );
      const link = page.url();
      await page.reload();
      await expect(trigger).toHaveText(title);
      await expect(
        list(page).getByRole("columnheader", { name: /Updated/ }),
      ).toHaveAttribute("aria-sort", "ascending");
      await owner(colleague);
      await colleague.goto(link);
      await expect(colleague.getByText(/filters from the link/i)).toBeVisible();
      await expect(
        list(colleague).getByRole("columnheader", { name: /Updated/ }),
      ).toHaveAttribute("aria-sort", "ascending");
      await colleague.getByRole("button", { name: /List views/ }).click();
      await expect(colleague.getByText(title)).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 900 });
      await trigger.click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const input = page.getByRole("textbox", { name: "View name" });
      await input.fill(draft);
      await other.goto(link);
      await other.getByRole("button", { name: `List views: ${title}` }).click();
      await other.getByRole("menuitem", { name: "Delete" }).click();
      await other.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(
        other.getByRole("button", { name: /List views/ }),
      ).toHaveText("Active people");
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(
        page.getByText(
          "This view is private or was deleted. Showing the filters from the link.",
        ),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Save as new", exact: true })
        .click();
      await page.getByRole("textbox", { name: "View name" }).fill(draft);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(trigger).toHaveText(draft);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      await page.goto(link);
      await expect(page.getByText(/private or was deleted/i)).toBeVisible();
      await expect(trigger).toHaveText("Active people");
      await page.goto(`/${SECOND}/crm/people`);
      await expect(trigger).toHaveText("Active people");
      await trigger.click();
      await expect(page.getByText(draft)).toHaveCount(0);
    } finally {
      await other.close();
      await colleague.close();
      await deletePerson(env, staff);
    }
  });

  test("respects a personal choice over the organization's choice", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(360_000);
    const env = localStack();

    const staff = await createPerson(env, "crm-default", [
      { tenantId: DEMO, role: "staff", staffRole: "development", admin: false },
    ]);

    const colleague = await browser.newPage({ baseURL });
    const url = `/${DEMO}/crm/churches`;
    const trigger = colleague.getByRole("button", { name: /List views/ });
    const admin = page.getByRole("button", { name: /List views/ });

    try {
      await owner(page);
      await page.goto(url);
      await admin.click();
      await page
        .getByRole("menuitemradio", { name: "Recently changed" })
        .click();
      await expect(admin).toHaveText("Recently changed");
      await admin.click();
      await page.getByRole("menuitem", { name: /Use for everyone/ }).click();
      await expect(
        page.getByRole("status").filter({ hasText: /organization default/i }),
      ).toBeVisible();

      try {
        await signIn(colleague, staff.email, staff.password);
        await colleague.goto(url);
        await expect(trigger).toHaveText("Recently changed");
        await trigger.click();
        await expect(
          colleague.getByText("Chosen for the organization"),
        ).toBeVisible();
        await colleague
          .getByRole("menuitemradio", { name: "Active churches" })
          .click();
        await expect(trigger).toHaveText("Active churches");
        await trigger.click();
        await colleague
          .getByRole("menuitem", { name: "Make my default" })
          .click();
        await expect(
          colleague.getByRole("status").filter({ hasText: /your default/i }),
        ).toBeVisible();
        await colleague.goto(url);
        await expect(trigger).toHaveText("Active churches");
      } finally {
        await admin.click();
        await page
          .getByRole("menuitem", { name: "Clear organization default" })
          .click();
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: /organization default cleared/i }),
        ).toBeVisible();
      }
    } finally {
      await colleague.close();
      await deletePerson(env, staff);
    }
  });

  test("keeps column differences across widths, opens saved views cleanly and omits Table columns on phone", async ({
    page,
  }) => {
    const env = localStack();

    const staff = await createPerson(env, "column-views", [
      { tenantId: DEMO, role: "staff", staffRole: "development", admin: false },
    ]);

    const trigger = page.getByRole("button", { name: /List views/ });
    const title = `My list ${randomUUID().slice(0, 8)}`;
    const renamed = `${title} for Tuesday`;

    const togglePhone = async () => {
      await page.getByRole("button", { name: "Columns", exact: true }).click();
      await page
        .getByRole("menuitemcheckbox", { name: "Phone", exact: true })
        .click();
      await page.keyboard.press("Escape");
    };

    try {
      await page.setViewportSize({ width: 820, height: 900 });
      await signIn(page, staff.email, staff.password);
      await page.goto(`/${DEMO}/crm/people`);
      await expect(trigger).toHaveText("Active people");

      await togglePhone();
      await expect(page.getByText("Changed", { exact: true })).toBeVisible();
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("columns") === "phone",
      );
      await togglePhone();
      await expect(page.getByText("Changed", { exact: true })).toHaveCount(0);
      await expect(page).toHaveURL((url) => !url.searchParams.has("columns"));

      await togglePhone();
      await page
        .getByRole("button", { name: "Save as new", exact: true })
        .click();
      await page.getByRole("textbox", { name: "View name" }).fill(title);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(trigger).toHaveText(title);
      await page.reload();
      await expect(trigger).toHaveText(title);
      await expect(page.getByText("Changed", { exact: true })).toHaveCount(0);

      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(
        list(page).getByRole("columnheader", { name: /Phone/ }),
      ).toBeVisible();
      await expect(
        list(page).getByRole("columnheader", { name: /Email/ }),
      ).toBeVisible();

      await page.setViewportSize({ width: 390, height: 900 });
      await expect(
        page.getByRole("button", { name: "Table columns" }),
      ).toHaveCount(0);
      await trigger.click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await page.getByRole("textbox", { name: "View name" }).fill(renamed);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Rename", exact: true })
        .click();
      await expect(trigger).toHaveText(renamed);

      await page.setViewportSize({ width: 1440, height: 900 });
      await togglePhone();
      await expect(page.getByText("Changed", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByText("View saved.", { exact: true }),
      ).toBeVisible();
      await page.reload();
      await expect(trigger).toHaveText(renamed);
      await expect(
        list(page).getByRole("columnheader", { name: /Phone/ }),
      ).toHaveCount(0);

      const viewsRequested = Promise.withResolvers<boolean>();
      const delayedViews = Promise.withResolvers<boolean>();
      let heldPeopleViews = false;

      await page.route(
        "**/api/admin/crm/table-preferences/views?*",
        async (route) => {
          if (
            !heldPeopleViews &&
            route.request().url().includes("tableId=crm.people")
          ) {
            heldPeopleViews = true;
            viewsRequested.resolve(true);
            await delayedViews.promise;
          }

          await route.continue();
        },
      );

      try {
        await page.goto(`/${DEMO}/crm/people`);
        await viewsRequested.promise;
        await navigation(page)
          .getByRole("link", { name: "Churches", exact: true })
          .click();
        delayedViews.resolve(true);
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: "Churches",
            exact: true,
          }),
        ).toBeVisible();
        await expect(page).toHaveURL(
          (url) => url.pathname === `/${DEMO}/crm/churches`,
        );
      } finally {
        delayedViews.resolve(true);
        await page.unroute("**/api/admin/crm/table-preferences/views?*");
      }
    } finally {
      await deletePerson(env, staff);
    }
  });

  test("CRM accessibility on each route, desktop table, tablet and phone cards", async ({
    page,
  }) => {
    test.setTimeout(720_000);
    await owner(page);
    await page.goto(`/${DEMO}/crm`);

    for (const [name] of routes) {
      await chooseList(page, name);
      await expect(
        page.getByRole("button", { name: /List views/ }),
      ).toBeVisible();

      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(
          list(page).getByRole(width === 390 ? "list" : "table"),
        ).toBeVisible();
        await expect(
          list(page).locator("[data-grid-row-primary]").first(),
        ).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }

      await filters(page).click();

      for (const [width, theme] of [
        [1440, "light"],
        [390, "light"],
        [1440, "dark"],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate(
          (dark) => document.documentElement.classList.toggle("dark", dark),
          theme === "dark",
        );
        await expect(
          list(page).getByRole(width === 390 ? "list" : "table"),
        ).toBeVisible();

        const { violations } = await new AxeBuilder({ page })
          .include("main")
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();

        expect(
          violations.map((v) => ({
            id: v.id,
            targets: v.nodes.map((n) => n.target),
          })),
          `${name} at ${width}px in ${theme} mode`,
        ).toEqual([]);
      }

      await page.emulateMedia({ colorScheme: "light" });
      await page.evaluate(() =>
        document.documentElement.classList.remove("dark"),
      );
      await filters(page).click();
    }
  });
});
