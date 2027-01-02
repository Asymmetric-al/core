import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { waitForMotionToEnd } from "./helpers/overlay";

const LIMIT_MS = 1000;

const wait = async (page: Page) => {
  await waitForMotionToEnd(page.locator("main"), LIMIT_MS);
};

const fade = async (page: Page, timing: KeyframeAnimationOptions) =>
  await page
    .locator("#note")
    .evaluateHandle(
      (note, options) =>
        note.animate([{ opacity: 0 }, { opacity: 1 }], options),
      timing,
    );

test.beforeEach(async ({ page }) => {
  await page.setContent(
    '<!doctype html><html lang="en"><title>Motion</title><main><p id="note">Note</p></main></html>',
  );
});

test("returns when nothing moves", async ({ page }) => {
  await expect(wait(page)).resolves.toBeUndefined();
});

test("waits until a transition has ended", async ({ page }) => {
  const note = page.locator("#note");
  await page.addStyleTag({ content: "#note { transition: opacity 300ms }" });
  await note.evaluate((element) => {
    element.getBoundingClientRect();
    element.style.opacity = "0";
  });

  await wait(page);

  expect(
    await note.evaluate((element) => getComputedStyle(element).opacity),
  ).toBe("0");
});

test("waits until a new color has come down through every level of the page", async ({
  page,
}) => {
  await page.addStyleTag({
    content:
      "* { transition-duration: 0.01ms !important } html { color: rgb(7, 10, 16) } .dark { color: rgb(240, 240, 240) }",
  });
  await page.locator("main").evaluate((main) => {
    main.innerHTML = `${"<div>".repeat(12)}<p id="note">Note</p>${"</div>".repeat(12)}`;
  });

  const color = await page.locator("#note").evaluate((note) => {
    note.getBoundingClientRect();
    document.documentElement.classList.add("dark");

    return getComputedStyle(note).color;
  });

  expect(color).toBe("rgb(7, 10, 16)");
  await waitForMotionToEnd(page.locator("html"), LIMIT_MS);
  await expect(page.locator("#note")).toHaveCSS("color", "rgb(240, 240, 240)", {
    timeout: 1,
  });
});

test("returns after an animation whose finished promise never settles", async ({
  page,
}) => {
  const ending = await fade(page, { duration: 100 });
  await ending.evaluate((animation) => {
    Object.defineProperty(animation, "finished", {
      value: new Promise(() => {}),
    });
  });

  await wait(page);

  expect(await ending.evaluate(({ playState }) => playState)).toBe("finished");
});

test("leaves an endless animation alone", async ({ page }) => {
  const endless = await fade(page, { duration: 100, iterations: Infinity });

  await wait(page);

  expect(await endless.evaluate(({ playState }) => playState)).toBe("running");
});

test("fails on an animation that stays where it is, names it and leaves it alone", async ({
  page,
}) => {
  const stuck = await fade(page, { duration: 200 });
  await stuck.evaluate((animation) => {
    animation.playbackRate = 1e-5;
  });

  await expect(wait(page)).rejects.toThrow(/id=\\"note\\"[\s\S]*opacity/);

  expect(await stuck.evaluate(({ playState }) => playState)).toBe("running");
});

test("fails on an animation that starts again whenever it ends", async ({
  page,
}) => {
  const restarting = await fade(page, { duration: 100 });
  await restarting.evaluate((animation) => {
    animation.addEventListener("finish", () => {
      animation.play();
    });
  });

  await expect(wait(page)).rejects.toThrow("motion that has not ended");
});

test("fails when the browser draws nothing", async ({ page }) => {
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0;
  });

  await expect(wait(page)).rejects.toThrow('"framesSeen": 0');
});
