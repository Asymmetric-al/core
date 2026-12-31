import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Locator, Page, TestInfo } from "@playwright/test";
import type { Client } from "pg";
import { adminBaseURL } from "../base-urls";
import { releaseOrigin } from "./public-release";
import { NO_IDLE_CONNECTION, writeHeaders } from "./web-studio";
import { storedMenus } from "./web-studio-records";

const root = `${adminBaseURL}/web-studio`;
const menuApi = `${root}/api/navigation`;
const editor = (id: string) => `${root}/collections/navigation/${id}`;

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });

const mainGroup = "Our teams";

const additionalLinks = [
  { label: "Where we serve", href: "https://mission.example/locations" },
  { label: "Worker stories", href: "https://mission.example/stories" },
  { label: "Contact our team", href: "https://mission.example/contact" },
];

const footerGroup = "Get involved";
const customLabel = "Meet the teachers";
const host = "give-hope-demo.localhost";

const grouped = (group: string, label: string, href: string) => ({
  label: group,
  items: [expect.objectContaining({ label, href })],
});

async function publishMenu(page: Page, id: string) {
  await page.goto(editor(id));
  await button(page, "Publish").click();
  const dialog = page.getByRole("dialog", { name: "Publish navigation" });
  await button(dialog, "Publish now").click();
  await expect(dialog).toBeHidden();
  await expect(button(page, "Withdraw")).toBeVisible();
}

async function saveMenu(page: Page, id: string) {
  const saved = page.waitForResponse(
    (reply) =>
      reply.request().method() === "PATCH" &&
      new URL(reply.url()).pathname === `/web-studio/api/navigation/${id}`,
  );

  await button(page, "Save").press("Enter");
  expect((await saved).status()).toBe(200);
  await expect(button(page, "Save")).toBeDisabled();
}

async function chooseManagedPage(page: Page, id: string, title: string) {
  await page.goto(editor(id));
  const builder = page.getByRole("group", { name: "Menu items", exact: true });
  const addGroup = button(builder, "Add group");
  await expect(addGroup).toBeEnabled();
  await addGroup.press("Enter");
  const labels = builder.getByRole("textbox", { name: "Label", exact: true });
  await expect(labels).toHaveCount(additionalLinks.length + 2);
  await expect(labels.last()).toBeFocused();
  await labels.last().fill(mainGroup);
  const group = builder.getByRole("group", { name: new RegExp(mainGroup) });
  await button(group, "Add link to group").press("Enter");
  await expect(labels.last()).toBeFocused();
  await button(group, "Choose a page").press("Enter");
  const picker = page.getByRole("dialog", { name: "Choose a page" });
  await picker.getByRole("button", { name: new RegExp(title) }).press("Enter");
  await expect(labels.last()).toHaveValue(title);
  await saveMenu(page, id);
}

async function checkMenuPositions(page: Page, live: string, draft: string) {
  const positions = page.getByRole("region", {
    name: "Where visitors find this page",
  });

  const trail = (name: string) =>
    positions.getByRole("list", { name, exact: true }).getByRole("listitem");

  await expect(positions).toHaveAttribute("aria-busy", "false");
  await expect(trail("Footer menu, live and draft")).toHaveText([
    "Footer menu",
    footerGroup,
    customLabel,
  ]);

  if (live === draft) {
    await expect(trail("Main menu, live and draft")).toHaveText([
      "Main menu",
      mainGroup,
      live,
    ]);
  } else {
    await expect(trail("Main menu, live")).toHaveText([
      "Main menu",
      mainGroup,
      live,
    ]);
    await expect(trail("Main menu, draft")).toHaveText([
      "Main menu",
      mainGroup,
      draft,
    ]);
  }
}

async function inspectPreview(page: Page, path: string, scope: string) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({ path, animations: "disabled", fullPage: true });

  const scan = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (issue) => issue.impact === "serious" || issue.impact === "critical",
    ),
  ).toEqual([]);
}

