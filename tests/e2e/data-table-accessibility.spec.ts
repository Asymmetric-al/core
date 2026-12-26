import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";
import { expectTouchTarget } from "./helpers/touch";

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

async function openMobileSearchIfNeeded(toolbar: Locator, width: number) {
  if (width < 640) {
    await toolbar
      .getByRole("button", { name: "Open search", exact: true })
      .click();
  }
}

async function verifyMobileSearchToggleIfNeeded(
  page: Page,
  toolbar: Locator,
  search: Locator,
  width: number,
) {
  if (width >= 640) {
    return;
  }

  const toggle = toolbar.getByRole("button", {
    name: "Close search",
    exact: true,
  });

  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(search).toHaveCount(0);

  const openSearch = toolbar.getByRole("button", {
    name: "Open search",
    exact: true,
  });

  await expect(openSearch).toHaveAttribute("aria-expanded", "false");
  await expect(openSearch).toBeFocused();
  await page.keyboard.press("Space");
  await expect(search).toBeFocused();
}

async function verifyDesktopExportIfNeeded(
  page: Page,
  toolbar: Locator,
  width: number,
) {
  if (width < 640) {
    return;
  }

  await toolbar
    .getByRole("button", { name: "Export table", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("exports")).toHaveText("1");
}

async function verifyMobileCloseDisabledIfNeeded(
  toolbar: Locator,
  width: number,
) {
  if (width < 640) {
    await expect(
      toolbar.getByRole("button", { name: "Close search", exact: true }),
    ).toBeDisabled();
  }
}

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-data-table-accessibility-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      "tests/e2e/fixtures/data-table-accessibility.tsx",
      "--target=browser",
      "--format=iife",
      "--define",
      'process.env.NODE_ENV="production"',
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  const stylesheet = path.join(root, "packages/ui/styles/globals.css");
  bundleState.css = await compileTailwindCss(stylesheet, {
    base: path.join(root, "tests/e2e/fixtures"),
    optimize: false,
  });
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

async function loadTable(
  page: Page,
  theme: string,
  mode: "table" | "grid" | "resize" = "table",
) {
  await page.route("**/*", (route) => route.abort());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent(
    `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Table accessibility</title></head><body><div id="root"></div></body></html>`,
  );

  if (mode !== "table") {
    await page
      .locator("#root")
      .evaluate((node, kind) => node.setAttribute(`data-${kind}`, ""), mode);
  }

  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await expect(
    page.getByRole("heading", { name: "Table controls" }),
  ).toBeVisible();
}

test("the column splitter reports the rendered width while dragging and using the keyboard", async ({
  page,
}) => {
  await loadTable(page, "light", "resize");
  const name = page.getByRole("columnheader", { name: /Name/ });
  const handle = name.getByRole("separator", { name: "Resize column" });

  const fixed = page
    .getByRole("columnheader", { name: /City/ })
    .getByRole("separator");

  const expectWidth = async (width: number) => {
    await expect(handle).toHaveAttribute("aria-valuenow", String(width));
    await expect(handle).toHaveAttribute("aria-valuetext", `${width} pixels`);
    await expect(handle).toHaveAttribute("aria-valuemin", "88");
    await expect(handle).toHaveAttribute("aria-valuemax", "255");
    await expect(name).toHaveCSS("width", `${width}px`);
  };

  await expect(handle).toHaveAttribute("aria-orientation", "vertical");
  await expectWidth(180);
  await page.getByRole("button", { name: "Before table" }).focus();
  await page.keyboard.press("Tab");
  await expect(handle).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expectWidth(190);
  await page.keyboard.press("Shift+ArrowLeft");
  await expectWidth(140);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expectWidth(88);

  const origin = await handle.evaluate((node) => {
    const rect = node.getBoundingClientRect();

    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });

  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(origin.x + 70, origin.y);
  await expectWidth(158);
  await page.mouse.move(origin.x + 220, origin.y);
  await expectWidth(255);
  await page.mouse.up();
  await page.keyboard.press("Shift+ArrowRight");
  await expectWidth(255);
  await page.keyboard.press("ArrowLeft");
  await expectWidth(245);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "After table" })).toBeFocused();
  await expect(fixed).not.toHaveAttribute("tabindex");
  await expect(fixed).not.toHaveAttribute("aria-valuenow");
  await expect(fixed).not.toHaveAttribute("aria-valuemin");
  await expect(fixed).not.toHaveAttribute("aria-valuemax");
  await expect(fixed).not.toHaveAttribute("aria-valuetext");
  const results = await new AxeBuilder({ page }).include("main").analyze();
  expect(results.violations).toEqual([]);
});

