import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { waitForOverlayOpen } from "./helpers/overlay";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();
const runTag = randomUUID().slice(0, 6);
const workerId = randomUUID();
const inbox = `inbox-${runTag}`;
const conversation = `conversation-${runTag}`;
const subject = `I cannot go on ${runTag}`;
const words = `Nobody here knows how bad it is ${runTag}`;
const purpose = `Support after a hard year ${runTag}`;
const conversationPage = `/${DEMO}/support?id=${conversation}`;
const TRANSFER = "Transfer to Member Care & Seal";
const NOTICE = "This conversation was transferred";
const people = new Map<string, Person>();

function person(label: string): Person {
  const found = people.get(label);

  if (!found) {
    throw new Error(`Expected the ${label} fixture person`);
  }

  return found;
}

async function openAs(browser: Browser, label: string) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });

  const page = await context.newPage();
  await signIn(page, person(label).email, person(label).password);

  return page;
}

const WIDTHS = [1440, 320] as const;

async function expectAccessible(
  page: Page,
  name: string,
  region = "main",
  widths: readonly number[] = WIDTHS,
) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });

    if (region.includes("dialog")) {
      await waitForOverlayOpen(page.locator(region));
    }

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );

    expect(overflow, `${name} scrolls sideways at ${width}px`).toBe(0);

    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .include(region)
      .analyze();

    expect(violations, `${name} at ${width}px`).toEqual([]);
  }

  await page.setViewportSize({ width: widths[0] ?? 1440, height: 900 });
}

