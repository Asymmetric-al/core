import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { ConsoleMessage, Locator, Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();
const fixture = "tests/e2e/fixtures/ui-sdk-step-file-status-tasks.tsx";

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
  serverHtml: "",
};

const LONG_NAME = `${"people-of-the-harvest-".repeat(6)}list.csv`;

const consoleType = (message: ConsoleMessage) => message.type();

const csv = (name = "people.csv") => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from("x".repeat(1000)),
});

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-step-file-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "build",
      fixture,
      "--target=browser",
      "--format=iife",
      "--define",
      'process.env.NODE_ENV="development"',
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 120_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  bundleState.serverHtml = execFileSync(
    "bun",
    [
      "--no-env-file",
      "-e",
      `import React from "react";
       import { renderToString } from "react-dom/server";
       import { App } from "./${fixture}";
       console.log(renderToString(React.createElement(App)));`,
    ],
    { cwd: root, encoding: "utf-8", timeout: 60_000 },
  ).trim();
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
    { base: root, optimize: false },
  );
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

async function mount(page: Page, theme: "light" | "dark" = "light") {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (consoleType(message) === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent(
    `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shared parts</title></head><body><div id="root">${bundleState.serverHtml}</div></body></html>`,
  );
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  expect(await page.evaluate(() => window.__recoverableErrors ?? [])).toEqual(
    [],
  );

  return errors;
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });

const zone = (page: Page) => page.locator('[data-slot="file-input-dropzone"]');

const transfer = (
  page: Page,
  action: "receive" | "drop" | "finish" | "fail",
  receivedBytes = 0,
) =>
  page.evaluate(
    ([step, bytes]) => {
      const controlled = window.__transfer;

      if (!controlled) {
        throw new Error("No transfer has started.");
      }

      controlled[step](bytes);
    },
    [action, receivedBytes] as const,
  );

const shown = (page: Page, text: string | RegExp) =>
  page.locator("main").getByText(text);

async function chooseByKeyboard(page: Page, name: string, file = csv()) {
  await button(page, name).focus();
  const opened = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (await opened).setFiles(file);
}

async function expectSoundPage(page: Page) {
  const axe = await new AxeBuilder({ page }).include("main").analyze();
  expect(axe.violations).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  const small = await page
    .locator("main")
    .locator("button, a")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const { width, height } = control.getBoundingClientRect();

        return width < 24 || height < 24
          ? [`${control.textContent} ${width}x${height}`]
          : [];
      }),
    );

  expect(small).toEqual([]);
}

const FOCUS_RING = /0px 0px 0px 5px(?:,|$)/;

async function expectVisibleFocus(target: Locator) {
  await expect(target).toBeFocused();
  await expect(target).toHaveCSS("box-shadow", FOCUS_RING);
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 768, 320]) {
    test(`every state passes axe, reflows and keeps its targets at ${width}px in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const errors = await mount(page, theme);
      await expectSoundPage(page);

      await chooseByKeyboard(page, "Choose file", {
        ...csv("photo.png"),
        mimeType: "image/png",
      });
      await expect(
        shown(page, "photo.png is not a CSV or TSV file."),
      ).toBeVisible();
      await expectSoundPage(page);

      await chooseByKeyboard(page, "Choose file", csv(LONG_NAME));
      await transfer(page, "receive", 400);
      await expect(shown(page, "40% received")).toBeVisible();
      await expectSoundPage(page);

      await transfer(page, "drop");
      await expect(shown(page, /^Connection lost at 40%/)).toBeVisible();
      await expectSoundPage(page);

      await transfer(page, "fail");
      await expect(button(page, "Continue upload")).toBeVisible();
      await expectSoundPage(page);

      await button(page, "Continue upload").click();
      await transfer(page, "finish");
      await expect(shown(page, "Upload complete.")).toBeVisible();
      await expectSoundPage(page);
      expect(errors).toEqual([]);
    });
  }
}

for (const width of [1280, 768, 320]) {
  test(`the whole path works by keyboard alone with visible focus at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors = await mount(page);
    await expect(button(page, "Choose file")).not.toHaveCSS(
      "box-shadow",
      FOCUS_RING,
    );

    await page.keyboard.press("Tab");
    await expectVisibleFocus(button(page, /^Label/));
    await page.keyboard.press("End");
    await expectVisibleFocus(button(page, /^Collection/));
    await page.keyboard.press("Enter");
    await expect(button(page, /^Label/)).toHaveAttribute(
      "aria-current",
      "step",
    );
    await page.keyboard.press("Home");
    await expectVisibleFocus(button(page, /^Address/));
    await page.keyboard.press("Enter");
    await expect(button(page, /^Address/)).toHaveAttribute(
      "aria-current",
      "step",
    );

    await page.keyboard.press("Tab");
    await expectVisibleFocus(button(page, "Choose file"));
    const opened = page.waitForEvent("filechooser");
    await page.keyboard.press("Space");
    await (await opened).setFiles(csv());
    await transfer(page, "receive", 400);
    await transfer(page, "fail");

    await page.keyboard.press("Tab");
    await expectVisibleFocus(button(page, "Remove file"));
    await page.keyboard.press("Tab");
    await expectVisibleFocus(button(page, "Continue upload"));
    await page.keyboard.press("Enter");
    await expectVisibleFocus(
      page.getByRole("group", { name: "Upload progress" }),
    );
    await expect(
      page.getByRole("progressbar", { name: "Upload progress" }),
    ).toHaveAttribute("aria-valuenow", "40");
    expect(await page.evaluate(() => window.__transfer?.attempts)).toBe(2);

    await page.keyboard.press("Shift+Tab");
    await expectVisibleFocus(button(page, "Remove file"));
    await page.keyboard.press("Enter");
    await expectVisibleFocus(button(page, "Choose file"));
    await expect(shown(page, /^people\.csv$/)).toHaveCount(0);
    expect(await page.evaluate(() => window.__transfer?.aborted)).toBe(1);

    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expectVisibleFocus(button(page, "Show 3 results"));
    await page.keyboard.press("Tab");
    const booking = page.getByRole("link", { name: "Open booking" });
    await expectVisibleFocus(booking);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => location.hash)).toBe("#room");
    expect(errors).toEqual([]);
  });
}

