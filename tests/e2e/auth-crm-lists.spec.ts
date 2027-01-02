import { randomUUID } from "node:crypto";
import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForMotionToEnd } from "./helpers/overlay";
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
  ["Tasks", "/crm/tasks"],
] as const;

const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Search CRM records" });

const taskSearch = (page: Page) =>
  page.getByRole("searchbox", { name: "Search CRM tasks" });

const list = (page: Page) =>
  page.getByRole("region", { name: "CRM records", exact: true });

const taskList = (page: Page) =>
  page.getByRole("region", { name: "CRM tasks", exact: true });

const navigation = (page: Page) =>
  page.getByRole("navigation", { name: "CRM lists" });

const filters = (page: Page) =>
  page.getByRole("button", { name: "Filters", exact: true });

const notice = (page: Page, text: string) =>
  page
    .getByRole("region", { name: /^Notifications/ })
    .getByRole("listitem")
    .filter({ hasText: text });

const owner = async (page: Page) =>
  await signIn(page, SEEDED.owner.email, SEEDED_PASSWORD);

function localStack() {
  const env = readAuthMailEnv();

  if (!env?.dbUrl) {
    throw new Error("CRM list journeys require the local database.");
  }

  return env;
}

function routeRegion(page: Page, name: string) {
  return name === "Tasks" ? taskList(page) : list(page);
}

async function expectRouteRowVisible(
  page: Page,
  name: string,
  taskSummary: string,
) {
  const region = routeRegion(page, name);

  await expect(
    name === "Tasks"
      ? region.getByText(taskSummary, { exact: true })
      : region.locator("[data-grid-row-primary]").first(),
  ).toBeVisible();
}

