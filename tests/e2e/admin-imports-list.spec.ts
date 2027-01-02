import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import type { Seed } from "../unit/acceptance/issue-2562/list-world";
import { openAs, setScenario } from "./helpers/data-tools";
import type { Persona } from "./helpers/data-tools";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { serveImports } from "./helpers/people-import";
import type { ServedImports } from "./helpers/people-import";
import { TENANTS, tenantPath } from "./helpers/tenant-address";

const expect = baseExpect.configure({ timeout: 90_000 });

const LIST = tenantPath(TENANTS.demo, "/data-tools/imports");

const COLUMNS = [
  "Kind",
  "Status",
  "Started by",
  "When",
  "Rows",
  "Outcome counts",
];

const LONG_NAME =
  "Spring conference families and churches from the northern region, second try";

const SEEDS: readonly Seed[] = [
  {
    name: LONG_NAME,
    at: "2026-11-30T03:42:00Z",
    status: "needs_attention",
    rows: 1200,
    added: 1187,
    notAdded: 3,
    filledIn: 7,
    notFilledIn: 1,
    kept: 2,
    deadline: "2026-12-30T03:42:00Z",
    renamed: { by: "colleague", at: "2026-12-01T03:42:00Z" },
  },
  {
    name: "Gift file, 29 Nov 2026, 10:42",
    at: "2026-11-29T03:42:00Z",
    kind: "gift_file",
    status: "done",
    rows: 40,
    added: 40,
    by: "colleague",
  },
  {
    name: "Switch run, 28 Nov 2026, 10:42",
    at: "2026-11-28T03:42:00Z",
    kind: "switch_run",
    status: "importing",
    rows: 9000,
    added: 100,
    by: "unnamed",
  },
  ...Array.from({ length: 22 }, (_value, index) => ({
    name: `People import, ${22 - index} Nov 2026, 10:42`,
    at: `2026-11-${String(22 - index).padStart(2, "0")}T03:42:00Z`,
    status: index === 21 ? "needs_attention" : "draft",
  })),
];

let served: ServedImports | undefined;

function baseURL(): string {
  const url = test.info().project.use.baseURL;

  if (url === undefined) {
    throw new Error("The project has no base URL.");
  }

  return url;
}

async function serve(page: Page, persona: Persona, seeds = SEEDS) {
  await openAs(page, baseURL(), persona);
  served = await serveImports(page, baseURL(), persona);
  await served.seedList(...seeds);

  return served;
}

test.beforeEach(async ({ context }) => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  await hideNextDevOverlay(context);
});

test.afterEach(async () => {
  const failures = served?.failures ?? [];
  await served?.close();
  served = undefined;
  expect(failures).toEqual([]);
});

const main = (page: Page) => page.locator("main");

const count = (page: Page, words: string) =>
  main(page).getByText(words, { exact: true });

const link = (page: Page, name: string) =>
  main(page).getByRole("link", { name, exact: true });

const attention = (page: Page) =>
  main(page).getByRole("button", { name: "Needs attention", exact: true });

const clear = (page: Page) =>
  main(page).getByRole("button", { name: "Clear filters" });

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();

  for (let pressed = 0; pressed < 90; pressed += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }

  await expect(target).toBeFocused();
}

const clipped = async (page: Page) =>
  await main(page)
    .locator(
      ':is(button, a, input, [role="combobox"], [data-slot="badge"]):not([aria-hidden="true"]):visible',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => {
          const { left, right } = node.getBoundingClientRect();
          const scrolls = node.closest('[data-slot="table-container"]');

          return (
            node.scrollWidth > node.clientWidth + 1 ||
            (scrolls === null &&
              (left < 0 || right > document.documentElement.clientWidth))
          );
        })
        .map((node) => node.textContent),
    );

async function check(page: Page, picture: string) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await clipped(page)).toEqual([]);

  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .analyze();

  expect(violations).toEqual([]);
  await page.screenshot({
    path: test.info().outputPath(`${picture}.png`),
    fullPage: true,
  });
}