async function checkPreview(
  page: Page,
  info: TestInfo,
  id: string,
  label: string,
  path: string,
  footer: boolean,
) {
  await page.goto(editor(id));
  const href = `/web-studio/preview/navigation/${id}`;

  const preview = page
    .locator(`a[href="${href}"]`)
    .filter({ visible: true })
    .first();

  await expect(preview).toBeVisible();
  const opened = page.waitForEvent("popup");
  await preview.press("Enter");
  const panel = await opened;

  try {
    await panel.setViewportSize({ width: 1440, height: 900 });

    const nav = panel.getByRole("navigation", {
      name: footer ? "Footer navigation" : "Main navigation",
    });

    await expect(panel.getByText("Private preview")).toBeVisible();
    const address = panel.locator("dd").filter({ hasText: path });
    await expect(address).toBeVisible();
    await expect(address).toHaveText(path);
    await expect(nav.getByRole("link")).toHaveCount(0);
    const destination = button(nav, label);

    const heading = nav.getByText(footer ? footerGroup : mainGroup, {
      exact: true,
    });

    if (!footer) {
      await expect(button(nav, "Open menu")).toBeHidden();
      await expect(nav.locator("[data-menu-list] > li")).toHaveCount(5);

      for (const link of additionalLinks) {
        await expect(button(nav, link.label)).toBeVisible();
      }
    }

    await expect(heading).toBeVisible();

    if (!footer) {
      await heading.press("Enter");
    }

    await expect(destination).toBeVisible();
    await expect(destination).toHaveAccessibleDescription(path);
    await inspectPreview(
      panel,
      info.outputPath(`saved-${footer ? "footer" : "main"}-${label}.png`),
      "main",
    );
    await destination.press("Enter");
    await expect(panel).toHaveURL(`${adminBaseURL}${href}`);

    if (footer) {
      await panel.setViewportSize({ width: 390, height: 844 });
      await expect(destination).toBeVisible();
      await inspectPreview(
        panel,
        info.outputPath(`saved-footer-mobile-${label}.png`),
        "main",
      );
    } else {
      await destination.press("Escape");
      await expect(nav.getByText(mainGroup, { exact: true })).toBeFocused();
      await panel.setViewportSize({ width: 390, height: 844 });
      const trigger = button(nav, "Open menu");
      await trigger.press("Enter");
      const drawer = panel.getByRole("dialog", { name: "Main navigation" });
      const choice = button(drawer, label);
      await expect(choice).toHaveAccessibleDescription(path);
      await inspectPreview(
        panel,
        info.outputPath(`saved-mobile-${label}.png`),
        '[role="dialog"]',
      );
      await choice.press("Escape");
      await expect(trigger).toBeFocused();
    }
  } finally {
    await panel.close();
  }
}

async function visitOldAddress(
  browser: Browser,
  info: TestInfo,
  oldPath: string,
  path: string,
  label: string,
) {
  const context = await browser.newContext();

  try {
    const visitor = await context.newPage();
    const origin = releaseOrigin(host);
    const response = await visitor.goto(origin + oldPath);
    expect(response?.status()).toBe(200);
    await expect(visitor).toHaveURL(origin + path);
    const previous = response?.request().redirectedFrom();
    expect(previous?.url()).toBe(origin + oldPath);
    expect(previous?.redirectedFrom()).toBeNull();
    expect((await previous?.response())?.status()).toBe(308);

    const main = visitor.getByRole("navigation", { name: "Main navigation" });

    const footer = visitor.getByRole("navigation", {
      name: "Footer navigation",
    });

    for (const width of [1440, 820, 390]) {
      await visitor.setViewportSize({ width, height: 900 });

      const bottom = footer.getByRole("link", {
        name: customLabel,
        exact: true,
      });

      await expect(bottom).toBeVisible();
      await expect(bottom).toHaveAttribute("href", path);
      const mobile = width < 1440;

      if (!mobile) {
        await expect(button(main, "Open menu")).toBeHidden();
        await expect(main.locator("[data-menu-list] > li")).toHaveCount(5);

        for (const link of additionalLinks) {
          await expect(
            main.getByRole("link", { name: link.label, exact: true }),
          ).toHaveAttribute("href", link.href);
        }
      }

      const open = mobile
        ? button(main, "Open menu")
        : main.getByText(mainGroup, { exact: true });

      await open.press("Enter");

      const menu = mobile
        ? visitor.getByRole("dialog", { name: "Main navigation" })
        : main;

      const top = menu.getByRole("link", { name: label, exact: true });
      await expect(top).toBeVisible();
      await expect(top).toHaveAttribute("href", path);
      await expect(top).toHaveAttribute("aria-current", "page");
      await expect(top).toBeInViewport({ ratio: 1 });
      await visitor.screenshot({
        animations: "disabled",
        path: info.outputPath(`visitor-${width}-${label}.png`),
      });
      await top.press("Escape");
      await expect(open).toBeFocused();
    }
  } finally {
    await context.close();
  }
}