test("a dropped file is taken like a chosen one and goes with the form", async ({
  page,
}) => {
  const errors = await mount(page);

  const data = await page.evaluateHandle(() => {
    const carried = new DataTransfer();
    carried.items.add(new File(["a,b"], "dropped.csv", { type: "text/csv" }));

    return carried;
  });

  await zone(page).dispatchEvent("dragenter", { dataTransfer: data });
  await expect(zone(page)).toHaveAttribute("data-dragging", "");
  await zone(page).dispatchEvent("dragover", { dataTransfer: data });
  await zone(page).dispatchEvent("drop", { dataTransfer: data });
  await expect(shown(page, /^dropped\.csv$/)).toBeVisible();
  await expect(button(page, "Choose another file")).toBeVisible();
  expect(
    await page.locator("form").evaluate((form) => {
      if (!(form instanceof HTMLFormElement)) {
        return null;
      }

      const sent = new FormData(form).get("list");

      return sent instanceof File ? sent.name : sent;
    }),
  ).toBe("dropped.csv");
  expect(errors).toEqual([]);
});

test("each status is spoken once in one polite region, and focus stays", async ({
  page,
}) => {
  const errors = await mount(page);
  await page.evaluate(() => {
    const region = document.querySelector('[aria-live="polite"]');

    if (!region) {
      throw new Error("The polite region is not ready.");
    }

    const spoken: string[] = [];
    Object.assign(window, { __spoken: spoken });
    new MutationObserver(() => {
      if (region.textContent) {
        spoken.push(region.textContent);
      }
    }).observe(region, { childList: true });
  });
  await chooseByKeyboard(page, "Choose file");
  await transfer(page, "receive", 400);
  await transfer(page, "drop");
  await transfer(page, "receive", 500);
  await transfer(page, "finish");
  await button(page, "Show 12 results").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          "__spoken" in window ? window.__spoken : undefined,
        ),
      { timeout: 15_000 },
    )
    .toEqual([
      "people.csv chosen.",
      "Connection lost at 40%. The upload goes on when it returns.",
      "Connected again at 50%.",
      "Upload complete.",
      "12 results",
    ]);
  await expect(button(page, "Show 12 results")).toBeFocused();
  await expect(page.locator('[aria-live="polite"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`edges, icons and progress keep 3:1 contrast in ${theme}`, async ({
    page,
  }) => {
    await mount(page, theme);
    await chooseByKeyboard(page, "Choose file");
    await transfer(page, "receive", 400);

    const measure = () =>
      page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });

        if (!context) {
          throw new Error("Expected a 2D canvas.");
        }

        const luminance = (layers: string[]) => {
          for (const layer of layers) {
            context.fillStyle = layer;
            context.fillRect(0, 0, 1, 1);
          }

          const [red = 0, green = 0, blue = 0] = [
            ...context.getImageData(0, 0, 1, 1).data,
          ].map((channel) => {
            const share = channel / 255;

            return share <= 0.04045
              ? share / 12.92
              : ((share + 0.055) / 1.055) ** 2.4;
          });

          return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        };

        const ground = (element: Element) => {
          const layers: string[] = [];

          for (
            let node: Element | null = element;
            node;
            node = node.parentElement
          ) {
            layers.unshift(getComputedStyle(node).backgroundColor);
          }

          return layers;
        };

        const ratio = (color: string, on: Element) => {
          const under = ground(on);
          const front = luminance([...under, color]);
          const back = luminance(under);

          return (
            (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05)
          );
        };

        const one = (selector: string) => {
          const found = document.querySelector(selector);

          if (!found) {
            throw new Error(`Nothing matches ${selector}`);
          }

          return found;
        };

        const dropzone = one('[data-slot="file-input-dropzone"]');
        const track = one('[data-slot="progress"]');

        const icons = [
          ...document.querySelectorAll(
            '[data-slot="stepper"] svg, [data-slot="file-drop-zone-transfer"] svg',
          ),
        ];

        const ratios: [string, number][] = [
          [
            "drop zone edge",
            ratio(getComputedStyle(dropzone).borderTopColor, dropzone),
          ],
          [
            "progress",
            ratio(
              getComputedStyle(one('[data-slot="progress-indicator"]'))
                .backgroundColor,
              track,
            ),
          ],
          ...icons.map((icon, index): [string, number] => [
            `icon ${index}`,
            ratio(getComputedStyle(icon).color, icon),
          ]),
        ];

        return ratios.flatMap(([name, value]) =>
          value < 3 ? [`${name}: ${value.toFixed(2)}`] : [],
        );
      });

    expect(await measure()).toEqual([]);
    await transfer(page, "drop");
    expect(await measure()).toEqual([]);
    await transfer(page, "fail");
    await expect(button(page, "Continue upload")).toBeVisible();
    expect(await measure()).toEqual([]);
    await button(page, "Continue upload").click();
    await transfer(page, "finish");
    await expect(shown(page, "Upload complete.")).toBeVisible();
    expect(await measure()).toEqual([]);
  });
}
