import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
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
import { expectWhole, known, openAs } from "./helpers/support-desk";
import { test } from "./helpers/window-test";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const inbox = `gifts-${tag}`;
const inboxName = `Gifts ${tag}`;
const otherInbox = `care-${tag}`;
const otherInboxName = `Donor care in every region and language we serve ${tag}`;
const waiting = `waiting-${tag}`;
const subject = `Please call after the holidays ${tag}`;
const later = `later-${tag}`;
const laterSubject = `Please write in spring ${tag}`;
const words = `We are away until then ${tag}`;
let helper: Person | null = null;

const KNOWN_ON_EVERY_CARD =
  "label-content-name-mismatch article[data-conversation-id=";

async function storedConversation() {
  return await withOwner(known(env), async (db) => {
    const { rows } = await db.query<{ assignee: string | null; row: string }>(
      `select assignee_agent_id as assignee, to_jsonb(c)::text || c.xmin::text as row
         from public.support_conversations c where id = $1`,
      [waiting],
    );

    return rows[0];
  });
}

async function everybodyElseMovesOn() {
  await withOwner(known(env), async (db) => {
    await db.query(
      "update public.support_conversations set updated_at = now() where assignee_agent_id = 'colleague-' || $1",
      [tag],
    );
  });
}

async function accessibilityFindings(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .include("main")
    .analyze();

  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target }) => `${id} ${target.join(" ")}`),
  );
}