async function visitMovedArticle(
  browser: Browser,
  info: TestInfo,
  teamPath: string,
  teamTitle: string,
) {
  const visitor = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });

  try {
    const origin = releaseOrigin(host);
    const response = await visitor.goto(`${origin}${teamPath}/lead`);
    expect(response?.status()).toBe(200);
    const article = visitor.getByRole("article");
    await expect(article.locator("time")).toHaveAttribute(
      "datetime",
      "2026-11-12",
    );
    await expect(button(article, "Play video: Our first day")).toBeVisible();
    await expect(article.locator("iframe")).toHaveCount(0);
    await expect(
      article.getByRole("link", { name: "Watch on YouTube: Our first day" }),
    ).toHaveAttribute("href", /Qx9_rBdf-H0/);

    const trail = article.getByRole("navigation", { name: "Breadcrumb" });
    await expect(trail.getByRole("link", { name: teamTitle })).toHaveAttribute(
      "href",
      teamPath,
    );
    const parentPath = teamPath.slice(0, teamPath.lastIndexOf("/"));
    const parent = trail.getByRole("link", { name: /^Live Branch Parent / });
    await expect(parent).toHaveAttribute("href", parentPath);
    await visitor.screenshot({
      path: info.outputPath("moved-article.png"),
      fullPage: true,
    });
    await parent.press("Enter");
    await expect(visitor).toHaveURL(origin + parentPath);
    await expect(
      article.getByRole("heading", { name: "Reading together" }),
    ).toBeVisible();
    await expect(
      article.getByText("Volunteers read with each class."),
    ).toBeVisible();
    const picture = article.getByRole("img", { name: /^School garden / });
    await expect(picture).toBeVisible();
    await expect
      .poll(() =>
        picture.evaluate(
          (node) => node instanceof HTMLImageElement && node.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await visitor.screenshot({
      path: info.outputPath("moved-parent.png"),
      fullPage: true,
    });
  } finally {
    await visitor.close();
  }
}

export async function pairedMenuJourney(
  page: Page,
  db: Client,
  site: string,
  child: string,
  title: string,
) {
  const headers = {
    ...(await writeHeaders(page, adminBaseURL)),
    ...NO_IDLE_CONNECTION,
  };

  async function readMenu(purpose: "primary" | "footer") {
    const menus = await storedMenus(site);
    const menu = menus.find((item) => item.purpose === purpose);

    if (!menu) {
      throw new Error(`Expected the ${purpose} menu of this website`);
    }

    return menu;
  }

  const original = await readMenu("primary");
  const originalFooter = await readMenu("footer");
  const main = original.id;
  const footer = originalFooter.id;
  const published = new Set<string>();
  const renamed = `New ${title}`;

  async function replaceItems(id: string, items: object[], updatedAt: string) {
    const change = await page.request.patch(`${menuApi}/${id}`, {
      headers,
      data: { items, updatedAt },
    });

    expect(change.status(), await change.text()).toBe(200);
  }

  async function checkVisitor(path: string, label: string) {
    const { rows } = await db.query(
      "select navigation from public.read_public_site($1)",
      [host],
    );

    expect(rows).toEqual([
      {
        navigation: expect.objectContaining({
          items: [
            expect.objectContaining({ label: "Start", href: "/" }),
            ...additionalLinks.map((link) => expect.objectContaining(link)),
            grouped(mainGroup, label, path),
          ],
          footer: expect.objectContaining({
            items: [grouped(footerGroup, customLabel, path)],
          }),
        }),
      },
    ]);
  }

  return {
    async prepare(path: string) {
      await replaceItems(
        main,
        [
          { kind: "link", label: "Start", sitePath: "/" },
          ...additionalLinks.map((link) => ({ kind: "link", ...link })),
        ],
        original.updatedAt,
      );
      await chooseManagedPage(page, main, title);

      await replaceItems(
        footer,
        [
          {
            kind: "group",
            label: footerGroup,
            links: [{ kind: "link", page: child, label: customLabel }],
          },
        ],
        originalFooter.updatedAt,
      );
      await publishMenu(page, footer);
      published.add(footer);
      await publishMenu(page, main);
      published.add(main);
      await checkVisitor(path, title);

      await page.goto(`${root}/collections/pages/${child}`);
      await checkMenuPositions(page, title, title);

      const show = page.getByRole("link", {
        name: "Show in the menu — Footer menu",
        exact: true,
      });

      await show.press("Enter");
      await expect(page).toHaveURL(editor(footer));

      const label = page
        .getByRole("group", { name: "Menu items", exact: true })
        .getByRole("textbox", { name: "Label", exact: true })
        .last();

      await expect(label).toHaveValue(customLabel);
      await expect(label).toBeFocused();
      await page
        .getByRole("link", { name: `Back to “${title}”` })
        .press("Enter");
      await expect(show).toBeFocused();
      const field = page.getByRole("textbox", { name: /^Title/ });

      const spoken = page
        .locator("[data-web-studio-save-announcer]")
        .getByRole("status");

      const writes: number[] = [];

      page.on("response", (response) => {
        if (
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === `/web-studio/api/pages/${child}`
        ) {
          writes.push(response.status());
        }
      });
      await expect(field).toHaveValue(title);
      await page.context().setOffline(true);

      try {
        await field.fill(renamed);
        await expect(spoken).toHaveText(
          "Your latest changes are not saved. We'll keep trying.",
        );
        expect(writes).toEqual([]);
        await expect(field).toHaveValue(renamed);
      } finally {
        await page.context().setOffline(false);
      }

      await expect(spoken).toHaveText("Your changes are saved.");
      await page.reload();
      await expect(field).toHaveValue(renamed);
      expect(writes).toEqual([200]);
      await button(page, "Publish").click();
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await button(dialog, "Publish now").click();
      await expect(dialog).toBeHidden();
      await checkVisitor(path, title);
    },
    async pair(dialog: Locator) {
      await dialog
        .getByRole("combobox", { name: /Publish navigation together/ })
        .click();
      await page.getByRole("option", { name: /^Main menu/ }).click();
    },
    async verify(
      browser: Browser,
      info: TestInfo,
      oldPath: string,
      path: string,
    ) {
      await checkVisitor(path, title);

      const address = await db.query(
        "select path,site_id from public.read_public_old_address($1,$2)",
        [host, oldPath],
      );

      expect(address.rows).toEqual([{ path, site_id: site }]);
      await visitOldAddress(browser, info, oldPath, path, title);
      await checkPreview(page, info, footer, customLabel, path, true);
      await checkPreview(page, info, main, title, path, false);

      const builder = page.getByRole("group", {
        name: "Menu items",
        exact: true,
      });

      await builder
        .getByRole("button", { name: /^Use .*title$/ })
        .press("Enter");
      await expect(
        builder.getByRole("textbox", { name: "Label", exact: true }).last(),
      ).toHaveValue(renamed);
      await saveMenu(page, main);
      await checkPreview(page, info, main, renamed, path, false);
      await checkVisitor(path, title);
      await page.goto(`${root}/collections/pages/${child}`);
      await checkMenuPositions(page, title, renamed);
      await publishMenu(page, main);
      await checkVisitor(path, renamed);
      await page.goto(`${root}/collections/pages/${child}`);
      await checkMenuPositions(page, renamed, renamed);
      await visitOldAddress(browser, info, oldPath, path, renamed);
      await visitMovedArticle(browser, info, path, renamed);
    },
    async restore(
      withdraw: (page: Page, url: string, live: boolean) => Promise<void>,
    ) {
      for (const id of published) {
        await withdraw(page, editor(id), true);
      }

      for (const menu of [original, originalFooter]) {
        const { updatedAt } = await readMenu(menu.purpose);
        await replaceItems(menu.id, menu.items, updatedAt);
      }
    },
  };
}
