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

import { observeAnnouncements } from "./helpers/web-studio-announcements";

import type {
  Page,
  Locator,
  CDPSession,
  Dialog,
  Request,
} from "@playwright/test";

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

const GROUP_LINKS = ["Giving", "Privacy", "Terms", "Cookies"];

const unnamedLink = (place: number) => ({
  name: `Link ${place} — Link ${place}`,
  exact: true,
});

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

async function firstSave(
  page: Page,
  kind: Kind,
  load: "slow" | "failed" | "stalled",
) {
  const slug = await newDocument(page, kind);
  const release = Promise.withResolvers<boolean>();
  const creates: string[] = [];

  const countCreates = (request: Request) => {
    const { pathname } = new URL(request.url());

    if (
      request.method() === "POST" &&
      /\/web-studio\/api\/(pages|forms|navigation|web-studio\/create-from-template)\/?$/.test(
        pathname,
      )
    ) {
      creates.push(pathname);
    }
  };

  page.on("request", countCreates);

  if (load === "slow" && (kind === "menu" || kind === "form")) {
    await page.evaluate(() => {
      const setSession = sessionStorage.setItem.bind(sessionStorage);
      const setLocal = localStorage.setItem.bind(localStorage);

      Storage.prototype.setItem = function setItem(key, value) {
        if (
          this === sessionStorage &&
          (key === "payload-pending-success-toast" ||
            key === "web-studio:open-created")
        ) {
          throw new DOMException("Storage is full", "QuotaExceededError");
        }

        if (this === sessionStorage) {
          setSession(key, value);
        } else {
          setLocal(key, value);
        }
      };
    });
  }

  let opening = false;
  let dropped = false;
  const routeToEditor = (url: URL) => target.test(url.pathname);

  await page.route(routeToEditor, async (route) => {
    if (load === "stalled" && route.request().isNavigationRequest()) {
      await route.continue();

      return;
    }

    opening = true;
    await release.promise;

    if (load === "failed" && !dropped) {
      dropped = true;
      await route.abort("failed");

      return;
    }

    await route.continue();
  });

  const name = names(page, kind).first();

  if (load === "stalled") {
    await page.clock.install();
  }

  const { save, field } = KINDS[kind];

  await (load === "stalled" && kind === "page"
    ? name.press("Enter")
    : page.getByRole("button", { name: save, exact: true }).click());

  try {
    await expect.poll(() => opening, { timeout: 20_000 }).toBe(true);
    const prior = page.locator(field);
    await prior.focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" continued");
    await expect(prior).toHaveValue(slug);
    const open = page.getByRole("link", { name: "Open saved draft" });
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "Saved. Opening your draft." }),
    ).toBeVisible();
    await expect(open).toBeVisible();
    await expect(open).toHaveAttribute("href", target);
    await page.keyboard.press("Control+s");
    await page.keyboard.press("Meta+s");
    await prior.evaluate((input) => input.closest("form")?.requestSubmit());

    if (load === "stalled") {
      const slugField = page.getByRole("textbox", { name: "URL slug" });

      if (kind === "template") {
        await prior.press("Tab");
        await expect(slugField).toBeFocused();
      }

      await page.clock.fastForward(90_000);
      await expect(kind === "template" ? slugField : open).toBeFocused();
      await expect(prior).toHaveValue(slug);
      await open.click();
      await page.waitForURL(routeToEditor);
    }

    expect(creates).toHaveLength(1);
  } finally {
    release.resolve(true);
  }

  await page.waitForURL(routeToEditor);
  await expect(name).toHaveValue(slug);
  await expect(name).toBeFocused();
  await expect(name).toBeEditable();
  expect(dropped).toBe(load === "failed");
  page.off("request", countCreates);
  expect(creates).toHaveLength(1);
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