test.describe("A Support conversation handed to Member Care (AL-2899)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    if (!env?.dbUrl) {
      throw new Error("The handover needs the local Auth/PostgREST database");
    }

    for (const [label, staffRole] of [
      ["helper", "development"],
      ["colleague", "development"],
      ["carer", "member_care"],
    ] as const) {
      people.set(
        label,
        await createPerson(env, `handover-${label}-${runTag}`, [
          { role: "staff", tenantId: DEMO, staffRole, admin: false },
        ]),
      );
    }

    await withOwner(env, async (db) => {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [workerId, DEMO, `Wyn Worker ${runTag}`],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id, health_status)
         select $1, tenant_id, id, $1, 'healthy' from public.legal_entities where tenant_id = $2`,
        [workerId, DEMO],
      );
      await db.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, $2, 'Help', $2 || '@example.test', $2 || '@example.test', 'Help')`,
        [DEMO, inbox],
      );

      for (const label of ["helper", "colleague"]) {
        await db.query(
          `insert into public.support_agents (tenant_id, id, user_id, name, email)
           values ($1, $2, $3, $4, $5)`,
          [
            DEMO,
            `${label}-${runTag}`,
            person(label).userId,
            person(label).name,
            person(label).email,
          ],
        );
      }

      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, external_contact_name, external_contact_email,
            first_message_at, last_message_at, last_customer_message_at, last_message_direction)
         values ($1, $2, $3, $4, 'open', 'Wren', 'wren@field.example.test', now(), now(), now(), 'inbound')`,
        [DEMO, conversation, inbox, subject],
      );
      await db.query(
        `insert into public.support_messages
           (tenant_id, id, conversation_id, type, direction, delivery_state, author, body, posted_at)
         values ($1, $2, $2, 'email', 'inbound', 'delivered', '{"id": "wren", "role": "donor", "name": "Wren", "email": "wren@field.example.test", "avatarUrl": null}',
                 jsonb_build_object('text', $3::text, 'html', ''), now())`,
        [DEMO, conversation, words],
      );
    });

    const { baseURL } = test.info().project.use;

    if (!baseURL) {
      throw new Error("The handover needs a project baseURL");
    }

    await warmUpRoutes(baseURL, [
      "/login",
      `/${DEMO}/support`,
      `/${DEMO}/care`,
      `/${DEMO}/care/settings`,
      `/${DEMO}/care/intakes/${workerId}`,
      `/${DEMO}/care/cases/${workerId}`,
      "/api/admin/support/conversations",
      `/api/admin/support/conversations/${conversation}`,
      `/api/admin/support/conversations/${conversation}/messages`,
      `/api/admin/member-care/intakes/${workerId}`,
      `/api/admin/member-care/receiving`,
    ]);
  });

  test.afterAll(async () => {
    if (!env?.dbUrl || people.size === 0) {
      return;
    }

    await withOwner(env, async (db) => {
      const { rows } = await db.query<{ id: string; case_id: string | null }>(
        "select id, case_id from private.sealed_care_intakes where conversation_id = $1",
        [conversation],
      );

      const intakes = rows.map((row) => row.id);
      const cases = rows.flatMap((row) => row.case_id ?? []);

      const users = [...people.values()].map((one) => one.userId);

      for (const [statement, values] of [
        [
          "delete from private.sealed_care_log where intake_id = any($1) or case_id = any($2) or actor_user_id = any($3)",
          [intakes, cases, users],
        ],
        [
          "delete from private.sealed_care_intake_messages where intake_id = any($1)",
          [intakes],
        ],
        [
          "delete from private.sealed_care_intakes where id = any($1)",
          [intakes],
        ],
        [
          "delete from private.sealed_care_receivers where user_id = any($1)",
          [users],
        ],
        [
          "delete from private.sealed_care_participants where case_id = any($1)",
          [cases],
        ],
        ["delete from private.sealed_care_cases where id = any($1)", [cases]],
        [
          "delete from public.communication_events where recipient_conversation_id = $1",
          [conversation],
        ],
        [
          "delete from public.support_conversations where id = $1",
          [conversation],
        ],
        ["delete from public.support_inboxes where id = $1", [inbox]],
        ["delete from public.support_agents where user_id = any($1)", [users]],
        ["delete from public.missionaries where id = $1", [workerId]],
        ["delete from public.parties where id = $1", [workerId]],
      ] as const) {
        await db.query(statement, [...values]);
      }
    });

    for (const one of people.values()) {
      await deletePerson(env, one);
    }
  });

  test("leaves Support for good, on every open window, and reaches a carer who starts a case from it", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const helper = await openAs(browser, "helper");
    await helper.goto(conversationPage);
    await expect(helper.getByText(words)).toBeVisible();

    const more = helper.getByRole("button", { name: "More actions" });
    const dialog = helper.getByRole("alertdialog");

    async function askToTransfer() {
      await more.focus();
      await helper.keyboard.press("Enter");
      await helper.getByRole("menuitem", { name: TRANSFER }).press("Enter");
      await expect(dialog).toBeVisible();
    }

    for (const width of WIDTHS.toReversed()) {
      await helper.setViewportSize({ width, height: 900 });
      await askToTransfer();
      await expectAccessible(helper, "transfer", '[role="alertdialog"]', [
        width,
      ]);
      await helper.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(more).toBeFocused();
    }

    await askToTransfer();
    await dialog.getByRole("button", { name: "Transfer & seal" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      /^Transfer unavailable\. Follow your organization’s confidential escalation procedure\.$/,
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(helper.getByText(words)).toBeVisible();

    const carer = await openAs(browser, "carer");
    await carer.goto(`/${DEMO}/care/settings`);

    const receives = carer.getByRole("switch", {
      name: `${person("carer").name} (you)`,
    });

    await expect(receives).not.toBeChecked();
    await expect(carer.getByText("Nobody can receive one now")).toBeVisible();
    await expectAccessible(carer, "settings");
    await receives.focus();
    await carer.keyboard.press("Space");
    await expect(receives).toBeChecked();
    await expect(carer.getByText("Nobody can receive one now")).toHaveCount(0);

    const colleague = await openAs(browser, "colleague");
    await colleague.goto(conversationPage);
    await expect(colleague.getByText(words)).toBeVisible();

    await askToTransfer();
    await dialog
      .getByRole("button", { name: "Transfer & seal" })
      .press("Enter");
    await expect(helper.getByRole("heading", { name: NOTICE })).toBeFocused();
    await expect(helper.getByText(words)).toHaveCount(0);
    await expect(helper.getByText(subject)).toHaveCount(0);
    await expectAccessible(helper, "transferred");
    await expect(helper.getByRole("heading", { name: NOTICE })).toBeVisible();

    await colleague.locator("body").dispatchEvent("visibilitychange");
    await expect(
      colleague.getByRole("heading", { name: NOTICE }),
    ).toBeVisible();
    await expect(colleague.getByText(words)).toHaveCount(0);
    await expect(colleague.getByText(subject)).toHaveCount(0);
    await colleague.getByRole("button", { name: "Back to inbox" }).click();
    await expect(colleague.getByText(subject)).toHaveCount(0);
    await colleague.goto(conversationPage);
    await expect(
      colleague.getByRole("heading", { name: NOTICE }),
    ).toBeVisible();

    await carer.goto(`/${DEMO}/care`);

    const waiting = carer.getByRole("link", { name: new RegExp(subject) });
    await expect(waiting).toBeVisible();
    await expectAccessible(carer, "care");
    await waiting.click();
    await expect(carer).toHaveURL(/\/care\/intakes\/[0-9a-f-]{36}$/);
    await expect(carer).toHaveTitle(/^(?!.*(?:Wren|cannot)).*$/i);

    const intakeUrl = carer.url();
    await expect(carer.getByText(words)).toBeVisible();
    await expect(
      carer.getByText(`${person("carer").name} (you)`),
    ).toBeVisible();
    await expectAccessible(carer, "intake");

    await helper.goto(intakeUrl);
    await expect(helper.getByText(words)).toHaveCount(0);
    await expect(helper.getByText(subject)).toHaveCount(0);

    await carer.getByRole("button", { name: "Start a sealed case" }).click();
    await carer.getByRole("button", { name: "Start case" }).click();
    await expect(
      carer.getByText("Choose who this case is about."),
    ).toBeVisible();
    await expectAccessible(carer, "start", '[role="dialog"]');
    await carer
      .getByRole("combobox", { name: "Who is this case about?" })
      .click();
    await carer.getByRole("option", { name: `Wyn Worker ${runTag}` }).click();
    await carer.getByLabel("What is this case for?").fill(purpose);
    await carer.keyboard.press("Enter");
    await expect(carer).toHaveURL(/\/care\/cases\/[0-9a-f-]{36}$/);
    await expect(carer.getByText(purpose)).toBeVisible();
    await expectAccessible(carer, "case");
    await carer.getByRole("link", { name: new RegExp(subject) }).click();
    await expect(carer.getByText(words)).toBeVisible();
    await expect(carer.getByRole("link", { name: purpose })).toBeVisible();
    await expectAccessible(carer, "intake-of-case");
  });
});
