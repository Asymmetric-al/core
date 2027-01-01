import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import { z } from "zod";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import {
  expectReadable,
  expectWhole,
  known,
  openAs,
} from "./helpers/support-desk";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const inbox = `Phone calls and visits to the office in every region ${tag}`;
const title = `A receipt ${tag}`;
const account = `Wants a receipt for last year. ${tag}`;
const reach = `+1 555 0100, evenings ${tag}`;
const followUp = `Called back, no answer. ${tag}`;
const settings = `/${DEMO}/support/settings/inbox`;
const newRequest = `/${DEMO}/support/requests/new`;
let administrator: Person | null = null;

const storedRequest = z.strictObject({
  channel: z.string(),
  message_count: z.number(),
  inbox: z.string(),
  notes: z.number(),
  mail: z.number(),
});

test.describe("A request made by phone (AL-1835)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error(
        "Recorded requests need the local Auth/PostgREST database",
      );
    }

    administrator = await createPerson(env, `request-admin-${tag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: true },
    ]);

    const { userId, name, email } = administrator;

    await withOwner(env, async (db) => {
      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email, is_active)
         values ($1, $2, $3, $4, $5, true)`,
        [DEMO, `agent-${tag}`, userId, name, email],
      );
    });

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("Recorded requests need a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/support`,
      settings,
      newRequest,
      "/api/admin/support/agents",
      "/api/admin/support/inboxes",
      "/api/admin/support/inboxes/cover",
      "/api/admin/support/requests",
      "/api/admin/support/conversations",
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    const login = administrator?.userId;

    await withOwner(env, async (db) => {
      await db.query(
        `delete from public.communication_events where recipient_conversation_id in (
           select id from public.support_conversations where subject = $1)`,
        [title],
      );
      await db.query(
        "delete from public.support_conversations where subject = $1",
        [title],
      );
      await db.query("delete from public.support_inboxes where name = $1", [
        inbox,
      ]);
      await db.query(
        "delete from public.support_audit_log where actor_profile_id = $1",
        [login],
      );
      await db.query("delete from public.support_agents where user_id = $1", [
        login,
      ]);
    });
    await deletePerson(env, administrator);
  });

  test("staff add an inbox without an address, record a call once although nobody covers the inbox for a while, follow it up with a note, and take it from Unassigned", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const page = await openAs(browser, administrator, settings);
    const adding = page.getByRole("region", { name: "Add an inbox" });
    await adding.getByRole("textbox", { name: "Name" }).fill(inbox);

    const covering = adding.getByRole("checkbox", {
      name: known(administrator).name,
    });

    await covering.focus();
    await page.keyboard.press("Space");
    await expect(covering).toBeChecked();
    await adding.getByRole("button", { name: "Add inbox" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("region", { name: `Who covers the ${inbox} inbox` }),
    ).toBeVisible();
    await expectReadable(page, "add-inbox");

    await page.goto(`/${DEMO}/support`);
    await page.getByRole("link", { name: "Record a request" }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`${newRequest}$`));

    const record = page.getByRole("button", { name: "Record request" });
    await record.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Choose how they asked.")).toBeVisible();
    await expect(page.getByRole("radio", { name: "Phone" })).toBeFocused();
    await expectReadable(page, "request-incomplete");

    await page.keyboard.press("Space");
    await expect(page.getByRole("radio", { name: "Phone" })).toBeChecked();
    await page.getByRole("textbox", { name: "What it is about" }).fill(title);
    await page
      .getByRole("textbox", { name: "What they asked for" })
      .fill(account);
    await page
      .getByRole("textbox", { name: "How to reach them (optional)" })
      .fill(reach);
    await page.getByRole("combobox", { name: "Inbox" }).press("Enter");
    await page.getByRole("option", { name: inbox }).press("Enter");
    await expect(
      page.getByText(`Looked after by ${known(administrator).name}.`),
    ).toBeVisible();
    await expectReadable(page, "request-filled");
    await page.setViewportSize({ width: 320, height: 900 });
    await expectWhole(
      page
        .getByRole("combobox", { name: "Inbox" })
        .locator('[data-slot="select-value"]'),
      "a long inbox name at 320px",
    );
    await page.setViewportSize({ width: 1440, height: 900 });

    await withOwner(known(env), (db) =>
      db.query(
        `delete from private.support_inbox_cover where inbox_id in (
           select id from public.support_inboxes where name = $1)`,
        [inbox],
      ),
    );
    await record.focus();
    await page.keyboard.press("Enter");

    const refusal = page
      .getByRole("alert")
      .filter({ hasText: "Nothing new was recorded" });

    await expect(refusal).toContainText("Nobody covers this inbox.");
    await expect(
      page.getByText(/choose who covers it\. What you wrote stays here\./i),
    ).toBeVisible();
    await expectReadable(page, "request-uncovered");

    const opened = page.waitForEvent("popup");
    await page
      .getByRole("link", { name: /^Choose who covers it/ })
      .press("Enter");
    const choosing = await opened;

    const panel = choosing.getByRole("region", {
      name: `Who covers the ${inbox} inbox`,
    });

    await panel
      .getByRole("checkbox", { name: known(administrator).name })
      .press("Space");
    await panel.getByRole("button", { name: "Save changes" }).press("Enter");
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await choosing.close();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(
      page.getByText(`Looked after by ${known(administrator).name}.`),
    ).toBeVisible();
    await expect(refusal).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "What they asked for" }),
    ).toHaveValue(account);
    await expect(page.getByRole("combobox", { name: "Inbox" })).toBeFocused();

    let isLost = true;
    let stored = 0;
    await page.route("**/api/admin/support/requests", async (route) => {
      if (!isLost) {
        await route.fallback();

        return;
      }

      isLost = false;
      stored = (await route.fetch()).status();
      await route.abort("connectionreset");
    });
    await record.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Your request isn’t confirmed")).toBeVisible();
    expect(stored).toBe(200);
    await expectReadable(page, "request-unconfirmed");
    await page.getByRole("button", { name: "Send again" }).focus();
    await page.keyboard.press("Enter");

    const request = page.getByRole("article", { name: "Recorded request" });
    await expect(request).toContainText(account);
    await expect(request).toContainText(reach);
    await expect(request).toContainText("No name given");
    await expect(page.getByRole("button", { name: "Reply" })).toHaveCount(0);
    await expectReadable(
      page,
      "request-recorded",
      '[aria-label="Recorded request"]',
    );

    await page.getByRole("button", { name: "Internal note" }).press("Enter");
    await expect(
      page.getByText(/This request came by phone, so it can’t be answered/),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "Internal note" }).fill(followUp);
    await page
      .getByRole("button", { name: "Add internal note" })
      .press("Enter");
    await expect(
      page.getByRole("article").filter({ hasText: followUp }),
    ).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${newRequest}$`));
    await expect(
      page.getByRole("textbox", { name: "What it is about" }),
    ).toHaveValue("");
    await expect(
      page.getByRole("textbox", { name: "What they asked for" }),
    ).toHaveValue("");

    await page.goto(`/${DEMO}/support?view=unassigned`);
    const search = page.getByRole("textbox", { name: "Search conversations" });

    await search.fill(`mornings ${tag}`);
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 0 conversations$/ }),
    ).toBeVisible();
    await search.fill(`evenings ${tag}`);
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 1 conversation$/ }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: new RegExp(`^${title}, from `) })
      .press("Enter");
    await page
      .getByRole("button", { name: "Unassigned", exact: true })
      .press("Enter");
    await page.getByRole("menuitem", { name: "Assign to me" }).press("Enter");
    await expect(
      page.getByRole("button", {
        name: `Assigned to ${known(administrator).name}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 0 conversations$/ }),
    ).toBeVisible();

    const kept = await withOwner(known(env), async (db) => {
      const { rows } = await db.query(
        `select c.channel, c.message_count, i.name as inbox,
                (select count(*)::int from public.support_messages m
                  where m.tenant_id = c.tenant_id and m.conversation_id = c.id) as notes,
                (select count(*)::int from public.email_send_logs l
                  where l.tenant_id = c.tenant_id and l.requested_at >= c.created_at) as mail
           from public.support_conversations c
           join public.support_inboxes i on i.tenant_id = c.tenant_id and i.id = c.inbox_id
          where c.subject = $1`,
        [title],
      );

      return z.array(storedRequest).parse(rows);
    });

    expect(kept).toEqual([
      { channel: "phone", message_count: 0, inbox, notes: 2, mail: 0 },
    ]);
  });
});