async function createAnotherForm(page: Page, db: Client, first: string) {
  await page.getByRole("button", { name: /more options.*document/i }).click();
  await page.getByRole("menuitem", { name: "Create New" }).click();
  await page.waitForURL(`**${KINDS.form.start}`);
  const title = names(page, "form").first();
  await expect(title).toBeEditable();
  await expect(title).toHaveValue("");
  const value = `another-${randomUUID()}`;
  await title.fill(value);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL((url) => target.test(url.pathname));
  const second = z.guid().parse(new URL(page.url()).pathname.split("/").at(-1));

  try {
    expect(second).not.toBe(first);
    await expect(title).toHaveValue(value);
    expect(await receipts(db, second)).toBe(1);
    await page.goBack();
    await page.waitForURL(`**${KINDS.form.start}`);
    await expect(title).toHaveValue("");
    await expect(title).toBeEditable();
    await expect(
      page.getByRole("link", { name: "Open saved draft" }),
    ).toHaveCount(0);
  } finally {
    await removeDraft(db, second, "form");
  }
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

async function lengthenMenu(page: Page) {
  await page.getByRole("button", { name: "Add group", exact: true }).click();
  const group = page.getByRole("group", { name: /^Group 2/ });
  await group.getByRole("textbox", { name: "Label", exact: true }).fill("More");

  for (const [index, choice] of GROUP_LINKS.entries()) {
    const place = index + 1;
    await group
      .getByRole("button", { name: "Add link to group", exact: true })
      .click();
    await group
      .getByRole("group", unnamedLink(place))
      .getByRole("combobox", { name: "Destination" })
      .click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    await expect(
      group.getByRole("group", { name: `Link ${place} — ${choice}` }),
    ).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
  }
}

const failureMessage = (kind: Kind) =>
  kind === "menu"
    ? "We couldn’t confirm the save. Check your connection and save the menu again."
    : "We couldn’t confirm the save. Check your connection. We'll keep trying. Keep this page open.";

async function offlineEdit(page: Page, kind: Kind, cdp: CDPSession) {
  const menu = kind === "menu";
  const field = menu ? names(page, kind).last() : names(page, kind).first();
  const value = menu ? "New link offline" : "Offline title";
  await connection(cdp, true);

  if (menu) {
    await page.getByRole("button", { name: "Add link", exact: true }).click();
    const row = page.getByRole("group", unnamedLink(3));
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
  const heard = await page.evaluateHandle(observeAnnouncements);

  if (menu) {
    await field.press("ControlOrMeta+s");
  }

  const failed = await offline;
  expect(failed.failure()?.errorText).toContain("INTERNET_DISCONNECTED");
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).toHaveText("Save unconfirmed");
  await expect(field).toBeFocused();
  await expect(page.locator('[data-ui-sdk-announcer=""]')).toHaveText(
    failureMessage(kind),
  );
  await stay(page, cdp, "reload", field, value);
  await stay(page, cdp, "close", field, value);

  return { field, value, heard };
}

async function saveFromRetry(page: Page, title: Locator, id: string) {
  const matches = (url: URL) => url.pathname === `/web-studio/api/pages/${id}`;

  await page.route(matches, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 503,
          headers: { "Retry-After": "90" },
          json: { errors: [] },
        })
      : route.continue(),
  );

  await title.fill("Saved from the retry notice");

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const [reply] = await Promise.all([
      page.waitForResponse(
        (response) =>
          matches(new URL(response.url())) &&
          response.request().method() === "PATCH",
      ),
      title.press("ControlOrMeta+s"),
    ]);

    expect(reply.status()).toBe(503);
    await expect(title).toBeEditable();
  }

  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await page.unroute(matches);
  await title.focus();
  await retry.press("ControlOrMeta+s");
  await expect(retry).toHaveCount(0);
  await expect(title).toBeEditable();
  await expect(title).toBeFocused();
}

