import { AxeBuilder } from "@axe-core/playwright";

import { expect, test } from "./test";

import type { Page, TestInfo } from "@playwright/test";

const WORKSPACE_PALETTES = [
  {
    workspace: "donor",
    dialogName: "Donor navigation",
    settingsPath: "/donor-dashboard/settings",
  },
  {
    workspace: "missionary",
    dialogName: "Missionary navigation",
    settingsPath: "/settings",
  },
] as const;

async function applyDarkClassIfConfigured(page: Page, testInfo: TestInfo) {
  if (testInfo.project.use.colorScheme === "dark") {
    await page
      .locator("html")
      .evaluate((element) => element.classList.add("dark"));
  }
}

async function expectMissionaryHeaderControls(
  page: Page,
  workspace: "donor" | "missionary",
) {
  if (workspace !== "missionary") {
    return;
  }

  await expect(page.getByRole("button", { name: "Notifications" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Toggle theme" })).toHaveCount(
    0,
  );
  // Help left the header for the account menu ("About this app"), whose
  // trigger keeps a full touch target.
  await expect(
    page.getByRole("button", { name: "Help", exact: true }),
  ).toHaveCount(0);
  const phone = (page.viewportSize()?.width ?? 1280) < 768;

  if (phone) {
    await page
      .locator("header")
      .getByRole("button", { name: "Toggle Sidebar", exact: true })
      .click();
  }

  const account = page.getByRole("button", {
    name: "Account menu for AL Avery Lopez",
  });

  const accountSize = await account.boundingBox();
  expect(accountSize?.width).toBeGreaterThanOrEqual(44);
  expect(accountSize?.height).toBeGreaterThanOrEqual(44);
  await account.click();
  await expect(
    page.getByRole("menuitem", { name: "About this app", exact: true }),
  ).toHaveAttribute("href", "/help/about");
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();

  if (phone) {
    await page.keyboard.press("Escape");
    await expect(account).toBeHidden();
  }
}

test("missionary public routes never mount or intercept workspace search", async ({
  page,
}) => {
  for (const pathname of [
    "/login",
    "/register",
    "/forgot-password",
    "/no-access",
    "/auth/callback",
    "/invite",
    "/auth/link/example",
    "/boneyard/capture",
  ]) {
    await page.goto(
      `/workspace.html?workspace=missionary&pathname=${encodeURIComponent(pathname)}`,
    );
    await expect(
      page.getByRole("heading", { name: "Missionary workspace contracts" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Search missionary pages" }),
    ).toHaveCount(0);

    const allowed = await page.evaluate(() => {
      const shortcut = new KeyboardEvent("keydown", {
        key: "k",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });

      return window.dispatchEvent(shortcut);
    });

    expect(allowed).toBe(true);
    await page.keyboard.press("Meta+k");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("shared palette preserves light and dark token contrast and keyboard dismissal", async ({
  page,
}, testInfo) => {
  await page.goto("/workspace.html?workspace=shared");

  await applyDarkClassIfConfigured(page, testInfo);

  const trigger = page.getByRole("button", { name: "Search shared pages" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Shared navigation" });
  await expect(
    dialog.getByRole("combobox", { name: "Search shared navigation" }),
  ).toBeFocused();

  const result = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .analyze();

  expect(result.violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

for (const { workspace, dialogName, settingsPath } of WORKSPACE_PALETTES) {
  test(`${workspace} palette supports keyboard navigation and Escape focus return`, async ({
    page,
  }) => {
    await page.goto(`/workspace.html?workspace=${workspace}`);

    const trigger = page.getByRole("button", {
      name: `Search ${workspace} pages`,
    });

    await expect(page.locator("html")).toHaveClass(/light/);
    await expectMissionaryHeaderControls(page, workspace);

    await trigger.focus();
    await page.keyboard.press("Control+k");

    const dialog = page.getByRole("dialog", {
      name: dialogName,
    });

    const search = dialog.getByRole("combobox", {
      name: `Search ${workspace} navigation`,
    });

    await expect(search).toBeFocused();
    await search.fill("settings");
    await expect(
      dialog.getByRole("option", { name: "Settings" }),
    ).toBeVisible();

    const result = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .analyze();

    expect(result.violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(search).toHaveValue("");
    await search.fill("settings");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status", { name: "Navigation destination" }),
    ).toHaveText(settingsPath);
    await expect(dialog).toBeHidden();
    const note = page.getByRole("textbox", { name: "Workspace note" });
    await note.focus();
    await page.keyboard.press("Control+k");
    await expect(dialog).toBeHidden();
    await expect(note).toBeFocused();
    const size = await trigger.boundingBox();
    expect(size?.width).toBeGreaterThanOrEqual(44);
    expect(size?.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
  });
}

async function paletteRows(page: Page) {
  return await page.locator('[data-slot="command-list"]').evaluate((list) => {
    const bounds = list.getBoundingClientRect();

    return {
      scrolls: list.scrollHeight > list.clientHeight,
      rows: [...list.querySelectorAll('[role="option"]')].map((option) => {
        const row = option.getBoundingClientRect();

        return {
          name: option.textContent,
          shown: row.top >= bounds.top && row.bottom <= bounds.bottom,
        };
      }),
    };
  });
}

test("missionary palette shows every page on open while the screen has room", async ({
  page,
}) => {
  await page.goto("/workspace.html?workspace=missionary");

  const trigger = page.getByRole("button", { name: "Search missionary pages" });

  const dialog = page.getByRole("dialog", { name: "Missionary navigation" });
  await trigger.click();
  await expect(dialog).toBeVisible();
  expect(await paletteRows(page)).toEqual({
    scrolls: false,
    rows: [
      "Home",
      "Partners",
      "Tasks",
      "Updates",
      "Analytics",
      "Giving page",
      "Settings",
      "About this app",
    ].map((name) => ({ name, shown: true })),
  });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  await page.setViewportSize({ width: 844, height: 390 });
  await trigger.click();

  const search = dialog.getByRole("combobox", {
    name: "Search missionary navigation",
  });

  await expect(search).toBeFocused();
  const layout = await paletteRows(page);
  expect(layout.scrolls).toBe(true);
  expect(layout.rows.at(-1)).toEqual({ name: "About this app", shown: false });
  const frame = await dialog.boundingBox();
  expect(frame?.y).toBeGreaterThanOrEqual(0);
  expect((frame?.y ?? 0) + (frame?.height ?? Infinity)).toBeLessThanOrEqual(
    390,
  );

  for (let step = 1; step < layout.rows.length; step += 1) {
    await page.keyboard.press("ArrowDown");
  }

  const about = dialog.getByRole("option", { name: "About this app" });
  await expect(about).toHaveAttribute("aria-selected", "true");
  await expect(about).toBeInViewport({ ratio: 1 });
  expect((await paletteRows(page)).rows.at(-1)?.shown).toBe(true);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("status", { name: "Navigation destination" }),
  ).toHaveText("/help/about");
});

test("donor portal sections are labelled links at desktop and phone widths", async ({
  page,
}) => {
  const sections = {
    desktop: [
      "Overview",
      "Updates",
      "Giving history",
      "Recurring gifts",
      "Payment methods",
    ],
    phone: ["Overview", "Updates", "Giving", "Recurring", "Payments"],
  };

  for (const [width, names] of [
    [1280, sections.desktop],
    [390, sections.phone],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/workspace.html?workspace=donor");
    const nav = page.getByRole("navigation", { name: "Donor workspace" });

    for (const name of names) {
      const link = nav.getByRole("link", { name, exact: true });
      await expect(link).toBeVisible();
      const size = await link.boundingBox();
      expect(size?.width).toBeGreaterThanOrEqual(44);
      expect(size?.height).toBeGreaterThanOrEqual(44);
    }

    await expect(
      page.getByRole("button", { name: "Account menu for AL Avery Lopez" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
  }
});

test("donor sign-out lives in the account menu and stays pending until it completes", async ({
  page,
}) => {
  await page.goto("/workspace.html?workspace=donor");
  await page
    .getByRole("button", { name: "Account menu for AL Avery Lopez" })
    .click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(page.getByText("Signing out…").first()).toBeAttached();
  await page
    .getByRole("button", { name: "Complete sign out", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Sign out requests" }),
  ).toHaveText("1");
});

const NAMED_SHELLS = [
  {
    workspace: "donor",
    brand: "GH GiveHope donor portal",
    account: "Account menu for AL Avery Lopez",
    showControls: async (page: Page) => {
      await expect(page.locator("header")).toBeVisible();
    },
  },
  {
    workspace: "missionary",
    brand: "G GiveHope home",
    account: /^Account menu for AL Avery Lopez/,
    showControls: async (page: Page) => {
      await page
        .locator("header")
        .getByRole("button", { name: "Toggle Sidebar", exact: true })
        .click();
    },
  },
];

for (const { workspace, brand, account, showControls } of NAMED_SHELLS) {
  test(`the ${workspace} brand link and account trigger are named with the letters they show at every width (WCAG 2.5.3)`, async ({
    page,
  }) => {
    for (const width of [390, 800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/workspace.html?workspace=${workspace}`);

      await showControls(page);

      const link = page.getByRole("link", { name: brand, exact: true });
      const trigger = page.getByRole("button", { name: account });
      await expect(link).toBeVisible();
      await expect(trigger).toBeVisible();

      const axe = await new AxeBuilder({ page })
        .include('a[href="/donor-dashboard"], [data-sidebar="header"] a')
        .include('[data-testid="account-menu"]')
        .withRules(["label-content-name-mismatch"])
        .analyze();

      expect(axe.violations, `${width}px`).toEqual([]);
    }
  });
}
