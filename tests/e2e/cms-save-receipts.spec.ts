import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  attachPayloadDbConsoleListener,
  waitForWebStudioShellOrSkip,
} from "./cms-skip-if-no-payload";
import { TENANTS } from "./helpers/tenant-address";
import {
  chooseNamedOrganization,
  createDraftPage,
  fixturePerson,
  signInAs,
  switchOrganization,
  takeFooterPlace,
  webStudioScope,
  writeHeaders,
} from "./helpers/web-studio";

import { observeAnnouncements } from "./helpers/web-studio-announcements";
import { editingAnswer } from "./helpers/web-studio-editing";
import { newestPageTitle } from "./helpers/web-studio-records";

import type { Page, TestInfo } from "@playwright/test";

const confirm =
  "We couldn't confirm that this was created. Check your connection, then try again. You won't get a second one.";

async function openForm(
  page: Page,
  kind: "page" | "menu" | "form",
  multiple = false,
) {
  const failure = attachPayloadDbConsoleListener(page);
  const membership = fixturePerson("demoAdmin").memberships[0];

  if (!membership) {
    throw new Error("Missing demo membership");
  }

  await signInAs(
    page,
    "admin",
    multiple ? "twoTenants" : "demoAdmin",
    adminBaseURL,
  );
  await switchOrganization(
    page,
    adminBaseURL,
    multiple ? TENANTS.second : membership.tenantId,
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

    if (path.startsWith("pages/versions/")) {
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: "We couldn’t confirm the restore." }),
      ).toContainText("Choose Restore as a new draft again");
    }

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

