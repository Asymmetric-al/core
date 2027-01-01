import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  answerForUnpublishedPages,
  asksForPlacements,
  placementsForUnpublishedPage,
} from "./helpers/menu-placements";
import { TENANTS } from "./helpers/tenant-address";
import {
  chooseSecondWebsite,
  NO_IDLE_CONNECTION,
  signInAs,
  siteOf,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";
import { storedMenuItems } from "./helpers/web-studio-records";

import type { Locator, Page, Response, TestInfo } from "@playwright/test";

const root = `${adminBaseURL}/web-studio`;
const menuAddress = (id: string) => `${root}/collections/navigation/${id}`;
const pageAddress = (id: string) => `${root}/collections/pages/${id}`;
const created = z.object({ doc: z.object({ id: z.guid() }) });

type Item = {
  kind: "link" | "group";
  label: string;
  sitePath?: string;
  links?: { label: string; page: string }[];
};

type Write = {
  site?: string;
  title?: string;
  slug?: string;
  parentPage?: string;
  family?: string;
  _status?: string;
  purpose?: string;
  label?: string;
  items?: Item[];
};

type Place = { group: string | null; label: string; home?: boolean };

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });

const card = (page: Page) =>
  page.getByRole("region", { name: "Where visitors find this page" });

const action = (page: Page, name: string) =>
  card(page).getByRole("link", { name, exact: true });

const row = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Menu items", exact: true })
    .getByRole("group", {
      name: new RegExp(`^(Link|Group) [0-9]+ — ${name}$`),
    });

const label = (scope: Locator) =>
  scope.getByRole("textbox", { name: "Label", exact: true }).first();

const trail = (page: Page, name: string) =>
  card(page)
    .getByRole("list", { name, exact: true })
    .getByRole("listitem")
    .allTextContents();

async function capture(
  page: Page,
  info: TestInfo,
  name: string,
  scope: string,
) {
  const width = z.number().parse(page.viewportSize()?.width);

  await page.screenshot({
    path: info.outputPath(`${name}-${width}.png`),
    fullPage: true,
    animations: "disabled",
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width);

  const scan = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(
    scan.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => node.target),
    })),
  ).toEqual([]);
}

async function write(
  page: Page,
  method: "post" | "patch",
  path: string,
  data: Write,
) {
  const response = await page.request[method](`${root}/api/${path}`, {
    headers: {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    },
    data,
  });

  expect(response.ok(), await response.text()).toBe(true);

  return created.parse(await response.json()).doc.id;
}

const isMenuSave = (menu: string) => (response: Response) => {
  const request = response.request();

  return (
    new URL(response.url()).pathname === `/web-studio/api/navigation/${menu}` &&
    request.method() !== "GET" &&
    request.headers()["x-payload-http-method-override"] !== "GET"
  );
};

async function firstChange(
  page: Page,
  menu: string,
  change: () => Promise<void>,
) {
  const checked = page.waitForResponse((response) => {
    const request = response.request();

    return (
      new URL(response.url()).pathname ===
        `/web-studio/collections/navigation/${menu}` &&
      request.headers()["next-action"] !== undefined &&
      Boolean(request.postData()?.includes('"checkForStaleData":true'))
    );
  });

  await change();
  await checked;
}

async function save(page: Page, menu: string) {
  const answer = page.waitForResponse(isMenuSave(menu));
  await button(page, "Save").press("Enter");

  return (await answer).status();
}

async function openStudio(page: Page) {
  await signInAs(page, "admin", "secondAdmin", adminBaseURL);
  await switchOrganization(
    page,
    adminBaseURL,
    TENANTS.second,
    "/web-studio/collections/pages",
  );
  await chooseSecondWebsite(page, adminBaseURL);
}

