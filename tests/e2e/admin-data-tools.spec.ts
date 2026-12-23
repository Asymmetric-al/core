import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import {
  IMPORTS,
  SECRET_VALUES,
  UNKNOWN_IMPORT,
  VALUES_TAB,
} from "./fixtures/data-tools-scenario";
import {
  openAs,
  PERSONAS,
  setScenario,
  switchesWith,
} from "./helpers/data-tools";
import type { Persona } from "./helpers/data-tools";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { TENANTS, tenantPath } from "./helpers/tenant-address";

const expect = baseExpect.configure({
  timeout: 90_000,
});

const NO_ACCESS = "You don't have access to Data Tools.";
const LOAD_FAILED = "This page couldn't load. Your import is safe.";

const HIDDEN =
  "Values are hidden on every Data Tools page until you turn this off or sign out.";

const TABS = ["Imports", "Switch", "Remembered mappings"];

const at = (path: string) => tenantPath(TENANTS.demo, path);
const importAt = (id: string) => at(`/data-tools/imports/${id}`);
const UNKNOWN_ROUTE = at("/zzz-no-such-page");

const ADDRESSES = [
  "/data-tools",
  "/data-tools/imports",
  `/data-tools/imports/${IMPORTS.own.id}`,
  "/data-tools/switch",
  "/data-tools/remembered-mappings",
  VALUES_TAB.href,
].map(at);

const PERSONA_NAMES: Persona[] = [
  "admin",
  "manage",
  "manageWithGifts",
  "prepareOnly",
  "view",
  "noAccess",
  "clearedReviewer",
];

const HOLDERS = PERSONA_NAMES.filter(
  (name) =>
    PERSONAS[name].level !== null || PERSONAS[name].permissions.length > 0,
);

function baseURL(): string {
  const url = test.info().project.use.baseURL;

  if (url === undefined) {
    throw new Error("The project has no base URL.");
  }

  return url;
}

test.beforeEach(async ({ context }) => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  await hideNextDevOverlay(context);
});

const sections = (page: Page) =>
  page.getByRole("navigation", { name: "Data Tools sections" });

const entry = (page: Page) =>
  page
    .locator("[data-sidebar=content]")
    .getByRole("link", { name: "Data Tools", exact: true });

const hideValues = (page: Page) =>
  page.getByRole("switch", { name: "Hide values" });

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

async function answer(page: Page, address: string) {
  const response = await page.request.get(address, { maxRedirects: 0 });
  const body = await response.text();

  return {
    status: response.status(),
    type: response.headers()["content-type"],
    cache: response.headers()["cache-control"],
    body: body
      .replaceAll(/<script\b[\s\S]*?<\/script>/g, "")
      .replaceAll(/<link\b[^>]*>/g, "")
      .replaceAll(/\snonce="[^"]*"/g, ""),
    raw: body,
  };
}

async function searchFor(page: Page, words: string) {
  await page
    .getByRole("button", { name: /search/i })
    .first()
    .click();
  const search = page.getByRole("dialog");
  await search.getByRole("combobox").fill(words);

  return search;
}

async function tabTo(page: Page, target: Locator, steps = 14) {
  for (let step = 0; step < steps; step += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) {
      return;
    }

    await page.keyboard.press("Tab");
  }
}