test.describe("table in a narrow details panel", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test("pagination fits its panel and works by touch", async ({ page }) => {
    await loadTable(page, "light");
    const withCount = page.getByTestId("pagination");

    const withoutCount = page.getByRole("region", {
      name: "Second pagination",
    });

    for (const panel of [withCount, withoutCount]) {
      for (const width of [288, 417, 560]) {
        await panel.evaluate((el, size) => {
          el.style.width = `${size}px`;
        }, width);
        await expect
          .poll(() => panel.evaluate((el) => el.clientWidth))
          .toBe(width);
        expect
          .soft(await panel.evaluate((el) => el.scrollWidth))
          .toBeLessThanOrEqual(width);
      }

      const next = panel.getByRole("button", { name: "Go to next page" });
      await expectTouchTarget(next);
    }

    await withoutCount.getByRole("button", { name: "Go to next page" }).tap();
    await expect(withCount.getByText("Page 2 of 3")).toBeVisible();
    await withCount.getByRole("button", { name: "Go to first page" }).tap();
    await expect(withoutCount.getByText("Page 1 of 3")).toBeVisible();
  });

  test("a phone grid keeps both paging arrows together and each page reachable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await loadTable(page, "light", "grid");
    const grid = page.getByRole("region", { name: "People" });
    const next = grid.getByRole("button", { name: "Go to next page" });
    const previous = grid.getByRole("button", { name: "Go to previous page" });

    const last = grid.getByRole("button", {
      name: "Go to page 6",
      exact: true,
    });

    for (const width of [320, 390, 640, 768]) {
      await page.setViewportSize({ width, height: 800 });

      for (const target of [previous, next, last]) {
        await expectTouchTarget(target);
      }

      const arrowLine = (target: Locator) =>
        target.evaluate((el) => el.getBoundingClientRect().top);

      expect.soft(await arrowLine(previous)).toBe(await arrowLine(next));
      expect
        .soft(await page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
    }

    await page.setViewportSize({ width: 320, height: 640 });
    await next.tap();
    await expect(grid.getByText("Person 11", { exact: true })).toBeVisible();
    await last.tap();
    await expect(next).toBeDisabled();
    await expect(last).toHaveAttribute("aria-current", "page");
    await previous.tap();
    await expect(grid.getByText("Person 41", { exact: true })).toBeVisible();
  });
});

