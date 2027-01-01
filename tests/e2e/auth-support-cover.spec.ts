import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { expectReadable, known, openAs } from "./helpers/support-desk";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const inbox = `Help ${tag}`;
const conversation = `conversation-${tag}`;
const settings = `/${DEMO}/support/settings/inbox`;
const collaborators = `/${DEMO}/support/settings/collaborators`;
const conversationPage = `/${DEMO}/support?id=${conversation}`;
const uncovered = new RegExp(`^Nobody covers the .*${inbox}.*`);
let administrator: Person | null = null;
let colleague: Person | null = null;

test.describe("Who covers a Support inbox (AL-1668)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("Support cover needs the local Auth/PostgREST database");
    }

    administrator = await createPerson(env, `cover-admin-${tag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: true },
    ]);
    colleague = await createPerson(env, `cover-colleague-${tag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);
    await withOwner(env, async (db) => {
      await db.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, $2, $2, $3 || '@example.test', $3 || '@example.test', 'Help')`,
        [DEMO, inbox, `help-${tag}`],
      );
      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, external_contact_name, external_contact_email,
            first_message_at, last_message_at, last_customer_message_at, last_message_direction)
         values ($1, $2, $3, $4, 'open', 'Wren', 'wren@example.test', now(), now(), now(), 'inbound')`,
        [DEMO, conversation, inbox, `A wrong address ${tag}`],
      );
    });

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("Support cover needs a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/support`,
      settings,
      collaborators,
      "/api/admin/support/agents",
      "/api/admin/support/inboxes/cover",
      `/api/admin/support/inboxes/${inbox}/cover`,
      `/api/admin/support/conversations/${conversation}`,
      `/api/admin/support/conversations/${conversation}/assign`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl) {
      return;
    }

    const logins = [administrator, colleague].flatMap(
      (person) => person?.userId ?? [],
    );

    await withOwner(env, async (db) => {
      await db.query("delete from public.support_conversations where id = $1", [
        conversation,
      ]);
      await db.query("delete from public.support_inboxes where id = $1", [
        inbox,
      ]);
      await db.query(
        "delete from public.support_audit_log where actor_profile_id = any($1)",
        [logins],
      );
      await db.query(
        "delete from public.support_agents where user_id = any($1)",
        [logins],
      );
    });
    await deletePerson(env, administrator);
    await deletePerson(env, colleague);
  });

  test("an administrator names the people of an inbox, and only one of them takes a conversation", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const helper = await openAs(browser, colleague, conversationPage);
    await expect(helper.getByText(uncovered)).toBeVisible();
    await expect(
      helper.getByText(/Ask an administrator to choose who covers (?:it|them)/),
    ).toBeVisible();
    await expect(
      helper.getByRole("link", { name: /^Choose who covers (?:it|them)$/ }),
    ).toHaveCount(0);

    const admin = await openAs(browser, administrator, `/${DEMO}/support`);
    await expect(admin.getByText(uncovered)).toBeVisible();
    await expectReadable(admin, "notice", '[data-slot="alert"]');

    await admin.goto(collaborators);

    const answering = admin.getByRole("region", { name: "Who can answer" });

    for (const person of [administrator, colleague]) {
      const agent = answering.getByRole("switch", {
        name: known(person).name,
      });

      await agent.focus();
      await admin.keyboard.press("Space");
      await expect(
        admin.getByText(`${known(person).name} is a support agent now.`),
      ).toBeVisible();
      await expect(agent).toBeChecked();
      await expect(agent).toBeFocused();
    }

    await expectReadable(admin, "agents");
    await admin.goto(`/${DEMO}/support`);
    await admin
      .getByRole("link", { name: /^Choose who covers (?:it|them)$/ })
      .press("Enter");
    await expect(admin).toHaveURL(new RegExp(`${settings}$`));

    const people = admin.getByRole("group", {
      name: `Who covers the ${inbox} inbox`,
    });

    const panel = admin.getByRole("region", {
      name: `Who covers the ${inbox} inbox`,
    });

    const save = panel.getByRole("button", { name: "Save changes" });

    for (const person of [administrator, colleague]) {
      const box = people.getByRole("checkbox", { name: known(person).name });
      await box.focus();
      await admin.keyboard.press("Space");
      await expect(box).toBeChecked();
    }

    await expectReadable(admin, "choose");
    await save.focus();
    await admin.keyboard.press("Enter");
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(save).toBeFocused();

    for (const person of [administrator, colleague]) {
      await people.getByRole("checkbox", { name: known(person).name }).click();
    }

    await save.click();
    await expect(panel.getByRole("alert")).toHaveText(
      "Choose at least one person.",
    );
    await expectReadable(admin, "nobody");
    await panel.getByRole("button", { name: "Discard" }).click();
    await expect(panel.getByRole("alert")).toHaveCount(0);

    await helper.goto(settings);
    await expect(
      helper
        .getByRole("region", { name: `Who covers the ${inbox} inbox` })
        .getByText(`${known(administrator).name}, ${known(colleague).name}`),
    ).toBeVisible();
    await expect(helper.getByText(known(administrator).email)).toHaveCount(0);
    await expectReadable(helper, "colleague");

    await admin.goto(conversationPage);
    await helper.goto(conversationPage);

    for (const page of [helper, admin]) {
      await expect(page.getByText(uncovered)).toHaveCount(0);
      await page
        .getByRole("button", { name: "Unassigned", exact: true })
        .click();
    }

    await helper.getByRole("menuitem", { name: "Assign to me" }).click();
    await expect(
      helper.getByRole("button", {
        name: `Assigned to ${known(colleague).name}`,
        exact: true,
      }),
    ).toBeVisible();
    await admin.getByRole("menuitem", { name: "Assign to me" }).click();

    await expect(
      admin.getByText(
        `${known(colleague).name} already has this conversation.`,
      ),
    ).toBeVisible();
    await expect(
      admin.getByRole("button", {
        name: `Assigned to ${known(colleague).name}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      helper.getByRole("button", {
        name: `Assigned to ${known(colleague).name}`,
        exact: true,
      }),
    ).toBeVisible();
  });
});
