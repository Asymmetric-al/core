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

async function openForm(page: Page, kind: "page" | "menu" | "form") {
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
    {
      page: "/web-studio/pages/new-from-template",
      menu: "/web-studio/collections/navigation/create",
      form: "/web-studio/collections/forms/create",
    }[kind],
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

async function retryDuplicateForm(page: Page, db: Client, original: string) {
  const copies: string[] = [];
  const release = Promise.withResolvers<boolean>();
  const keys = new Set<string>();
  let drop = true;

  const options = page.getByRole("button", { name: /more options.*document/i });

  const duplicate = async () => {
    await options.click();
    await page
      .getByRole("menuitem", { name: "Duplicate", exact: true })
      .click();
  };

  await page.route(
    (url) => url.pathname.endsWith(`/forms/${original}/duplicate`),
    async (route) => {
      const reply = await route.fetch({ maxRetries: 2 });
      expect(reply.status(), await reply.text()).toBe(200);
      copies.push(answer.parse(await reply.json()).id);
      keys.add(
        z.guid().parse(route.request().headers()["x-asym-web-studio-save-key"]),
      );

      if (drop) {
        await release.promise;
        await route.abort("failed");

        return;
      }

      await route.fulfill({ response: reply });
    },
  );

  try {
    const label = page.getByLabel(/Form title/);
    const before = await label.inputValue();
    await duplicate();
    await expect.poll(() => copies.length).toBe(1);
    await label.focus();
    await expect(label).not.toBeFocused();
    await page.keyboard.type("Do not lose this");
    await expect(label).toHaveValue(before);
    release.resolve(true);
    await expect(page.getByText(confirm, { exact: true })).toBeVisible({
      timeout: 35_000,
    });
    await expect(options).toBeFocused();
    await label.focus();
    await expect(label).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
    drop = false;
    await duplicate();
    await expect(page).toHaveURL(new RegExp(`/forms/${readId(copies)}`));
    expect(copies.length).toBeGreaterThan(1);
    expect(new Set(copies).size).toBe(1);
    expect(readId(copies)).not.toBe(original);
    expect(keys.size).toBe(1);
  } finally {
    release.resolve(true);
    await db.query(
      "delete from cms.save_receipts where document_id=any($1::uuid[])",
      [copies],
    );
    await db.query("delete from cms.forms where id=any($1::uuid[])", [copies]);
  }
}

async function checkMenuActions(page: Page, original: string) {
  await page.getByRole("button", { name: /more options.*document/i }).click();
  await expect(
    page.getByRole("menuitem", { name: "Create New" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Duplicate", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  const refused = await page.evaluate(async (url) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    return { status: response.status, text: await response.text() };
  }, `${adminBaseURL}/web-studio/api/navigation/${original}/duplicate`);

  expect(refused.status).toBe(400);
  expect(refused.text).toContain(
    "This website already has a footer menu. Open it to change it.",
  );
  await expect(page).toHaveURL(new RegExp(`/navigation/${original}`));
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
}

async function stored(db: Client, id: string) {
  const rows = await db.query(
    `select
      (select count(*) from cms.pages where id=$1) +
      (select count(*) from cms.navigation where id=$1) as documents,
      (select array_agg(id order by id) from cms._pages_v where parent_id=$1) as versions,
      (select count(*) from cms.save_receipts where document_id=$1) as receipts`,
    [id],
  );

  return z
    .object({
      documents: z.literal("1"),
      versions: z.array(z.guid()).nullable(),
      receipts: z.coerce.number().positive(),
    })
    .parse(rows.rows[0]);
}

async function loseAnswer(
  page: Page,
  db: Client,
  id: string,
  path: string,
  autosave: boolean,
  send: () => Promise<void>,
) {
  const matches = (url: URL) =>
    url.pathname.endsWith(`/web-studio/api/${path}`) &&
    (url.searchParams.get("autosave") === "true") === autosave;

  const before = await stored(db, id);
  const attempts: { key: string; base: string; body: Buffer | null }[] = [];
  const snapshots: Awaited<ReturnType<typeof stored>>[] = [];

  await page.route(matches, async (route) => {
    const request = route.request();

    if (request.method() !== "PATCH" && request.method() !== "POST") {
      await route.continue();

      return;
    }

    const reply = await route.fetch({ maxRetries: 2 });
    expect(reply.status(), await reply.text()).toBe(200);
    const headers = request.headers();
    attempts.push({
      key: z.guid().parse(headers["x-asym-web-studio-save-key"]),
      base: z.iso
        .datetime({ offset: true })
        .parse(headers["x-asym-web-studio-loaded-at"]),
      body: request.postDataBuffer(),
    });
    snapshots.push(await stored(db, id));

    if (attempts.length === 1) {
      await route.abort("failed");

      return;
    }

    await route.fulfill({ response: reply });
  });

  try {
    await send();
    await expect
      .poll(() => snapshots.length, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(1);

    if (!autosave) {
      await send();
    }

    await expect.poll(() => snapshots.length, { timeout: 30_000 }).toBe(2);
    expect(snapshots[0]?.receipts).toBe(before.receipts + 1);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(snapshots[1]).toEqual(snapshots[0]);
  } finally {
    await page.unroute(matches);
  }
}

async function exerciseEditor(
  page: Page,
  db: Client,
  id: string,
  isPage: boolean,
) {
  const path = `${isPage ? "pages" : "navigation"}/${id}`;

  const title = page
    .getByRole("textbox", { name: isPage ? /^Title/ : /^Label/ })
    .first();

  const first = await stored(db, id);
  const before = first.versions?.[0];
  const name = `Edited ${id}`;

  if (isPage) {
    await expect(title).toBeVisible();

    const announcements = await page.evaluateHandle(() => {
      const status = document.querySelector(
        "[data-web-studio-save-announcer] [role=status]",
      );

      if (!status) {
        throw new Error("No announcement");
      }

      const heard: string[] = [];

      const observer = new MutationObserver(() => {
        if (status.textContent) {
          heard.push(status.textContent);
        }
      });

      observer.observe(status, {
        childList: true,
        characterData: true,
        subtree: true,
      });

      return heard;
    });

    await loseAnswer(page, db, id, path, true, () =>
      title.fill(`Automatic ${id}`),
    );
    await expect(title).toBeFocused();
    await expect
      .poll(() => announcements.jsonValue())
      .toEqual([
        "Your latest changes are not saved. We'll keep trying.",
        "Your changes are saved.",
      ]);
  }

  const save = page.getByRole("button", {
    name: isPage ? /^Save Draft$/i : /^Save$/,
  });

  await title.fill(name);
  await loseAnswer(page, db, id, path, false, async () => {
    await expect(save).toBeEnabled();
    await title.press("ControlOrMeta+s");
  });
  await expect(title).toHaveValue(name);

  if (!isPage || !before) {
    expect(isPage).toBe(false);

    return;
  }

  const address = `${adminBaseURL}/web-studio/collections/${path}`;
  await page.goto(`${address}/versions/${before}`);

  const restore = async () => {
    await page.getByRole("button", { name: /Restore as draft/i }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
  };

  await loseAnswer(page, db, id, `pages/versions/${before}`, false, restore);
  await expect(page).toHaveURL(address);
  await expect(title).toHaveValue(/^Receipt /);
  const status = page.locator("[data-web-studio-save-announcer] [role=status]");
  const restored = await stored(db, id);
  await expect(
    page.locator('[data-lexical-editor="true"]').first(),
  ).toBeAttached();
  await page.clock.install();
  await page.context().setOffline(true);

  try {
    await title.fill(`Offline ${id}`);
    await page.clock.fastForward(60_000);
    await expect(status).toContainText("keep trying");
    await title.fill(name);
    await page.clock.fastForward(60_000);
    await expect(title).toHaveValue(name);
  } finally {
    await page.context().setOffline(false);
  }

  const latest = async () => {
    const result = await db.query(
      "select version_title from cms._pages_v where parent_id=$1 and latest=true",
      [id],
    );

    return z.array(z.object({ version_title: z.string() })).parse(result.rows);
  };

  await expect
    .poll(latest, { timeout: 30_000 })
    .toEqual([{ version_title: name }]);
  await expect(status).toHaveText("Your changes are saved.");
  const recovered = await stored(db, id);
  expect(recovered.receipts).toBe(restored.receipts + 2);
  const last = `Reopen ${id}`;

  await page.route(`**/web-studio/api/${path}?*`, async (route) => {
    if (route.request().method() !== "PATCH") {
      await route.continue();

      return;
    }

    const reply = await route.fetch({ maxRetries: 2 });
    expect(reply.status()).toBe(200);
    await route.abort("failed");
  });
  await title.fill(last);

  await expect
    .poll(latest, { timeout: 30_000 })
    .toEqual([{ version_title: last }]);
  await expect(status).toContainText("keep trying");
  const reopened = await page.context().newPage();
  await page.close();

  try {
    await reopened.goto(address);
    await expect(
      reopened.getByRole("textbox", { name: /^Title/ }).first(),
    ).toHaveValue(last);
  } finally {
    await reopened.close();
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
  const created: Awaited<ReturnType<typeof stored>>[] = [];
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

        const reply = await route.fetch({ maxRetries: 2 });
        expect(reply.status(), await reply.text()).toBe(isPage ? 200 : 201);
        const { id } = answer.parse(await reply.json());
        ids.push(id);
        created.push(await stored(db, id));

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
      await page.getByRole("button", { name: "Add link", exact: true }).click();
      const row = page.getByRole("group", { name: /^Link 1/ });
      await row.getByRole("combobox", { name: "Destination" }).click();
      await page.getByRole("option", { name: "Web address" }).click();
      await page
        .getByRole("textbox", { name: /^Label/ })
        .nth(1)
        .fill("Home");
      await page
        .getByRole("textbox", { name: /Web address/ })
        .fill("https://example.org");
      const purpose = page.getByRole("combobox", { name: "Menu", exact: true });
      await purpose.fill("Footer menu");
      await purpose.press("Enter");
      await expect(
        page.getByText("Footer menu", { exact: true }),
      ).toBeVisible();
    }

    if (pause && !isPage && !edit) {
      await expect(
        page.getByRole("button", { name: "Save", exact: true }),
      ).toBeEnabled();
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
          await expect(retry).toBeFocused();
          await expect(
            page.locator(".doc-controls__controls").filter({ has: retry }),
          ).toHaveCSS("overflow", "visible");
          await page
            .getByRole("button", { name: "Add link", exact: true })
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

    for (const snapshot of created) {
      expect(snapshot).toEqual(created[0]);
    }

    expect(page.url()).toContain(ids[0]);

    const found = await db.query(
      isPage
        ? "select id from cms.pages where title=$1"
        : "select id from cms.navigation where label=$1",
      [edit ? changed : name],
    );

    expect(found.rows).toEqual([{ id: ids[0] }]);

    if (!pause && !duplicate) {
      await exerciseEditor(page, db, readId(ids), isPage);
    }

    if (duplicate) {
      await checkMenuActions(page, readId(ids));
    }

    return ids;
  } finally {
    await db.query(
      "delete from cms.save_receipts where document_id=any($1::uuid[])",
      [ids],
    );

    if (isPage) {
      await db.query(
        "delete from cms._pages_v where parent_id=any($1::uuid[])",
        [ids],
      );
      await db.query("delete from cms.pages where id=any($1::uuid[])", [ids]);
    } else {
      await db.query("delete from cms.navigation where id=any($1::uuid[])", [
        ids,
      ]);
    }

    await db.end();
  }
}

test("@cms a menu item gets its fields when the answer to the name arrives after Add Item", async ({
  page,
}) => {
  await openForm(page, "menu");
  const name = "Main navigation";
  const row = page.locator('[id$="-row-0"]').first();
  const held = Promise.withResolvers<number>();
  const added = Promise.withResolvers<boolean>();
  const answered = Promise.withResolvers<boolean>();

  await page.route(
    (url) => url.pathname.endsWith("/web-studio/collections/navigation/create"),
    async (route) => {
      const request = route.request();
      const body = request.postData() ?? "";

      if (
        request.method() !== "POST" ||
        !body.includes('"form-state"') ||
        !body.includes(name) ||
        !body.includes('"rows":[]')
      ) {
        await route.continue();

        return;
      }

      const response = await route.fetch();
      held.resolve(response.status());
      await added.promise;
      await route.fulfill({ response });
      answered.resolve(true);
    },
  );

  await page.clock.install();
  await page.getByRole("textbox", { name: /^Label/ }).fill(name);
  expect(await held.promise).toBe(200);
  await page.clock.pauseAt(Date.now() + 1000);
  await page.getByRole("button", { name: /Add Item/i }).click();
  await expect(row).toBeAttached();
  added.resolve(true);
  await answered.promise;
  await page.clock.resume();
  await expect(
    page.getByRole("textbox", { name: /^Label/ }).nth(1),
  ).toBeEditable({
    timeout: 20_000,
  });
  await expect(
    page.getByRole("textbox", { name: /Web address/ }),
  ).toBeEditable();
});

test("@cms a menu item added before the menu name keeps its fields", async ({
  page,
}) => {
  await openForm(page, "menu");
  const labels = page.getByRole("textbox", { name: /^Label/ });
  await page.getByRole("button", { name: /Add Item/i }).click();
  await labels.nth(1).fill("Home");
  await labels.first().fill("Main navigation");
  await expect(labels.nth(1)).toHaveValue("Home");
  await expect(
    page.getByRole("textbox", { name: /Web address/ }),
  ).toBeEditable();
});

async function changeLoadingItem(page: Page, command: string) {
  await openForm(page, "menu");
  const labels = page.getByRole("textbox", { name: /^Label/ });
  const address = page.getByRole("textbox", { name: /Web address/ });
  const opened = page.getByRole("checkbox", { name: /Open in a new tab/i });
  const add = page.getByRole("button", { name: /Add Item/i });
  await add.click();
  await labels.first().fill("Main navigation");
  await labels.nth(1).fill("Keep");
  await address.first().fill("https://example.org");
  await opened.check();
  await expect(opened).toBeChecked();
  const held = Promise.withResolvers<number>();
  const release = Promise.withResolvers<boolean>();
  let caught = false;
  await page.route(
    (url) => url.pathname.endsWith("/web-studio/collections/navigation/create"),
    async (route) => {
      const request = route.request();
      const body = request.postData() ?? "";

      if (
        caught ||
        request.method() !== "POST" ||
        !body.includes('"form-state"') ||
        !body.includes("items.1.id")
      ) {
        await route.continue();

        return;
      }

      caught = true;
      const response = await route.fetch();
      held.resolve(response.status());
      await release.promise;
      await route.fulfill({ response });
    },
  );
  await add.click();
  expect(await held.promise).toBe(200);
  await page.getByRole("button", { name: /More options: Item 02/i }).click();
  await page.getByRole("menuitem", { name: new RegExp(command, "i") }).click();

  return { labels, address, opened, release };
}

test("@cms removing a loading item keeps it out of the next menu check", async ({
  page,
}) => {
  const { labels, address, release } = await changeLoadingItem(page, "Remove");
  await expect(
    page.getByRole("button", { name: /More options: Item 02/i }),
  ).toHaveCount(0);
  await expect(labels).toHaveCount(2);

  const checked = page.waitForRequest((request) => {
    const body = request.postData() ?? "";

    return body.includes('"form-state"') && body.includes("items.0.id");
  });

  release.resolve(true);
  const request = await checked;
  expect(request.postData()).not.toContain("items.1.");
  expect((await request.response())?.status()).toBe(200);
  await expect(labels).toHaveCount(2);
  await expect(address).toHaveCount(1);
  await expect(labels.nth(1)).toHaveValue("Keep");
});

test("@cms moving a loading item keeps Open in a new tab on the original link", async ({
  page,
}) => {
  const { labels, address, opened, release } = await changeLoadingItem(
    page,
    "Move Up",
  );

  await expect(opened).toBeChecked();
  release.resolve(true);
  await expect(labels).toHaveCount(3, { timeout: 10_000 });
  await expect(labels.nth(2)).toHaveValue("Keep");
  await expect(address.nth(1)).toHaveValue("https://example.org");
  await expect(opened).toBeChecked();
});

for (const kind of ["page", "menu"] as const) {
  for (const pause of [false, true]) {
    test(`@cms one ${kind} opens after losing ${pause ? "every answer until Try again" : "the first answer"}`, async ({
      page,
    }, info) => {
      test.setTimeout(300_000);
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

test("@cms a menu omits Duplicate and a refused copy keeps Save on the original menu", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const ids = await exerciseCreate(page, info, "menu", false, false, true);
  expect(new Set(ids).size).toBe(1);
});

test("@cms Duplicate reuses a form copy after losing the reply and keeps Save on the original", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openForm(page, "form");
  const title = `Form ${randomUUID()}`;
  await page.getByRole("textbox", { name: /Form title/ }).fill(title);

  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/web-studio/api/forms"),
  );

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  const { id } = answer.parse(await response.json());
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  try {
    await expect(page).toHaveURL(new RegExp(`/forms/${id}`));
    await retryDuplicateForm(page, db, id);
  } finally {
    await db.query("delete from cms.save_receipts where document_id=$1", [id]);
    await db.query("delete from cms.forms where id=$1", [id]);
    await db.end();
  }
});
