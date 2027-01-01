import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Browser, Page, Request } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import { sealSenderKey } from "./helpers/n2-on-mail";
import {
  createPerson,
  deletePerson,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";
import { requireValue } from "./helpers/require-value";
import { supportMail } from "./helpers/support-mail";
import type { PersonsMail, SupportMail } from "./helpers/support-mail";
import { test } from "./helpers/window-test";
import { expectAccessible } from "./support-handover";

const env = readAuthMailEnv();
const tag = randomUUID().slice(0, 6);
const tenantId = randomUUID();
const inbox = `inbox-${tag}`;
const domain = `reply-${tag}.example.test`;
const senderKey = `re_fixture_${tag}`;
const sender = { name: "Hope Mission", email: `office@${domain}` };
const people = new Map<string, Person>();

const CONVERSATION = '[aria-label="Conversation detail"]';

const QUEUED =
  "Reply queued. Its delivery status is shown in the conversation.";

let openMail: SupportMail | null = null;

const mail = () => requireValue(openMail, "the mail stand-in");

const stack = () =>
  requireValue(env?.dbUrl ? env : null, "the local Supabase stack");

const person = (label: string) =>
  requireValue(people.get(label), `the ${label} fixture person`);

const messageId = (host: string) => `<${randomUUID()}@${host}.example.test>`;

function emailAbout(topic: string, words: string): PersonsMail {
  const mailbox = `${topic}-${tag}`;

  return {
    messageId: messageId("home"),
    from: `Wren Field <${mailbox}@home.example.test>`,
    answersAt: `${mailbox}@office.example.test`,
    to: `help@${domain}`,
    subject: `Question about the ${topic} ${tag}`,
    text: `${words} ${tag}`,
  };
}

const callsTo = ({ answersAt }: PersonsMail) =>
  mail().calls.filter((call) => call.mail.to === answersAt);

const callTo = (received: PersonsMail, at: number) =>
  requireValue(callsTo(received)[at], `call ${at + 1} to the provider`);

interface StoredReply {
  status: string;
  calls: number;
  kept: boolean;
  shown: string | null;
  history: number;
}

async function storedReplies(conversation: string) {
  const { rows } = await withOwner(stack(), (db) =>
    db.query<StoredReply>(
      `select l.status, f.calls, f.sealed is not null as kept, m.delivery_state as shown,
              (select count(*)::int from public.communication_events e
                where e.tenant_id = l.tenant_id and e.email_send_log_id = l.id) as history
         from private.support_reply_sends s
         join public.email_send_logs l
           on l.tenant_id = s.tenant_id and l.idempotency_key = 'support-reply/' || s.id
         join private.mail_frozen_messages f on f.tenant_id = l.tenant_id and f.send_log_id = l.id
         left join public.support_messages m
           on m.tenant_id = s.tenant_id and m.outbound_send_log_id = l.id
        where s.tenant_id = $1 and s.conversation_id = $2
        order by s.created_at`,
      [tenantId, conversation],
    ),
  );

  return rows;
}

async function countOf(table: string, column: string, value: string) {
  const { rows } = await withOwner(stack(), (db) =>
    db.query<{ n: number }>(
      `select count(*)::int as n from ${table} where tenant_id = $1 and ${column} = $2`,
      [tenantId, value],
    ),
  );

  return rows[0]?.n;
}

async function setFiveMinuteRetryDelay(conversation: string) {
  const { rowCount } = await withOwner(stack(), (db) =>
    db.query(
      `update private.mail_frozen_messages f
          set retry_delay_ms = 300000
         from public.email_send_logs l, private.support_reply_sends s
        where f.tenant_id = $1 and l.tenant_id = f.tenant_id and s.tenant_id = f.tenant_id
          and s.conversation_id = $2 and l.idempotency_key = 'support-reply/' || s.id
          and f.send_log_id = l.id and l.purpose = 'support_reply' and l.status = 'submitting'
          and f.calls = 1 and f.unanswered = 1 and f.retry_delay_ms > 0`,
      [tenantId, conversation],
    ),
  );

  expect(rowCount).toBe(1);
}

async function runScheduleWhenDue() {
  await withOwner(stack(), (db) =>
    db.query(
      `update public.email_send_logs
          set requested_at = requested_at - interval '11 minutes', claimed_at = claimed_at - interval '11 minutes'
        where tenant_id = $1 and purpose = 'support_reply'`,
      [tenantId],
    ),
  );
  await mail().runSchedule();
}

async function conversationOf(received: PersonsMail) {
  const inbound = await mail().receive(received);

  const { rows } = await withOwner(stack(), (db) =>
    db.query<{ conversation_id: string | null }>(
      "select conversation_id from public.email_inbound_messages where tenant_id = $1 and id = $2",
      [tenantId, inbound],
    ),
  );

  return requireValue(rows[0]?.conversation_id, "a conversation for the email");
}

async function openAs(browser: Browser, label: string, path: string) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });

  const page = await context.newPage();
  await signIn(page, person(label).email, person(label).password);
  await page.goto(`/${tenantId}${path}`);

  return page;
}