test.describe("Data Tools in the menu", () => {
  test("shows one entry beside Administration, in search and on Home", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "view");
    await page.goto(at("/"));
    await expect(entry(page)).toHaveCount(1);

    const titles = await page
      .getByRole("list", { name: "System" })
      .getByRole("link")
      .allTextContents();

    const place = titles.indexOf("Data Tools");
    expect(titles[place - 1]).toMatch(/^Admin/);

    await expect(
      page.getByRole("button", { name: /(?:Show|Hide) Data Tools pages/ }),
    ).toHaveCount(0);

    await expect(
      page
        .locator("main")
        .getByRole("link", { name: /Data Tools/ })
        .first(),
    ).toBeVisible();

    const search = await searchFor(page, "Data Tools");
    await expect(
      search.getByRole("option", { name: "Data Tools", exact: true }),
    ).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${at("/data-tools/imports")}$`));
    await expect(entry(page)).toHaveAttribute("aria-current", "page");
  });

  test("opens from the keyboard with visible focus", async ({ page }) => {
    await openAs(page, baseURL(), "view");
    await page.goto(at("/settings/teams"));
    await expect(entry(page)).toBeVisible();

    await page
      .locator("[data-sidebar=content]")
      .getByRole("link", { name: /^Admin/ })
      .first()
      .focus();

    await tabTo(page, entry(page));
    await expect(entry(page)).toBeFocused();

    expect(
      await entry(page).evaluate((link) => {
        const { boxShadow, outlineStyle } = getComputedStyle(link);

        return (
          link.matches(":focus-visible") &&
          (boxShadow !== "none" || outlineStyle !== "none")
        );
      }),
    ).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${at("/data-tools/imports")}$`));
  });

  test("follows grants and kinds at the next page load, and the browser never receives a hidden entry", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "noAccess");

    const received = async () => {
      const response = await page.goto(at("/"));
      await expect(
        page.getByRole("link", { name: /^Admin/ }).first(),
      ).toBeVisible();

      return (await response?.text()) ?? "";
    };

    expect(await received()).not.toMatch(/Data Tools|data-tools/);
    await expect(entry(page)).toHaveCount(0);

    await setScenario(page, baseURL(), "view");
    expect(await received()).toContain("Data Tools");
    await expect(entry(page)).toHaveCount(1);

    await setScenario(page, baseURL(), "view", {
      switches: await switchesWith(["people_import"], ["people_import"]),
    });
    expect(await received()).not.toMatch(/Data Tools|data-tools/);
    await expect(entry(page)).toHaveCount(0);

    await expect(
      page.locator("main").getByRole("link", { name: /Data Tools/ }),
    ).toHaveCount(0);
    const search = await searchFor(page, "Data Tools");
    await expect(
      search.getByRole("option", { name: "Data Tools", exact: true }),
    ).toHaveCount(0);

    await page.goto(at("/data-tools/imports"));
    await expect(sections(page)).toBeVisible();
  });
});

test.describe("Data Tools sections", () => {
  test("gives each section its own address, with Back, Forward and reload", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "manage");
    await page.goto(at("/data-tools"));
    await expect(page).toHaveURL(new RegExp(`${at("/data-tools/imports")}$`));
    await expect(sections(page).getByRole("link")).toHaveText([
      ...TABS,
      VALUES_TAB.label,
    ]);

    for (const [name, path] of [
      ["Switch", "/data-tools/switch"],
      ["Remembered mappings", "/data-tools/remembered-mappings"],
      ["Imports", "/data-tools/imports"],
    ] as const) {
      await sections(page).getByRole("link", { name }).click();
      await expect(page).toHaveURL(new RegExp(`${at(path)}$`));
      await expect(sections(page).locator('[aria-current="page"]')).toHaveText(
        name,
      );
      await expect(heading(page, name)).toBeVisible();
    }

    await page.goBack();
    await expect(sections(page).locator('[aria-current="page"]')).toHaveText(
      "Remembered mappings",
    );
    await page.goForward();
    await expect(sections(page).locator('[aria-current="page"]')).toHaveText(
      "Imports",
    );

    const listState = `${at("/data-tools/imports")}?status=waiting&page=2`;
    await page.goto(listState);
    await page.reload();
    await expect(page).toHaveURL(/status=waiting&page=2$/);
    await expect(sections(page).locator('[aria-current="page"]')).toHaveText(
      "Imports",
    );
  });

  for (const persona of HOLDERS) {
    test(`opens every section for ${persona}`, async ({ page }) => {
      await openAs(page, baseURL(), persona);

      for (const address of ADDRESSES) {
        const { status, raw } = await answer(page, address);
        expect([address, status < 400]).toEqual([address, true]);
        expect(raw).not.toContain(NO_ACCESS);
      }
    });
  }
});