async function loadOlderVersions(page: Page) {
  const more = page.getByRole("button", { name: "Show older versions" });
  const release = Promise.withResolvers<boolean>();
  await page.route(
    (url) =>
      url.pathname.endsWith("/page-history") && url.searchParams.has("before"),
    async (route) => {
      await release.promise;
      await route.fulfill({ status: 503 });
    },
    { times: 1 },
  );

  try {
    await more.press("Enter");

    const loading = page.getByRole("button", {
      name: "Loading older versions…",
    });

    await expect(loading).toBeFocused();
    await expect(loading).toHaveAttribute("aria-busy", "true");
  } finally {
    release.resolve(true);
  }

  await expect(page.getByText(/couldn’t load older versions/)).toBeVisible();
  await expect(more).toBeFocused();
  await more.press("Enter");
  await expect(
    page.getByRole("link", { name: /, entry 21 of [0-9]+$/ }),
  ).toBeFocused();
  await expect(page.locator('[data-ui-sdk-announcer=""]')).toContainText(
    /Loaded [1-9][0-9]* older version/,
  );
  await expect(page.getByText(/couldn’t load older versions/)).toHaveCount(0);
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
    await expect(
      page.getByRole("region", { name: "Where visitors find this page" }),
    ).toHaveAttribute("aria-busy", "false");

    const announcements = await page.evaluateHandle(observeAnnouncements);

    await loseAnswer(page, db, id, path, true, () =>
      title.fill(`Automatic ${id}`),
    );
    await expect(title).toBeFocused();
    await expect
      .poll(() => announcements.evaluate(({ messages }) => messages))
      .toEqual([
        "We couldn’t confirm the save. Check your connection. We'll keep trying. Keep this page open.",
        "Your changes are saved.",
      ]);
    await announcements.evaluate(({ disconnect }) => disconnect());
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

  await db.query(
    `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
     select parent_id, version_tenant, version_site_id, 'Earlier draft ' || i,
       updated_at + i * interval '1 millisecond'
     from cms._pages_v cross join generate_series(1,19) i where id=$1 and parent_id=$2`,
    [before, id],
  );

  const address = `${adminBaseURL}/web-studio/collections/${path}`;
  await page
    .getByRole("navigation", { name: "Document views" })
    .getByRole("link", { name: /^Versions/ })
    .click();
  await expect(page).toHaveURL(`${address}/versions`);
  await expect(
    page.getByRole("heading", { name: "Page history" }),
  ).toBeVisible();
  await expect(
    page.getByText("Saved by you", { exact: true }).first(),
  ).toBeVisible();
  await loadOlderVersions(page);
  await expect(
    page.getByText("Earliest saved version", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByText(
        /Schema not recorded|Section schema|Text schema|Starter version/,
      )
      .first(),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("history-list.png") });
  await page
    .getByRole("link", { name: /^Compare .+, entry [0-9]+ of [0-9]+$/ })
    .last()
    .click();
  await expect(page).toHaveURL(`${address}/versions/${before}`);
  await expect(
    page.getByRole("heading", { name: "Selected version" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Current draft" }),
  ).toBeVisible();

  await page.screenshot({
    path: test.info().outputPath("history-compare.png"),
  });

  await page.getByRole("link", { name: "All versions" }).click();

  const earlier = page
    .getByRole("link", { name: /^Compare .+, entry [0-9]+ of [0-9]+$/ })
    .last();

  await expect(earlier).toBeFocused();
  await earlier.press("Enter");
  await expect(page).toHaveURL(`${address}/versions/${before}`);

  const restore = async () => {
    await page.getByRole("button", { name: "Restore as a new draft" }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "The page address stays the same",
    );
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
  };

  const whoEdits = editingAnswer(page, "GET");

  await loseAnswer(page, db, id, `pages/versions/${before}`, false, restore);
  await expect(page).toHaveURL(address);
  await whoEdits;
  await expect(title).toHaveValue(/^Receipt /);
  await expect(title).toBeEditable();

  const status = page.locator('[data-ui-sdk-announcer=""]');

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

type Recovery = "switch" | "sign-in";

async function recoverMenu(
  page: Page,
  db: Client,
  id: string,
  label: string,
  recovery: Recovery,
) {
  const first = await webStudioScope(page);
  const site = z.guid().parse(first.website);

  expect(first.tenant).toBe(TENANTS.second);
  const other = await page.context().newPage();
  const retry = page.getByRole("button", { name: "Try again", exact: true });

  const checkSaved = async () => {
    const result = await db.query(
      "select id, tenant, site_id from cms.navigation where label=$1",
      [label],
    );

    expect(result.rows).toEqual([{ id, tenant: first.tenant, site_id: site }]);
    expect((await stored(db, id)).receipts).toBe(1);
  };

  const checkRefusal = async (reason: string, message: string) => {
    const [refusal] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith(
            "/web-studio/api/navigation",
          ) &&
          !response.request().headers()["x-payload-http-method-override"],
      ),
      retry.click(),
    ]);

    expect(refusal.status()).toBe(reason === "no_session" ? 401 : 409);
    expect(refusal.headers()["x-asym-web-studio-refusal"]).toBe(reason);
    expect(
      refusal.headers()["x-asym-web-studio-receipt-checked"],
    ).toBeUndefined();
    expect(await refusal.text()).not.toContain(id);
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(message);
    await expect(dialog).toContainText(
      "We couldn’t confirm that this was created.",
    );
    await expect(dialog).toContainText(
      reason === "no_session"
        ? "Check the list before you create it again."
        : "You won't get a second one.",
    );
    await dialog.getByRole("button", { name: "Keep form open" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(retry).toBeFocused();
    await expect(page.locator("[data-create-retry]")).toContainText(
      reason === "no_session" ? "Copy your text first" : message,
    );
    await expect(
      page.getByRole("textbox", { name: /^Label/ }).first(),
    ).toHaveValue(label);
    await checkSaved();
  };

  try {
    await checkSaved();

    if (recovery === "switch") {
      await other.goto(
        `${adminBaseURL}/web-studio/organization?next=%2Fweb-studio&website=1`,
      );
      await chooseNamedOrganization(other, "Site 2");
      const second = await webStudioScope(other);
      expect(second.tenant).toBe(first.tenant);
      expect(z.guid().parse(second.website)).not.toBe(site);
      await checkRefusal(
        "site_mismatch",
        "Switch back to the original website",
      );
      await switchOrganization(other, adminBaseURL, TENANTS.demo);
      const third = await webStudioScope(other);
      expect(third.tenant).toBe(TENANTS.demo);
      expect(
        new Set([site, second.website, z.guid().parse(third.website)]).size,
      ).toBe(3);
      await checkRefusal(
        "scope_mismatch",
        "Switch back to the original organization",
      );
    } else {
      await other.context().clearCookies();
      await checkRefusal("no_session", "Sign in again as the same person");
      await signInAs(other, "admin", "twoTenants", adminBaseURL);
    }

    await switchOrganization(other, adminBaseURL, TENANTS.second);
    expect(await webStudioScope(other)).toEqual(first);
    await retry.click();
  } finally {
    await other.close();
  }
}

async function exerciseCreate(
  page: Page,
  info: TestInfo,
  kind: "page" | "menu",
  pause: boolean,
  action?: "edit" | "duplicate" | Recovery,
) {
  const edit = action === "edit";
  const duplicate = action === "duplicate";
  const recovery = action === "switch" || action === "sign-in" ? action : null;
  const attempts: { body: Buffer; key: string; website: string }[] = [];
  const name = `Receipt ${randomUUID()}`;
  const changed = `Updated ${name}`;
  const isPage = kind === "page";
  const collection = isPage ? "pages" : "navigation";

  const endpoint = isPage ? "web-studio/create-from-template" : "navigation";

  const ids: string[] = [];
  const created: Awaited<ReturnType<typeof stored>>[] = [];
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  if (!isPage) {
    await takeFooterPlace(db);
  }

  try {
    await openForm(page, kind, recovery !== null);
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

        const request = route.request();
        const headers = request.headers();
        const body = request.postDataBuffer();

        if (!body) {
          throw new TypeError("Missing create command");
        }

        attempts.push({
          body,
          key: z.guid().parse(headers["x-asym-web-studio-save-key"]),
          website: z.guid().parse(headers["x-asym-web-studio-site"]),
        });

        const reply = await route.fetch({ maxRetries: 2 });

        if (recovery && [401, 409].includes(reply.status())) {
          await route.fulfill({ response: reply });

          return;
        }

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

      if (recovery) {
        await recoverMenu(page, db, readId(ids), name, recovery);
      } else if (edit) {
        await title.fill(changed);

        await page.route(
          `**/web-studio/api/navigation/${ids[0]}?*`,
          async (route) => {
            expect(route.request().method()).toBe("PATCH");
            await route.fulfill({
              status: 400,
              headers: { "x-asym-web-studio-receipt-checked": "1" },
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

    for (const attempt of attempts) {
      expect(attempt).toEqual(attempts[0]);
    }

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
  const ids = await exerciseCreate(page, info, "menu", true, "edit");
  expect(new Set(ids).size).toBe(1);
});

test("@cms a menu omits Duplicate and a refused copy keeps Save on the original menu", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const ids = await exerciseCreate(page, info, "menu", false, "duplicate");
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

for (const recovery of ["switch", "sign-in"] as const) {
  test(`@cms an unconfirmed menu reopens once on its original website after a ${recovery}`, async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const ids = await exerciseCreate(page, info, "menu", true, recovery);
    expect(new Set(ids).size).toBe(1);
  });
}

test("@cms a second tab takes over a saved page by keyboard", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openForm(page, "page");

  const id = await createDraftPage(
    page,
    adminBaseURL,
    `First draft ${randomUUID()}`,
  );

  const address = `${adminBaseURL}/web-studio/collections/pages/${id}`;
  const second = await page.context().newPage();

  try {
    await page.goto(address);
    const title = page.getByRole("textbox", { name: /^Title/ }).first();

    const nextAutosave = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname.endsWith(`/pages/${id}`) &&
          response.url().includes("autosave=true"),
      );

    const written = nextAutosave();
    await title.fill("A saved title");
    expect((await written).status()).toBe(200);
    await second.goto(address);
    const take = second.getByRole("button", { name: "Take over editing" });
    await expect(take).toBeVisible();
    const next = second.getByRole("textbox", { name: /^Title/ }).first();
    await expect(next).toHaveJSProperty("readOnly", true);
    await next.focus();
    await expect(next).toBeFocused();
    await next.press("ControlOrMeta+a");
    await expect(next).toHaveJSProperty("selectionEnd", "A saved title".length);
    await next.press("x");
    await expect(next).toHaveValue("A saved title");
    const body = second.locator('[data-lexical-editor="true"]').first();
    await expect(body).toHaveAttribute("contenteditable", "false");
    await expect(body).toHaveAttribute("aria-readonly", "true");
    await body.focus();
    await expect(body).toBeFocused();
    const savedBody = await body.textContent();
    await body.press("x");
    await expect(body).toHaveText(savedBody ?? "");
    await expect(
      second.getByRole("button", { name: /add layout section/i }),
    ).toHaveCount(0);
    await take.press("Enter");
    await expect(next).toBeFocused();
    await expect(next).toBeEditable();
    await expect(body).toHaveAttribute("contenteditable", "true");
    await expect(next).toHaveValue("A saved title");
    await expect(second.locator('[data-ui-sdk-announcer=""]')).toHaveText(
      "You can edit this page now.",
    );

    await title.fill("My unsaved title");
    await page.getByRole("button", { name: "Compare changes" }).press("Enter");
    const comparison = page.getByRole("dialog", { name: "Compare changes" });
    await expect(comparison).toContainText("My unsaved title");
    await expect(
      comparison.getByRole("button", { name: "Copy Your unsaved work" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(title).toHaveJSProperty("readOnly", true);
    await title.focus();
    await expect(title).toBeFocused();
    const resumed = nextAutosave();
    await page
      .getByRole("button", { name: "Take over editing" })
      .press("Enter");
    const response = await resumed;
    expect(response.status()).toBe(200);
    expect(await newestPageTitle(id)).toBe("My unsaved title");
    await expect(title).toHaveValue("My unsaved title");
  } finally {
    await second.close();
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();

    try {
      await db.query("delete from cms.save_receipts where document_id=$1", [
        id,
      ]);
      await db.query("delete from cms._pages_v where parent_id=$1", [id]);
      await db.query("delete from cms.pages where id=$1", [id]);
    } finally {
      await db.end();
    }
  }
});

test("@cms compares a stale draft with the original and unsaved text without writing", async ({
  page,
}, info) => {
  await openForm(page, "page");
  const original = `First title ${randomUUID()}`;
  const id = await createDraftPage(page, adminBaseURL, original);
  const endpoint = `${adminBaseURL}/web-studio/api/pages/${id}`;
  const headers = await writeHeaders(page, adminBaseURL);

  try {
    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    const title = page.getByRole("textbox", { name: /^Title/ }).first();
    await expect(title).toHaveValue(original);
    await expect(
      page.locator('[data-lexical-editor="true"]').first(),
    ).toBeVisible();
    await expect(
      page.getByText(/Updated less than a minute ago/).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: /more options.*document/i }).click();
    await expect(
      page.getByRole("menuitem", { name: "Duplicate", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("menuitem", { name: "Duplicate", exact: true })
      .hover();
    await page.screenshot({
      path: info.outputPath("history-actions.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");

    const saved = await page.request.patch(`${endpoint}?draft=true`, {
      headers,
      data: { title: "A different saved draft" },
    });

    expect(saved.status(), await saved.text()).toBe(200);
    const writes: string[] = [];

    page.on("request", (request) => {
      if (request.url().startsWith(endpoint) && request.method() === "PATCH") {
        writes.push(request.url());
      }
    });

    await title.fill("Keep my own changes");
    const compare = page.getByRole("button", { name: "Compare changes" });
    await expect(compare).toBeVisible();
    await page
      .locator('[data-lexical-editor="true"]')
      .first()
      .fill("More words after the conflict");
    await compare.click();
    const dialog = page.getByRole("dialog", { name: "Compare changes" });
    await expect(dialog).toContainText(original);
    await expect(dialog).toContainText("A different saved draft");
    await expect(dialog).toContainText("Keep my own changes");
    await expect(dialog).toContainText("More words after the conflict");

    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 940 });
      await page.screenshot({
        path: info.outputPath(`history-conflict-${width}.png`),
      });
    }

    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await dialog
      .getByRole("button", { name: "Copy Your unsaved work" })
      .click();
    await expect(dialog.getByRole("status")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "Keep my own changes",
    );
    await page.keyboard.press("Escape");
    await expect(compare).toBeFocused();
    await expect(title).toHaveValue("Keep my own changes");
    expect(writes).toHaveLength(1);
  } finally {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();

    try {
      await db.query("delete from cms.save_receipts where document_id=$1", [
        id,
      ]);
      await db.query("delete from cms._pages_v where parent_id=$1", [id]);
      await db.query("delete from cms.pages where id=$1", [id]);
    } finally {
      await db.end();
    }
  }
});
