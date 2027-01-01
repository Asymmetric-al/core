import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import { TENANTS } from "./helpers/tenant-address";
import {
  signInAs,
  switchOrganization,
  writeHeaders,
  NO_IDLE_CONNECTION,
} from "./helpers/web-studio";

import type { Browser, Locator, Page, TestInfo } from "@playwright/test";

const root = `${adminBaseURL}/web-studio`;
const menus = `${root}/collections/navigation`;
const created = z.object({ doc: z.object({ id: z.guid() }) });

const sites = z.object({
  sites: z.array(z.object({ id: z.guid(), label: z.string() })),
});

const savedMenus = z.object({
  docs: z.array(z.object({ site: z.guid(), purpose: z.string() })),
});

const placement = z
  .object({ id: z.guid(), live: z.boolean().nullable() })
  .loose();

const positions = z.object({ menus: z.array(placement) }).loose();

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });

const builder = (page: Page) =>
  page.getByRole("group", { name: "Menu items", exact: true });

const row = (page: Page, name: string) =>
  builder(page).getByRole("group", {
    name: new RegExp(`^(Link|Group) [0-9]+ — ${name}$`),
  });

const label = (scope: Locator) =>
  scope.getByRole("textbox", { name: "Label", exact: true }).first();

async function capture(
  page: Page,
  info: TestInfo,
  name: string,
  scope: string,
) {
  const width = z.number().parse(page.viewportSize()?.width);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: info.outputPath(`${name}-${width}.png`),
    fullPage: true,
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width);

  const scan = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (item) => item.impact === "serious" || item.impact === "critical",
    ),
  ).toEqual([]);
}

async function newMenu(
  page: Page,
  siteName: string,
  title: string,
  footer = false,
) {
  await page.goto(`${menus}/create`);
  const site = page.getByRole("combobox", { name: "Site", exact: true });
  await site.pressSequentially(siteName);
  await site.press("Enter");
  await expect(page.getByText(siteName, { exact: true })).toBeVisible();

  if (footer) {
    const purpose = page.getByRole("combobox", { name: "Menu", exact: true });
    await purpose.pressSequentially("Footer menu");
    await purpose.press("Enter");
    await expect(page.getByText("Footer menu", { exact: true })).toBeVisible();
  }

  await page
    .getByRole("textbox", { name: /^Label/ })
    .first()
    .pressSequentially(title);
}

async function addLink(
  page: Page,
  name: string,
  choice: string,
  parent?: string,
) {
  const scope = parent ? row(page, parent) : builder(page);
  await button(scope, parent ? "Add link to group" : "Add link").press("Enter");

  const input = scope
    .getByRole("textbox", { name: "Label", exact: true })
    .last();

  await expect(input).toBeFocused();
  await input.pressSequentially(name);
  const select = row(page, name).getByRole("combobox", { name: "Destination" });
  await select.press("Enter");
  await page.keyboard.type(choice);
  await page.keyboard.press("Enter");
  await expect(select).toContainText(choice);
}

async function move(page: Page, name: string, action: string, spoken: string) {
  await button(row(page, name), action).press("Enter");
  await expect(label(row(page, name))).toBeFocused();
  await expect(
    page.locator('[aria-live="polite"]').filter({ hasText: spoken }),
  ).toHaveCount(1);
}

async function saveNew(page: Page) {
  const answer = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/web-studio/api/navigation" &&
      response.request().method() === "POST" &&
      !response.request().headers()["x-payload-http-method-override"],
  );

  await button(page, "Save").press("Enter");
  const response = await answer;
  expect(response.status(), await response.text()).toBe(201);
  const { doc } = created.parse(await response.json());
  await expect(page).toHaveURL(new RegExp(`/navigation/${doc.id}`));

  return doc.id;
}

