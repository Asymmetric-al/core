import { randomUUID } from "node:crypto";
import { DatabaseError } from "pg";
import type { Client } from "pg";
import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import { fixtureSessionId } from "../shared/provider-session";

export const PEOPLE = {
  AGENT: ["TA", "development", false, "Ada Agent"],
  COLLEAGUE: ["TA", "finance", false, "Col Colleague"],
  ADMIN: ["TA", "development", true, "Ari Admin"],
  CARER: ["TA", "member_care", false, "Cam Carer"],
  SECOND: ["TA", "member_care", false, "Sol Second"],
  OUTSIDE: ["TA", "member_care", false, "Ode Outsider"],
  BRAVO: ["TB", "member_care", false, "Bo Bravo"],
} as const;

export type Person = keyof typeof PEOPLE;

export type FixtureIds = Record<string, string>;

export type Answer = {
  code: string | null;
  message: string;
  hint: string | null;
  r: unknown;
};

export const SECRET = "Quokka";

export const SENDER = "wren@field.example.test";

export const SUBJECT = `${SECRET}: I cannot go on`;

export const FIRST_MAIL = "<first@field.example.test>";

export const OUR_REPLY = "<our-reply@support.example.test>";

export function fixture(): FixtureIds {
  const people = Object.keys(PEOPLE);

  const names = [
    "TA",
    "TB",
    "WORKER",
    ...people,
    ...people.map((person) => `m${person}`),
  ];

  return Object.fromEntries(names.map((name) => [name, randomUUID()]));
}

export async function insertFixture(db: Client, id: FixtureIds) {
  for (const tenant of ["TA", "TB"]) {
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899h', 'acc2899h-' || $1::uuid::text)",
      [id[tenant]],
    );
    await db.query(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
      [id[tenant]],
    );
    await db.query(
      `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
       values ($1, 'inbox', 'Help', 'help@org.example.test', 'help@org.example.test', 'Help', true)`,
      [id[tenant]],
    );
  }

  for (const [person, [tenant, role, admin, name]] of Object.entries(PEOPLE)) {
    await db.query("insert into auth.users (id) values ($1)", [id[person]]);
    await db.query("delete from authz.memberships where user_id = $1", [
      id[person],
    ]);
    await db.query(
      "update public.profiles set display_name = $2 where user_id = $1",
      [id[person], name],
    );
    await db.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, $3, 'staff', $4, $5)`,
      [id[`m${person}`], id[person], id[tenant], role, admin],
    );
  }

  for (const [person, active] of [
    ["AGENT", true],
    ["COLLEAGUE", true],
    ["ADMIN", false],
    ["BRAVO", true],
  ] as const) {
    await db.query(
      `insert into public.support_agents (tenant_id, id, user_id, name, email, is_active)
       values ($1, 'agent-' || $2::text, $3, $2::text, $2::text || '@org.example.test', $4)`,
      [id[PEOPLE[person][0]], person, id[person], active],
    );
  }

  await db.query(
    "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Fixture')",
    [id.WORKER, id.TA],
  );
  await db.query(
    `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id)
     values ($1, $2, $2, $1)`,
    [id.WORKER, id.TA],
  );
}

export async function clearCaller(db: Client) {
  await db.query("reset role");
  await db.query(
    `select set_config('request.jwt.claims', '', true),
            set_config('request.headers', '', true),
            set_config('app.current_tenant_id', '', true)`,
  );
}

export async function actAs(db: Client, id: FixtureIds, who: Person) {
  const user = readText(id[who]);
  const tenant = readText(id[PEOPLE[who][0]]);
  const session = await fixtureSessionId(db, "authenticated", user, tenant);
  await db.query("set local role authenticated");
  await db.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true)`,
    [
      JSON.stringify({
        session_id: session,
        sub: user,
        role: "authenticated",
        aal: "aal1",
      }),
      JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": id[`m${who}`],
      }),
    ],
  );
}

async function answered(
  db: Client,
  enter: () => Promise<void>,
  fn: string,
  args: readonly unknown[],
): Promise<Answer> {
  await db.query("savepoint call");

  try {
    await enter();

    const result = await db.query(
      `select public.${fn}(${args.map((_, index) => `$${index + 1}`).join(", ")}) as r`,
      [...args],
    );

    await clearCaller(db);
    await db.query("release savepoint call");

    return {
      code: null,
      message: "",
      hint: null,
      r: readColumn(result.rows[0], "r"),
    };
  } catch (error) {
    await db.query("rollback to savepoint call");

    if (!(error instanceof DatabaseError)) {
      throw error;
    }

    return {
      code: error.code ?? "?",
      message: error.message,
      hint: error.hint ?? null,
      r: null,
    };
  }
}

export const run = (
  db: Client,
  id: FixtureIds,
  who: Person,
  fn: string,
  args: readonly unknown[] = [],
) => answered(db, () => actAs(db, id, who), fn, args);

export const work = (db: Client, fn: string, args: readonly unknown[]) =>
  answered(
    db,
    async () => {
      await db.query("set local role service_role");
    },
    fn,
    args,
  );

export type Mail = {
  answers?: string;
  replyTo?: string[];
  references?: string[];
  from?: string;
  subject?: string;
  text?: string;
  html?: string | null;
  messageId?: string;
};