for (const theme of ["light", "dark"]) {
  for (const width of [320, 700, 1280]) {
    test(`shared table controls retain accessible names and keyboard behavior at ${width}px in ${theme}`, async ({
      page,
    }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await loadTable(page, theme);
      const toolbar = page.getByTestId("toolbar");
      const pagination = page.getByTestId("pagination");

      await page.getByTestId("before-table-controls").focus();
      await page.keyboard.press("Tab");
      await expect(
        width < 640
          ? toolbar.getByRole("button", { name: "Open search", exact: true })
          : toolbar.getByRole("textbox", { name: "Search people" }),
      ).toBeFocused();

      // Capture both empty and populated responsive controls before assertions
      // so a regression reports every unnamed action, including clear-search.
      const initial = await new AxeBuilder({ page })
        .include("main")
        .withRules([
          "button-name",
          "select-name",
          "aria-command-name",
          "aria-input-field-name",
        ])
        .analyze();

      await openMobileSearchIfNeeded(toolbar, width);

      const search = toolbar.getByRole("textbox", { name: "Search people" });
      await search.fill("Alice");
      await expect(
        page
          .getByRole("list", { name: "Visible people" })
          .getByRole("listitem"),
      ).toHaveText(["Alice"]);

      const populated = await new AxeBuilder({ page })
        .include("main")
        .withRules([
          "button-name",
          "select-name",
          "aria-command-name",
          "aria-input-field-name",
        ])
        .analyze();

      await testInfo.attach("accessible-names", {
        body: JSON.stringify(
          { initial: initial.violations, populated: populated.violations },
          null,
          2,
        ),
        contentType: "application/json",
      });
      expect(initial.violations).toEqual([]);
      expect(populated.violations).toEqual([]);

      const clearSearch = toolbar.getByRole("button", {
        name: "Clear search",
        exact: true,
      });

      await clearSearch.focus();
      await page.keyboard.press("Enter");
      await expect(search).toHaveValue("");
      await expect(
        page
          .getByRole("list", { name: "Visible people" })
          .getByRole("listitem"),
      ).toHaveText(["Alice", "Bob"]);

      await verifyMobileSearchToggleIfNeeded(page, toolbar, search, width);

      const columnTrigger = toolbar.getByRole("button", {
        name: "Toggle columns",
        exact: true,
      });

      await columnTrigger.focus();
      expect(
        await columnTrigger.evaluate((node) => node.matches(":focus-visible")),
      ).toBe(true);
      await expect
        .poll(() =>
          columnTrigger.evaluate((node) => getComputedStyle(node).boxShadow),
        )
        .toMatch(/0px 0px 0px 5px(?:,|$)/);
      await page.keyboard.press("Enter");

      const city = page.getByRole("menuitemcheckbox", {
        name: "City",
        exact: true,
      });

      await expect(city).toBeChecked();
      await page.keyboard.press("End");
      await expect(city).toBeFocused();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("visible-columns")).toHaveText("name");
      await page.keyboard.press("Escape");
      await expect(columnTrigger).toBeFocused();

      const sizes = page.getByRole("combobox", {
        name: "Rows per page",
        exact: true,
      });

      await expect(sizes).toHaveCount(2);

      const labels = await sizes.evaluateAll((nodes) => {
        const readAttr = (node: Element, attr: string) =>
          node.getAttribute(attr);

        return nodes.map((node) => {
          const id = readAttr(node, "aria-labelledby");

          return {
            id,
            text: id
              ? document.querySelector(`#${CSS.escape(id)}`)?.textContent
              : null,
          };
        });
      });

      expect(labels.every((label) => label.text === "Rows per page")).toBe(
        true,
      );
      expect(new Set(labels.map((label) => label.id)).size).toBe(2);

      const size = pagination.getByRole("combobox", {
        name: "Rows per page",
        exact: true,
      });

      await size.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("listbox")).toBeVisible();
      await expect(
        page.getByRole("option", { name: "2", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("End");
      await expect(
        page.getByRole("option", { name: "6", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(size.locator("[data-slot=select-value]")).toHaveText("6");
      await expect(size).toBeFocused();
      await expect(
        page
          .getByRole("list", { name: "Visible people" })
          .getByRole("listitem"),
      ).toHaveCount(6);
      await expect(
        pagination.getByRole("button", { name: /^Go to .* page$/ }),
      ).toHaveCount(0);
      await expect(pagination.getByText(/^Page \d+ of \d+$/)).toHaveCount(0);

      const refresh = toolbar.getByRole("button", {
        name: "Refresh table",
        exact: true,
      });

      await refresh.focus();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("refreshes")).toHaveText("1");

      await verifyDesktopExportIfNeeded(page, toolbar, width);

      await page.getByRole("button", { name: "Toggle pending" }).click();
      await expect(size).toBeDisabled();
      await expect(columnTrigger).toBeDisabled();
      await expect(search).toBeDisabled();
      await expect(refresh).toBeDisabled();

      await verifyMobileCloseDisabledIfNeeded(toolbar, width);

      expect(errors).toEqual([]);
    });
  }
}

test("remeasures a virtual row after keyboard expansion and keeps focus on the row", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => route.abort());
  await page.setContent('<div id="root" data-measured-rows></div>');
  await page.addScriptTag({ content: bundleState.javascript });
  const rows = page.getByTestId("rows");
  const first = page.getByRole("button", { name: "Person 1", exact: true });
  const second = page.getByRole("button", { name: "Person 2", exact: true });

  await expect(first).toBeVisible();
  await expect(page.getByRole("button", { name: "Person 80" })).toHaveCount(0);
  await expect(rows).toHaveCSS("height", "3200px");
  await expect(second).toHaveCSS("top", "40px");
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(first).toHaveCSS("height", "88px");
  await expect(second).toHaveCSS("top", "88px");
  await expect(rows).toHaveCSS("height", "3248px");
  await expect(first).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Space");
  await expect(second).toHaveCSS("top", "40px");
  await expect(rows).toHaveCSS("height", "3200px");
  await expect(first).toBeFocused();
  await first.hover();
  await page.mouse.wheel(0, 3400);
  await expect(
    page.getByRole("button", { name: "Person 80" }),
  ).toBeInViewport();
  await expect(first).toHaveCount(0);
  expect(errors).toEqual([]);
});