async function withFixtures(
  page: Page,
  run: (fixture: {
    stamp: string;
    site: string;
    newPage: (title: string, slug: string, parent?: string) => Promise<string>;
    newMenu: (purpose: string, items: Item[]) => Promise<string>;
  }) => Promise<void>,
) {
  const stamp = randomUUID().slice(0, 8);
  const pages: string[] = [];
  const menus: string[] = [];
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  try {
    await answerForUnpublishedPages(page);
    await openStudio(page);
    const site = await siteOf(page, adminBaseURL);

    await run({
      stamp,
      site,
      newPage: async (title, slug, parentPage) => {
        const id = await write(page, "post", "pages?draft=true", {
          site,
          title,
          slug,
          parentPage,
          family: "standard",
          _status: "draft",
        });

        pages.unshift(id);

        return id;
      },
      newMenu: async (purpose, items) => {
        const id = await write(page, "post", "navigation", {
          site,
          purpose,
          label: `${purpose} ${stamp}`,
          items,
        });

        menus.push(id);

        return id;
      },
    });
  } finally {
    await db.query(
      "delete from cms.save_receipts where document_id = any($1::uuid[])",
      [[...pages, ...menus]],
    );
    await db.query("delete from cms.navigation where id = any($1::uuid[])", [
      menus,
    ]);

    for (const id of pages) {
      await db.query("delete from cms.page_orders where page_id = $1", [id]);
      await db.query("delete from cms._pages_v where parent_id = $1", [id]);
      await db.query("delete from cms.pages where id = $1", [id]);
    }

    await db.end();
  }
}

async function showLive(page: Page, live: Record<string, Place[]>) {
  await page.route(
    (url) => asksForPlacements(url) && !url.searchParams.has("menuId"),
    async (route) => {
      const response = await route.fetch();
      const body = await placementsForUnpublishedPage(response);

      for (const menu of body.menus) {
        const places = live[menu.id] ?? [];
        menu.live = places.length > 0;
        menu.livePlaces = places;
      }

      await route.fulfill({ response, json: body });
    },
  );
}

const privacy: Item = { kind: "link", label: "Privacy", sitePath: "/privacy" };

async function saveTogether(tabs: readonly Page[], menu: string) {
  const together = Promise.withResolvers<null>();
  const waiting = new Set<Page>();

  const hold = async (tab: Page) => {
    await tab.route(`**/web-studio/api/navigation/${menu}?*`, async (route) => {
      const request = route.request();

      if (
        request.method() !== "GET" &&
        request.headers()["x-payload-http-method-override"] !== "GET"
      ) {
        waiting.add(tab);

        if (waiting.size === tabs.length) {
          together.resolve(null);
        }

        await together.promise;
      }

      await route.continue();
    });
  };

  await Promise.all(tabs.map(hold));
}

test.describe.configure({ mode: "default" });

test("@cms the Home link opens the current home page even when it is only in the live menu", async ({
  page,
}) => {
  await withFixtures(page, async ({ stamp, newPage, newMenu }) => {
    const pageId = await newPage(`Welcome ${stamp}`, `welcome-${stamp}`);

    const menuId = await newMenu("primary", [privacy]);

    await showLive(page, {
      [menuId]: [{ group: null, label: "Welcome", home: true }],
    });
    await page.goto(pageAddress(pageId));
    await expect(
      card(page).getByText("The Home link in this menu opens this page."),
    ).toBeVisible();
    await expect(action(page, "Add to a menu — Main menu")).toBeVisible();
  });
});