async function openConversation(browser: Browser, received: PersonsMail) {
  const conversation = await conversationOf(received);
  const page = await openAs(browser, "helper", `/support?id=${conversation}`);
  const composer = page.getByRole("group", { name: "Conversation composer" });
  const editor = composer.getByRole("textbox", { name: "Reply message" });
  const send = composer.getByRole("button", { name: "Send reply" });

  const write = async (words: string) => {
    await editor.click();
    await page.keyboard.type(words);
    await expect(editor).toHaveText(words);
  };

  const answer = async (words: string) => {
    await write(words);
    await send.click();
    await expect(editor).toHaveText("");
  };

  await expect(page.getByText(received.text)).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();

  return {
    answer,
    composer,
    conversation,
    editor,
    page,
    replies: page.getByRole("article", { name: "Outbound email" }),
    send,
    write,
  };
}

async function expectPreviewAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .include('[role="dialog"]')
    .exclude("iframe")
    .analyze();

  expect(violations).toEqual([]);
}

async function loseNextAnswer(page: Page, conversation: string) {
  const posted: Request[] = [];

  await page.route(
    `**/api/admin/support/conversations/${conversation}/email-reply`,
    async (route) => {
      if (route.request().method() !== "POST" || posted.length > 0) {
        await route.fallback();

        return;
      }

      posted.push(route.request());
      await route.fetch();
      await route.abort();
    },
  );

  return async () => {
    const request = requireValue(posted[0], "a request to send the reply");

    return await page.request.fetch(request.url(), {
      method: "POST",
      headers: await request.allHeaders(),
      data: request.postData() ?? "",
    });
  };
}

