import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

import { authMailPorts } from "../../scripts/e2e/auth-mail-ports.mjs";
import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForMotionToEnd } from "./helpers/overlay";
import {
  createPerson,
  deletePerson,
  documentScopeHeaders,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const screenshots = process.env.E2E_RESOURCE_LIBRARY_SCREENSHOT_DIR;
const missionaryURL = `http://localhost:${authMailPorts().missionary}`;
const staffRoute = "/settings/resource-library";
const destination = "https://help.example.org/letters";
const title = `Writing home ${runTag}`;
const other = `Zebra crossing ${runTag}`;
let administrator: Person | null = null;
let finance: Person | null = null;
let missionary: Person | null = null;

async function signInPerson(page: Page, person: Person | null) {
  if (!person) {
    throw new Error("Expected the resource library fixture person");
  }

  await signIn(page, person.email, person.password);
}

async function openMissionary(browser: Browser) {
  const context = await browser.newContext({
    baseURL: missionaryURL,
    viewport: { width: 1280, height: 900 },
  });

  await context.route(`${new URL(destination).origin}/**`, async (route) => {
    await route.fulfill({ contentType: "text/html", body: "<h1>Letters</h1>" });
  });

  const page = await context.newPage();
  await signInPerson(page, missionary);

  return page;
}

async function removeLibrary() {
  if (!env?.dbUrl) {
    return;
  }

  await withOwner(env, async (db) => {
    await db.query("begin");
    await db.query(
      "update public.workspace_resources set publication_state = 'unpublished', current_publication = null where tenant_id = $1",
      [DEMO],
    );

    for (const table of [
      "workspace_resource_withdrawals",
      "workspace_resource_publications",
    ]) {
      await db.query(
        `alter table public.${table} disable trigger ${table}_no_mutate`,
      );
      await db.query(`delete from public.${table} where tenant_id = $1`, [
        DEMO,
      ]);
      await db.query(
        `alter table public.${table} enable always trigger ${table}_no_mutate`,
      );
    }

    await db.query(
      "delete from public.workspace_resources where tenant_id = $1",
      [DEMO],
    );
    await db.query("commit");
  });
}

async function look(page: Page, name: string, heading: string) {
  const scope = name.startsWith("missionary") ? "#workspace-content" : "main";

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      colorScheme === "dark",
    );

    for (const [device, width, height] of [
      ["desktop", 1280, 1100],
      ["phone", 320, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(
        page.getByRole("heading", { level: 1, name: heading }),
      ).toBeVisible();

      const sideways = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );

      expect(sideways, `${name} ${device}`).toBeLessThanOrEqual(0);

      await waitForMotionToEnd(page.locator("html"));

      const { violations } = await new AxeBuilder({ page })
        .include(scope)
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(violations).toEqual([]);

      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/${name}-${device}-${colorScheme}.png`,
          fullPage: true,
        });
      }
    }
  }

  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function tabTo(
  page: Page,
  role: "button" | "checkbox" | "link",
  name: string | RegExp,
) {
  const target = page.getByRole("main").getByRole(role, { name, exact: true });

  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused({ timeout: 50 });
  }).toPass({ intervals: [0], timeout: 60_000 });
}

async function publishResource(page: Page, name: string, category: string) {
  const main = page.getByRole("main");
  await page.goto(`/${DEMO}${staffRoute}/${randomUUID()}`);
  await main.getByLabel("Title", { exact: true }).fill(name);
  await main.getByLabel("Description", { exact: true }).fill(`About ${name}`);
  await main.getByLabel("Web address", { exact: true }).fill(destination);
  await main.getByLabel("Category (optional)").fill(category);
  await main.getByRole("checkbox", { name: "Missionaries" }).click();
  await main.getByRole("button", { name: "Save draft" }).click();
  await expect(main.getByText("Draft saved.")).toBeVisible();
  await main.getByRole("checkbox", { name: /I opened this link/ }).click();
  await main
    .getByRole("checkbox", { name: /Our organization may share/ })
    .click();
  await main.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(
    main.getByText("Published. Missionaries can find it now."),
  ).toBeVisible();
}

test.describe("AL-2145: a curator publishes a resource and a missionary finds it", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "One run opens both apps.",
    );
    test.setTimeout(900_000);

    if (!env?.dbUrl) {
      throw new Error("The resource library journey needs the local stack");
    }

    await removeLibrary();
    administrator = await createPerson(env, `library-admin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: true },
    ]);
    finance = await createPerson(env, `library-fin-${runTag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "finance", admin: false },
    ]);
    missionary = await createPerson(env, `library-mis-${runTag}`, [
      { role: "missionary", tenantId: DEMO },
    ]);

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The resource library journey needs a baseURL");
    }

    const unknown = randomUUID();
    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/settings`,
      `/${DEMO}${staffRoute}`,
      `/${DEMO}${staffRoute}/${unknown}`,
      "/api/admin/resource-library",
      `/api/admin/resource-library/${unknown}`,
    ]);
    await warmUpRoutes(missionaryURL, [
      "/login",
      `/${DEMO}/resources`,
      `/${DEMO}/resources/library/${unknown}`,
      "/api/missionary/resources",
      "/api/missionary/resources/entry",
      `/api/missionary/resources/${unknown}`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await removeLibrary();
    await deletePerson(env, administrator);
    await deletePerson(env, finance);
    await deletePerson(env, missionary);
  });

  test("a missionary finds no Resources before anything is published", async ({
    browser,
  }) => {
    const page = await openMissionary(browser);

    const entry = page.waitForResponse((response) =>
      response.url().endsWith("/api/missionary/resources/entry"),
    );

    await page.goto(`/${DEMO}`);
    expect((await entry).status()).toBe(200);
    await expect(
      page.getByRole("link", { name: "Partners", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Resources", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${DEMO}/resources`);
    await expect(page.getByText("Nothing here right now")).toBeVisible();
    await page.context().close();
  });

  test("a curator writes, checks and publishes with the keyboard alone", async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, administrator);
    await page.goto(`/${DEMO}/settings`);

    const main = page.getByRole("main");
    await main.getByRole("link", { name: /Resource library/ }).click();
    await expect(main.getByText("No resources yet")).toBeVisible();
    await look(page, "staff-empty-library", "Resource library");
    await main.getByRole("button", { name: "Add resource" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      main.getByText("Not published", { exact: true }),
    ).toBeVisible();

    await main.getByLabel("Title", { exact: true }).focus();
    await page.keyboard.type(title);
    await page.keyboard.press("Tab");
    await page.keyboard.type("For your first letter home.");
    await page.keyboard.press("Tab");
    await page.keyboard.type("http://help.example.org/letters");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Fundraising");
    await page.keyboard.press("Tab");
    await page.keyboard.type("English");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Web page");
    await tabTo(page, "checkbox", "Missionaries");
    await page.keyboard.press("Space");
    await tabTo(page, "button", "Save draft");
    await page.keyboard.press("Enter");
    await expect(main.getByText("The draft wasn’t saved")).toBeVisible();

    const address = main.getByLabel("Web address", { exact: true });
    await expect(address).toHaveAttribute("aria-invalid", "true");
    await look(page, "staff-address-refused", "Resource");
    await address.fill(destination);
    await tabTo(page, "button", "Save draft");
    await page.keyboard.press("Enter");
    await expect(main.getByText("Draft saved.")).toBeVisible();

    await main.getByRole("tab", { name: "Write" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(
      main
        .getByRole("region", { name: "Preview" })
        .getByText("Opens help.example.org in a new tab."),
    ).toBeVisible();
    await look(page, "staff-preview", "Resource");

    await tabTo(page, "checkbox", /I opened this link/);
    await page.keyboard.press("Space");
    await tabTo(page, "checkbox", /Our organization may share/);
    await page.keyboard.press("Space");
    await tabTo(page, "button", "Publish");
    await page.keyboard.press("Enter");
    await expect(
      main.getByText("Published. Missionaries can find it now."),
    ).toBeVisible();
    await look(page, "staff-published", "Resource");
    await publishResource(page, other, "Travel");
    await main.getByRole("link", { name: "Resource library" }).click();
    await expect(main.getByText("2 resources")).toBeVisible();
    await look(page, "staff-library", "Resource library");
  });

  test("a missionary finds it, opens it and comes back to the same place", async ({
    browser,
  }) => {
    test.setTimeout(900_000);

    const page = await openMissionary(browser);
    await page.goto(`/${DEMO}`);

    const resources = page.getByRole("link", {
      name: "Resources",
      exact: true,
    });

    await resources.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/resources$/);

    const main = page.getByRole("main");
    const found = main.getByRole("link", { name: new RegExp(title) });
    const zebra = main.getByRole("link", { name: new RegExp(other) });
    await expect(found).toBeVisible();
    await expect(zebra).toBeVisible();
    await expect(found).toContainText("Fundraising · English · Web page");
    await look(page, "missionary-library", "Resources");

    await main.getByRole("searchbox", { name: "Search resources" }).focus();
    await page.keyboard.type("WRITING");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/resources\?q=WRITING$/);
    await expect(main.getByText("1 resource found")).toBeVisible();
    await expect(zebra).toHaveCount(0);
    await tabTo(page, "link", "Fundraising");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/q=WRITING&category=Fundraising$/);
    await expect(found).toBeVisible();

    await found.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    await look(page, "missionary-resource", title);

    const open = main.getByRole("link", { name: /Open resource/ });
    await expect(open).toHaveAttribute("rel", "noopener noreferrer");

    const opened = page.context().waitForEvent("page");
    await open.focus();
    await page.keyboard.press("Enter");

    const site = await opened;
    await expect(site).toHaveURL(destination);
    await expect(site.getByRole("heading", { name: "Letters" })).toBeVisible();
    expect(
      await site.evaluate(
        () => window.opener === null && document.referrer === "",
      ),
    ).toBe(true);
    await site.close();

    await page.goBack();
    await expect(page).toHaveURL(/q=WRITING&category=Fundraising$/);
    await expect(
      main.getByRole("searchbox", { name: "Search resources" }),
    ).toHaveValue("WRITING");
    await expect(found).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    await main.getByRole("link", { name: "Resources", exact: true }).click();
    await expect(page).toHaveURL(/q=WRITING&category=Fundraising$/);
    await expect(found).toBeFocused();

    await main
      .getByRole("searchbox", { name: "Search resources" })
      .fill("nothing like this");
    await page.keyboard.press("Enter");
    await expect(main.getByText("Nothing found")).toBeVisible();
    await look(page, "missionary-nothing-found", "Resources");
    await main.getByRole("link", { name: "Show everything" }).click();
    await expect(zebra).toBeVisible();
    await page.context().close();
  });

  test("a withdrawn resource leaves the missionary's list, search and its own address", async ({
    browser,
    page,
  }) => {
    test.setTimeout(900_000);

    const reader = await openMissionary(browser);
    const readerMain = reader.getByRole("main");
    await reader.goto(`/${DEMO}/resources`);

    const found = readerMain.getByRole("link", { name: new RegExp(title) });
    await found.click();
    await expect(
      reader.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, administrator);
    await page.goto(`/${DEMO}${staffRoute}`);

    const main = page.getByRole("main");
    await main.getByRole("link", { name: new RegExp(title) }).click();
    await main.getByRole("button", { name: "Withdraw", exact: true }).click();
    await expect(
      main.getByText("Withdrawn. Missionaries no longer see it."),
    ).toBeVisible();
    await expect(main.getByLabel("Title", { exact: true })).toHaveValue(title);
    await look(page, "staff-withdrawn", "Resource");

    await reader.reload();
    await expect(
      reader.getByText("This resource isn’t available"),
    ).toBeVisible();
    await expect(reader.getByText(title)).toHaveCount(0);
    await look(reader, "missionary-not-available", "Resource");
    await reader.goto(`/${DEMO}/resources?q=writing`);
    await expect(readerMain.getByText("Nothing found")).toBeVisible();
    await reader.goto(`/${DEMO}/resources`);
    await expect(readerMain.getByText("1 resource")).toBeVisible();
    await expect(
      readerMain.getByRole("link", { name: "Travel", exact: true }),
    ).toBeVisible();
    await expect(
      readerMain.getByRole("link", { name: "Fundraising", exact: true }),
    ).toHaveCount(0);
    await reader.context().close();
  });

  test("staff without the capability get no link, no editor and no answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInPerson(page, finance);
    await page.goto(`/${DEMO}${staffRoute}`);
    await expect(
      page.getByText("No access to the resource library"),
    ).toBeVisible();
    await expect(page.locator(`a[href$="${staffRoute}"]`)).toHaveCount(0);

    const refused = await page.request.get("/api/admin/resource-library", {
      headers: await documentScopeHeaders(page),
    });

    expect(refused.status()).toBe(403);
  });
});