test.describe("Support conversations nobody has (AL-1668)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error(
        "Unassigned work needs the local Auth/PostgREST database",
      );
    }

    helper = await createPerson(env, `unassigned-${tag}`, [
      { role: "staff", tenantId: DEMO, staffRole: "development", admin: false },
    ]);

    const { email, name, userId } = helper;

    await withOwner(env, async (db) => {
      await db.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, $2, $3, $2 || '@example.test', $2 || '@example.test', 'Gifts'),
                ($1, $4, $5, null, null, null)`,
        [DEMO, inbox, inboxName, otherInbox, otherInboxName],
      );
      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email)
         values ($1, 'helper-' || $2, $3, $4, $5),
                ($1, 'colleague-' || $2, null, 'Ada Colleague', $2 || '-colleague@example.test')`,
        [DEMO, tag, userId, name, email],
      );
      await db.query(
        "insert into private.support_inbox_cover (tenant_id, inbox_id, user_id) values ($1, $2, $3)",
        [DEMO, inbox, userId],
      );
      await db.query(
        "insert into public.support_teams (tenant_id, id, name, slug, initials) values ($1, $2, 'Gift support', $2, 'GS')",
        [DEMO, `team-${tag}`],
      );
      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, assignee_agent_id, external_contact_name, external_contact_email, updated_at)
         select $1, kind || '-' || n || '-' || $2, $3, kind || ' ' || n || ' ' || $2, status, agent || '-' || $2,
                'Wren', 'wren@example.test', coalesce(at, now() - n * interval '1 second')
           from (values ('Taken', 2001, 'open', 'colleague', null),
                        ('Done', 5, 'resolved', null, null),
                        ('Shared', 120, 'open', null, timestamptz '2021-01-01'))
             as kinds(kind, how_many, status, agent, at),
                generate_series(1, how_many) as n`,
        [DEMO, tag, inbox],
      );
      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, team_id, snoozed_until, external_contact_name, external_contact_email, updated_at)
         values ($1, $2, $3, $4, 'snoozed', $5, now() + interval '3 days', 'Wren', 'wren@example.test', '2020-01-01'),
                ($1, $6, $7, $8, 'snoozed', null, now() + interval '3 days', 'Wren', 'wren@example.test', '2020-01-01')`,
        [
          DEMO,
          waiting,
          inbox,
          subject,
          `team-${tag}`,
          later,
          otherInbox,
          laterSubject,
        ],
      );
      await db.query(
        `insert into public.support_messages
           (tenant_id, id, conversation_id, type, direction, delivery_state, author, body, posted_at)
         values ($1, $2, $2, 'email', 'inbound', 'delivered',
                 '{"id": "wren", "role": "donor", "name": "Wren", "email": "wren@example.test", "avatarUrl": null}',
                 jsonb_build_object('text', $3::text, 'html', ''), '2020-01-01')`,
        [DEMO, waiting, words],
      );
    });

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("Unassigned work needs a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/support`,
      "/api/admin/support/agents",
      "/api/admin/support/conversations",
      "/api/admin/support/conversations/unassigned",
      `/api/admin/support/conversations/${waiting}`,
      `/api/admin/support/conversations/${waiting}/assign`,
      `/api/admin/support/conversations/${waiting}/messages`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || !helper) {
      return;
    }

    await withOwner(env, async (db) => {
      for (const statement of [
        "delete from public.communication_events where recipient_conversation_id like '%' || $1",
        "delete from public.support_conversations where id like '%' || $1",
        "delete from public.support_inboxes where id like '%' || $1",
        "delete from public.support_agents where id like '%' || $1",
        "delete from public.support_teams where id like '%' || $1",
      ]) {
        await db.query(statement, [tag]);
      }
    });
    await deletePerson(env, helper);
  });

  test("leads somebody to the inbox they cover, shows a snoozed one that only a team has behind 2,000 newer ones, and leaves it with nobody until somebody takes it", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const { name } = known(helper);
    const page = await openAs(browser, helper, `/${DEMO}/support?q=${tag}`);

    await expect(
      page.getByRole("tab", { name: /^All ?, 2000 conversations$/ }),
    ).toBeVisible();
    await page
      .getByRole("tab", { name: /^Unassigned ?, 122 conversations$/ })
      .click();
    await expect(
      page.getByText("100 of 122 conversations loaded"),
    ).toBeVisible();

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(
      page.getByRole("columnheader", { name: "Inbox", exact: true }),
      "a table on a laptop, not cards",
    ).toBeVisible();
    await page.getByRole("button", { name: "Board", exact: true }).click();

    await page.setViewportSize({ width: 320, height: 900 });

    const inboxFilter = page.getByRole("combobox", { name: "Inbox filter" });
    const inboxes = page.getByRole("listbox", { name: "Inbox filter" });

    await inboxFilter.press("Enter");
    await expect(
      inboxes.getByRole("group", { name: "You cover" }).getByRole("option"),
    ).toHaveText([inboxName]);
    const list = known(await inboxes.boundingBox());

    expect(list.x, "the list starts on the screen").toBeGreaterThanOrEqual(0);
    expect(
      list.x + list.width,
      "the list ends on the screen",
    ).toBeLessThanOrEqual(320);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(inboxFilter).toContainText(otherInboxName);
    await expectWhole(
      inboxFilter.locator('[data-slot="select-value"]'),
      "a long inbox name at 320px",
    );
    await inboxFilter.press("Enter");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(inboxFilter).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`inbox=${inbox}`));

    await page.reload();
    await expect(inboxFilter).toContainText(inboxName);
    await expect(
      page.getByText("100 of 121 conversations loaded"),
    ).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 121 conversations$/ }),
    ).toBeVisible();

    const snoozed = page.getByRole("region", {
      name: "Snoozed conversations, 1 item",
    });

    const card = snoozed.getByRole("button", {
      name: new RegExp(
        `^${subject}, from Wren, status snoozed, Reminder: \\w+, \\w+ \\d+, \\d+:\\d+ [AP]M, unassigned$`,
      ),
    });

    await expect(snoozed).toBeVisible();
    await expect(card).toHaveCount(0);

    await page
      .getByRole("button", { name: "Load more conversations" })
      .press("Enter");
    await expect(card).toBeVisible();
    await expect(
      page.locator("p", { hasText: "121 of 121 conversations loaded" }),
    ).toBeFocused();

    const notice = page.getByText("Unassigned is complete", { exact: true });

    const nobody = page.getByText(
      new RegExp(`^Nobody covers the .*${otherInboxName}`),
    );

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
        `sideways scroll at ${width}px`,
      ).toBe(0);
      await expectWhole(notice, `the notice at ${width}px`);
      await expectWhole(nobody, `the inbox nobody covers at ${width}px`);

      const findings = await accessibilityFindings(page);
      expect(
        findings.filter((finding) => !finding.startsWith(KNOWN_ON_EVERY_CARD)),
        `at ${width}px`,
      ).toEqual([]);
    }

    const before = await storedConversation();
    await card.press("Enter");
    await expect(page.getByText(words)).toBeVisible();
    await expect(storedConversation()).resolves.toEqual(before);
    expect(before?.assignee).toBeNull();

    await page.getByRole("button", { name: "Unassigned", exact: true }).click();
    await page.getByRole("menuitem", { name: "Assign to me" }).click();
    await expect(
      page.getByRole("button", {
        name: `Assigned to ${name}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 120 conversations$/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Snoozed conversations, 0 items" }),
    ).toBeVisible();
    await expect(storedConversation()).resolves.toMatchObject({
      assignee: `helper-${tag}`,
    });
  });

  test("keeps what somebody took under Mine after a refresh, behind 2,000 newer ones, and once its reminder has passed", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const page = await openAs(
      browser,
      helper,
      `/${DEMO}/support?view=unassigned&inbox=${otherInbox}&q=${tag}`,
    );

    const card = page
      .getByRole("region", { name: "Snoozed conversations, 1 item" })
      .getByRole("button", { name: new RegExp(`^${laterSubject}, `) });

    await card.press("Enter");
    await page.getByRole("button", { name: "Unassigned", exact: true }).click();
    await page.getByRole("menuitem", { name: "Assign to me" }).click();
    await expect(
      page.getByRole("tab", { name: /^Unassigned ?, 0 conversations$/ }),
    ).toBeVisible();
    await page.getByRole("tab", { name: /^Mine ?, 1 conversation$/ }).click();
    await expect(card).toBeVisible();

    await everybodyElseMovesOn();
    await page.reload();

    const notice = page.getByText("Mine: all your unfinished work");

    await expect(notice).toBeVisible();
    await expect(
      page.getByRole("tab", { name: /^All ?, 0 conversations$/ }),
    ).toBeVisible();
    await expect(card).toHaveAccessibleName(/, Reminder: /);

    await withOwner(known(env), async (db) => {
      await db.query(
        "update public.support_conversations set snoozed_until = clock_timestamp() + interval '50 milliseconds' where id = $1",
        [later],
      );
    });
    await everybodyElseMovesOn();
    await page.reload();
    await expect(card).toHaveAccessibleName(/, Reminder passed: /);
    await page.setViewportSize({ width: 320, height: 900 });
    await expectWhole(notice, "the notice at 320px");
  });
});
