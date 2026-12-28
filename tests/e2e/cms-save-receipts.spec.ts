import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import {
  fixturePerson,
  signInAs,
  switchOrganization,
} from "./helpers/web-studio";

import type { Page, TestInfo } from "@playwright/test";

const confirm =
  "We couldn't confirm that this was created. Check your connection, then try again. You won't get a second one.";

async function openForm(page: Page, kind: "page" | "menu") {
  const failure = attachPayloadDbConsoleListener(page);
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Missing demo membership");
  }

  await signInAs(page, "admin", "demoAdmin", adminBaseURL);
  await switchOrganization(
    page,
    adminBaseURL,
    membership.tenantId,
    kind === "page"
      ? "/web-studio/pages/new-from-template"
      : "/web-studio/collections/navigation/create",
  );
  await waitForWebStudioShellOrSkip(page, failure);

  if (kind === "page") {
    await page.goto(
      `${adminBaseURL}/web-studio/pages/new-from-template?template=standard`,
    );
  }
}

const doc = z.object({ id: z.string() });

const answer = z.union([
  doc,
  z.object({ doc }).transform((result) => result.doc),
]);

function readId(ids: string[]) {
  return z.guid().parse(ids[0]);
}

async function retryDuplicate(page: Page, db: Client, original: string) {
  const copies: string[] = [];
  const keys = new Set<string>();
  let drop = true;

  const duplicate = async () => {
    await page.getByRole("button", { name: /more options.*document/i }).click();
    await page
      .getByRole("menuitem", { name: "Duplicate", exact: true })
      .click();
  };

  await page.route(
    (url) => url.pathname.endsWith(`/navigation/${original}/duplicate`),
    async (route) => {
      const reply = await route.fetch();
      expect(reply.status(), await reply.text()).toBe(200);
      copies.push(answer.parse(await reply.json()).id);
      keys.add(
        z.guid().parse(route.request().headers()["x-asym-web-studio-save-key"]),
      );

      if (drop) {
        await route.abort("failed");

        return;
      }

      await route.fulfill({ response: reply });
    },
  );

  try {
    await duplicate();
    await expect(page.getByText(confirm, { exact: true })).toBeVisible({
      timeout: 35_000,
    });
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
    drop = false;
    await duplicate();
    await expect(page).toHaveURL(new RegExp(`/navigation/${readId(copies)}`));
    expect(new Set(copies).size).toBe(1);
    expect(keys.size).toBe(1);
  } finally {
    await db.query(
      "delete from cms.save_receipts where document_id=any($1::uuid[])",
      [copies],
    );
    await db.query("delete from cms.navigation where id=any($1::uuid[])", [
      copies,
    ]);
  }
}

async function exerciseCreate(
  page: Page,
  info: TestInfo,
  kind: "page" | "menu",
  pause: boolean,
  edit = false,
  duplicate = false,
) {
  const name = `Receipt ${randomUUID()}`;
  const changed = `Updated ${name}`;
  const isPage = kind === "page";
  const collection = isPage ? "pages" : "navigation";

  const endpoint = isPage ? "web-studio/create-from-template" : "navigation";

  const ids: string[] = [];
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  try {
    await openForm(page, kind);
    let drop = true;
    let dropped = 0;

    await page.route(
      (url) => url.pathname.endsWith(`/web-studio/api/${endpoint}`),
      async (route) => {
        if (
          route.request().method() !== "POST" ||
          route.request().headers()["x-payload-http-method-override"]
        ) {
          await route.continue();

          return;
        }

        const reply = await route.fetch();
        expect(reply.status(), await reply.text()).toBe(isPage ? 200 : 201);
        ids.push(answer.parse(await reply.json()).id);

        if (drop) {
          dropped += 1;
          drop = pause;
          await route.abort("failed");
        } else {
          await route.fulfill({ response: reply });
        }
      },
    );

    const title = page
      .getByRole("textbox", { name: isPage ? /^Title/ : /^Label/ })
      .first();

    await title.fill(name);

    if (!isPage) {
      await page.getByRole("button", { name: /Add Item/i }).click();
      await page
        .getByRole("textbox", { name: /^Label/ })
        .nth(1)
        .fill("Home");
      await page
        .getByRole("textbox", { name: /Web address/ })
        .fill("https://example.org");
    }

    if (pause && !isPage && !edit) {
      await title.focus();
      await title.press("ControlOrMeta+s");
    } else {
      await page
        .getByRole("button", {
          name: isPage ? "Create draft" : "Save",
          exact: true,
        })
        .click();
    }

    if (pause) {
      await expect(
        page.getByRole("alert").filter({ hasText: confirm }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(title).toHaveValue(name);

      const retry = page.getByRole("button", {
        name: "Try again",
        exact: true,
      });

      await expect(retry).toBeVisible();
      await expect(retry).toBeFocused();
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(ids.length).toBeLessThanOrEqual(6);

      if (isPage) {
        await expect(title).toBeDisabled();
      }

      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 940 });

        if (!isPage && width === 390) {
          await page
            .getByRole("button", { name: /Add Item/i })
            .click({ trial: true });
        }

        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: info.outputPath(`${kind}-${width}.png`),
          fullPage: true,
        });
      }

      drop = false;

      if (edit) {
        await title.fill(changed);

        await page.route(
          `**/web-studio/api/navigation/${ids[0]}?*`,
          async (route) => {
            expect(route.request().method()).toBe("PATCH");
            await route.fulfill({
              status: 400,
              json: { errors: [{ message: "Choose another label." }] },
            });
          },
          { times: 1 },
        );

        await retry.click();
        await expect(
          page.getByText("Choose another label.").first(),
        ).toBeVisible();
        await expect(title).toHaveValue(changed);
        await page.getByRole("button", { name: "Save", exact: true }).click();
      } else {
        await retry.click();
      }
    }

    await expect(page).toHaveURL(
      new RegExp(`/collections/${collection}/[a-f0-9-]{36}`),
      { timeout: 30_000 },
    );
    expect(ids).toHaveLength(dropped + 1);

    expect(page.url()).toContain(ids[0]);

    const found = await db.query(
      isPage
        ? "select id from cms.pages where title=$1"
        : "select id from cms.navigation where label=$1",
      [edit ? changed : name],
    );

    expect(found.rows).toEqual([{ id: ids[0] }]);

    if (duplicate) {
      await retryDuplicate(page, db, readId(ids));
    }

    return ids;
  } finally {
    await db.query(
      "delete from cms.save_receipts where document_id=any($1::uuid[])",
      [ids],
    );

    if (isPage) {
      await db.query(
        "delete from cms._pages_v where parent_id in (select id from cms.pages where title=$1)",
        [name],
      );
      await db.query("delete from cms.pages where title=$1", [name]);
    } else {
      await db.query("delete from cms.navigation where label in ($1,$2)", [
        name,
        changed,
      ]);
    }

    await db.end();
  }
}

for (const kind of ["page", "menu"] as const) {
  for (const pause of [false, true]) {
    test(`@cms one ${kind} opens after losing ${pause ? "every answer until Try again" : "the first answer"}`, async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      const ids = await exerciseCreate(page, info, kind, pause);
      expect(new Set(ids).size).toBe(1);
    });
  }
}

test("@cms retry saves a changed menu on the original document even after a refusal", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const ids = await exerciseCreate(page, info, "menu", true, true);
  expect(new Set(ids).size).toBe(1);
});

test("@cms Duplicate retries the copy without relabeling Save on the original menu", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const ids = await exerciseCreate(page, info, "menu", false, false, true);
  expect(new Set(ids).size).toBe(1);
});