test.describe("Without access", () => {
  test("shows one page at every address and sends one request", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "noAccess");
    const seen: (string | null)[] = [];

    for (const address of [
      ...ADDRESSES,
      importAt(UNKNOWN_IMPORT),
      importAt(IMPORTS.foreign.id),
      at("/data-tools/anything/else"),
    ]) {
      const response = await page.goto(address);
      expect(response?.status()).toBe(200);
      await expect(heading(page, NO_ACCESS)).toBeVisible();
      await expect(sections(page)).toHaveCount(0);
      seen.push(await page.locator("main").textContent());
    }

    expect(new Set(seen).size).toBe(1);

    const button = page.getByRole("button", { name: "Request access" });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.locator("main").getByText("Your request was sent."),
    ).toBeVisible();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toBeFocused();
  });

  test("records the request under its own name", async ({ page }) => {
    const { id } = await openAs(page, baseURL(), "noAccess");
    await page.goto(at("/data-tools/imports"));
    await page.getByRole("button", { name: "Request access" }).click();
    await expect(
      page.locator("main").getByText("Your request was sent."),
    ).toBeVisible();

    await setScenario(page, baseURL(), "view", { id });
    await page.goto(at(VALUES_TAB.href));
    await expect(
      page.getByRole("list", { name: "Requests" }).getByRole("listitem"),
    ).toHaveText(["Request access to Data Tools"]);
  });

  test("shows the same page to an administrator while the service is unavailable", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "admin", { module: "unavailable" });
    await page.goto(at("/data-tools/switch"));
    await expect(heading(page, NO_ACCESS)).toBeVisible();
    await expect(entry(page)).toHaveCount(0);
  });
});

test.describe("Unknown addresses", () => {
  test("answers an unknown import and another ministry's import alike", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "admin");
    const unknown = await answer(page, importAt(UNKNOWN_IMPORT));
    const foreign = await answer(page, importAt(IMPORTS.foreign.id));
    const missing = await answer(page, UNKNOWN_ROUTE);

    expect(foreign.raw).not.toContain(IMPORTS.foreign.name);
    expect(unknown.status).toBe(404);
    expect({ ...foreign, raw: "" }).toEqual({ ...unknown, raw: "" });
    expect({ ...missing, raw: "" }).toEqual({ ...unknown, raw: "" });
  });

  for (const persona of PERSONA_NAMES) {
    test(`answers ${persona} as an unknown address while the module is absent`, async ({
      page,
    }) => {
      await openAs(page, baseURL(), persona, { module: "absent" });
      const missing = await answer(page, UNKNOWN_ROUTE);
      expect(missing.status).toBe(404);

      for (const address of ADDRESSES) {
        const found = await answer(page, address);
        expect({ ...found, raw: "" }).toEqual({ ...missing, raw: "" });
        expect(found.raw).not.toContain(NO_ACCESS);
      }

      await page.goto(at("/"));
      await expect(entry(page)).toHaveCount(0);
    });
  }

  test("answers a browser that brings no scenario as an unknown address", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "admin");
    await page.context().clearCookies({ name: "asym_e2e_data_tools" });
    const missing = await answer(page, UNKNOWN_ROUTE);

    for (const address of ADDRESSES) {
      expect({ ...(await answer(page, address)), raw: "" }).toEqual({
        ...missing,
        raw: "",
      });
    }
  });

  test("runs no command while the module is absent", async ({ page }) => {
    const { id } = await openAs(page, baseURL(), "noAccess");
    await page.goto(at("/data-tools/imports"));
    await expect(heading(page, NO_ACCESS)).toBeVisible();
    await setScenario(page, baseURL(), "noAccess", { id, module: "absent" });

    const posted = page.waitForResponse(
      (response) => response.request().method() === "POST",
    );

    await page.getByRole("button", { name: "Request access" }).click();
    expect((await posted).status()).toBe(404);

    await setScenario(page, baseURL(), "view", { id });
    await page.goto(at(VALUES_TAB.href));
    await expect(heading(page, VALUES_TAB.label)).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Requests" }).getByRole("listitem"),
    ).toHaveCount(0);
  });
});

test.describe("A page that fails to load", () => {
  test("names the import, keeps the rest working and leads back to the list", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "view", { failImportRead: true });
    await page.goto(importAt(IMPORTS.own.id));

    await expect(heading(page, LOAD_FAILED)).toBeVisible();
    await expect(
      page.locator("main").getByText(IMPORTS.own.name),
    ).toBeVisible();
    await expect(entry(page)).toBeVisible();
    await sections(page).getByRole("link", { name: "Switch" }).click();
    await expect(heading(page, "Switch")).toBeVisible();
    await page.goBack();
    await expect(heading(page, LOAD_FAILED)).toBeVisible();
    await page.getByRole("link", { name: "Go to the Imports list" }).click();
    await expect(page).toHaveURL(new RegExp(`${at("/data-tools/imports")}$`));
    await expect(heading(page, "Imports")).toBeVisible();
  });
});