for (const width of [390, 1440]) {
  test(`@cms staff see where a page stands, open the one menu draft and return to the same action by keyboard at ${width}px`, async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width, height: 960 });

    await withFixtures(page, async ({ stamp, newPage, newMenu }) => {
      const kenya = await newPage(`Kenya ${stamp}`, `kenya-${stamp}`);
      const brazil = await newPage(`Brazil ${stamp}`, `brazil-${stamp}`);
      const title = `Team ${stamp}`;
      const team = await newPage(title, "team", kenya);
      await newPage(title, "team", brazil);

      const main = await newMenu("primary", [
        privacy,
        {
          kind: "group",
          label: "About us",
          links: [{ label: "Meet our people", page: team }],
        },
      ]);

      const footer = await newMenu("footer", [privacy]);

      await page.goto(pageAddress(team));
      await expect(
        card(page).getByText("In the draft. We couldn’t check the live menu.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        card(page).getByText(
          "No link found in the draft. We couldn’t check the live menu.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        card(page).getByText("No link to this page was found in a menu."),
      ).toHaveCount(0);
      expect(await trail(page, "Main menu, draft")).toEqual([
        "Main menu",
        "About us",
        "Meet our people",
      ]);

      await showLive(page, {
        [main]: [{ group: "Who we are", label: "Team" }],
      });
      await page.reload();
      await expect(
        card(page).getByText("The live and draft links differ.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        card(page).getByRole("list", { name: "Main menu, live", exact: true }),
      ).toContainText("Who we are");
      await expect(
        card(page).getByRole("list", { name: "Main menu, draft", exact: true }),
      ).toContainText("Meet our people");
      await capture(
        page,
        info,
        "page-menus",
        '[aria-label="Where visitors find this page"]',
      );

      await action(page, "Add to a menu — Footer menu").press("Enter");
      await expect(page).toHaveURL(menuAddress(footer));
      await expect(label(row(page, title))).toBeFocused();
      await expect(
        row(page, title).getByText(`${title} · /kenya-${stamp}/team`, {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        row(page, title).getByText(
          "We couldn’t check whether visitors can see this page.",
          { exact: true },
        ),
      ).toBeVisible();
      expect(await storedMenuItems(footer)).toHaveLength(1);
      await capture(
        page,
        info,
        "menu-from-page",
        'fieldset[aria-label="Menu items"]',
      );

      expect(await save(page, footer)).toBe(200);
      await expect
        .poll(() => storedMenuItems(footer))
        .toEqual([
          expect.objectContaining({ label: "Privacy" }),
          expect.objectContaining({ label: title, page: team }),
        ]);

      const back = page.getByRole("link", {
        name: `Back to “${title}”`,
        exact: true,
      });

      await back.press("Enter");
      await expect(
        action(page, "Show in the menu — Footer menu"),
      ).toBeFocused();
      await expect(page).toHaveURL(pageAddress(team));
      await expect(
        card(page).getByText(
          "In the draft. Visitors don’t see this link in the menu now.",
          {
            exact: true,
          },
        ),
      ).toBeVisible();

      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(menuAddress(footer));
      await expect(label(row(page, title))).toBeFocused();
      await page.goBack();
      await expect(
        action(page, "Show in the menu — Footer menu"),
      ).toBeFocused();
      await expect(page).toHaveURL(pageAddress(team));

      await action(page, "Show in the menu — Main menu").press("Enter");
      await expect(label(row(page, "Meet our people"))).toBeFocused();
      await page.goBack();
      await expect(action(page, "Show in the menu — Main menu")).toBeFocused();

      const renamed = `Our people ${stamp}`;
      await write(page, "patch", `pages/${kenya}?draft=true`, {
        slug: `east-africa-${stamp}`,
      });
      await write(page, "patch", `pages/${team}?draft=true`, {
        title: renamed,
      });

      await page.route("**/web-studio/page-publication?*", async (route) => {
        await route.fulfill({
          json: { states: { [team]: "withdrawn" }, visibility: {} },
        });
      });

      for (const [menu, kept] of [
        [main, "Meet our people"],
        [footer, title],
      ] as const) {
        await page.goto(menuAddress(menu));
        await expect(label(row(page, kept))).toHaveValue(kept);
        await expect(
          row(page, kept)
            .getByText(`${renamed} · /east-africa-${stamp}/team`, {
              exact: true,
            })
            .last(),
        ).toBeVisible();
        await expect(
          row(page, kept).getByText(
            /it was taken offline, so visitors don’t see it in the menu/,
          ),
        ).toBeVisible();
      }

      await button(row(page, title), "Change page").press("Enter");
      const dialog = page.getByRole("dialog", { name: "Choose a page" });

      const search = dialog.getByRole("textbox", {
        name: "Search by title or address",
      });

      await expect(search).toBeFocused();
      await page.keyboard.type(`${stamp}/team`);
      await expect(dialog.getByRole("status")).toHaveText("2 pages");
      await expect(
        dialog.getByRole("button", {
          name: `${title} /brazil-${stamp}/team`,
        }),
      ).toBeVisible();
      await capture(page, info, "choose-page", '[role="dialog"]');
      await dialog
        .getByRole("button", { name: `${renamed} /east-africa-${stamp}/team` })
        .press("Enter");
      await expect(button(row(page, title), "Change page")).toBeFocused();
      await expect(label(row(page, title))).toHaveValue(title);

      await button(row(page, title), "Use the page’s title").press("Enter");
      await expect(label(row(page, renamed))).toHaveValue(renamed);
      expect((await storedMenuItems(footer)).at(-1)?.label).toBe(title);
      expect(await save(page, footer)).toBe(200);
      await expect
        .poll(async () => (await storedMenuItems(footer)).at(-1))
        .toMatchObject({ label: renamed, page: team });
      expect((await storedMenuItems(main)).at(-1)?.links).toEqual([
        expect.objectContaining({ label: "Meet our people", page: team }),
      ]);
    });
  });
}

test("@cms a save from the page’s way into a menu and one from the menu itself compete for the same draft, and exactly one wins", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 960 });

  await withFixtures(page, async ({ stamp, newPage, newMenu }) => {
    const title = `Letters ${stamp}`;
    const letters = await newPage(title, `letters-${stamp}`);
    const footer = await newMenu("footer", [privacy]);
    const main = await newMenu("primary", [privacy]);
    const direct = await page.context().newPage();

    const addFromPage = async (menu: string, name: string) => {
      const checked = direct.waitForResponse((response) => {
        const url = new URL(response.url());

        return (
          url.pathname.endsWith("/payload-locked-documents") &&
          url.searchParams.get("where[document.value][equals]") === menu &&
          response.request().method() === "GET"
        );
      });

      await direct.goto(menuAddress(menu));
      await checked;
      await page.goto(pageAddress(letters));
      await firstChange(page, menu, () =>
        action(page, `Add to a menu — ${name}`).press("Enter"),
      );
      await expect(label(row(page, title))).toBeFocused();
    };

    const renameInMenu = async (menu: string, from: string, to: string) => {
      await firstChange(direct, menu, () => label(row(direct, from)).fill(to));
      await expect(label(row(direct, to))).toBeVisible();
    };

    async function checkWinner(
      menu: string,
      first: Page,
      second: Page,
      expected: string[],
      unsaved: string,
    ) {
      expect(await save(first, menu)).toBe(200);
      const winner = await storedMenuItems(menu);
      expect(winner.map((item) => item.label)).toEqual(expected);

      expect(await save(second, menu)).toBe(409);
      await expect(
        second.getByText("Your changes are not being saved"),
      ).toBeVisible();
      await button(second, "Compare changes").press("Enter");

      const comparison = second.getByRole("dialog", {
        name: "Compare changes",
      });

      for (const heading of [
        "Started from",
        "Current draft",
        "Your unsaved work",
      ]) {
        await expect(
          comparison.getByRole("heading", { name: heading }),
        ).toBeVisible();
      }

      await second
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await button(comparison, "Copy Your unsaved work").press("Enter");
      await expect
        .poll(() => second.evaluate(() => navigator.clipboard.readText()))
        .toContain(unsaved);
      await second.keyboard.press("Escape");
      expect(await storedMenuItems(menu)).toEqual(winner);
      await expect(label(row(second, unsaved))).toBeVisible();
    }

    await addFromPage(footer, "Footer menu");
    await renameInMenu(footer, "Privacy", "Policy");
    await checkWinner(footer, page, direct, ["Privacy", title], "Policy");

    await addFromPage(main, "Main menu");
    await renameInMenu(main, "Privacy", "Policy");
    expect(await save(direct, main)).toBe(409);
    await expect(
      direct.getByText(/Editing moved to another tab/),
    ).toBeVisible();
    await button(direct, "Take over editing").press("Enter");
    await expect(label(row(direct, "Policy"))).toBeEditable();
    await checkWinner(main, direct, page, ["Policy"], title);

    await addFromPage(main, "Main menu");
    await renameInMenu(main, "Policy", "Our policy");
    await saveTogether([page, direct], main);

    const answers = await Promise.all([save(page, main), save(direct, main)]);
    expect(answers.toSorted((first, second) => first - second)).toEqual([
      200, 409,
    ]);

    const loser = answers[0] === 409 ? page : direct;
    await expect(
      loser.getByText("Your changes are not being saved"),
    ).toBeVisible();
    expect((await storedMenuItems(main)).map((item) => item.label)).toEqual(
      loser === page ? ["Our policy"] : ["Policy", title],
    );

    await page.goto(pageAddress(letters));
    await action(page, "Show in the menu — Footer menu").press("Enter");
    await expect(label(row(page, title))).toBeFocused();
    await direct.goto(menuAddress(footer));
    await expect(label(row(direct, title))).toBeVisible();
    await firstChange(page, footer, () =>
      label(row(page, title)).fill("Our letters"),
    );
    expect(await save(page, footer)).toBe(200);
    const saved = await storedMenuItems(footer);

    await firstChange(direct, footer, () =>
      label(row(direct, "Privacy")).fill("Legal"),
    );
    await expect(
      direct.getByText("Document modified", { exact: true }),
    ).toBeVisible();
    await button(direct, "Reload document").press("Enter");
    await expect(label(row(direct, "Our letters"))).toBeVisible();

    const takeover = direct.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.includes("/payload-locked-documents/"),
    );

    await button(direct, "Take over editing").press("Enter");
    expect((await takeover).status()).toBe(200);
    await expect(label(row(direct, "Our letters"))).toBeEditable();
    await expect(label(row(direct, "Legal"))).toHaveCount(0);
    expect(await storedMenuItems(footer)).toEqual(saved);
    await expect(
      row(direct, "Our letters").getByText(`${title} · /letters-${stamp}`, {
        exact: true,
      }),
    ).toBeVisible();
    await button(direct, "Menu history").press("Enter");
    const history = direct.getByRole("dialog", { name: "Menu history" });
    await direct.route(
      (url) =>
        url.pathname.endsWith("/api/pages") &&
        url.searchParams.has("where[site][equals]"),
      (route) => route.fulfill({ status: 503 }),
      { times: 1 },
    );
    await history
      .getByRole("button", { name: /^Compare / })
      .first()
      .press("Enter");
    const comparison = direct.getByRole("dialog", { name: "Compare versions" });
    await expect(comparison.getByRole("alert")).toContainText("list of pages");
    await button(comparison, "Try again").press("Enter");
    await expect(
      comparison.getByRole("heading", { name: "Selected version" }),
    ).toBeFocused();
    await expect(button(comparison, "Try again")).toHaveCount(0);
    await expect(comparison).toContainText(title);
    await expect(comparison).toContainText("Our letters");
    await expect(comparison).toContainText(`${title} (/letters-${stamp})`);
    const restoreDraft = button(comparison, "Restore as a new draft");
    await expect(restoreDraft).toBeEnabled();
    await button(comparison, "All versions").press("Enter");
    const earlier = history.getByRole("button", { name: /^Compare / }).first();
    await expect(earlier).toBeFocused();
    await earlier.press("Enter");
    await expect(restoreDraft).toBeEnabled();
    await restoreDraft.press("Enter");
    await expect(
      direct.getByRole("dialog", { name: "Restore as a new draft?" }),
    ).toBeVisible();
    const restored = direct.waitForResponse(isMenuSave(footer));
    await button(direct, "Confirm").press("Enter");
    expect((await restored).status()).toBe(200);
    await expect(label(row(direct, title))).toBeVisible();
    await expect(label(row(direct, "Our letters"))).toHaveCount(0);
    await direct.close();
  });
});
