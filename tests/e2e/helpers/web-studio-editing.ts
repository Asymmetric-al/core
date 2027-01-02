import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

type Edited = "menu" | "page";

export const editingNotice = (page: Page, kind: Edited) =>
  page.getByRole("group", { name: new RegExp(`editing this ${kind}`) });

export const isAboutEditing = (url: URL) =>
  url.pathname.endsWith("/web-studio/editing");

export function editingAnswer(page: Page, method: "GET" | "POST") {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      isAboutEditing(new URL(response.url())),
  );
}

export async function takeOverEditing(page: Page, kind: Edited) {
  const answer = editingAnswer(page, "POST");
  await page
    .getByRole("button", { name: "Take over editing", exact: true })
    .press("Enter");
  expect((await answer).status()).toBe(200);
  await expect(editingNotice(page, kind)).toHaveCount(0);
}

export async function comeBackTo(page: Page) {
  const answer = editingAnswer(page, "GET");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  expect((await answer).status()).toBe(200);
}

export async function reloadWithoutMyWords(page: Page) {
  const asked = page.waitForEvent("dialog");

  const reloading = page
    .getByRole("button", { name: "Reload", exact: true })
    .press("Enter");

  const question = await asked;
  expect(question.type()).toBe("beforeunload");
  await question.accept();
  await reloading;
}