test.describe("Hide values", () => {
  const values = Object.values(SECRET_VALUES);

  test("takes values out of the response until it is turned off", async ({
    page,
  }) => {
    await openAs(page, baseURL(), "manage");
    await page.goto(at(VALUES_TAB.href));
    await expect(page.getByText(values[0] ?? "")).toBeVisible();
    await expect(hideValues(page)).not.toBeChecked();
    await expect(page.locator("main")).toContainText("Values are shown.");

    const bodies: Promise<string>[] = [];

    page.on("response", (response) => {
      if (response.url().includes("/data-tools")) {
        bodies.push(response.text().catch(() => ""));
      }
    });

    await hideValues(page).focus();
    await page.keyboard.press("Space");
    await expect(hideValues(page)).toBeChecked();
    await expect(hideValues(page)).toHaveAccessibleDescription(HIDDEN);

    for (const value of values) {
      await expect(page.getByText(value)).toHaveCount(0);
    }

    await expect(page.getByText("2 people")).toBeVisible();
    await expect(page.getByText("1 email needs fixing")).toBeVisible();
    await expect(heading(page, "Email")).toBeVisible();

    await sections(page).getByRole("link", { name: "Switch" }).click();
    await expect(heading(page, "Switch")).toBeVisible();
    await expect(hideValues(page)).toBeChecked();
    await page.goBack();
    await expect(page.getByText("2 people")).toBeVisible();
    await page.reload();
    await expect(hideValues(page)).toBeChecked();
    await expect(page.getByText("Hidden", { exact: true })).toHaveCount(2);

    const { raw } = await answer(page, at(VALUES_TAB.href));

    for (const body of [raw, ...(await Promise.all(bodies))]) {
      for (const value of values) {
        expect(body).not.toContain(value);
      }
    }

    await hideValues(page).click();
    await expect(hideValues(page)).not.toBeChecked();
    await expect(page.getByText(values[0] ?? "")).toBeVisible();
  });

  test("shows a person no more than they may read", async ({ page }) => {
    await openAs(page, baseURL(), "view");
    const { raw } = await answer(page, at(VALUES_TAB.href));

    for (const value of values) {
      expect(raw).not.toContain(value);
    }
  });
});

test.describe("On every Data Tools address", () => {
  test("asks no assistant and offers none", async ({ page }) => {
    await openAs(page, baseURL(), "admin");
    const asked: string[] = [];

    page.on("request", (request) => {
      if (
        /\/eve\b|\/api\/(?:ai|chat|assistant)|gateway\.ai|anthropic|openai/i.test(
          request.url(),
        )
      ) {
        asked.push(request.url());
      }
    });

    for (const address of ADDRESSES) {
      await page.goto(address);
      await expect(sections(page)).toBeVisible();
      await expect(
        page.getByRole("button", { name: /\bEve\b|assistant/i }),
      ).toHaveCount(0);
    }

    expect(asked).toEqual([]);
  });

  for (const width of [1280, 768, 320]) {
    test(`is accessible and unclipped at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openAs(page, baseURL(), "manage");

      const check = async (ready: ReturnType<typeof heading>) => {
        await expect(ready).toBeVisible();

        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(0);

        const { violations } = await new AxeBuilder({ page })
          .include("main")
          .analyze();

        expect(
          violations.filter(
            ({ impact }) => impact === "serious" || impact === "critical",
          ),
        ).toEqual([]);
      };

      await page.goto(at("/data-tools/remembered-mappings"));
      await check(heading(page, "Remembered mappings"));

      for (const tab of await sections(page).getByRole("link").all()) {
        await expect(tab).toBeInViewport({ ratio: 1 });
      }

      await page.goto(at("/data-tools/imports"));
      await check(heading(page, "Imports"));
      await page.goto(at("/data-tools/switch"));
      await check(heading(page, "Switch"));
      await page.goto(at(VALUES_TAB.href));
      await check(heading(page, VALUES_TAB.label));

      await setScenario(page, baseURL(), "view", { failImportRead: true });
      await page.goto(importAt(IMPORTS.own.id));
      await check(heading(page, LOAD_FAILED));
      await setScenario(page, baseURL(), "noAccess");
      await page.goto(at("/data-tools/imports"));
      await check(heading(page, NO_ACCESS));
    });
  }
});
