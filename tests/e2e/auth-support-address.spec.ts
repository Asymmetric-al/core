import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { expectReadable, openAs } from "./helpers/support-desk";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 8);
const inbox = `Care ${tag}`;
const settings = `/${DEMO}/support/settings/inbox`;
const existing = "Use an existing Support address";
const create = "Create a new Support address";
const mailbox = "Address people write to";
const newAddress = "New address";
const service = "Google Workspace or Gmail";
let administrator: Person | null = null;

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

async function chooseAddress(page: Page, way: "existing" | "new") {
  await page
    .getByRole("link", { name: `Set up an address for ${inbox}` })
    .press("Enter");

  const keep = page.getByRole("radio", { name: existing });
  const start = page.getByRole("radio", { name: create });
  await expect(keep).toBeVisible();
  await expect(keep).not.toBeChecked();
  await expect(start).not.toBeChecked();
  await button(page, "Continue").press("Enter");
  await expect(keep).toBeFocused();
  await expect(keep).toHaveAccessibleDescription(/Keep the address/);
  await page.keyboard.press(way === "existing" ? "Space" : "ArrowDown");
  await expect(way === "existing" ? keep : start).toBeChecked();
  await button(page, "Continue").press("Enter");
  await expect(heading(page, "Address")).toBeFocused();
  await expect(page.getByRole("combobox", { name: "Inbox" })).toContainText(
    inbox,
  );
}

async function cancelDraft(page: Page) {
  const cancel = button(page, "Cancel setup");
  const dialog = page.getByRole("alertdialog", { name: "Cancel this setup?" });
  await cancel.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(button(page, "Keep setup")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Cancel setup" }).press("Enter");
  await expect(heading(page, "This setup was canceled")).toBeFocused();
  await expect(button(page, "Activate inbox")).toHaveCount(0);
}

async function enterAddress(page: Page, way: "existing" | "new") {
  const name = way === "existing" ? mailbox : newAddress;
  const field = page.getByRole("textbox", { name });
  const address = `care-${tag}@${way}.example.test`;

  await chooseAddress(page, way);
  await button(page, "Continue").press("Enter");
  await expect(field).toBeFocused();

  if (way === "existing") {
    await button(page, "Go to the mail service").press("Enter");
    await expect(page.getByRole("radio", { name: service })).toBeFocused();
    await button(page, "Go to the address").press("Enter");
    await expect(field).toBeFocused();
  }

  await field.fill(address);

  return { address, field };
}

async function saveDraft(page: Page) {
  await button(page, "Continue").press("Enter");
  await expect(heading(page, "Connection")).toBeFocused();
  await expect(button(page, "Activate inbox")).toHaveCount(0);
  await expect(page.getByText("Saved draft")).toBeVisible();
}

async function resumeDraft(page: Page) {
  await page.getByRole("link", { name: "Save and leave" }).press("Enter");
  await page
    .getByRole("link", { name: `Continue setting up ${inbox}` })
    .press("Enter");
  await expect(heading(page, "Connection")).toBeVisible();
  await page.reload();
  await page
    .getByRole("navigation", { name: "Setup steps" })
    .getByRole("button", { name: /^Address/ })
    .press("Enter");
  await expect(heading(page, "Address")).toBeFocused();
}

test.describe("Setting up a Support address (AL-1806)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const { baseURL } = test.info().project.use;

    if (!env?.dbUrl || !baseURL) {
      throw new Error(
        "Support setup needs local Auth, PostgREST and Mission Control",
      );
    }

    administrator = await createPerson(env, `address-admin-${tag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: true },
    ]);
    await withOwner(env, async (db) => {
      await db.query(
        "insert into public.support_inboxes (tenant_id, id, name) values ($1, $2, $2)",
        [DEMO, inbox],
      );
    });
    await warmUpRoutes(baseURL, ["/login", settings, `${settings}/address`]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || !administrator) {
      return;
    }

    const { userId } = administrator;

    await withOwner(env, async (db) => {
      await db.query(
        "delete from private.support_address_setups where tenant_id = $1 and inbox_id = $2",
        [DEMO, inbox],
      );
      await db.query(
        "delete from public.support_inboxes where tenant_id = $1 and id = $2",
        [DEMO, inbox],
      );
      await db.query(
        "delete from public.support_audit_log where actor_profile_id = $1",
        [userId],
      );
      await db.query("delete from public.support_agents where user_id = $1", [
        userId,
      ]);
    });
    await deletePerson(env, administrator);
  });

  test("an existing mailbox keeps its own address and service when switching paths", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const page = await openAs(browser, administrator, settings);

    try {
      const { field, address } = await enterAddress(page, "existing");

      await page.getByRole("radio", { name: service }).press("Space");
      await button(page, "Use a new address instead").press("Enter");
      await expect(page.getByRole("textbox", { name: newAddress })).toHaveValue(
        "",
      );
      await button(page, "Use an existing address instead").press("Enter");
      await expect(field).toHaveValue(address);
      await expect(page.getByRole("radio", { name: service })).toBeChecked();
      await expectReadable(page, "address-existing");

      await saveDraft(page);
      await resumeDraft(page);
      await expect(field).toHaveValue(address);
      await expect(page.getByRole("radio", { name: service })).toBeChecked();
      await cancelDraft(page);
    } finally {
      await page.context().close();
    }
  });

  test("a new address can be saved, resumed and canceled by keyboard without activating it", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const page = await openAs(browser, administrator, settings);

    try {
      const { field, address } = await enterAddress(page, "new");

      await saveDraft(page);
      await expectReadable(page, "address-connection");
      await resumeDraft(page);
      await expect(field).toHaveValue(address);
      await cancelDraft(page);
    } finally {
      await page.context().close();
    }
  });
});