const squeezed = async (page: Page) =>
  await main(page)
    .getByRole("group", { name: "Filter imports" })
    .locator('[data-slot="select-trigger"], [data-slot="input"]')
    .evaluateAll((nodes) => {
      const letter = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );

      return nodes.filter(
        (node) => node.getBoundingClientRect().width < 10 * letter,
      ).length;
    });

const inTable = (page: Page, name: string) =>
  main(page).getByRole("columnheader", { name, exact: true });

const onCard = (page: Page, name: string) =>
  main(page).getByRole("term").filter({ hasText: name }).first();

test("shows the same draft deadline on cards and in the table", async ({
  page,
}) => {
  await serve(page, "manage", [
    { name: "May letter", at: "2027-04-24T09:00:00Z" },
    { name: "Newer letter", at: "2027-04-24T09:00:01Z" },
    {
      name: "Earlier gift file",
      status: "discarded",
      at: "2027-04-27T09:00:00Z",
      kind: "gift_file",
    },
    { name: "Switch", kind: "switch_run", at: "2027-04-24T09:00:00Z" },
  ]);
  await page.goto(LIST);

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      count(page, "Discard date: 8 May 2027, 16:00 Indochina Time (in 7 days)"),
    ).toBeVisible();
    await expect(main(page).getByText(/^Discard date/)).toHaveCount(1);
    await expect(
      count(page, "Discarded on 27 Apr 2027, 16:00 Indochina Time"),
    ).toBeVisible();
    await check(page, `dates-${width}`);
  }
});

const headingFits = (heading: Locator) =>
  heading.evaluate(
    (node) =>
      new Promise<boolean>((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();

          if (!entry) {
            resolve(false);

            return;
          }

          const { boundingClientRect: cell, intersectionRect: visible } = entry;
          const range = document.createRange();
          range.selectNodeContents(node);
          const text = range.getBoundingClientRect();

          resolve(
            Math.round(cell.width - visible.width) === 0 &&
              Math.round(cell.height - visible.height) === 0 &&
              text.width > 0 &&
              text.height > 0 &&
              text.left >= visible.left &&
              text.right <= visible.right &&
              text.top >= visible.top &&
              text.bottom <= visible.bottom,
          );
        });

        observer.observe(node);
      }),
  );

for (const [width, size, columnOf] of [
  [1280, "100%", inTable],
  [768, "100%", inTable],
  [320, "100%", onCard],
  [1280, "200%", inTable],
] as const) {
  test(`shows every column at ${width} px with text at ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page, "manage");
    await page.goto(LIST);
    await page.locator("html").evaluate((html, given) => {
      html.style.fontSize = given;
    }, size);
    await expect(count(page, "25 imports")).toBeVisible();
    await expect(link(page, LONG_NAME)).toBeVisible();

    const listed = main(page)
      .getByRole("row")
      .or(main(page).getByRole("article"))
      .filter({ has: page.getByRole("link", { name: LONG_NAME }) });

    await expect(listed.getByRole("listitem")).toHaveText([
      "Added: 1,187",
      "Not added: 3",
      "Filled in: 7",
      "Not filled in: 1",
      "Changed in Asym since: kept: 2",
    ]);

    await expect(
      listed.getByText(
        "Renamed by Bo Lindqvist, 1 Dec 2026, 10:42 Indochina Time",
      ),
    ).toBeVisible();
    await expect(main(page).getByText(/^Renamed by/)).toHaveCount(1);

    for (const name of COLUMNS) {
      const column = columnOf(page, name);
      await column.scrollIntoViewIfNeeded();
      await expect
        .poll(() => headingFits(column), { message: name })
        .toBe(true);
    }

    await expect(main(page).getByText("Reversal deadline")).toHaveCount(0);
    expect(await squeezed(page)).toBe(0);
    await check(page, `list-${width}-${size.replace("%", "")}`);
  });
}

test("filters, clears and turns the page from the keyboard", async ({
  page,
}) => {
  test.setTimeout(360_000);
  await serve(page, "manage");
  await page.goto(LIST);
  await expect(count(page, "25 imports")).toBeVisible();

  await tabTo(page, attention(page));
  await page.keyboard.press("Space");
  await expect(count(page, "2 imports")).toBeVisible();
  await expect(attention(page)).toBeFocused();
  await expect(page).toHaveURL(/\?attention=yes$/);
  await expect(link(page, LONG_NAME)).toBeVisible();
  await expect(link(page, "People import, 1 Nov 2026, 10:42")).toBeVisible();
  await expect(
    page.locator("[aria-live]").filter({ hasText: /^2 imports$/ }),
  ).toHaveCount(1);

  await page.reload();
  await expect(count(page, "2 imports")).toBeVisible();
  await expect(attention(page)).toHaveAttribute("aria-pressed", "true");

  await tabTo(page, main(page).getByRole("combobox", { name: "Kind" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: "Gift file" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    main(page).getByRole("heading", {
      name: "No import matches these filters.",
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/attention=yes&kind=gift_file$/);
  await check(page, "no-match");

  await tabTo(page, clear(page).last());
  await page.keyboard.press("Enter");
  await expect(count(page, "25 imports")).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${LIST}$`));

  const next = main(page).getByRole("button", { name: "Go to next page" });
  await tabTo(page, next);
  await page.keyboard.press("Enter");
  await expect(link(page, "People import, 1 Nov 2026, 10:42")).toBeVisible();
  await expect(page).toHaveURL(/\?page=2$/);
  await expect(count(page, "25 imports")).toBeFocused();

  await page.goBack();
  await expect(link(page, LONG_NAME)).toBeVisible();
});

