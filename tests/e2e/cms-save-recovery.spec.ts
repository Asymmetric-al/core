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
import { waitForEditableField } from "./helpers/auth-mail";

import type { Page, Locator, CDPSession, Dialog } from "@playwright/test";

const KINDS = {
  page: {
    start: "/web-studio/collections/pages/create",
    name: /^Title/,
    field: "#title",
    save: "Create draft",
  },
  menu: {
    start: "/web-studio/collections/navigation/create",
    name: /^Label/,
    field: "#field-label",
    save: "Save",
  },
  form: {
    start: "/web-studio/collections/forms/create",
    name: /^Form title/,
    field: "#field-title",
    save: "Save",
  },
  template: {
    start: "/web-studio/pages/new-from-template",
    name: /^Title/,
    field: "#title",
    save: "Create draft",
  },
};

type Kind = keyof typeof KINDS;

const names = (page: Page, kind: Kind) =>
  page.getByRole("textbox", { name: KINDS[kind].name });

async function newDocument(page: Page, kind: Kind) {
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
    KINDS[kind].start,
  );
  await waitForWebStudioShellOrSkip(page, failure);

  if (kind === "template") {
    await page.goto(
      `${adminBaseURL}/web-studio/pages/new-from-template?template=standard`,
    );
  }

  const name = names(page, kind).first();
  await waitForEditableField(name);
  const slug = `recovery-${randomUUID()}`;
  await name.fill(slug);

  if (kind === "page") {
    await page.getByRole("combobox", { name: "Template" }).click();
    await page.getByRole("option", { name: "Page", exact: true }).click();
  }

  if (kind === "menu") {
    await page.getByRole("button", { name: "Add link", exact: true }).click();
    await page.getByRole("combobox", { name: "Destination" }).click();
    await page.getByRole("option", { name: "Web address" }).click();
    await names(page, kind).nth(1).fill("Home");
    await page
      .getByRole("textbox", { name: /Web address/ })
      .fill("https://example.org");
    const purpose = page.getByRole("combobox", { name: "Menu", exact: true });
    await purpose.fill("Footer menu");
    await purpose.press("Enter");
    await expect(page.getByText("Footer menu", { exact: true })).toBeVisible();
  }

  return slug;
}

const target =
  /\/web-studio\/collections\/(pages|navigation|forms)\/[\da-f-]{36}$/;

async function firstSave(page: Page, kind: Kind, fail: boolean) {
  const slug = await newDocument(page, kind);
  const release = Promise.withResolvers<boolean>();
  let opening = false;
  let dropped = false;
  const routeToEditor = (url: URL) => target.test(url.pathname);

  await page.route(routeToEditor, async (route) => {
    opening = true;
    await release.promise;

    if (fail && !dropped) {
      dropped = true;
      await route.abort("failed");

      return;
    }

    await route.continue();
  });

  const name = names(page, kind).first();
  const { save, field } = KINDS[kind];
  await page.getByRole("button", { name: save, exact: true }).click();

  try {
    await expect.poll(() => opening, { timeout: 20_000 }).toBe(true);
    const prior = page.locator(field);
    await prior.focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" continued");
    await expect(prior).toHaveValue(slug);
  } finally {
    release.resolve(true);
  }

  await page.waitForURL(routeToEditor);
  await expect(name).toHaveValue(slug);
  await expect(name).toBeFocused();
  await expect(name).toBeEditable();
  expect(dropped).toBe(fail);
  await page.unroute(routeToEditor);

  return z.guid().parse(new URL(page.url()).pathname.split("/").at(-1));
}

async function removeDraft(db: Client, id: string, kind: Kind) {
  await db.query("delete from cms.save_receipts where document_id=$1", [id]);

  if (kind === "menu") {
    await db.query("delete from cms.navigation where id=$1", [id]);
  } else if (kind === "form") {
    await db.query("delete from cms.forms where id=$1", [id]);
  } else {
    await db.query("delete from cms._pages_v where parent_id=$1", [id]);
    await db.query("delete from cms.pages where id=$1", [id]);
  }
}

async function receipts(db: Client, id: string) {
  const result = await db.query(
    "select count(*)::int as count from cms.save_receipts where document_id=$1",
    [id],
  );

  return z.object({ count: z.number() }).parse(result.rows[0]).count;
}

async function connection(cdp: CDPSession, offline: boolean) {
  await cdp.send("Network.emulateNetworkConditions", {
    offline,
    latency: 350,
    downloadThroughput: 128_000,
    uploadThroughput: 64_000,
    connectionType: "cellular3g",
  });
}

const dialogType = (dialog: Dialog) => dialog.type();

async function stay(
  page: Page,
  cdp: CDPSession,
  action: "reload" | "close",
  field: Locator,
  value: string,
) {
  const asked = page.waitForEvent("dialog");

  const leaving =
    action === "reload"
      ? cdp.send("Page.reload")
      : page.close({ runBeforeUnload: true });

  const dialog = await asked;
  expect(dialogType(dialog)).toBe("beforeunload");
  await dialog.dismiss();
  await leaving;
  await expect(field).toHaveValue(value);
  await expect(field).toBeFocused();
}

