import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

type FocusEntry = { region: string; name: string };

declare global {
  interface Window {
    __focusLog?: FocusEntry[];
    __frames?: { drop: () => void; release: () => void };
  }
}

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-dialog-containment-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "build",
      "tests/e2e/fixtures/dialog-containment.tsx",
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
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => route.abort());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent(
    '<!doctype html><html lang="en"><head><title>Dialog containment</title></head><body><div id="root"></div></body></html>',
  );
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

async function recordFocus(page: Page) {
  await page.evaluate(() => {
    const log: FocusEntry[] = [];
    window.__focusLog = log;
    document.addEventListener(
      "focusin",
      (event) => {
        const { target } = event;

        if (!(target instanceof HTMLElement)) {
          return;
        }

        const popup = target.closest('[role="dialog"], [role="alertdialog"]');

        const labelledBy =
          popup?.attributes.getNamedItem("aria-labelledby")?.value;

        let region = "other";

        if (document.querySelector("#root")?.contains(target)) {
          region = "page";
        } else if (target.hasAttribute("data-base-ui-focus-guard")) {
          region = "focus guard";
        } else if (popup) {
          region =
            (labelledBy &&
              document.querySelector(`#${CSS.escape(labelledBy)}`)
                ?.textContent) ||
            "unnamed dialog";
        }

        log.push({
          region,
          name:
            target.ariaLabel || target.textContent?.trim() || target.tagName,
        });
      },
      true,
    );
  });
}

const focusLog = (page: Page) => page.evaluate(() => window.__focusLog ?? []);

const focusOutside = async (page: Page, allowed: readonly string[]) =>
  (await focusLog(page)).filter(
    (entry) =>
      entry.region !== "focus guard" && !allowed.includes(entry.region),
  );

async function holdFrames(page: Page) {
  await page.evaluate(() => {
    let queued = new Map<number, FrameRequestCallback>();
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    let nextId = 1_000_000_000;

    window.requestAnimationFrame = (frame) => {
      nextId += 1;
      queued.set(nextId, frame);

      return nextId;
    };

    window.cancelAnimationFrame = (id) => {
      if (!queued.delete(id)) {
        cancel(id);
      }
    };

    window.__frames = {
      drop: () => {
        queued = new Map();
      },
      release: () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        const frames = [...queued.values()];
        queued = new Map();

        for (const frame of frames) {
          frame(performance.now());
        }
      },
    };
  });
}

const releaseFrames = (page: Page) =>
  page.evaluate(() => {
    window.__frames?.release();
  });

const nextFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );

async function pressRepeatedly(
  page: Page,
  key: "Tab" | "Shift+Tab",
  count: number,
  pace: "late frame" | "real speed" | "paced",
) {
  if (pace === "late frame") {
    await holdFrames(page);
  }

  for (let press = 0; press < count; press += 1) {
    await page.keyboard.press(key);

    if (pace === "paced") {
      await nextFrames(page);
    }
  }

  if (pace === "late frame") {
    await releaseFrames(page);
  }

  await nextFrames(page);
}

const holdsFocus = (popup: Locator) =>
  popup.evaluate((element) => element.contains(document.activeElement));

const overlays = [
  { opener: "Open dialog", role: "dialog", name: "Giving summary" },
  { opener: "Open sheet", role: "dialog", name: "Contribution details" },
  { opener: "Open alert dialog", role: "alertdialog", name: "Delete fund" },
  { opener: "Open drawer", role: "dialog", name: "Filters" },
  { opener: "Open search", role: "dialog", name: "Search" },
] as const;