for (const width of [1280, 320]) {
  test(`explains both kinds of file when there are none at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await serve(page, "manage", []);
    await page.goto(LIST);
    await expect(
      main(page).getByRole("heading", {
        name: "Your ministry has no imports yet.",
      }),
    ).toBeVisible();
    await expect(main(page).getByText(/^A Gift file prepares/)).toBeVisible();
    await expect(link(page, "Start a Gift file")).toHaveCount(0);
    await check(page, `empty-${width}`);

    await link(page, "Start a People import").click();
    await expect(
      page.getByRole("radio", { name: "People import" }),
    ).toBeChecked();
  });
}

test("gives a View holder the list and no action", async ({ page }) => {
  const { take } = await serve(page, "view", []);
  take("imports.prepare");
  await page.goto(LIST);
  await expect(
    main(page).getByRole("heading", {
      name: "Your ministry has no imports yet.",
    }),
  ).toBeVisible();
  await expect(main(page).getByRole("link", { name: /import$/i })).toHaveCount(
    0,
  );
  await check(page, "empty-view");
});

test("#2579 tells an Admin alone that nobody who may review has clearance", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await serve(page, "admin");

  const notice = main(page)
    .getByRole("alert")
    .filter({ hasText: "Nobody with Data Tools Manage access has clearance." });

  const show = async (persona: Persona, clearedManageHolder: boolean) => {
    await setScenario(page, baseURL(), persona, { clearedManageHolder });
    await page.goto(LIST);
    await expect(count(page, "25 imports")).toBeVisible();
  };

  await show("admin", false);
  await expect(notice).toContainText(
    "Rows held for review may have nobody who can review them. Give clearance to somebody with Data Tools Manage access.",
  );

  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await check(page, `nobody-cleared-${width}`);
  }

  await page.locator("html").evaluate((html) => {
    html.style.fontSize = "200%";
  });
  expect(
    await notice.evaluate((node) => {
      const { left, right } = node.getBoundingClientRect();

      return (
        left >= 0 &&
        right <= document.documentElement.clientWidth &&
        node.scrollWidth <= node.clientWidth
      );
    }),
  ).toBe(true);

  await show("admin", true);
  await expect(notice).toHaveCount(0);
  await show("manage", false);
  await expect(notice).toHaveCount(0);
});

for (const [persona, starts] of [
  ["prepareOnly", 1],
  ["runOnly", 0],
] as const) {
  test(`asks for no list for a person without View: ${persona}`, async ({
    page,
  }) => {
    const { asked } = await serve(page, persona);
    await page.goto(LIST);
    await expect(
      main(page).getByText(
        "You don't have access to the list of imports. Ask the person who manages access for your ministry.",
      ),
    ).toBeVisible();
    await expect(link(page, "New import")).toHaveCount(starts);
    await check(page, persona);
    expect(asked).toEqual([]);
  });
}