test.describe("One prepared Support reply by email (AL-1743)", () => {
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    test.skip(
      test.info().project.name !== "auth-mail-admin",
      "Real local admin sessions only.",
    );

    const baseURL = requireValue(
      test.info().project.use.baseURL,
      "a project baseURL",
    );

    await withOwner(stack(), (db) =>
      db.query(
        "insert into public.tenants (id, name, slug, status) values ($1, $2, $3, 'active')",
        [tenantId, `Reply Mission ${tag}`, `reply-${tag}`],
      ),
    );

    for (const [label, staffRole] of [
      ["helper", "development"],
      ["carer", "member_care"],
    ] as const) {
      people.set(
        label,
        await createPerson(stack(), `reply-${label}-${tag}`, [
          { role: "staff", tenantId, staffRole, admin: false },
        ]),
      );
    }

    openMail = await supportMail(stack(), new URL(baseURL).origin);

    const sealingKey = requireValue(
      process.env.AUTH_MAIL_RESEND_ENCRYPTION_KEY,
      "the run's sealing key",
    );

    const { email, name, userId } = person("helper");

    await withOwner(stack(), async (db) => {
      await db.query(
        `insert into public.tenant_email_settings
           (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name,
            resend_api_key_encrypted, inbound_domain_proven, inbound_domain_proven_at)
         values ($1, true, true, $2, $3, $4, $5, now())`,
        [
          tenantId,
          sender.email,
          sender.name,
          sealSenderKey(senderKey, sealingKey),
          domain,
        ],
      );
      await db.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, $2, 'Help', 'help@' || $3::text, 'help@' || $3::text, 'Help')`,
        [tenantId, inbox, domain],
      );
      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email, title)
         values ($1, $2, $3, $4, $5, 'Donor care')`,
        [tenantId, `agent-${tag}`, userId, name, email],
      );
      await db.query(
        "insert into private.sealed_care_receivers (tenant_id, user_id, named_by) values ($1, $2, $2)",
        [tenantId, person("carer").userId],
      );
    });

    await warmUpRoutes(baseURL, [
      "/login",
      `/${tenantId}/support`,
      `/${tenantId}/care`,
      `/${tenantId}/care/intakes/${tag}`,
      "/api/admin/support/conversations",
      `/api/admin/support/conversations/${tag}`,
      `/api/admin/support/conversations/${tag}/messages`,
      `/api/admin/support/conversations/${tag}/email-reply`,
      `/api/admin/member-care/intakes/${randomUUID()}`,
    ]);
  });

  test.afterAll(async () => {
    await openMail?.close();

    if (!env?.dbUrl || test.info().project.name !== "auth-mail-admin") {
      return;
    }

    await withOwner(env, async (db) => {
      for (const table of [
        "public.communication_events",
        "private.mail_frozen_messages",
        "private.sealed_care_log",
        "private.sealed_care_intake_messages",
        "private.sealed_care_intakes",
        "private.sealed_care_receivers",
        "public.support_audit_log",
        "public.support_conversations",
        "public.support_inboxes",
        "public.support_agents",
        "public.email_inbound_messages",
        "public.workflow_work_claims",
        "public.workflow_dispatch_requests",
        "public.email_events",
        "public.email_send_logs",
        "public.tenant_email_settings",
        "public.audit_logs",
      ]) {
        await db.query(`delete from ${table} where tenant_id = $1`, [tenantId]);
      }
    });

    for (const one of people.values()) {
      await deletePerson(env, one);
    }

    await withOwner(env, (db) =>
      db.query("delete from public.tenants where id = $1", [tenantId]),
    );
  });

  test("answers an email once at the address it asks for, although both answers to the send are lost, and shows that it was delivered", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const received = emailAbout("receipt", "Where is it?");
    expect(await mail().forge(received)).toBe(401);
    expect(
      await countOf(
        "public.email_inbound_messages",
        "subject",
        received.subject,
      ),
    ).toBe(0);

    const { composer, conversation, editor, page, replies, send, write } =
      await openConversation(browser, received);

    await expect(composer).toContainText(
      `This person wrote from receipt-${tag}@home.example.test and asks for answers at ${received.answersAt}.`,
    );
    await write("Your receipt is on its way.");
    await expectAccessible(page, "writing", CONVERSATION, [1440]);
    await composer.getByRole("button", { name: "Preview" }).click();

    const preview = page.getByRole("dialog", { name: "Preview of your reply" });

    await expect(preview).toContainText(received.answersAt);
    await expect(preview).toContainText(`${sender.name} <${sender.email}>`);
    await expect(
      preview.frameLocator("iframe").getByText("Your receipt is on its way."),
    ).toBeVisible();
    await expectPreviewAccessible(page);
    await preview.getByRole("button", { name: "Back to writing" }).click();
    await expect(editor).toBeFocused();
    expect(callsTo(received)).toEqual([]);
    expect(await storedReplies(conversation)).toEqual([]);

    mail().answerNext("accept-and-cut");
    const askAgain = await loseNextAnswer(page, conversation);
    await send.click();
    await expect(page.getByText(QUEUED)).toBeVisible();
    await expect(page.getByText("Reply not confirmed")).toHaveCount(0);
    await expect(editor).toHaveText("");
    await expect(replies).toHaveCount(1);
    await expect(replies).toContainText("Your receipt is on its way.");
    await expect(replies).toContainText("Not confirmed yet");

    const waiting: StoredReply = {
      status: "submitting",
      calls: 1,
      kept: true,
      shown: "sending",
      history: 1,
    };

    expect(await storedReplies(conversation)).toEqual([waiting]);

    await setFiveMinuteRetryDelay(conversation);

    const answered = await askAgain();
    expect(answered.status(), await answered.text()).toBe(201);
    expect(callsTo(received)).toHaveLength(1);
    await mail().runSchedule();
    expect(callsTo(received)).toHaveLength(1);
    expect(await storedReplies(conversation)).toEqual([waiting]);

    await runScheduleWhenDue();

    const first = callTo(received, 0);
    expect(callsTo(received)).toEqual([first, first]);
    expect(first.authorization).toBe(`Bearer ${senderKey}`);
    expect(first.mail).toMatchObject({
      from: `${sender.name} <${sender.email}>`,
      to: received.answersAt,
      subject: `Re: ${received.subject}`,
      headers: { "In-Reply-To": received.messageId },
    });
    expect(first.mail.text).toContain("Your receipt is on its way.");
    expect(first.mail.text).toContain(person("helper").name);

    const ours = messageId("mail");
    await mail().report("email.sent", first, ours);
    await mail().report("email.delivered", first, ours);
    await page.reload();
    await expect(replies).toHaveCount(1);
    await expect(replies).toContainText("Delivered");
    await runScheduleWhenDue();
    expect(callsTo(received)).toHaveLength(2);
    expect(await storedReplies(conversation)).toEqual([
      { status: "sent", calls: 2, kept: false, shown: "delivered", history: 1 },
    ]);
  });

  test("holds a reply that was written before a newer message, and sends it when the person writing has read that message", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const received = emailAbout("form", "Which one do I need?");

    const { answer, composer, conversation, page, replies, send, write } =
      await openConversation(browser, received);

    await answer("I am looking for it.");
    await expect(replies).toContainText("Sent");

    const ours = messageId("mail");
    await mail().report("email.sent", callTo(received, 0), ours);
    await write("Dear {{donor.name}}, please use the short form.");
    await send.click();

    const check = page.getByRole("dialog", { name: "Check your reply" });

    await expect(check).toContainText("Some words were filled in for you");
    await expect(
      check
        .frameLocator("iframe")
        .getByText("Dear Wren Field, please use the short form."),
    ).toBeVisible();

    const newer: PersonsMail = {
      ...received,
      messageId: messageId("home"),
      subject: `Re: ${received.subject}`,
      text: `I found the long form myself ${tag}`,
      thread: [received.messageId, ours],
    };

    expect(await conversationOf(newer)).toBe(conversation);
    await check.getByRole("button", { name: "Send reply" }).click();
    await expect(check).toBeHidden();
    await expect(composer).toContainText("There is a newer message");
    await expect(page.getByText(newer.text)).toBeVisible();
    await expect(send).toBeDisabled();
    await expectAccessible(page, "newer message", CONVERSATION, [1440]);
    expect(callsTo(received)).toHaveLength(1);
    expect(await storedReplies(conversation)).toHaveLength(1);

    await composer
      .getByRole("button", { name: "Continue with this reply" })
      .click();
    await send.click();
    await check.getByRole("button", { name: "Send reply" }).click();
    await expect(check).toBeHidden();
    await expect(replies).toHaveCount(2);
    expect(callsTo(received)).toHaveLength(2);
    expect(callTo(received, 1).mail).toMatchObject({
      subject: `Re: ${received.subject}`,
      headers: {
        "In-Reply-To": newer.messageId,
        References: `${received.messageId} ${ours} ${newer.messageId}`,
      },
    });
    expect(callTo(received, 1).mail.text).toContain(
      "Dear Wren Field, please use the short form.",
    );
  });

  test("tells a reply that surely did not leave from one whose fate is not known, and repeats neither", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const received = emailAbout("address", "Is this the right one?");

    const { answer, conversation, page, replies } = await openConversation(
      browser,
      received,
    );

    mail().answerNext("missing_required_field", "validation_error");
    await answer("Yes, it is.");
    await expect(replies).toContainText("Failed");
    await answer("Yes, that is the right one.");
    await expect(replies).toHaveCount(2);
    await expect(replies.nth(1)).toContainText("Not known");
    await runScheduleWhenDue();
    expect(callsTo(received)).toHaveLength(2);
    expect(await storedReplies(conversation)).toEqual([
      { status: "failed", calls: 1, kept: false, shown: "failed", history: 1 },
      {
        status: "unknown",
        calls: 1,
        kept: false,
        shown: "unknown",
        history: 1,
      },
    ]);
    await page.reload();
    await expect(replies).toHaveCount(2);
    await expectAccessible(page, "refused replies", CONVERSATION, [1440]);
  });

  test("hands a conversation with a waiting reply to Member Care, where the reply and a later answer stay, and never sends it again", async ({
    browser,
  }) => {
    test.setTimeout(600_000);

    const received = emailAbout("family", "We cannot go on like this.");

    const { answer, conversation, page, replies } = await openConversation(
      browser,
      received,
    );

    mail().answerNext("cut");
    await answer("I will call you today.");
    await expect(replies).toContainText("Not confirmed yet");
    expect(await storedReplies(conversation)).toMatchObject([
      { status: "submitting", kept: true },
    ]);

    await page.getByRole("button", { name: "More actions" }).click();
    await page
      .getByRole("menuitem", { name: "Transfer to Member Care & Seal" })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Transfer & seal" })
      .click();
    await expect(
      page.getByRole("heading", { name: "This conversation was transferred" }),
    ).toBeVisible();
    await expect(page.getByText(received.text)).toHaveCount(0);
    await expect(page.getByText("I will call you today.")).toHaveCount(0);

    await runScheduleWhenDue();
    expect(callsTo(received)).toHaveLength(1);
    expect(
      await countOf("public.support_messages", "conversation_id", conversation),
    ).toBe(0);

    const later: PersonsMail = {
      ...received,
      messageId: messageId("office"),
      from: received.answersAt,
      subject: `Re: ${received.subject}`,
      text: `Thank you for your call ${tag}`,
      thread: [received.messageId, messageId("mail")],
    };

    await mail().receive(later);
    expect(
      await countOf(
        "public.support_conversations",
        "external_contact_email",
        received.answersAt,
      ),
    ).toBe(0);

    const carer = await openAs(browser, "carer", "/care");
    await carer
      .getByRole("link", { name: new RegExp(received.subject) })
      .click();
    await expect(carer.getByText(received.text)).toBeVisible();
    await expect(carer.getByText("I will call you today.")).toBeVisible();
    await expect(
      carer.getByText("Nothing shows that this reply reached the sender."),
    ).toBeVisible();
    await expect(carer.getByText(later.text)).toBeVisible();
    await expect(carer.getByText("Arrived after the transfer")).toBeVisible();
    await expectAccessible(carer, "sealed reply");
  });
});