async function recover(page: Page, kind: Kind, db: Client, id: string) {
  if (kind === "menu") {
    await lengthenMenu(page);
  }

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await connection(cdp, false);
  const name = names(page, kind).first();
  const path = `/web-studio/api/${kind === "menu" ? "navigation" : "pages"}/${id}`;
  const matches = (url: URL) => url.pathname === path;

  const status = page.locator('[data-ui-sdk-announcer=""]');

  if (kind === "menu") {
    await page.route(
      matches,
      (route) => route.fulfill({ status: 503, json: { errors: [] } }),
      { times: 2 },
    );
    await name.fill("Busy server");
    const busy = await page.evaluateHandle(observeAnnouncements);
    const farDown = names(page, kind).last();
    await farDown.press("ControlOrMeta+s");

    const message =
      "We couldn’t confirm the save. The server is busy. Save the menu again in a moment.";

    await expect(status).toHaveText(message);

    const advice = page.locator(
      ".doc-controls [data-web-studio-save-announcer]",
    );

    await expect(advice).toHaveText(message);
    await expect(name).not.toBeInViewport();
    await expect(advice).toBeInViewport();
    const size = page.viewportSize();
    await page.setViewportSize({ width: 375, height: 740 });
    await farDown.scrollIntoViewIfNeeded();
    await farDown.press("ControlOrMeta+s");

    await expect
      .poll(() => busy.evaluate(({ messages }) => messages))
      .toEqual([message, message]);
    await expect(name).not.toBeInViewport();
    await expect(advice).toBeInViewport();

    if (size) {
      await page.setViewportSize(size);
    }

    await name.press("ControlOrMeta+s");
    await expect(status).toHaveText("Your changes are saved.");
    await expect(advice).toHaveCount(0);
    expect(await busy.evaluate(({ messages }) => messages)).toEqual([
      message,
      message,
      "Your changes are saved.",
    ]);
    await busy.evaluate(({ disconnect }) => disconnect());
  }

  const slow = page.waitForResponse(
    (reply) =>
      matches(new URL(reply.url())) && reply.request().method() === "PATCH",
  );

  await name.fill("Slow connection");

  if (kind === "menu") {
    await expect(status).toBeEmpty();
  }

  await name.press("ControlOrMeta+s");
  const saved = await slow;
  expect(saved.status()).toBe(200);
  await expect(name).toBeFocused();
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).not.toHaveText("Saving");
  const before = await receipts(db, id);

  const { field, value, heard } = await offlineEdit(page, kind, cdp);
  await expect(status).toHaveAttribute("aria-live", "polite");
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
  ).toHaveText("Save unconfirmed");
  await expect(field).toBeFocused();
  await stay(page, cdp, "close", field, value);

  const failures =
    kind === "menu"
      ? [failureMessage(kind), failureMessage(kind)]
      : [failureMessage(kind)];

  if (kind === "menu") {
    await expect
      .poll(() => heard.evaluate(({ messages }) => messages))
      .toEqual(failures);
    await field.press("ControlOrMeta+s");
  }

  await expect.poll(() => commands.length, { timeout: 30_000 }).toBe(2);
  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).not.toHaveText("Save unconfirmed");
  await expect(field).toBeFocused();
  expect(commands[0]).toEqual(commands[1]);
  expect(counts).toEqual([before + 1, before + 1]);
  await expect
    .poll(() => heard.evaluate(({ messages }) => messages))
    .toEqual([...failures, "Your changes are saved."]);

  await heard.evaluate(({ disconnect }) => disconnect());
  await page.unroute(matches);
  await cdp.detach();
  await page.reload();
  await expect(field).toHaveValue(value);
  await expect(
    page.locator('form[data-form-ready="true"]').filter({ has: name }),
  ).toBeVisible();
  await expect(name).toBeEditable();
  await expect(name).not.toBeFocused();
  expect(await receipts(db, id)).toBe(before + 1);

  if (kind === "page") {
    await saveFromRetry(page, name, id);
  }

  const closing = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closing;
}

for (const kind of ["page", "menu", "form", "template"] as const) {
  for (const load of ["slow", "failed", "stalled"] as const) {
    const journey = load === "slow" && (kind === "page" || kind === "menu");
    const check = journey ? recover : async () => undefined;

    const secondForm =
      kind === "form" && load === "slow"
        ? createAnotherForm
        : async () => undefined;

    test(`@cms first save of a ${kind} with a ${load} editor load${journey ? ", offline work and a lost answer" : ""}`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();

      try {
        const id = await firstSave(page, kind, load);

        try {
          expect(await receipts(db, id)).toBe(1);
          await check(page, kind, db, id);
          await secondForm(page, db, id);
        } finally {
          await removeDraft(db, id, kind);
        }
      } finally {
        await db.end();
      }
    });
  }
}