for (const overlay of overlays) {
  test(`${overlay.name} keeps rapid Tab and Shift+Tab inside itself`, async ({
    page,
  }) => {
    await page.getByRole("button", { name: overlay.opener }).click();
    const popup = page.getByRole(overlay.role, { name: overlay.name });
    await expect(popup).toBeVisible();
    await recordFocus(page);

    for (const pace of ["late frame", "real speed", "paced"] as const) {
      await pressRepeatedly(page, "Tab", 20, pace);
      expect(await focusOutside(page, [overlay.name]), `Tab, ${pace}`).toEqual(
        [],
      );
      expect(await holdsFocus(popup), `Tab, ${pace}`).toBe(true);

      await pressRepeatedly(page, "Shift+Tab", 10, pace);
      expect(
        await focusOutside(page, [overlay.name]),
        `Shift+Tab, ${pace}`,
      ).toEqual([]);
      expect(await holdsFocus(popup), `Shift+Tab, ${pace}`).toBe(true);
    }

    await expect(popup).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();
    await expect(
      page.getByRole("button", { name: overlay.opener }),
    ).toBeFocused();
  });
}

for (const parent of [
  { opener: "Open dialog", name: "Giving summary", child: "Open child dialog" },
  {
    opener: "Open sheet",
    name: "Contribution details",
    child: "Open sheet child dialog",
  },
] as const) {
  test(`a dialog opened from ${parent.name} holds focus and closes back to it`, async ({
    page,
  }) => {
    const opener = page.getByRole("button", { name: parent.opener });
    await opener.click();
    const parentPopup = page.getByRole("dialog", { name: parent.name });
    const childOpener = parentPopup.getByRole("button", { name: parent.child });
    await childOpener.click();
    const child = page.getByRole("dialog", { name: "Confirm change" });
    await expect(child).toBeVisible();
    await recordFocus(page);

    for (const pace of ["late frame", "real speed"] as const) {
      await pressRepeatedly(page, "Tab", 12, pace);
      await pressRepeatedly(page, "Shift+Tab", 12, pace);
      expect(await focusOutside(page, ["Confirm change"]), pace).toEqual([]);
      expect(await holdsFocus(child), pace).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(child).toBeHidden();
    await expect(parentPopup).toBeVisible();
    await expect(childOpener).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(parentPopup).toBeHidden();
    await expect(opener).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(opener).not.toBeFocused();
    expect(
      await page.evaluate(() =>
        document.querySelector("#root")?.contains(document.activeElement),
      ),
    ).toBe(true);
  });
}

test("a popover inside a dialog stays usable and never lets focus reach the page", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Open dialog" }).click();
  const dialog = page.getByRole("dialog", { name: "Giving summary" });
  await dialog.getByRole("button", { name: "Open popover" }).click();
  const action = page.getByRole("button", { name: "Popover action" });
  await expect(action).toBeVisible();
  await recordFocus(page);

  await action.focus();
  await action.press("Enter");
  await expect(action).toBeFocused();

  for (const pace of ["late frame", "real speed"] as const) {
    await pressRepeatedly(page, "Tab", 12, pace);
    await pressRepeatedly(page, "Shift+Tab", 12, pace);
    expect(
      (await focusLog(page)).filter((entry) => entry.region === "page"),
      pace,
    ).toEqual([]);
  }

  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(() =>
      Boolean(document.activeElement?.closest('[role="dialog"]')),
    ),
  ).toBe(true);
});

test("a non-modal dialog does not trap Tab", async ({ page }) => {
  const opener = page.getByRole("button", { name: "Open non-modal dialog" });
  await opener.click();
  const popup = page.getByRole("dialog", { name: "Notes" });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole("button", { name: "Close" })).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Previous page" }),
  ).toBeFocused();
});

test("a Tab held on a focus guard cannot strand focus there", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Open dialog" }).click();
  const popup = page.getByRole("dialog", { name: "Giving summary" });
  await expect(popup).toBeVisible();
  await recordFocus(page);

  const guardAfterPopup = popup.locator(
    "xpath=following-sibling::*[@data-base-ui-focus-guard][1]",
  );

  await holdFrames(page);
  await guardAfterPopup.focus();
  await page.evaluate(() => {
    window.__frames?.drop();
  });
  await page.keyboard.press("Tab");
  await releaseFrames(page);
  await nextFrames(page);

  expect(await holdsFocus(popup)).toBe(true);
  expect(await focusOutside(page, ["Giving summary"])).toEqual([]);
  await page.keyboard.press("Tab");
  await expect(popup.getByRole("textbox", { name: "Name" })).toBeFocused();
});