async function chooseList(page: Page, name: string) {
  await navigation(page).getByRole("link", { name, exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name, exact: true }),
  ).toBeVisible();
  await expect(
    navigation(page).getByRole("link", { name, exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await expect(
    name === "Tasks"
      ? page.getByRole("button", { name: /List views: (My|All) tasks/ })
      : list(page).getByText(/^\d+\+? records?$/),
  ).toBeVisible();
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
      "/api/admin/crm/tasks",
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
    await chooseList(page, "Tasks");
    expect(await sameNavigation()).toBe(true);
    await expect(page).toHaveURL(
      (url) => url.pathname === `/${DEMO}/crm/tasks`,
    );
    await expect(taskSearch(page)).toBeVisible();
    await expect(page.getByRole("button", { name: /board/i })).toHaveCount(0);
    expect(documents).toEqual([]);
    expect(donor).toBeTruthy();
    await page.goto(`/${DEMO}/crm/households?donor=${donor}`);
    await expect(
      page.getByRole("button", { name: "Close CRM record details" }),
    ).toBeVisible();
  });

  test("shows the list kind on the record and opens the matching comparison", async ({
    page,
  }) => {
    await owner(page);

    for (const [suffix, name, label, status] of [
      ["005", "Reese Carter", "Church", "Active"],
      ["007", "Quinn Kim", "Person", "Deceased"],
      ["013", "Cameron Price", "Kind not known", "Active"],
      ["004", "Casey Brooks", "Person", "Active"],
    ] as const) {
      await page.goto(
        `/${DEMO}/crm?donor=30000000-0000-0000-0000-000000000${suffix}`,
      );
      const dialog = page.getByRole("dialog", { name });

      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(dialog.getByText(label, { exact: true })).toBeVisible();

        await expect(dialog.getByText(status, { exact: true })).toBeVisible();
        await expect(
          dialog.getByText("Individual", { exact: true }),
        ).toHaveCount(0);
        await page.screenshot({
          path: test.info().outputPath(`record-${suffix}-${width}.png`),
          animations: "disabled",
        });
      }
    }

    const warning = page.getByRole("link", {
      name: "Possible duplicate of Casey J. Brooks",
    });

    await warning.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      `/${DEMO}/crm/duplicates/a6060000-0000-0000-0000-0000000000c1`,
    );
    await expect(
      page.getByRole("switch", { name: "Only differences" }),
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

  test("shows My tasks and All tasks on /crm/tasks with shareable literal filters, role boundaries and organization isolation", async ({
    page,
    browser,
    baseURL,
  }) => {
    const env = localStack();

    const colleagueStaff = await createPerson(
      env,
      "crm-tasks-staff",
      [DEMO, SECOND].map((tenantId) => ({
        tenantId,
        role: "staff" as const,
        staffRole: "development" as const,
        admin: false,
      })),
    );

    const colleague = await browser.newPage({ baseURL });
    const token = randomUUID().slice(0, 8);
    const literalSummary = `Receipt 100% check (batch, #42) ${token}`;
    const unassignedSummary = `Unassigned gift check ${token}`;
    const secondOrgSummary = `Second org task ${token}`;
    const taskMineId = randomUUID();
    const taskAllId = randomUUID();
    const taskSecondId = randomUUID();
    const itemMineId = randomUUID();
    const itemAllId = randomUUID();
    const itemSecondId = randomUUID();

    try {
      await withOwner(env, async (db) => {
        const ownerProfile = await db.query<{ id: string }>(
          `select p.id
             from public.profiles p
             join auth.users u on u.id = p.user_id
            where u.email = $1`,
          [SEEDED.owner.email],
        );

        const colleagueProfile = await db.query<{ id: string }>(
          `select id from public.profiles where user_id = $1`,
          [colleagueStaff.userId],
        );

        const ownerProfileId = ownerProfile.rows[0]?.id;
        const colleagueProfileId = colleagueProfile.rows[0]?.id;

        if (!ownerProfileId || !colleagueProfileId) {
          throw new Error("Missing seeded or test profile for CRM tasks test.");
        }

        await db.query(
          `insert into public.mission_control_tasks(id, tenant_id, title, description, source_module, issue_type, status, urgency, assignee_profile_id)
           values
             ($1, $2, $3, 'Internal secret evt_123', 'payments', 'payment_dispute', 'in_progress', 'critical', $4),
             ($5, $2, $6, 'Internal secret pi_456', 'receipts', 'receipt_failed', 'open', 'high', null),
             ($7, $8, $9, 'Internal secret acct_789', 'receipts', 'receipt_failed', 'open', 'critical', $10)`,
          [
            taskMineId,
            DEMO,
            literalSummary,
            ownerProfileId,
            taskAllId,
            unassignedSummary,
            taskSecondId,
            SECOND,
            secondOrgSummary,
            colleagueProfileId,
          ],
        );

        await db.query(
          `insert into public.mission_control_attention_items(id, tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, details)
           values
             ($1, $2, $3, $4, 'payment_dispute', 'critical', 'open', $5, '{"secret":"hidden"}'::jsonb),
             ($6, $2, $7, $8, 'receipt_failed', 'high', 'open', $9, '{"secret":"hidden"}'::jsonb),
             ($10, $11, $12, $13, 'receipt_failed', 'critical', 'open', $14, '{"secret":"hidden"}'::jsonb)`,
          [
            itemMineId,
            DEMO,
            taskMineId,
            `crm-tasks-e2e-mine-${token}`,
            literalSummary,
            itemAllId,
            taskAllId,
            `crm-tasks-e2e-all-${token}`,
            unassignedSummary,
            itemSecondId,
            SECOND,
            taskSecondId,
            `crm-tasks-e2e-second-${token}`,
            secondOrgSummary,
          ],
        );
      });

      await owner(page);
      await page.goto(`/${DEMO}/crm/tasks`);
      const viewButton = page.getByRole("button", { name: /List views:/ });
      await expect(viewButton).toHaveText("My tasks");
      await expect(
        taskList(page).getByText(literalSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(page).getByText(unassignedSummary, { exact: true }),
      ).toHaveCount(0);
      await expect(
        taskList(page).getByText(secondOrgSummary, { exact: true }),
      ).toHaveCount(0);
      await expect(
        taskList(page).getByRole("columnheader", { name: /Record/ }),
      ).toHaveCount(0);

      await viewButton.click();
      await page.getByRole("menuitemradio", { name: /All tasks/ }).click();
      await expect(viewButton).toHaveText("All tasks");
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("view") === "all",
      );
      await expect(
        taskList(page).getByText(literalSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(page).getByText(unassignedSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(page).getByText(secondOrgSummary, { exact: true }),
      ).toHaveCount(0);

      await taskSearch(page).fill(literalSummary);
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("q") === literalSummary,
      );
      await filters(page).click();
      await page
        .getByRole("group", { name: "Urgency", exact: true })
        .getByText("Critical", { exact: true })
        .click();
      await filters(page).click();
      await expect(
        page.getByRole("button", { name: "Remove Urgency: Critical" }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Columns", exact: true }).click();
      await page
        .getByRole("menuitemcheckbox", { name: "Record", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await expect(
        taskList(page).getByRole("columnheader", { name: /Record/ }),
      ).toBeVisible();
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("columns") === "party",
      );

      await page.reload();
      await expect(taskSearch(page)).toHaveValue(literalSummary);
      await expect(
        taskList(page).getByText(literalSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(page).getByRole("columnheader", { name: /Record/ }),
      ).toBeVisible();
      await expect(page.getByText("Internal secret")).toHaveCount(0);

      await signIn(colleague, colleagueStaff.email, colleagueStaff.password);
      await colleague.goto(`/${DEMO}/crm/tasks?view=all`);
      await expect(
        taskList(colleague).getByText(unassignedSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(colleague).getByText(literalSummary, { exact: true }),
      ).toHaveCount(0);
      await expect(
        taskList(colleague).getByText(secondOrgSummary, { exact: true }),
      ).toHaveCount(0);

      await colleague.goto(`/${SECOND}/crm/tasks`);
      await expect(
        taskList(colleague).getByText(secondOrgSummary, { exact: true }),
      ).toBeVisible();
      await expect(
        taskList(colleague).getByText(unassignedSummary, { exact: true }),
      ).toHaveCount(0);
    } finally {
      await colleague.close();
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.mission_control_attention_items where id = any($1::uuid[])",
          [[itemMineId, itemAllId, itemSecondId]],
        );
        await db.query(
          "delete from public.mission_control_tasks where id = any($1::uuid[])",
          [[taskMineId, taskAllId, taskSecondId]],
        );
      });
      await deletePerson(env, colleagueStaff);
    }
  });

  test("CRM accessibility on each route, desktop table, tablet and phone cards", async ({
    page,
  }) => {
    test.setTimeout(720_000);
    const env = localStack();
    const token = randomUUID().slice(0, 8);
    const a11yTaskId = randomUUID();
    const a11yItemId = randomUUID();
    const a11ySummary = `Follow up donor update ${token}`;

    try {
      await withOwner(env, async (db) => {
        const ownerProfile = await db.query<{ id: string }>(
          `select p.id
             from public.profiles p
             join auth.users u on u.id = p.user_id
            where u.email = $1`,
          [SEEDED.owner.email],
        );

        const ownerProfileId = ownerProfile.rows[0]?.id;

        if (!ownerProfileId) {
          throw new Error("Missing owner profile for CRM tasks a11y scan.");
        }

        await db.query(
          `insert into public.mission_control_tasks(id, tenant_id, title, description, source_module, issue_type, status, urgency, assignee_profile_id)
           values ($1, $2, $3, 'Internal description', 'receipts', 'receipt_failed', 'open', 'high', $4)`,
          [a11yTaskId, DEMO, a11ySummary, ownerProfileId],
        );

        await db.query(
          `insert into public.mission_control_attention_items(id, tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary)
           values ($1, $2, $3, $4, 'receipt_failed', 'high', 'open', $5)`,
          [
            a11yItemId,
            DEMO,
            a11yTaskId,
            `crm-tasks-a11y-${token}`,
            a11ySummary,
          ],
        );
      });

      await owner(page);
      await page.goto(`/${DEMO}/crm`);

      for (const [name] of routes) {
        const region = routeRegion(page, name);
        await chooseList(page, name);
        await expect(
          page.getByRole("button", { name: /List views/ }),
        ).toBeVisible();

        for (const width of [390, 820, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(
            region.getByRole(width === 390 ? "list" : "table"),
          ).toBeVisible();
          await expectRouteRowVisible(page, name, a11ySummary);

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
            region.getByRole(width === 390 ? "list" : "table"),
          ).toBeVisible();

          await waitForMotionToEnd(page.locator("html"));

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
    } finally {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.mission_control_attention_items where id = $1",
          [a11yItemId],
        );
        await db.query(
          "delete from public.mission_control_tasks where id = $1",
          [a11yTaskId],
        );
      });
    }
  });
});

async function scrollList(page: Page, width: number, top: number) {
  await page.evaluate(
    ({ narrow, offset }) => {
      if (narrow) {
        window.scrollTo(0, offset < 0 ? document.body.scrollHeight : offset);

        return;
      }

      const viewport = document.querySelector<HTMLElement>(
        '[data-slot="data-grid-table-viewport"]',
      );

      if (viewport) {
        viewport.scrollTop = offset < 0 ? viewport.scrollHeight : offset;
      }
    },
    { narrow: width === 390, offset: top },
  );
}

async function loadNextCrmPage(page: Page, width: number) {
  if (width === 390) {
    await list(page).getByRole("button", { name: "Load more" }).click();

    return;
  }

  await scrollList(page, width, -1);
}

const capture = {
  animations: "disabled",
  style:
    '[aria-label^="Open Tanstack" i], .tsqd-parent-container { display: none !important }',
} as const;

test.describe("Recording kinds in All records", () => {
  test.beforeEach(async ({ page, context }) => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Only staff use these lists.",
    );
    await hideNextDevOverlay(context);
    await owner(page);
    await page.goto(`/${DEMO}/crm`);
    await filters(page).click();
    await page
      .getByRole("group", { name: "Kind" })
      .getByRole("checkbox", { name: "Kind not known" })
      .check();
    await filters(page).click();
    await expect(
      list(page).getByRole("checkbox", { name: "Select Riley Okafor" }),
    ).toBeVisible();
  });

  test("selects demo records by keyboard and cancels the final choice on a phone, tablet and desktop", async ({
    page,
  }, info) => {
    const records = list(page);

    const first = records.getByRole("checkbox", {
      name: "Select Cameron Price",
    });

    const second = records.getByRole("checkbox", {
      name: "Select Riley Okafor",
    });

    const mark = records.getByRole("button", { name: "Mark as churches" });
    const writes: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/parties/kind") && req.method() === "POST") {
        writes.push(req.url());
      }
    });

    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        records.getByRole(width === 390 ? "list" : "table"),
      ).toBeVisible();
      await first.press("Space");
      await expect(first).toBeChecked();
      await expect(second).not.toBeChecked();
      await second.press("Space");
      await expect(records.getByText("2 records selected")).toBeVisible();
      await expect(records.getByText("Mark as", { exact: true })).toBeVisible();
      await expect(mark).toBeVisible();
      await page.screenshot({
        ...capture,
        path: info.outputPath(`selected-${width}.png`),
      });
      await mark.press("Enter");

      const dialog = page.getByRole("alertdialog", {
        name: "Mark 2 records as churches?",
      });

      await expect(dialog).toHaveAccessibleDescription(
        "This can't be changed later.",
      );
      await expect(
        dialog.getByRole("button", { name: "Cancel" }),
      ).toBeFocused();
      await expect(
        dialog.getByRole("button", { name: "Mark 2 as churches" }),
      ).toBeVisible();
      await page.screenshot({
        ...capture,
        path: info.outputPath(`confirm-${width}.png`),
      });

      await waitForMotionToEnd(page.locator("html"));

      const results = await new AxeBuilder({ page })
        .include('[role="alertdialog"]')
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(results.violations.map((v) => v.id)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(mark).toBeFocused();
      await expect(second).toBeChecked();

      await waitForMotionToEnd(page.locator("html"));

      const grid = await new AxeBuilder({ page })
        .include('section[aria-label="CRM records"]')
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(
        grid.violations.map((v) => ({
          id: v.id,
          nodes: v.nodes.map((node) => node.target),
        })),
      ).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await records.getByRole("button", { name: "Clear selection" }).click();
      await expect(first).not.toBeChecked();
      await expect(second).not.toBeChecked();
    }

    expect(writes).toEqual([]);
  });

  test("a single-row action wins a race and the remaining refusal stays checked", async ({
    page,
    context,
  }, info) => {
    const env = localStack();
    const ids = [randomUUID(), randomUUID()];
    const term = `Outreach ${randomUUID().slice(0, 8)}`;
    const colleague = await context.newPage();

    try {
      await withOwner(env, (db) =>
        db.query(
          "insert into public.parties(tenant_id,id,display_name) values ($1,$2,$3), ($1,$4,$5)",
          [DEMO, ids[0], `${term} East`, ids[1], `${term} West`],
        ),
      );
      await search(page).fill(term);

      const east = list(page).getByRole("checkbox", {
        name: `Select ${term} East`,
      });

      const west = list(page).getByRole("checkbox", {
        name: `Select ${term} West`,
      });

      await expect(east).toBeVisible();
      await expect(west).toBeVisible();
      await list(page).getByRole("checkbox", { name: "Select all" }).check();
      await list(page).getByRole("button", { name: "Mark as people" }).click();
      await expect(
        page.getByRole("alertdialog", { name: "Mark 2 records as people?" }),
      ).toBeVisible();

      await colleague.setViewportSize({ width: 390, height: 900 });
      await colleague.goto(page.url());
      await list(colleague)
        .getByRole("button", { name: `CRM actions for ${term} East` })
        .click();
      await colleague
        .getByRole("menuitem", { name: "Mark as an organization" })
        .press("ArrowRight");
      await expect(
        colleague.getByRole("menuitem", { name: "Type not known" }),
      ).toBeVisible();
      await colleague.screenshot({
        ...capture,
        path: info.outputPath("organization-390.png"),
      });
      await colleague
        .getByRole("menuitem", { name: "School", exact: true })
        .click();
      await expect(
        colleague.getByRole("alertdialog", {
          name: `Mark ${term} East as a school?`,
        }),
      ).toBeVisible();
      await colleague.getByRole("button", { name: "Mark as a school" }).click();
      await expect(
        list(colleague).getByText("1 record is a school now."),
      ).toBeVisible();

      await page.getByRole("button", { name: "Mark 2 as people" }).click();

      const results = list(page).getByRole("region", {
        name: "Record kind results",
      });

      await expect(results).toContainText("1 record is a person now.");
      await expect(results).toContainText(
        "This record was already marked as something else. Refresh the list to see it.",
      );
      await expect(results).toContainText(`${term} East`);
      await expect(
        results.getByRole("button", { name: "Refresh the list" }),
      ).toBeVisible();
      await expect(east).toBeChecked();
      await expect(west).toHaveCount(0);
      await expect(results).toBeFocused();
      await page.screenshot({
        ...capture,
        path: info.outputPath("refusal.png"),
      });
      await page.reload();
      await expect(list(page).getByText("No matching records")).toBeVisible();
    } finally {
      await colleague.close();
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.org_profiles where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
        await db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
      });
    }
  });

  test("keeps selection and refusal across page boundaries and emptying the first page on desktop and phone", async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const env = localStack();

    const cases = [
      [
        1440,
        "table",
        "Select up to 100 records at a time. The box at the top selects the first 100 in the list.",
        130,
      ],
      [390, "list", "Select up to 100 records at a time.", 300],
    ] as const;

    for (const [width, role, hint, scrollOffset] of cases) {
      const ids = Array.from({ length: 130 }, () => randomUUID());
      const term = `Window ${width} ${randomUUID().slice(0, 6)}`;

      try {
        await withOwner(env, (db) =>
          db.query(
            `insert into public.parties(tenant_id,id,display_name)
             select $1, id, $2::text || ' ' || lpad(n::text, 4, '0')
             from unnest($3::uuid[]) with ordinality as f(id, n)`,
            [DEMO, term, ids],
          ),
        );
        await page.setViewportSize({ width, height: 900 });
        await page.goto(
          `/${DEMO}/crm?q=${encodeURIComponent(term)}&filter=${encodeURIComponent(JSON.stringify({ and: [{ field: "kind", op: "in", value: [null] }] }))}`,
        );

        const records = list(page);
        await expect(records.getByRole(role)).toBeVisible();
        await expect(
          records.getByRole("checkbox", { name: `Select ${term} 0001` }),
        ).toBeVisible();

        await records
          .getByRole("checkbox", { name: `Select ${term} 0001` })
          .click();
        await expect(records.getByText("1 record selected")).toBeVisible();

        await loadNextCrmPage(page, width);
        await expect(records.getByText(/100\+ records/)).toBeVisible();
        await loadNextCrmPage(page, width);
        await expect(records.getByText("130 records")).toBeVisible();
        await expect(records.getByText("1 record selected")).toBeVisible();

        await scrollList(page, width, 0);
        await expect(records.getByText(hint, { exact: true })).toBeVisible();

        await records.getByRole("button", { name: "Clear selection" }).click();
        await records
          .getByRole("checkbox", { name: "Select first 100" })
          .click();
        await expect(records.getByText("100 records selected")).toBeVisible();

        await withOwner(env, async (db) => {
          await db.query(
            "update public.parties set party_kind='org', party_kind_source='staff' where tenant_id=$1 and id=$2",
            [DEMO, ids[59]],
          );
          await db.query(
            "insert into public.org_profiles(tenant_id,id) values ($1,$2) on conflict do nothing",
            [DEMO, ids[59]],
          );
        });

        await records.getByRole("button", { name: "Mark as people" }).click();
        await page.getByRole("button", { name: "Mark 100 as people" }).click();

        const results = records.getByRole("region", {
          name: "Record kind results",
        });

        await expect(results).toContainText(
          "99 records are people now. 1 record needs attention.",
        );
        await expect(results).toContainText(`${term} 0060`);
        await expect(results).toContainText(
          "This record was already marked as something else. Refresh the list to see it.",
        );
        await expect(records.getByText("1 record selected")).toBeVisible();

        await scrollList(page, width, scrollOffset);
        await expect(page).toHaveURL((url) => url.searchParams.has("after"));
        await expect(results).toContainText(
          "99 records are people now. 1 record needs attention.",
        );
        await expect(results).toContainText(`${term} 0060`);
        await expect(records.getByText("1 record selected")).toBeVisible();

        await scrollList(page, width, 0);
        await expect(
          records.getByRole("checkbox", { name: `Select ${term} 0060` }),
        ).toBeChecked();
      } finally {
        await withOwner(env, async (db) => {
          await db.query(
            "delete from public.org_profiles where tenant_id=$1 and id=any($2::uuid[])",
            [DEMO, ids],
          );
          await db.query(
            "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
            [DEMO, ids],
          );
        });
      }
    }
  });

  test("keeps a scrollable refusal box accessible to keyboard and axe at 390 and 1440 px", async ({
    page,
  }) => {
    const env = localStack();
    const ids = Array.from({ length: 12 }, () => randomUUID());
    const term = `Refused ${randomUUID().slice(0, 8)}`;

    try {
      await withOwner(env, (db) =>
        db.query(
          `insert into public.parties(tenant_id,id,display_name)
           select $1, id, $2::text || ' ' || lpad(n::text, 2, '0')
           from unnest($3::uuid[]) with ordinality as f(id, n)`,
          [DEMO, term, ids],
        ),
      );
      await search(page).fill(term);
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 01` }),
      ).toBeVisible();
      await list(page).getByRole("checkbox", { name: "Select all" }).click();

      await withOwner(env, async (db) => {
        await db.query(
          "update public.parties set party_kind='org', party_kind_source='staff' where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
        await db.query(
          "insert into public.org_profiles(tenant_id,id) select $1, id from unnest($2::uuid[]) as id on conflict do nothing",
          [DEMO, ids],
        );
      });

      await list(page).getByRole("button", { name: "Mark as people" }).click();
      await page.getByRole("button", { name: "Mark 12 as people" }).click();

      const results = list(page).getByRole("region", {
        name: "Record kind results",
      });

      await expect(results).toContainText("12 records need attention.");
      await expect(results).toHaveAttribute("tabindex", "0");

      for (const [width, role, options] of [
        [1440, "table", {}],
        [390, "list", { name: "CRM records" }],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await expect(list(page).getByRole(role, options)).toBeVisible();

        const scrollable = await results.evaluate(
          (node) => node.scrollHeight > node.clientHeight,
        );

        expect(scrollable).toBe(true);

        await waitForMotionToEnd(page.locator("html"));

        const { violations } = await new AxeBuilder({ page })
          .include("main")
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();

        expect(
          violations.map((v) => ({
            id: v.id,
            targets: v.nodes.map((n) => n.target),
          })),
          `scrollable refusal box at ${width}px`,
        ).toEqual([]);
      }
    } finally {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.org_profiles where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
        await db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
      });
    }
  });

  test("fails immediately offline and never sends the write after Back and reconnecting", async ({
    page,
    context,
  }) => {
    const env = localStack();
    const ids = Array.from({ length: 3 }, () => randomUUID());
    const term = `Offline ${randomUUID().slice(0, 8)}`;

    try {
      await withOwner(env, (db) =>
        db.query(
          `insert into public.parties(tenant_id,id,display_name)
           select $1, id, $2::text || ' ' || n::text
           from unnest($3::uuid[]) with ordinality as f(id, n)`,
          [DEMO, term, ids],
        ),
      );
      await page.goto(`/${DEMO}/crm?q=${encodeURIComponent(term)}`);
      await expect(
        list(page).getByRole("button", { name: `${term} 1` }),
      ).toBeVisible();
      await filters(page).click();
      await page
        .getByRole("group", { name: "Kind" })
        .getByRole("checkbox", { name: "Kind not known" })
        .check();
      await filters(page).click();
      await list(page).getByRole("checkbox", { name: "Select all" }).click();
      await list(page)
        .getByRole("button", { name: "Mark as churches" })
        .click();
      await expect(
        page.getByRole("button", { name: "Mark 3 as churches" }),
      ).toBeVisible();

      const responses: number[] = [];
      const writesAfterOnline: string[] = [];
      let backOnline = false;

      page.on("response", (res) => {
        if (
          res.url().endsWith("/parties/kind") &&
          res.request().method() === "POST"
        ) {
          responses.push(res.status());
        }
      });
      page.on("request", (req) => {
        if (
          backOnline &&
          req.url().endsWith("/parties/kind") &&
          req.method() === "POST"
        ) {
          writesAfterOnline.push(req.url());
        }
      });

      await context.setOffline(true);
      await page.getByRole("button", { name: "Mark 3 as churches" }).click();
      await expect(
        list(page).getByRole("region", { name: "Record kind results" }),
      ).toContainText(
        "We couldn’t confirm what was saved. Check the records or try again.",
      );
      await page.goBack();
      await expect(
        list(page).getByRole("button", { name: `${term} 1` }),
      ).toBeVisible();
      backOnline = true;
      await context.setOffline(false);

      const refreshed = page.waitForResponse(
        (res) =>
          res.url().includes("/api/admin/crm/parties?") &&
          res.request().method() === "GET" &&
          res.ok(),
      );

      await list(page).getByRole("button", { name: "Refresh" }).click();
      await refreshed;
      await expect(
        list(page).getByRole("row", { name: new RegExp(`${term} 1`) }),
      ).toContainText("Kind not known");

      expect(responses).toEqual([]);
      expect(writesAfterOnline).toEqual([]);

      const stored = await withOwner(env, (db) =>
        db.query<{ party_kind: string | null }>(
          "select party_kind from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        ),
      );

      expect(stored.rows.every((row) => row.party_kind === null)).toBe(true);
    } finally {
      await context.setOffline(false);
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.org_profiles where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
        await db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
      });
    }
  });

  test("announces a late save in a toast after leaving via Back and reloads the open list", async ({
    page,
  }) => {
    const env = localStack();
    const ids = [randomUUID(), randomUUID()];
    const term = `Late ${randomUUID().slice(0, 8)}`;

    try {
      await withOwner(env, (db) =>
        db.query(
          "insert into public.parties(tenant_id,id,display_name) values ($1,$2,$3), ($1,$4,$5)",
          [DEMO, ids[0], `${term} First`, ids[1], `${term} Second`],
        ),
      );
      await page.goto(`/${DEMO}/crm?q=${encodeURIComponent(term)}`);
      await expect(
        list(page).getByRole("button", { name: `${term} First` }),
      ).toBeVisible();
      await filters(page).click();
      await page
        .getByRole("group", { name: "Kind" })
        .getByRole("checkbox", { name: "Kind not known" })
        .check();
      await filters(page).click();
      await list(page)
        .getByRole("checkbox", { name: `Select ${term} First` })
        .click();

      const release = Promise.withResolvers<undefined>();

      await page.route("**/api/admin/crm/parties/kind", async (route) => {
        const answer = await route.fetch();
        await release.promise;
        await route.fulfill({ response: answer });
      });

      await list(page).getByRole("button", { name: "Mark as people" }).click();
      await page.getByRole("button", { name: "Mark as a person" }).click();
      await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();

      await page.goBack();
      await expect(
        list(page).getByRole("row", { name: new RegExp(`${term} First`) }),
      ).toContainText("Kind not known");

      release.resolve(undefined);
      await expect(page.getByText("1 record is a person now.")).toBeVisible();
      await expect(
        list(page).getByRole("row", { name: new RegExp(`${term} First`) }),
      ).toContainText("Person");
    } finally {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
      });
    }
  });

  test("closes the question and keeps the result after leaving while saving and returning via Back", async ({
    page,
  }) => {
    const env = localStack();
    const firstId = randomUUID();
    const secondId = randomUUID();
    const thirdId = randomUUID();
    const ids = [firstId, secondId, thirdId];
    const term = `Return ${randomUUID().slice(0, 8)}`;

    try {
      await withOwner(env, (db) =>
        db.query(
          `insert into public.parties(tenant_id,id,display_name)
           select $1, id, $2::text || ' ' || lpad(n::text, 2, '0')
           from unnest($3::uuid[]) with ordinality as f(id, n)`,
          [DEMO, term, ids],
        ),
      );
      await page.goto(
        `/${DEMO}/crm?q=${encodeURIComponent(term)}&filter=${encodeURIComponent(JSON.stringify({ and: [{ field: "kind", op: "in", value: [null] }] }))}`,
      );
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 01` }),
      ).toBeVisible();

      await list(page)
        .getByRole("button", { name: `CRM actions for ${term} 03` })
        .click();
      await page.getByRole("menuitem", { name: "Show relationships" }).click();
      await expect(page).toHaveURL(/\/crm\/relationships/);

      await page.goBack();
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 01` }),
      ).toBeVisible();

      const release = Promise.withResolvers<undefined>();

      await page.route("**/api/admin/crm/parties/kind", async (route) => {
        const answer = await route.fetch();
        await release.promise;
        await route.fulfill({ response: answer });
      });

      await list(page)
        .getByRole("checkbox", { name: `Select ${term} 01` })
        .click();
      await list(page)
        .getByRole("checkbox", { name: `Select ${term} 02` })
        .click();
      await list(page).getByRole("button", { name: "Mark as people" }).click();
      await page.getByRole("button", { name: "Mark 2 as people" }).click();
      await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();

      await page.goForward();
      await expect(page).toHaveURL(/\/crm\/relationships/);

      release.resolve(undefined);
      await expect(notice(page, "2 records are people now.")).toBeVisible();

      await page.goBack();
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 03` }),
      ).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(
        list(page).getByRole("region", { name: "Record kind results" }),
      ).toContainText("2 records are people now.");
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 01` }),
      ).toHaveCount(0);
      await expect(
        list(page).getByRole("checkbox", { name: `Select ${term} 02` }),
      ).toHaveCount(0);

      const stored = await withOwner(env, (db) =>
        db.query<{ id: string; party_kind: string | null }>(
          "select id, party_kind from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        ),
      );

      const byId = new Map(stored.rows.map((row) => [row.id, row.party_kind]));
      expect(byId.get(firstId)).toBe("person");
      expect(byId.get(secondId)).toBe("person");
      expect(byId.get(thirdId)).toBeNull();
    } finally {
      await withOwner(env, async (db) => {
        await db.query(
          "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
          [DEMO, ids],
        );
      });
    }
  });
});