const failureMessage = (kind: Kind) =>
  kind === "menu"
    ? "We couldn’t confirm your changes. Check your connection and save the menu again."
    : "Your latest changes are not saved. We'll keep trying.";

async function offlineEdit(page: Page, kind: Kind, cdp: CDPSession) {
  const menu = kind === "menu";
  const field = names(page, kind).nth(menu ? 2 : 0);
  const value = menu ? "New link offline" : "Offline title";
  await connection(cdp, true);

  if (menu) {
    await page.getByRole("button", { name: "Add link", exact: true }).click();
    const row = page.getByRole("group", { name: /^Link 2/ });
    await row.getByRole("combobox", { name: "Destination" }).click();
    await page.getByRole("option", { name: "Web address" }).click();
    await row
      .getByRole("textbox", { name: /Web address/ })
      .fill("https://example.org/help");
  }

  const offline = page.waitForEvent(
    "requestfailed",
    (request) => request.method() === "PATCH",
  );

  await field.fill(value);

  if (menu) {
    await field.press("ControlOrMeta+s");
  }

  const failed = await offline;
  expect(failed.failure()?.errorText).toContain("INTERNET_DISCONNECTED");
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).toHaveText("Not saved");
  await expect(field).toBeFocused();
  await expect(
    page.locator("[data-web-studio-save-announcer]").getByRole("status"),
  ).toHaveText(failureMessage(kind));
  await stay(page, cdp, "reload", field, value);
  await stay(page, cdp, "close", field, value);

  return { field, value };
}

async function recover(page: Page, kind: Kind, db: Client, id: string) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await connection(cdp, false);
  const name = names(page, kind).first();
  const path = `/web-studio/api/${kind === "menu" ? "navigation" : "pages"}/${id}`;
  const matches = (url: URL) => url.pathname === path;

  const slow = page.waitForResponse(
    (reply) =>
      matches(new URL(reply.url())) && reply.request().method() === "PATCH",
  );

  await name.fill("Slow connection");
  await name.press("ControlOrMeta+s");
  const saved = await slow;
  expect(saved.status()).toBe(200);
  await expect(name).toBeFocused();
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).not.toHaveText("Saving");
  const before = await receipts(db, id);

  const status = page
    .locator("[data-web-studio-save-announcer]")
    .getByRole("status");

  await expect(status).toHaveAttribute("aria-live", "polite");

  const heard = await status.evaluateHandle((region) => {
    const messages: string[] = [];

    const observer = new MutationObserver(() => {
      if (region.textContent) {
        messages.push(region.textContent);
      }
    });

    observer.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    return messages;
  });

  const { field, value } = await offlineEdit(page, kind, cdp);
  expect(await receipts(db, id)).toBe(before);
  const commands: { body: Buffer | null; key: string }[] = [];
  const counts: number[] = [];

  await page.route(matches, async (route) => {
    const request = route.request();

    if (request.method() !== "PATCH") {
      await route.continue();

      return;
    }

    const reply = await route.fetch();
    expect(reply.status()).toBe(200);
    commands.push({
      key: z.guid().parse(request.headers()["x-asym-web-studio-save-key"]),
      body: request.postDataBuffer(),
    });
    counts.push(await receipts(db, id));
    await (commands.length === 1
      ? route.abort("failed")
      : route.fulfill({ response: reply }));
  });

  await connection(cdp, false);

  if (kind === "menu") {
    await field.press("ControlOrMeta+s");
  }

  await expect.poll(() => commands.length, { timeout: 25_000 }).toBe(1);
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).toHaveText("Not saved");
  await expect(field).toBeFocused();
  await stay(page, cdp, "close", field, value);

  if (kind === "menu") {
    await field.press("ControlOrMeta+s");
  }

  await expect.poll(() => commands.length, { timeout: 30_000 }).toBe(2);
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).not.toHaveText("Not saved");
  await expect(field).toBeFocused();
  expect(commands[0]).toEqual(commands[1]);
  expect(counts).toEqual([before + 1, before + 1]);
  await expect
    .poll(() => heard.jsonValue())
    .toEqual([failureMessage(kind), "Your changes are saved."]);

  await page.unroute(matches);
  await cdp.detach();
  await page.reload();
  await expect(field).toHaveValue(value);
  await expect(name).not.toBeFocused();
  expect(await receipts(db, id)).toBe(before + 1);
  const closing = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closing;
}

for (const kind of ["page", "menu", "form", "template"] as const) {
  for (const fail of [false, true]) {
    const journey = !fail && (kind === "page" || kind === "menu");
    const check = journey ? recover : async () => undefined;

    test(`@cms first save of a ${kind} with a ${fail ? "failed" : "slow"} editor load${journey ? ", offline work and a lost answer" : ""}`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();

      try {
        const id = await firstSave(page, kind, fail);

        try {
          expect(await receipts(db, id)).toBe(1);
          await check(page, kind, db, id);
        } finally {
          await removeDraft(db, id, kind);
        }
      } finally {
        await db.end();
      }
    });
  }
}
