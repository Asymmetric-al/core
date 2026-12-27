import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();
const ORIGIN = "http://core.test";
const MEDIA = ["screen", "print"] as const;

const INLINED_BY_AN_APP_BUILD = {
  NODE_ENV: "production",
  CORE_APP_BASE_PATH: "",
  CORE_SERVE_UNDER_PATHS: "",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
};

const DOCUMENT =
  '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Care notes</title></head><body><div id="root"></div></body></html>';

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

test.beforeAll(async () => {
  bundleState.temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "core-staff-session-ended-notice-"),
  );
  const bundle = path.join(bundleState.temporaryDirectory, "fixture.js");
  execFileSync(
    "bun",
    [
      "build",
      "tests/e2e/fixtures/staff-session-ended-notice.tsx",
      "--target=browser",
      "--format=iife",
      ...Object.entries(INLINED_BY_AN_APP_BUILD).flatMap(([name, value]) => [
        "--define",
        `process.env.${name}=${JSON.stringify(value)}`,
      ]),
      "--outfile",
      bundle,
    ],
    { cwd: root, stdio: "pipe", timeout: 60_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.afterAll(async () => {
  if (bundleState.temporaryDirectory) {
    await rm(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

const asked = (page: Page) =>
  page.evaluate(() => window.staffSession?.asked ?? []);

async function openPage(page: Page, { theme = true } = {}) {
  const loads = { documents: 0 };

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());

    if (url.origin === ORIGIN && url.pathname === "/") {
      loads.documents += 1;
      await route.fulfill({ contentType: "text/html", body: DOCUMENT });
    } else {
      await route.abort();
    }
  });
  await page.goto(`${ORIGIN}/`);

  const themeTag = theme
    ? await page.addStyleTag({ content: bundleState.css })
    : null;

  await page.addScriptTag({ content: bundleState.javascript });

  const heading = page.getByRole("heading", { level: 1, name: "Care notes" });
  const note = page.getByLabel("Note");
  const choice = page.getByLabel("Urgent");

  await expect(heading).toBeVisible();
  await note.fill("Half a care note");
  await expect(choice).toBeChecked();
  expect(await asked(page), "before a key or a press").toEqual([]);

  return { loads, heading, note, choice, themeTag };
}

function notice(page: Page) {
  return page.getByRole("alertdialog", { name: "Your session has ended" });
}

async function endTheSession(page: Page) {
  await page.evaluate(() => {
    if (window.staffSession) {
      window.staffSession.ended = true;
    }
  });
  await page.keyboard.press("Shift");
  await expect(notice(page)).toBeVisible();
  expect(await asked(page)).toEqual(["POST /api/auth/activity"]);
}

const inViewBesideTheNotice = (page: Page) =>
  page.evaluate(() =>
    [...document.body.children].flatMap((element) =>
      element.checkVisibility() &&
      !element.matches(".staff-session-status-portal")
        ? [element.outerHTML.slice(0, 80)]
        : [],
    ),
  );

async function addBesideTheNotice(page: Page, text: string) {
  await page.evaluate((words) => {
    const marked = document.createElement("div");
    marked.dataset.staffSessionStatus = "";
    marked.style.display = "block";
    marked.textContent = words;
    document.body.append(marked);
  }, text);

  return page.getByText(text);
}

test("an ended session leaves only the notice in view, on screen and in print, with Sign in again as its one choice", async ({
  page,
}) => {
  const { heading, note, choice } = await openPage(page);

  await endTheSession(page);

  const ended = notice(page);
  const signIn = ended.getByRole("button", { name: "Sign in again" });

  await expect(ended.getByRole("button")).toHaveCount(1);
  await expect(ended.getByRole("link")).toHaveCount(0);
  await expect(
    ended.locator("[data-slot=alert-dialog-description]"),
  ).toHaveText(
    "Sign in again to continue. Nothing on this page can be saved now.",
  );
  await expect(signIn).toBeFocused();

  for (const media of MEDIA) {
    await page.emulateMedia({ media });
    await expect(ended, `notice in ${media}`).toBeVisible();
    await expect(signIn, `Sign in again in ${media}`).toBeVisible();
    await expect(heading, `page in ${media}`).toBeHidden();
    await expect(note, `typed text in ${media}`).toBeHidden();
    await expect(choice, `choice in ${media}`).toBeHidden();
    expect(await inViewBesideTheNotice(page), `in ${media}`).toEqual([]);
  }

  await page.emulateMedia({ media: "screen" });

  const axe = await new AxeBuilder({ page })
    .include('[role="alertdialog"]')
    .analyze();

  expect(axe.violations).toEqual([]);
});

test("no key and no press brings the page back after the end, and nothing more is sent", async ({
  page,
}) => {
  const { heading, note } = await openPage(page);

  await endTheSession(page);

  const ended = notice(page);
  const signIn = ended.getByRole("button", { name: "Sign in again" });
  const viewport = page.viewportSize();

  const tries = [
    ["Escape", () => page.keyboard.press("Escape")],
    ["Tab", () => page.keyboard.press("Tab")],
    ["Shift+Tab", () => page.keyboard.press("Shift+Tab")],
    ["a press beside the notice", () => page.mouse.click(4, 4)],
    [
      "a press in the far corner",
      () =>
        page.mouse.click(
          (viewport?.width ?? 800) - 4,
          (viewport?.height ?? 600) - 4,
        ),
    ],
    ["typing", () => page.keyboard.type("show")],
    ["select all", () => page.keyboard.press("ControlOrMeta+a")],
  ] as const;

  for (const [name, happen] of tries) {
    await happen();
    await expect(ended, `notice after ${name}`).toBeVisible();
    await expect(heading, `page after ${name}`).toBeHidden();
    await expect(note, `typed text after ${name}`).toBeHidden();
    expect(await inViewBesideTheNotice(page), `after ${name}`).toEqual([]);
  }

  await expect(ended.getByRole("button")).toHaveCount(1);
  await expect(signIn).toBeFocused();
  expect(await page.evaluate(() => String(getSelection()))).not.toContain(
    "Care notes",
  );
  expect(await asked(page), "after the end").toEqual([
    "POST /api/auth/activity",
  ]);
});

for (const theme of [true, false]) {
  test(`an element marked as a notice beside the cover is hidden too, ${theme ? "by the shared theme" : "without the shared theme"}`, async ({
    page,
  }) => {
    const { heading } = await openPage(page, { theme });
    const early = await addBesideTheNotice(page, "Copy anything you want");

    await expect(early).toBeVisible();
    await endTheSession(page);

    const late = await addBesideTheNotice(page, "A page shown again");

    for (const media of MEDIA) {
      await page.emulateMedia({ media });
      await expect(notice(page), `notice in ${media}`).toBeVisible();
      await expect(heading, `page in ${media}`).toBeHidden();
      await expect(early, `marked before the end, in ${media}`).toBeHidden();
      await expect(late, `marked after the end, in ${media}`).toBeHidden();
      expect(await inViewBesideTheNotice(page), `in ${media}`).toEqual([]);
    }
  });
}

test("losing the theme after the session ends keeps the page out of view", async ({
  page,
}) => {
  const { note, themeTag } = await openPage(page);

  await endTheSession(page);
  await expect(page.locator("#root")).toBeHidden();

  const stillLoaded = await themeTag?.evaluate((style) => {
    if (style instanceof HTMLStyleElement) {
      style.remove();
    }

    return style.isConnected;
  });

  expect(stillLoaded).toBe(false);

  for (const media of MEDIA) {
    await page.emulateMedia({ media });
    await expect(notice(page)).toBeVisible();
    await expect(note).toHaveValue("Half a care note");
    await expect(page.locator("#root")).toBeHidden();
    expect(await inViewBesideTheNotice(page)).toEqual([]);
  }
});

test("Sign in again loads the document again and does nothing else", async ({
  page,
}) => {
  const { loads, heading } = await openPage(page);

  await endTheSession(page);
  expect(loads.documents).toBe(1);
  await notice(page).getByRole("button", { name: "Sign in again" }).click();
  await expect.poll(() => loads.documents).toBe(2);
  await expect(heading).toBeHidden();
  await expect(page.locator("#root")).toBeEmpty();
});