async function editMain(page: Page, info: TestInfo) {
  await addLink(page, "Give", "Giving");
  await expect(page.getByText("Locked", { exact: true })).toHaveCount(0);
  await addLink(page, "Welcome", "Home");

  for (const group of ["About", "Contact"]) {
    await button(page, "Add group").press("Enter");

    const input = builder(page)
      .getByRole("textbox", { name: "Label", exact: true })
      .last();

    await expect(input).toBeFocused();
    await input.pressSequentially(group);
  }

  await addLink(page, "Privacy", "Privacy", "About");
  await addLink(page, "Terms", "Terms", "Contact");
  await move(page, "Give", "Move Give down", "“Give” is now at place 2 of 4.");
  await move(page, "Give", "Move Give up", "“Give” is now at place 1 of 4.");
  await move(
    page,
    "Give",
    "Move into About",
    "“Give” is now in “About”, place 2 of 2.",
  );
  await move(
    page,
    "Give",
    "Move Give up",
    "“Give” is now in “About”, place 1 of 2.",
  );
  await move(
    page,
    "Give",
    "Move out of group",
    "“Give” is now at the top level, place 3 of 4.",
  );
  const dialog = page.getByRole("alertdialog");
  const remove = button(row(page, "About"), "Remove About");
  await remove.press("Enter");
  await expect(button(dialog, "Cancel")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();
  await remove.press("Enter");
  await page.keyboard.press("Tab");
  await expect(button(dialog, "Keep links at the top")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(page, "Undo removal")).toBeFocused();
  await expect(button(page, "Undo removal")).toHaveAccessibleDescription(
    "Menu item removed.",
  );
  await expect(row(page, "About")).toHaveCount(0);
  await label(row(page, "Privacy")).press("End");
  await page.keyboard.type(" policy");
  await button(page, "Undo removal").press("Enter");
  await expect(label(row(page, "About"))).toBeFocused();
  await expect(
    row(page, "About").getByRole("group", { name: /Privacy policy/ }),
  ).toBeVisible();
  await remove.press("Enter");
  await button(dialog, "Remove group and 1 link").press("Enter");
  await expect(row(page, "Privacy policy")).toHaveCount(0);
  await expect(button(page, "Undo removal")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(label(row(page, "About"))).toBeFocused();

  const mark = (name: string) =>
    row(page, name).getByRole("checkbox", { name: "Show as a button" });

  await mark("Welcome").press("Space");
  await mark("Give").press("Space");
  await expect(dialog).toHaveAccessibleName("Use “Give” instead of “Welcome”?");
  await page.keyboard.press("Escape");
  await expect(mark("Welcome")).toBeChecked();
  await mark("Give").press("Space");
  await button(dialog, "Replace button").press("Enter");
  await expect(mark("Welcome")).not.toBeChecked();
  await expect(mark("Give")).toBeChecked();
  await addLink(page, "Cookie settings", "Cookies");
  await addLink(page, "Partner", "Web address");
  await row(page, "Partner")
    .getByRole("textbox", { name: "Web address" })
    .fill("https://partner.example.org/");
  await capture(page, info, "main", 'fieldset[aria-label="Menu items"]');

  return await saveNew(page);
}

async function checkRefusedShortcuts(
  page: Page,
  {
    main,
    footer,
    pageId,
    title,
  }: { main: string; footer: string; pageId: string; title: string },
) {
  const shortcut = (id: string) => `${menus}/${id}?addPage=${pageId}`;

  const request = (url: URL) =>
    url.pathname.endsWith("/web-studio/menu-placements") &&
    url.searchParams.get("menuId") === footer;

  await page.goto(shortcut(main));
  await expect(builder(page).getByText(/This menu is full/)).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);

  await page.route(request, async (route) => {
    const response = await route.fetch();
    const data = positions.parse(await response.json());
    expect(data.menus.map(({ id }) => id)).toEqual([footer]);
    await route.fulfill({
      response,
      json: {
        ...data,
        menus: data.menus.map((menu) => ({
          ...menu,
          updatedAt: "2020-01-01T00:00:00Z",
        })),
      },
    });
  });
  await page.goto(shortcut(footer));
  await expect(builder(page).getByText(/This menu changed/)).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  await page.unroute(request);

  await page.route(request, (route) => route.fulfill({ status: 503 }));
  await page.goto(shortcut(footer));
  await expect(
    builder(page).getByText(/We couldn’t check this page and menu/),
  ).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  await page.unroute(request);
}

async function checkLockedShortcut(
  browser: Browser,
  page: Page,
  { footer, pageId, title }: { footer: string; pageId: string; title: string },
) {
  const second = await browser.newContext();

  try {
    const other = await second.newPage();
    await signInAs(other, "admin", "twoTenants", adminBaseURL);
    await switchOrganization(
      other,
      adminBaseURL,
      TENANTS.second,
      "/web-studio/collections/navigation",
    );
    await label(row(page, "Home")).fill("Home page");
    await expect
      .poll(async () => {
        const locks = await page.request.get(
          `${root}/api/payload-locked-documents?where[document.value][equals]=${footer}&where[document.relationTo][equals]=navigation`,
        );

        return z
          .object({ docs: z.array(z.unknown()) })
          .parse(await locks.json()).docs.length;
      })
      .toBe(1);

    const checked = other.waitForResponse((response) => {
      const url = new URL(response.url());

      return (
        url.pathname.endsWith("/web-studio/menu-placements") &&
        url.searchParams.get("menuId") === footer
      );
    });

    await other.goto(`${menus}/${footer}?addPage=${pageId}`);
    expect((await checked).status()).toBe(200);
    await expect(
      other.getByRole("heading", { name: "Document locked" }),
    ).toBeVisible();
    const locked = other.locator('fieldset[aria-label="Menu items"]');

    const savedLabel = locked.locator('input[id^="menu-label-"]');

    await expect(locked).toHaveAttribute("disabled", "");
    await expect(savedLabel).toBeDisabled();
    await expect(savedLabel).toHaveValue("Home");
    await expect(locked.locator("fieldset")).toHaveCount(1);
    await expect(locked).not.toContainText(title);
    await label(row(page, "Home page")).fill("Home");
    await button(page, "Save").press("Enter");
    await expect(button(page, "Save")).toBeDisabled();
  } finally {
    await second.close();
  }
}

test.describe.configure({ mode: "default" });

for (const width of [390, 820, 1440]) {
  test(`@cms staff compose both menus by keyboard and add a page only to the open website's draft at ${width}px`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: 960 });
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const stamp = randomUUID();
    const title = `Welcome ${stamp.slice(0, 8)}`;
    const names = [`Header ${stamp}`, `Footer ${stamp}`] as const;
    const ids: string[] = [];

    try {
      await signInAs(page, "admin", "secondAdmin", adminBaseURL);
      await switchOrganization(
        page,
        adminBaseURL,
        TENANTS.second,
        "/web-studio/collections/navigation",
      );

      const websites = sites.parse(
        await (await page.request.get(`${root}/api/web-studio/sites`)).json(),
      ).sites;

      const existing = savedMenus.parse(
        await (await page.request.get(`${root}/api/navigation?depth=0`)).json(),
      ).docs;

      const website = sites.shape.sites.element.parse(
        websites.find(
          (site) =>
            !existing.some(
              (menu) => menu.site === site.id && menu.purpose === "primary",
            ),
        ),
      );

      for (const site of [
        website,
        ...websites.filter((item) => item.id !== website.id),
      ]) {
        const response = await page.request.post(
          `${root}/api/pages?draft=true`,
          {
            headers: {
              ...(await writeHeaders(page, adminBaseURL)),
              ...NO_IDLE_CONNECTION,
            },
            data: {
              site: site.id,
              title,
              slug: `welcome-${stamp}`,
              family: "standard",
              _status: "draft",
            },
          },
        );

        expect(response.status(), await response.text()).toBe(201);
        const { doc } = created.parse(await response.json());

        ids.push(doc.id);
      }

      const pageId = z.guid().parse(ids[0]);
      await newMenu(page, website.label, names[0]);
      const main = await editMain(page, info);
      await newMenu(page, website.label, names[1], true);
      await addLink(page, "Home", "Home");
      await expect(
        builder(page).getByRole("checkbox", { name: "Show as a button" }),
      ).toHaveCount(0);
      await capture(page, info, "footer", 'fieldset[aria-label="Menu items"]');
      const footer = await saveNew(page);

      await checkLockedShortcut(browser, page, { footer, pageId, title });
      await checkRefusedShortcuts(page, { main, footer, pageId, title });
      await page.route(
        (url) =>
          url.pathname.endsWith("/web-studio/menu-placements") &&
          !url.searchParams.has("menuId"),
        async (route) => {
          const response = await route.fetch();
          const body = positions.parse(await response.json());

          expect(body.menus.map((item) => item.id).sort()).toEqual(
            [main, footer].sort(),
          );

          for (const menu of body.menus) {
            menu.live = menu.id === main;
          }

          await route.fulfill({ response, json: body });
        },
      );
      await page.route("**/web-studio/page-publication?*", async (route) => {
        await route.fulfill({
          json: { states: { [pageId]: "editors_only" }, visibility: {} },
        });
      });
      const address = `${root}/collections/pages/${pageId}`;
      await page.goto(address);

      const card = page.getByRole("region", {
        name: "Where visitors find this page",
      });

      await expect(
        card.getByText(/Live, removed from the draft/),
      ).toBeVisible();
      await capture(
        page,
        info,
        "positions",
        '[aria-label="Where visitors find this page"]',
      );
      await card
        .getByRole("link", { name: "Add to a menu — Footer menu" })
        .press("Enter");
      await expect(page).toHaveURL(`${menus}/${footer}`);
      await expect(
        page.getByRole("combobox", { name: /^(Site|Menu)$/ }),
      ).toHaveCount(0);
      await expect(label(row(page, title))).toBeFocused();
      await expect(
        row(page, title).getByText(/This page isn’t live/),
      ).toBeVisible();

      const draft = async () =>
        z
          .object({
            items: z.array(
              z.object({
                page: z.guid().nullable(),
                label: z.string(),
                id: z.string(),
              }),
            ),
          })
          .parse(
            await (
              await page.request.get(`${root}/api/navigation/${footer}?depth=0`)
            ).json(),
          ).items;

      expect(await draft()).toHaveLength(1);
      await button(page, "Save").press("Enter");
      await expect
        .poll(draft)
        .toEqual([
          expect.objectContaining({ label: "Home" }),
          expect.objectContaining({ label: title, page: pageId }),
        ]);
      const saved = await draft();
      await page.reload();
      await expect(row(page, title)).toHaveCount(1);
      const nextTitle = `Renamed ${stamp.slice(0, 8)}`;

      const renamed = await page.request.patch(
        `${root}/api/pages/${pageId}?draft=true`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: { title: nextTitle },
        },
      );

      expect(renamed.status(), await renamed.text()).toBe(200);
      await page.goto(address);
      await expect(
        card.getByText(/In the draft, not published yet/),
      ).toBeVisible();
      await card
        .getByRole("link", { name: "Show in the menu — Footer menu" })
        .press("Enter");
      await expect(label(row(page, title))).toBeFocused();
      await expect(row(page, title)).toHaveCount(1);
      await button(row(page, title), "Change page").press("Enter");

      const option = page
        .getByRole("dialog")
        .getByRole("button", { name: new RegExp(nextTitle) });

      await expect(option).toHaveCount(1);
      await option.press("Enter");
      await expect(label(row(page, title))).toHaveValue(title);
      await button(row(page, title), "Use the page’s title").press("Enter");
      await expect(label(row(page, nextTitle))).toHaveValue(nextTitle);
      expect(await draft()).toEqual(saved);
      await button(page, "Save").press("Enter");
      await expect
        .poll(draft)
        .toEqual([saved[0], { ...saved[1], label: nextTitle }]);
    } finally {
      await db.query(
        "delete from cms.save_receipts where tenant=$2 and (document_id=any($1::uuid[]) or document_id in (select id from cms.navigation where label=any($3::text[]) and tenant=$2))",
        [ids, TENANTS.second, names],
      );
      await db.query(
        "delete from cms._pages_v where parent_id=any($1::uuid[]) and version_tenant=$2",
        [ids, TENANTS.second],
      );
      await db.query(
        "delete from cms.navigation where label=any($1::text[]) and tenant=$2",
        [names, TENANTS.second],
      );
      await db.query(
        "delete from cms.pages where id=any($1::uuid[]) and tenant=$2",
        [ids, TENANTS.second],
      );
      await db.end();
    }
  });
}
