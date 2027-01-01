import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import { waitForEditableField } from "./helpers/auth-mail";
import {
  createDraftPage,
  deleteDocument,
  fixturePerson,
  signInAs,
  switchOrganization,
} from "./helpers/web-studio";

import type { Page } from "@playwright/test";

async function openStudio(page: Page, path: string) {
  const failure = attachPayloadDbConsoleListener(page);
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Missing demo membership");
  }

  await signInAs(page, "admin", "demoAdmin", adminBaseURL);
  await switchOrganization(page, adminBaseURL, membership.tenantId, path);
  await waitForWebStudioShellOrSkip(page, failure);
}

async function holdAnswer(
  page: Page,
  path: string,
  wanted: (body: string) => boolean,
) {
  const held = Promise.withResolvers<number>();
  const release = Promise.withResolvers<boolean>();
  const arrived = Promise.withResolvers<boolean>();
  let caught = false;

  await page.route(
    (url) => url.pathname.endsWith(path),
    async (route) => {
      const request = route.request();
      const body = request.postData() ?? "";

      if (
        caught ||
        request.method() !== "POST" ||
        !body.includes('"form-state"') ||
        !wanted(body)
      ) {
        await route.continue();

        return;
      }

      caught = true;
      const response = await route.fetch();
      held.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
      arrived.resolve(true);
    },
  );

  return {
    held: held.promise,
    release: () => {
      release.resolve(true);

      return arrived.promise;
    },
  };
}

test("@cms a menu link gets its fields when the answer to the name arrives after Add link", async ({
  page,
}) => {
  const path = "/web-studio/collections/navigation/create";
  await openStudio(page, path);
  const labels = page.getByRole("textbox", { name: /^Label/ });
  const name = "Main navigation";
  await waitForEditableField(labels);

  const answer = await holdAnswer(
    page,
    path,
    (body) => body.includes(name) && body.includes('"rows":[]'),
  );

  await page.clock.install();
  await labels.fill(name);
  expect(await answer.held).toBe(200);
  await page.clock.pauseAt(Date.now() + 1000);
  await page.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(page.getByRole("group", { name: /^Link 1 —/ })).toBeAttached();
  await answer.release();
  await page.clock.resume();
  await page.getByRole("combobox", { name: "Destination" }).click();
  await page.getByRole("option", { name: "Web address" }).click();
  await expect(labels.nth(1)).toBeEditable();
  await expect(
    page.getByRole("textbox", { name: /Web address/ }),
  ).toBeEditable();
});

test.describe("cards that are still loading", () => {
  let id: string;

  const name = (page: Page) =>
    page.getByRole("textbox", { name: /^Title/ }).first();

  const cards = (page: Page) => page.locator("#field-layout__0__items");

  const titles = (page: Page) =>
    cards(page).getByRole("textbox", { name: /^Title/ });

  test.beforeEach(async ({ page }) => {
    await openStudio(page, "/web-studio/collections/pages");
    id = await createDraftPage(page, adminBaseURL, `Cards ${randomUUID()}`, {
      layout: [
        { blockType: "cards", items: [{ title: "Keep", text: "Kept" }] },
      ],
    });
    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    await waitForEditableField(name(page));
    await expect(titles(page)).toHaveValue("Keep");
  });

  test.afterEach(async ({ page }) => {
    await deleteDocument(page, adminBaseURL, "pages", id);
  });

  test("@cms a card gets its fields when an older answer arrives after Add Card", async ({
    page,
  }) => {
    const words = `Words ${randomUUID()}`;

    const answer = await holdAnswer(
      page,
      `/web-studio/collections/pages/${id}`,
      (body) => body.includes(words) && !body.includes("layout.0.items.1.id"),
    );

    await page.clock.install();
    await name(page).fill(words);
    expect(await answer.held).toBe(200);
    await page.clock.pauseAt(Date.now() + 1000);
    await cards(page).getByRole("button", { name: "Add Card" }).click();
    await answer.release();
    await page.clock.resume();
    await expect(titles(page)).toHaveCount(2, { timeout: 20_000 });
    await expect(titles(page).nth(1)).toBeEditable();
  });

  test("@cms a card removed while it is loading stays away with the next words", async ({
    page,
  }) => {
    const path = `/web-studio/collections/pages/${id}`;

    const answer = await holdAnswer(page, path, (body) =>
      body.includes("layout.0.items.1.id"),
    );

    await cards(page).getByRole("button", { name: "Add Card" }).click();
    expect(await answer.held).toBe(200);
    await page.getByRole("button", { name: "More options: Card 02" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await answer.release();
    const words = `Words ${randomUUID()}`;

    const checked = page.waitForRequest((request) => {
      const body = request.postData() ?? "";

      return body.includes('"form-state"') && body.includes(words);
    });

    await name(page).fill(words);
    const request = await checked;
    expect(request.postData()).not.toContain("layout.0.items.1.");
    expect((await request.response())?.status()).toBe(200);
    await expect(titles(page)).toHaveCount(1);
    await expect(titles(page)).toHaveValue("Keep");
  });
});