export async function receive(db: Client, tenant: string, mail: Mail = {}) {
  const { rows } = await db.query(
    `insert into public.email_inbound_messages
       (tenant_id, resend_email_id, from_email, subject, to_recipients, received_at, payload)
     values ($1, gen_random_uuid()::text, $2, $3, '{help@org.example.test}', now(), $4) returning id`,
    [
      tenant,
      mail.from ?? SENDER,
      mail.subject ?? `Re: ${SUBJECT}`,
      { subject: mail.subject ?? SUBJECT },
    ],
  );

  return readText(readColumn(rows[0], "id"));
}

export const readBody = (
  db: Client,
  tenant: string,
  inbound: string,
  mail: Mail,
  request?: string,
  status = "available",
) => {
  let command = "inbound_email_record_body";

  if (request) {
    command = mail.replyTo
      ? "inbound_email_record_dispatch_reply_body"
      : "inbound_email_record_dispatch_body";
  }

  return work(db, command, [
    tenant,
    inbound,
    ...(request ? [request] : []),
    status,
    1,
    mail.text ?? `${SECRET} again`,
    mail.html ?? null,
    mail.messageId ?? `<${inbound}@field.example.test>`,
    mail.answers ?? null,
    mail.references ?? [],
    null,
    ...(request && mail.replyTo ? [mail.replyTo] : []),
  ]);
};

export const routeMail = (
  db: Client,
  tenant: string,
  inbound: string,
  mail: Mail,
  request?: string,
) =>
  work(
    db,
    request
      ? "inbound_email_route_dispatch"
      : "inbound_email_route_to_support_hub",
    [
      tenant,
      inbound,
      ...(request ? [request] : []),
      "inbox",
      mail.from ?? SENDER,
      null,
      ["help@org.example.test"],
      [],
      [],
      mail.subject ?? `Re: ${SUBJECT}`,
      mail.messageId ?? `<${inbound}@field.example.test>`,
      mail.answers ?? null,
      mail.references ?? [],
      mail.text ?? `${SECRET} again`,
      mail.html ?? null,
      "2026-12-26T09:00:00Z",
    ],
  );

export async function deliver(db: Client, tenant: string, mail: Mail = {}) {
  const inbound = await receive(db, tenant, mail);
  const body = await readBody(db, tenant, inbound, mail);
  const routed = await routeMail(db, tenant, inbound, mail);
  const { conversation_id, message_id, outcome } = readRow(routed.r);
  await work(db, "inbound_email_link_support_message", [
    tenant,
    inbound,
    conversation_id,
    message_id,
  ]);

  return { inbound, body, outcome, conversation: conversation_id };
}

export async function seedConversation(
  db: Client,
  tenant: string,
  {
    subject = SUBJECT,
    first = FIRST_MAIL,
    reply = OUR_REPLY,
  }: { subject?: string; first?: string; reply?: string } = {},
) {
  const { inbound, conversation } = await deliver(db, tenant, {
    subject,
    text: `${SECRET} first`,
    messageId: first,
  });

  await work(db, "inbound_email_record_attachments", [
    tenant,
    inbound,
    "available",
    1,
    2,
    null,
  ]);
  await db.query(
    `insert into public.support_messages
       (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body, email_headers, posted_at)
     values
       ($1, $2 || '-reply', $2, 'email', 'outbound', false, 'queued', '{"id":"agent-AGENT","name":"Ada Agent"}', '{"text":"Quokka reply","html":""}', jsonb_build_object('messageId', $3::text), '2027-01-01T10:00:00Z'),
       ($1, $2 || '-note', $2, 'note', 'outbound', true, 'stored', '{"id":"agent-AGENT","name":"Ada Agent"}', '{"text":"","html":"<p>Quokka note</p>"}', null, '2027-01-01T11:00:00Z'),
       ($1, $2 || '-draft', $2, 'email', 'outbound', false, 'draft', '{"id":"agent-AGENT","name":"Ada Agent"}', '{"text":"Quokka draft","html":""}', null, '2027-01-01T12:00:00Z')`,
    [tenant, conversation, reply],
  );
  await db.query(
    `insert into public.support_message_attachments (tenant_id, id, message_id, filename, content_type, size_bytes)
     values ($1, $2 || '-file', $2 || '-reply', 'Quokka plan.pdf', 'application/pdf', 10)`,
    [tenant, conversation],
  );
  await db.query(
    `insert into public.support_labels (tenant_id, id, name, slug, tone) values ($1, 'label', 'Urgent', 'urgent', 'blue') on conflict do nothing`,
    [tenant],
  );
  await db.query(
    "insert into public.support_conversation_labels (tenant_id, conversation_id, label_id) values ($1, $2, 'label')",
    [tenant, conversation],
  );
  await db.query(
    "insert into public.support_assignments (tenant_id, conversation_id, assignee_agent_id) values ($1, $2, 'agent-AGENT')",
    [tenant, conversation],
  );
  await db.query(
    `insert into public.support_audit_log (tenant_id, conversation_id, verb, body, metadata)
     values ($1, $2, 'note_added', 'Quokka line', '{}'),
            ($1, null, 'inbound_retry_requested', 'Asked again.', jsonb_build_object('inboundEmailId', $3::text))`,
    [tenant, conversation, inbound],
  );
  await db.query(
    `insert into public.support_bulk_move_operations (id, tenant_id, destination_inbox_id, reason, items, status)
     select gen_random_uuid(), $1, i.id, 'Quokka is not ours', jsonb_build_array(jsonb_build_object('conversationId', $2::text, 'status', 'moved')), 'completed'
       from public.support_inboxes i where i.tenant_id = $1 order by i.id limit 1`,
    [tenant, conversation],
  );

  return { inbound, conversation: readText(conversation) };
}
