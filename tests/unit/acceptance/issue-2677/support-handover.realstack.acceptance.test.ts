import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client, DatabaseError } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laterWorkflowReaders,
  migrationBody,
} from "../issue-2674/harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { fixtureSessionId } from "../shared/provider-session";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION =
  "supabase/migrations/20270357366577_al2899_support_handover.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366577_al2899_support_handover.sql";

const REPLY_PLANS = "20270357366583_al2671_support_reply_plans.sql";

const CASE_FILES = "20270357366686_al2899_case_files.sql";

const DISPATCH_MIGRATIONS = [
  "20270357366679_al3339_inbound_dispatch_order.sql",
  "20270357366680_al3339_inbound_staff_recovery.sql",
];

async function rollBackDispatch(db: Client) {
  for (const file of DISPATCH_MIGRATIONS.toReversed()) {
    await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
  }
}

async function reapplyDispatch(db: Client) {
  for (const file of DISPATCH_MIGRATIONS) {
    await db.query(migrationBody(`supabase/migrations/${file}`));
  }
}

async function rollBackLaterMigrations(db: Client) {
  await db.query(migrationBody(`supabase/migrations/rollback_${CASE_FILES}`));
  await db.query(laterWorkflowReaders.back);
  await db.query(migrationBody(`supabase/migrations/rollback_${REPLY_PLANS}`));
}

const PEOPLE = {
  AGENT: ["TA", "development", false, "Ada Agent"],
  COLLEAGUE: ["TA", "finance", false, "Col Colleague"],
  ADMIN: ["TA", "development", true, "Ari Admin"],
  CARER: ["TA", "member_care", false, "Cam Carer"],
  SECOND: ["TA", "member_care", false, "Sol Second"],
  OUTSIDE: ["TA", "member_care", false, "Ode Outsider"],
  BRAVO: ["TB", "member_care", false, "Bo Bravo"],
} as const;

type Person = keyof typeof PEOPLE;

type FixtureIds = Record<string, string>;

type Answer = {
  code: string | null;
  message: string;
  hint: string | null;
  r: unknown;
};

const SECRET = "Quokka";

const SENDER = "wren@field.example.test";

const SUBJECT = `${SECRET}: I cannot go on`;

const FIRST_MAIL = "<first@field.example.test>";

const OUR_REPLY = "<our-reply@support.example.test>";

const TRANSFERRED = { transferred: true };

const NOT_FOUND = { code: "P0002", message: "Not found" };

const REPLACED_GUARD_FUNCTIONS = [
  "inbound_email_ensure_routing_review",
  "inbound_email_record_attachments",
  "inbound_email_record_body",
  "inbound_email_route_to_support_hub",
  "sealed_care_case_log",
  "set_sealed_care_case_closed",
  "support_retry_bulk_move",
];

function fixture(): FixtureIds {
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

async function insertFixture(db: Client, id: FixtureIds) {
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

async function clearCaller(db: Client) {
  await db.query("reset role");
  await db.query(
    `select set_config('request.jwt.claims', '', true),
            set_config('request.headers', '', true),
            set_config('app.current_tenant_id', '', true)`,
  );
}

async function actAs(db: Client, id: FixtureIds, who: Person) {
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

const run = (
  db: Client,
  id: FixtureIds,
  who: Person,
  fn: string,
  args: readonly unknown[] = [],
) => answered(db, () => actAs(db, id, who), fn, args);

const work = (db: Client, fn: string, args: readonly unknown[]) =>
  answered(
    db,
    async () => {
      await db.query("set local role service_role");
    },
    fn,
    args,
  );

type Mail = {
  answers?: string;
  references?: string[];
  from?: string;
  subject?: string;
  text?: string;
  html?: string | null;
  messageId?: string;
};

async function receive(db: Client, tenant: string, mail: Mail = {}) {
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

const readBody = (
  db: Client,
  tenant: string,
  inbound: string,
  mail: Mail,
  request?: string,
  status = "available",
) =>
  work(
    db,
    request
      ? "inbound_email_record_dispatch_body"
      : "inbound_email_record_body",
    [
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
    ],
  );

const routeMail = (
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

async function startDispatch(client: Client, tenant: string, inbound: string) {
  const request = randomUUID();
  await client.query(
    `insert into public.workflow_dispatch_requests
      (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
      values ($1, $2, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', $3, $4, 'dispatched')`,
    [request, tenant, inbound, `inbound-email/${inbound}`],
  );
  await client.query(
    "update public.email_inbound_messages set initial_dispatch_request_id = $1 where tenant_id = $2 and id = $3",
    [request, tenant, inbound],
  );

  return request;
}

async function deliver(db: Client, tenant: string, mail: Mail = {}) {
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

async function seedConversation(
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

async function tablesOf(db: Client, schemas: string[]) {
  const { rows } = await db.query(
    `select c.oid::regclass::text as name from pg_class c
      where c.relnamespace::regnamespace::text = any($1) and c.relkind = 'r'
        and c.relname not like 'sealed\\_care\\_%'
      order by 1`,
    [schemas],
  );

  return readRows(rows).map((row) => readText(row.name));
}

describe.skipIf(!ADMIN_URL)(
  "AL-2899: a Support conversation is handed to Member Care (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: FixtureIds = {};

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(body: (tenant: string) => Promise<void>) {
      id = fixture();
      await db.query("begin");

      try {
        await insertFixture(db, id);
        await body(readText(id.TA));
      } finally {
        await db.query("rollback");
      }
    }

    const call = (who: Person, fn: string, args: readonly unknown[] = []) =>
      run(db, id, who, fn, args);

    async function ok(who: Person, fn: string, args: readonly unknown[] = []) {
      const answer = await call(who, fn, args);
      expect(answer.code, answer.message).toBeNull();

      return readRow(answer.r);
    }

    const receiver = (who: Person, by: Person = who, receives = true) =>
      ok(by, "set_sealed_care_receiver", [id[who], receives]);

    const transfer = (conversation: string, who: Person = "AGENT") =>
      call(who, "transfer_support_conversation", [conversation]);

    async function intakes(who: Person, closed = false) {
      const answer = await ok(who, "sealed_care_intakes", [closed, null, null]);

      return {
        ...answer,
        items: readRows(Array.isArray(answer.items) ? answer.items : []),
      };
    }

    async function onlyIntake(who: Person = "CARER") {
      const { items } = await intakes(who);
      expect(items).toHaveLength(1);

      return readText(items[0]?.id);
    }

    const open = (who: Person, intake: string) =>
      call(who, "sealed_care_intake", [intake, null]);

    async function messages(intake: string, who: Person = "CARER") {
      const answer = await ok(who, "sealed_care_intake", [intake, null]);

      return readRows(Array.isArray(answer.messages) ? answer.messages : []);
    }

    async function handedOver(tenant: string) {
      await receiver("CARER");
      const seeded = await seedConversation(db, tenant);
      const answer = await transfer(seeded.conversation);
      expect(answer).toMatchObject({ code: null, r: TRANSFERRED });

      return { ...seeded, intake: await onlyIntake() };
    }

    async function log() {
      const { rows } = await db.query(
        `select l.action, a.display_name as actor, p.display_name as person
           from private.sealed_care_log l
           join public.profiles a on a.user_id = l.actor_user_id
           left join public.profiles p on p.user_id = l.person_user_id
          where l.tenant_id = $1 order by l.logged_at, l.id`,
        [id.TA],
      );

      return readRows(rows).map((row) =>
        [row.action, row.actor, row.person].filter(Boolean).join(" / "),
      );
    }

    async function seenBy(who: Person) {
      const tables = await tablesOf(db, ["public"]);
      const seen = new Map<string, unknown>();
      await db.query("savepoint reading");
      await actAs(db, id, who);

      for (const table of tables) {
        await db.query("savepoint one_table");

        try {
          const { rows } = await db.query(
            `select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`,
          );

          seen.set(table, rows);
        } catch (error) {
          await db.query("rollback to savepoint one_table");
          seen.set(table, error instanceof DatabaseError ? error.code : "?");
        }
      }

      const history = await db.query(
        "select state, product_area from public.admin_workflow_run_summaries()",
      );

      seen.set("runs", history.rows);
      await db.query("rollback to savepoint reading");

      return Object.fromEntries(seen);
    }

    async function placesThatSay(word: string) {
      const found: string[] = [];

      for (const table of await tablesOf(db, ["public", "private"])) {
        const { rows } = await db.query(
          `select 1 from ${table} t where to_jsonb(t)::text ilike '%' || $1 || '%' limit 1`,
          [word],
        );

        if (rows.length > 0) {
          found.push(table);
        }
      }

      return found;
    }

    it("leaves for every colleague exactly what they would see had the conversation never existed", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const watchers = ["AGENT", "COLLEAGUE", "ADMIN", "OUTSIDE"] as const;
        const never: unknown[] = [];

        for (const who of watchers) {
          never.push(await seenBy(who));
        }

        const { conversation } = await seedConversation(db, tenant);
        await expect(seenBy("COLLEAGUE")).resolves.not.toEqual(never[1]);
        await expect(placesThatSay(SECRET)).resolves.toEqual(
          expect.arrayContaining([
            "email_inbound_messages",
            "support_audit_log",
            "support_bulk_move_operations",
            "support_conversations",
            "support_message_attachments",
            "support_messages",
          ]),
        );
        await expect(transfer(conversation)).resolves.toMatchObject({
          code: null,
          r: TRANSFERRED,
        });
        await db.query(
          "delete from public.support_labels where tenant_id = $1",
          [tenant],
        );

        for (const [index, who] of watchers.entries()) {
          await expect(seenBy(who), who).resolves.toEqual(never[index]);
        }

        await expect(placesThatSay(SECRET)).resolves.toEqual([]);
        await expect(placesThatSay(SENDER)).resolves.toEqual([]);
        await expect(placesThatSay(conversation)).resolves.toEqual([]);
        await expect(foreignKeyOrphans(db)).resolves.toMatchObject({
          orphans: [],
        });
      }));

    it("gives a receiving carer the whole thread, who can see it, and what could not come along", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        const seen = await ok("CARER", "sealed_care_intake", [intake, null]);
        expect(seen).toMatchObject({
          subject: SUBJECT,
          sender_email: SENDER,
          source: "support",
          transferred_by_name: "Ada Agent",
          closed_at: null,
          standing: "receiver",
          case: null,
          people: [
            { user_id: id.CARER, name: "Cam Carer", is_you: true, until: null },
          ],
          next_before_no: null,
          messages: [
            {
              message_no: 1,
              kind: "received",
              author_email: SENDER,
              text: `${SECRET} first`,
              html: null,
              arrived_after: false,
              was_sent: null,
              file_count: 2,
              file_names: [],
            },
            {
              message_no: 2,
              kind: "reply",
              author_name: "Ada Agent",
              text: "Quokka reply",
              was_sent: false,
              file_count: 1,
              file_names: ["Quokka plan.pdf"],
            },
            {
              message_no: 3,
              kind: "note",
              was_sent: null,
              text: "",
              html: "<p>Quokka note</p>",
              file_count: 0,
            },
          ],
        });
        expect(JSON.stringify(seen)).not.toContain("Quokka draft");

        const { rows } = await db.query(
          `select support_record -> 'drafts' -> 0 -> 'body' ->> 'text' as draft,
                  jsonb_array_length(support_record -> 'labels') as labels,
                  jsonb_array_length(support_record -> 'assignments') as assignments,
                  jsonb_array_length(support_record -> 'history') as history,
                  (select count(*)::int from jsonb_array_elements(support_record -> 'audit') a where a ->> 'body' = 'Quokka line') as audit,
                  (select original -> 'audit' -> 0 ->> 'verb' from private.sealed_care_intake_messages m where m.intake_id = i.id and message_no = 1) as retry
             from private.sealed_care_intakes i where id = $1`,
          [intake],
        );

        expect(rows).toEqual([
          {
            draft: "Quokka draft",
            labels: 1,
            assignments: 1,
            history: 3,
            audit: 1,
            retry: "inbound_retry_requested",
          },
        ]);
      }));

    it("lets exactly the people hand over who may answer in Support now", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);

        for (const who of ["ADMIN", "CARER"] as const) {
          await expect(transfer(conversation, who), who).resolves.toMatchObject(
            { code: "42501", message: "support_active_agent_required" },
          );
        }

        await expect(transfer(conversation, "BRAVO")).resolves.toMatchObject({
          code: "P0002",
        });
        await db.query(
          "update public.support_agents set is_active = false where user_id = $1",
          [id.AGENT],
        );
        await expect(transfer(conversation)).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          transfer(conversation, "COLLEAGUE"),
        ).resolves.toMatchObject({ code: null, r: TRANSFERRED });
        await expect(
          call("COLLEAGUE", "sealed_care_intakes", [false, null, null]),
        ).resolves.toMatchObject({ code: "42501" });
      }));

    it("refuses before anything changes while nobody receives, and names nobody", () =>
      tx(async (tenant) => {
        const { conversation } = await seedConversation(db, tenant);
        const before = await seenBy("AGENT");

        const refused = {
          code: "55000",
          message: "Transfer unavailable",
          hint: "SUPPORT_TRANSFER_UNAVAILABLE",
          r: null,
        };

        await expect(transfer(conversation)).resolves.toEqual(refused);
        await receiver("CARER");
        await db.query(
          "update authz.memberships set is_active = false where id = $1",
          [id.mCARER],
        );
        await expect(transfer(conversation)).resolves.toEqual(refused);
        await expect(transfer("no-such-id")).resolves.toMatchObject({
          code: "P0002",
        });
        await expect(seenBy("AGENT")).resolves.toEqual(before);
      }));

    it("answers a repeat and a second colleague the same, and only the exact address tells of a transfer", () =>
      tx(async (tenant) => {
        const { conversation } = await handedOver(tenant);
        await expect(
          transfer(conversation, "COLLEAGUE"),
        ).resolves.toMatchObject({ code: null, r: TRANSFERRED });
        await receiver("CARER", "CARER", false);
        await expect(transfer(conversation)).resolves.toMatchObject({
          code: null,
          r: TRANSFERRED,
        });

        const moved = (who: Person, conversationId: string) =>
          call(who, "support_conversation_was_transferred", [conversationId]);

        await expect(moved("COLLEAGUE", conversation)).resolves.toMatchObject({
          r: true,
        });
        await expect(moved("COLLEAGUE", "conv-none")).resolves.toMatchObject({
          r: false,
        });
        await expect(moved("BRAVO", conversation)).resolves.toMatchObject({
          r: false,
        });

        const { rows } = await db.query(
          "select count(*)::int as n from private.sealed_care_intakes where tenant_id = $1",
          [id.TA],
        );

        expect(rows).toEqual([{ n: 1 }]);
      }));

    it("answers a Support command on the old id, and on its mail, as for one that never existed", () =>
      tx(async (tenant) => {
        const { conversation, inbound } = await handedOver(tenant);

        const asked = async (
          fn: string,
          args: (old: string) => unknown[],
          old: string,
          none: string,
        ) => {
          const known = await call("AGENT", fn, args(old));
          const unknown = await call("AGENT", fn, args(none));
          expect(JSON.stringify(known).replaceAll(old, ""), fn).toBe(
            JSON.stringify(unknown).replaceAll(none, ""),
          );

          return known;
        };

        await expect(
          asked(
            "support_send_reply",
            (old) => [id.TA, old, "send", null, "", "Hello", "[]"],
            conversation,
            "conv-none",
          ),
        ).resolves.toMatchObject({ code: "P0002" });
        await expect(
          asked(
            "support_move_conversation",
            (old) => [id.TA, old, "inbox", "Wrong inbox", false],
            conversation,
            "conv-none",
          ),
        ).resolves.toMatchObject({ r: { status: "failed" } });
        await expect(
          asked(
            "support_request_inbound_retry",
            (old) => [id.TA, old, "attachments"],
            inbound,
            randomUUID(),
          ),
        ).resolves.toMatchObject({ r: { status: "not_found" } });
      }));

    it("takes the history of an earlier inbox move along, and writes no line in Support about the handover", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        await db.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'billing', 'Billing', 'billing@org.example.test', 'billing@org.example.test', 'Billing', false)`,
          [tenant],
        );
        const { conversation } = await seedConversation(db, tenant);
        const reason = `${SECRET} is not about billing`;
        await expect(
          call("COLLEAGUE", "support_move_conversation", [
            tenant,
            conversation,
            "billing",
            reason,
            false,
          ]),
        ).resolves.toMatchObject({ r: { status: "moved" } });
        await expect(transfer(conversation)).resolves.toMatchObject({
          r: TRANSFERRED,
        });

        const { rows } = await db.query(
          `select (select count(*)::int from public.support_audit_log l
                    where l.tenant_id = $1
                      and (l.verb like 'conversation_%' or to_jsonb(l)::text like '%' || $2 || '%')) as in_support,
                  (select jsonb_agg(a ->> 'verb' order by a ->> 'verb')
                     from private.sealed_care_intakes i, jsonb_array_elements(i.support_record -> 'audit') a
                    where i.tenant_id = $1 and a -> 'metadata' ->> 'reason' = $3) as sealed`,
          [tenant, conversation, reason],
        );

        expect(rows).toEqual([
          {
            in_support: 0,
            sealed: ["conversation_moved", "conversation_moved_out"],
          },
        ]);
      }));

    it("takes its own part of a move of several conversations along, and leaves the others theirs", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        await db.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'billing', 'Billing', 'billing@org.example.test', 'billing@org.example.test', 'Billing', false)`,
          [tenant],
        );
        const { conversation } = await seedConversation(db, tenant);

        const { conversation: neighbour } = await deliver(db, tenant, {
          subject: "An invoice",
          messageId: "<invoice@field.example.test>",
        });

        const move = async (conversations: unknown[], reason: string) => {
          const { batchOperationId } = await ok(
            "COLLEAGUE",
            "support_bulk_move_conversations",
            [tenant, conversations, "billing", reason, false],
          );

          return batchOperationId;
        };

        const shared = await move([neighbour, conversation], "Tidying up");
        const partial = await move([conversation, "unknown"], "Tidying more");
        const refusedOnly = await move([neighbour, conversation], "And again");
        await db.query(
          `update public.support_bulk_move_operations
              set items = jsonb_set(items, '{0,status}', '"moved"') where id = $1`,
          [refusedOnly],
        );
        await expect(transfer(conversation)).resolves.toMatchObject({
          r: TRANSFERRED,
        });

        const { rows: kept } = await db.query(
          `select id, reason, status, items from public.support_bulk_move_operations
            where tenant_id = $1 order by reason`,
          [tenant],
        );

        expect(kept).toMatchObject([
          {
            id: refusedOnly,
            reason: "And again",
            status: "completed",
            items: [{ conversationId: neighbour, status: "moved" }],
          },
          {
            id: partial,
            reason: "Tidying more",
            status: "partial",
            items: [{ conversationId: "unknown", status: "failed" }],
          },
          {
            id: shared,
            reason: "Tidying up",
            status: "completed",
            items: [{ conversationId: neighbour, status: "moved" }],
          },
        ]);

        const { rows: sealed } = await db.query(
          `select m ->> 'reason' as reason, m -> 'items' -> 0 ->> 'conversationId' as conversation,
                  jsonb_array_length(m -> 'items') as items
             from private.sealed_care_intakes i, jsonb_array_elements(i.support_record -> 'bulk_moves') m
            where i.tenant_id = $1 order by 1`,
          [tenant],
        );

        expect(sealed).toEqual(
          ["And again", "Quokka is not ours", "Tidying more", "Tidying up"].map(
            (reason) => ({ reason, conversation, items: 1 }),
          ),
        );
      }));

    it("keeps an intake from everybody who does not receive, in the words of an unknown one", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);

        for (const [fn, args] of [
          ["sealed_care_intake", [null]],
          ["set_sealed_care_intake_closed", [true]],
          [
            "start_sealed_care_case_from_intake",
            [id.WORKER, randomUUID(), "Support"],
          ],
        ] as const) {
          for (const who of ["OUTSIDE", "BRAVO"] as const) {
            const closed = await call(who, fn, [intake, ...args]);
            expect(closed, `${fn} ${who}`).toMatchObject(NOT_FOUND);
            await expect(
              call(who, fn, [randomUUID(), ...args]),
            ).resolves.toEqual(closed);
          }

          await expect(
            call("ADMIN", fn, [intake, ...args]),
          ).resolves.toMatchObject({ code: "42501" });
        }

        await expect(intakes("OUTSIDE")).resolves.toEqual({
          receives: false,
          has_receiver: true,
          waiting_for_receiver: 0,
          items: [],
          has_more: false,
        });
      }));

    it("ends a receiving carer's sight at once, keeps the intake sealed, and shows the team only a number", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        await db.query(
          "update authz.memberships set is_active = false where id = $1",
          [id.mCARER],
        );
        await expect(open("CARER", intake)).resolves.toMatchObject({
          code: "22004",
        });
        await expect(open("SECOND", intake)).resolves.toMatchObject(NOT_FOUND);
        await expect(intakes("SECOND")).resolves.toEqual({
          receives: false,
          has_receiver: false,
          waiting_for_receiver: 1,
          items: [],
          has_more: false,
        });

        const { people } = await ok("SECOND", "sealed_care_receiving");
        expect(people).toEqual([
          expect.objectContaining({
            user_id: id.CARER,
            receives: true,
            has_access: false,
          }),
          expect.objectContaining({ user_id: id.OUTSIDE, receives: false }),
          expect.objectContaining({
            user_id: id.SECOND,
            receives: false,
            is_you: true,
          }),
        ]);
        await receiver("SECOND");
        await expect(open("SECOND", intake)).resolves.toMatchObject({
          code: null,
          r: { people: [{ user_id: id.SECOND }] },
        });
      }));

    it("lets anybody with Member Care access name receiving carers, only among those who hold it, and records each change once", () =>
      tx(async () => {
        await expect(receiver("CARER", "SECOND")).resolves.toEqual({
          changed: true,
        });
        await expect(receiver("CARER", "OUTSIDE")).resolves.toEqual({
          changed: false,
        });
        await expect(receiver("CARER", "CARER", false)).resolves.toEqual({
          changed: true,
        });
        await expect(receiver("CARER", "CARER", false)).resolves.toEqual({
          changed: false,
        });

        const refused = await call("CARER", "set_sealed_care_receiver", [
          id.AGENT,
          true,
        ]);

        expect(refused).toMatchObject({ hint: "SEALED_CARE_RECEIVER" });

        for (const other of [id.BRAVO, randomUUID()]) {
          await expect(
            call("CARER", "set_sealed_care_receiver", [other, true]),
          ).resolves.toEqual(refused);
        }

        await expect(
          call("AGENT", "set_sealed_care_receiver", [id.CARER, true]),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(log()).resolves.toEqual([
          "receiver_named / Sol Second / Cam Carer",
          "receiver_removed / Cam Carer / Cam Carer",
        ]);
      }));

    it("gives the case it starts the conversation, and from then on only the people of that case", () =>
      tx(async (tenant) => {
        await receiver("SECOND");
        const { intake } = await handedOver(tenant);
        const request = randomUUID();
        const start = [intake, id.WORKER, request, "Support after a loss"];

        const { id: caseId } = await ok(
          "CARER",
          "start_sealed_care_case_from_intake",
          start,
        );

        await expect(
          ok("CARER", "start_sealed_care_case_from_intake", start),
        ).resolves.toEqual({ id: caseId });
        await expect(
          call("CARER", "start_sealed_care_case_from_intake", [
            intake,
            id.WORKER,
            randomUUID(),
            "Another",
          ]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_INTAKE_LINKED" });
        await expect(
          call("CARER", "set_sealed_care_intake_closed", [intake, true]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_INTAKE_LINKED" });
        await expect(open("SECOND", intake)).resolves.toMatchObject(NOT_FOUND);
        await expect(intakes("SECOND")).resolves.toMatchObject({ items: [] });
        await expect(
          call("SECOND", "sealed_care_case_intakes", [caseId]),
        ).resolves.toMatchObject(NOT_FOUND);
        await ok("CARER", "set_sealed_care_participant", [
          caseId,
          id.OUTSIDE,
          "counselor",
        ]);
        await expect(open("OUTSIDE", intake)).resolves.toMatchObject({
          code: null,
          r: {
            standing: "counselor",
            case: { id: caseId, personnel_id: id.WORKER },
            people: [{ user_id: id.CARER }, { user_id: id.OUTSIDE }],
          },
        });
        await expect(
          ok("OUTSIDE", "sealed_care_case_intakes", [caseId]),
        ).resolves.toMatchObject({ items: [{ id: intake, new_reply: false }] });

        const read = await ok("CARER", "sealed_care_case_log", [
          caseId,
          null,
          null,
        ]);

        expect(
          readRows(Array.isArray(read.items) ? read.items : []).map(
            (item) => `${readText(item.actor_name)}: ${readText(item.action)}`,
          ),
        ).toEqual([
          "Ode Outsider: intake_opened",
          "Cam Carer: participant_added",
          "Cam Carer: intake_linked",
          "Cam Carer: case_started",
          "Ada Agent: intake_transferred",
        ]);

        await deliver(db, tenant, { answers: OUR_REPLY });
        await expect(intakes("OUTSIDE")).resolves.toMatchObject({
          items: [{ id: intake, new_reply: true, personnel_id: id.WORKER }],
        });
        await expect(intakes("SECOND")).resolves.toMatchObject({ items: [] });
        await expect(messages(intake, "OUTSIDE")).resolves.toHaveLength(4);
        await expect(intakes("OUTSIDE")).resolves.toMatchObject({ items: [] });
      }));

    it("refuses to close a linked case until a participant reads the new reply", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);

        const { id: caseId } = await ok(
          "CARER",
          "start_sealed_care_case_from_intake",
          [intake, id.WORKER, randomUUID(), "Support after a loss"],
        );

        await ok("CARER", "set_sealed_care_participant", [
          caseId,
          id.OUTSIDE,
          "counselor",
        ]);
        await deliver(db, tenant, { answers: OUR_REPLY });
        await ok("CARER", "sealed_care_intake", [intake, 4]);
        const before = await log();

        await expect(
          call("CARER", "set_sealed_care_case_closed", [caseId, true]),
        ).resolves.toMatchObject({
          code: "55000",
          hint: "SEALED_CARE_INTAKE_NEW_REPLY",
        });
        await expect(log()).resolves.toEqual(before);
        await expect(
          ok("CARER", "sealed_care_cases", [id.WORKER]),
        ).resolves.toMatchObject({ cases: [{ id: caseId, closed_at: null }] });
        await expect(intakes("OUTSIDE")).resolves.toMatchObject({
          items: [{ id: intake, new_reply: true }],
        });

        await expect(messages(intake, "OUTSIDE")).resolves.toContainEqual(
          expect.objectContaining({ message_no: 4, text: `${SECRET} again` }),
        );
        await expect(
          ok("CARER", "set_sealed_care_case_closed", [caseId, true]),
        ).resolves.toEqual({ changed: true });
        await expect(
          ok("CARER", "sealed_care_cases", [id.WORKER]),
        ).resolves.toHaveProperty("cases.0.closed_at", expect.any(String));
        await expect(log()).resolves.toEqual([
          ...before,
          "intake_opened / Ode Outsider",
          "case_closed / Cam Carer",
        ]);
      }));

    it("shows an intake in an emergency as the case itself: to the person who used it, on record", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        await ok("CARER", "start_sealed_care_case_from_intake", [
          intake,
          id.WORKER,
          randomUUID(),
          "Support after a loss",
        ]);
        await expect(open("SECOND", intake)).resolves.toMatchObject(NOT_FOUND);
        await ok("SECOND", "start_sealed_care_emergency", [
          id.WORKER,
          randomUUID(),
          "She called in tears and nobody on the team can be reached.",
        ]);
        await expect(open("SECOND", intake)).resolves.toMatchObject({
          code: null,
          r: {
            standing: "emergency",
            people: [
              { user_id: id.CARER, until: null },
              { user_id: id.SECOND },
            ],
          },
        });
        await expect(open("SECOND", intake)).resolves.not.toMatchObject({
          r: { people: [{ until: null }, { until: null }] },
        });
        await expect(log()).resolves.toContain(
          "intake_opened_in_emergency / Sol Second",
        );
      }));

    it("closes an intake, opens it again by hand, and records each opening once a day", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        await open("CARER", intake);
        await open("CARER", intake);
        await expect(
          ok("CARER", "set_sealed_care_intake_closed", [intake, true]),
        ).resolves.toEqual({ changed: true });
        await expect(
          ok("CARER", "set_sealed_care_intake_closed", [intake, true]),
        ).resolves.toEqual({ changed: false });
        await expect(intakes("CARER")).resolves.toMatchObject({ items: [] });
        await expect(intakes("CARER", true)).resolves.toMatchObject({
          items: [{ id: intake }],
        });
        await ok("CARER", "set_sealed_care_intake_closed", [intake, false]);
        await expect(onlyIntake()).resolves.toBe(intake);
        await expect(log()).resolves.toEqual([
          "receiver_named / Cam Carer / Cam Carer",
          "intake_transferred / Ada Agent",
          "intake_opened / Cam Carer",
          "intake_closed / Cam Carer",
          "intake_reopened / Cam Carer",
        ]);
      }));

    it.each([
      { state: "sent", was_sent: true },
      { state: "delivered", was_sent: true },
      { state: "failed", was_sent: false },
      { state: "stored", was_sent: false },
    ])("tells whether a reply left Support: $state", ({ state, was_sent }) =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);
        await db.query(
          "update public.support_messages set delivery_state = $3 where tenant_id = $1 and id = $2 || '-reply'",
          [tenant, conversation, state],
        );
        await transfer(conversation);
        await expect(messages(await onlyIntake())).resolves.toMatchObject([
          { kind: "received", was_sent: null },
          { kind: "reply", was_sent },
          { kind: "note", was_sent: null },
        ]);
      }),
    );

    it("says nothing about files while Support had not looked for them", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation, inbound } = await seedConversation(db, tenant);
        await db.query(
          `update public.email_inbound_messages
              set attachment_retrieval_status = 'none', attachments_retrieved_at = null, attachment_count = 0
            where id = $1`,
          [inbound],
        );
        await transfer(conversation);
        await expect(messages(await onlyIntake())).resolves.toMatchObject([
          { message_no: 1, file_count: null },
          { message_no: 2, file_count: 1 },
          { message_no: 3, file_count: 0 },
        ]);
      }));

    it.each(["failed", "available", "none"])(
      "preserves a claimed attachment retry across handover when a stale worker says %s",
      (stale) =>
        tx(async (tenant) => {
          await receiver("CARER");
          const { inbound, conversation } = await deliver(db, tenant);

          const record = (status: string, attempt: number, count: number) =>
            work(db, "inbound_email_record_attachments", [
              tenant,
              inbound,
              status,
              attempt,
              count,
              status.endsWith("failed") ? "provider_timeout" : null,
            ]);

          await expect(
            record("unless_retrying:failed", 1, 0),
          ).resolves.toMatchObject({
            r: { status: "failed", updated: true },
          });
          await expect(
            ok("ADMIN", "support_request_inbound_retry", [
              tenant,
              inbound,
              "attachments",
            ]),
          ).resolves.toMatchObject({ status: "retry_dispatched" });
          await expect(transfer(readText(conversation))).resolves.toMatchObject(
            {
              code: null,
              r: TRANSFERRED,
            },
          );
          const intake = await onlyIntake();
          const before = await seenBy("AGENT");
          await expect(
            record(`unless_retrying:${stale}`, 2, 9),
          ).resolves.toMatchObject({
            r: { status: stale, updated: false },
          });
          await expect(messages(intake)).resolves.toMatchObject([
            { file_count: null },
          ]);
          await expect(record("available", 2, 3)).resolves.toMatchObject({
            r: { status: "available", updated: true },
          });
          await expect(record("available", 2, 7)).resolves.toMatchObject({
            r: { status: "available", updated: false },
          });
          await expect(messages(intake)).resolves.toMatchObject([
            { file_count: 3 },
          ]);
          await expect(seenBy("AGENT")).resolves.toEqual(before);
        }),
    );

    describe("routing failures across handover", () => {
      const mail = { answers: FIRST_MAIL, subject: "A different subject" };

      async function dispatch(tenant: string, inbound: string, key: string) {
        const { rows } = await db.query(
          `with request as (
             insert into public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key,
                status, dispatch_attempts, created_at, dispatched_at)
             values ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
                     $2, $3, 'dispatched', 1, statement_timestamp(), statement_timestamp())
             returning id, created_at, dispatched_at
           )
           update public.email_inbound_messages m set initial_dispatch_request_id = request.id
             from request where m.tenant_id = $1 and m.id = $2::uuid and m.initial_dispatch_request_id is null
           returning request.id, request.created_at, request.dispatched_at`,
          [tenant, inbound, key],
        );

        const request = readRow(rows[0]);

        return {
          dispatch_request_id: readText(request.id),
          product_area: "email",
          workflow_name: "email/inbound-email.process.requested",
          subject_type: "email_inbound_message",
          subject_id: inbound,
          attempts: 1,
          created_at: request.created_at,
          dispatched_at: request.dispatched_at,
        };
      }

      async function support(tenant: string) {
        await actAs(db, id, "AGENT");

        const { rows } = await db.query(
          `select count(*)::int as total, coalesce(jsonb_agg(c order by c.id), '[]') as items
             from public.support_conversations c where tenant_id = $1`,
          [tenant],
        );

        await clearCaller(db);

        return readRows(rows);
      }

      async function prepareReply(tenant: string) {
        await receiver("CARER");
        const before = await support(tenant);

        const { conversation } = await deliver(db, tenant, {
          messageId: FIRST_MAIL,
          subject: SUBJECT,
          text: `${SECRET} first`,
        });

        await expect(support(tenant)).resolves.toMatchObject([
          { total: 1, items: [{ id: conversation }] },
        ]);
        const inbound = await receive(db, tenant, mail);

        const original = await dispatch(
          tenant,
          inbound,
          `inbound-email-row/${inbound}`,
        );

        await expect(
          readBody(db, tenant, inbound, mail),
        ).resolves.toMatchObject({ r: { status: "available", updated: true } });

        return {
          before,
          conversation: readText(conversation),
          inbound,
          original,
        };
      }

      async function failedReply(tenant: string, status = "dispatched") {
        const { before, conversation, inbound, original } =
          await prepareReply(tenant);

        if (status !== "dispatched") {
          await db.query(
            "update public.workflow_dispatch_requests set status = $2, dispatched_at = null where id = $1",
            [original.dispatch_request_id, status],
          );
        }

        await expect(
          work(db, "inbound_email_record_routing_failure", [
            tenant,
            inbound,
            original.dispatch_request_id,
          ]),
        ).resolves.toMatchObject({ code: null, r: { outcome: "recorded" } });

        const audit = await db.query(
          `select verb, metadata ->> 'dispatchRequestId' as dispatch
             from public.support_audit_log where tenant_id = $1 and metadata ->> 'inboundEmailId' = $2`,
          [tenant, inbound],
        );

        expect(audit.rows).toEqual([
          {
            verb: "inbound_routing_failed",
            dispatch: original.dispatch_request_id,
          },
        ]);

        return {
          before,
          conversation: readText(conversation),
          inbound,
          failed: {
            ...original,
            state: "failed",
            last_error_code: "inbound_routing_failed",
          },
        };
      }

      async function afterHandover(
        tenant: string,
        reply: Pick<
          Awaited<ReturnType<typeof prepareReply>>,
          "before" | "conversation"
        >,
        messageCount = 2,
      ) {
        await expect(transfer(reply.conversation)).resolves.toMatchObject({
          code: null,
          r: TRANSFERRED,
        });
        const sealed = await messages(await onlyIntake());
        expect(sealed).toHaveLength(messageCount);
        expect(sealed.map((message) => message.text)).toEqual(
          expect.arrayContaining([`${SECRET} first`, `${SECRET} again`]),
        );
        await expect(support(tenant)).resolves.toEqual(reply.before);

        const audit = await db.query(
          "select verb from public.support_audit_log where tenant_id = $1",
          [tenant],
        );

        expect(audit.rows).toEqual([]);
        await actAs(db, id, "ADMIN");

        const { rows } = await db.query(
          "select * from public.admin_workflow_run_summaries() order by created_at",
        );

        await clearCaller(db);

        return readRows(rows);
      }

      it("keeps separate Care intakes out of workflow summaries without displacing visible work", () =>
        tx(async (tenant) => {
          await handedOver(tenant);

          const ordinary = await receive(db, tenant, {
            subject: "Conference dates",
          });

          await dispatch(tenant, ordinary, `inbound-email-row/${ordinary}`);
          const held = await receive(db, tenant);
          await readBody(db, tenant, held, {});
          await db.query(
            `insert into public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key,
                status, dispatch_attempts, created_at, dispatched_at)
             select $1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
                    $2, 'retry/' || $2 || '/' || n, 'dispatched', 1, statement_timestamp(), statement_timestamp()
               from generate_series(1, 50) n`,
            [tenant, held],
          );

          for (const who of ["AGENT", "ADMIN"] as const) {
            await actAs(db, id, who);

            const { rows } = await db.query(
              "select subject_id from public.admin_workflow_run_summaries()",
            );

            await clearCaller(db);
            expect.soft(rows).toEqual([{ subject_id: ordinary }]);
          }
        }));

      it("does not offer an ordinary retry of mail sent to Care", () =>
        tx(async (tenant) => {
          await handedOver(tenant);
          const inbound = await receive(db, tenant);

          const original = await dispatch(
            tenant,
            inbound,
            `inbound-email-row/${inbound}`,
          );

          await readBody(db, tenant, inbound, {});

          const routing = await ok("AGENT", "support_retry_inbound_routing", [
            tenant,
            inbound,
            original.dispatch_request_id,
          ]);

          expect.soft(routing).toEqual({ status: "not_found" });

          for (const part of ["body", "attachments"]) {
            const answer = await ok("ADMIN", "support_request_inbound_retry", [
              tenant,
              inbound,
              part,
            ]);

            expect.soft(answer).toEqual({ status: "not_found" });
          }

          const { rows } = await db.query(
            "select id from public.workflow_dispatch_requests where tenant_id=$1 and subject_id=$2",
            [tenant, inbound],
          );

          expect(rows).toEqual([{ id: original.dispatch_request_id }]);
        }));

      it.each(["ordinary", "separate"])(
        "keeps earlier retry history private until the routing evidence is available (%s)",
        (kind) =>
          tx(async (tenant) => {
            await handedOver(tenant);

            const received =
              kind === "ordinary" ? { subject: "Travel dates" } : {};

            const inbound = await receive(db, tenant, received);

            const retry = await ok("ADMIN", "support_request_inbound_retry", [
              tenant,
              inbound,
              "attachments",
            ]);

            expect(retry.status).toBe("retry_dispatched");

            const history = async () => {
              await actAs(db, id, "AGENT");

              const { rows } = await db.query(
                "select verb from public.support_audit_log where tenant_id = $1 and metadata->>'inboundEmailId' = $2",
                [tenant, inbound],
              );

              await clearCaller(db);

              return readRows(rows);
            };

            await expect(history()).resolves.toEqual([]);
            await readBody(db, tenant, inbound, received);
            await expect(history()).resolves.toEqual(
              kind === "ordinary" ? [{ verb: "inbound_retry_requested" }] : [],
            );
          }),
      );

      it.each(["pending", "failed"])(
        "keeps exhausted routing failed when the ledger is %s during handover",
        (status) =>
          tx(async (tenant) => {
            const reply = await failedReply(tenant, status);
            await expect(afterHandover(tenant, reply)).resolves.toMatchObject([
              {
                dispatch_request_id: reply.failed.dispatch_request_id,
                state: "failed",
                last_error_code: "inbound_routing_failed",
              },
            ]);
          }),
      );

      it("preserves a legacy attachment routing failure across the dispatch upgrade and handover", () =>
        tx(async (tenant) => {
          const reply = await prepareReply(tenant);
          const { inbound, original } = reply;

          await db.query(
            "update public.workflow_dispatch_requests set created_at = now() - interval '1 minute' where id = $1",
            [original.dispatch_request_id],
          );
          await expect(
            work(db, "inbound_email_record_attachments", [
              tenant,
              inbound,
              "unless_retrying:failed",
              1,
              0,
              "provider_timeout",
            ]),
          ).resolves.toMatchObject({ r: { updated: true } });

          const retry = await ok("ADMIN", "support_request_inbound_retry", [
            tenant,
            inbound,
            "attachments",
          ]);

          expect(retry).toMatchObject({ status: "retry_dispatched" });
          const dispatchId = readText(readColumn(retry.request, "id"));
          await db.query(
            "update public.workflow_dispatch_requests set status = 'dispatched', dispatched_at = now(), dispatch_attempts = 1 where id = $1",
            [dispatchId],
          );
          await expect(
            work(db, "inbound_email_record_attachments", [
              tenant,
              inbound,
              "available",
              2,
              3,
              null,
            ]),
          ).resolves.toMatchObject({ r: { updated: true } });

          const captured = await db.query(
            "select outcome from private.workflow_mail_outcomes where tenant_id=$1 and dispatch_id=$2",
            [tenant, dispatchId],
          );

          expect(captured.rows).toEqual([{ outcome: "attachments_retrieved" }]);

          const failRouting = () =>
            work(db, "inbound_email_record_routing_failure", [
              tenant,
              inbound,
              dispatchId,
            ]);

          await expect(failRouting()).resolves.toMatchObject({
            code: null,
            r: { outcome: "unchanged" },
          });
          await rollBackDispatch(db);
          await expect(failRouting()).resolves.toMatchObject({
            code: null,
            r: { outcome: "recorded" },
          });
          await reapplyDispatch(db);

          const rows = await afterHandover(tenant, reply);

          expect(
            rows.find((row) => row.dispatch_request_id === dispatchId),
          ).toMatchObject({
            state: "failed",
            last_error_code: "inbound_routing_failed",
          });
        }));

      it("keeps the recorded delivery when handover precedes the bridge write", () =>
        tx(async (tenant) => {
          const reply = await failedReply(tenant);
          const { inbound, failed } = reply;

          const routed = await routeMail(
            db,
            tenant,
            inbound,
            mail,
            failed.dispatch_request_id,
          );

          const message = readText(readColumn(routed.r, "message_id"));

          const delivery = await db.query(
            `select i.support_message_id as link, i.routing_failure_dispatch_id as failed,
               a.metadata, m.id as delivered
             from public.email_inbound_messages i
             join public.support_messages m on m.tenant_id=i.tenant_id and m.inbound_email_id=i.id
             join public.support_audit_log a on a.tenant_id=i.tenant_id
              and a.metadata ->> 'inboundEmailId' = i.id::text and a.verb='inbound_routing_settled'
             where i.tenant_id=$1 and i.id=$2`,
            [tenant, inbound],
          );

          expect(delivery.rows).toEqual([
            {
              link: null,
              failed: failed.dispatch_request_id,
              delivered: message,
              metadata: {
                outcome: "completed",
                inboundEmailId: inbound,
                dispatchRequestId: failed.dispatch_request_id,
                supportMessageId: message,
              },
            },
          ]);
          await expect(afterHandover(tenant, reply)).resolves.toEqual([
            { ...failed, state: "completed", last_error_code: null },
          ]);
        }));

      it("keeps an exhausted dispatch failed when an unrouted reply is sealed", () =>
        tx(async (tenant) => {
          const reply = await failedReply(tenant);
          await expect(afterHandover(tenant, reply)).resolves.toEqual([
            reply.failed,
          ]);
        }));

      it.each(
        [
          "missing",
          "different message",
          "matching",
          "conflicting",
          "different run subject",
          "older duplicate",
        ].flatMap((proof) =>
          [true, false].map((linked) => ({ proof, linked })),
        ),
      )(
        "uses only a receipt for this delivery with $proof evidence (message linked: $linked)",
        ({ proof, linked }) =>
          tx(async (tenant) => {
            const reply = await failedReply(tenant);
            const { inbound, conversation, failed } = reply;
            const routed = await routeMail(db, tenant, inbound, mail);
            const message = readColumn(routed.r, "message_id");

            if (linked) {
              await work(db, "inbound_email_link_support_message", [
                tenant,
                inbound,
                conversation,
                message,
              ]);
            }

            const link = await db.query(
              "select support_message_id from public.email_inbound_messages where tenant_id = $1 and id = $2",
              [tenant, inbound],
            );

            expect(link.rows).toEqual([
              { support_message_id: linked ? message : null },
            ]);

            const receipt = (dispatchId: string) =>
              db.query(
                `insert into public.support_audit_log (tenant_id, verb, body, metadata)
                 values ($1, 'inbound_routing_settled', 'Delivered inbound email to Support.', $2)`,
                [
                  tenant,
                  {
                    dispatchRequestId: dispatchId,
                    inboundEmailId: inbound,
                    outcome: "completed",
                    supportMessageId:
                      proof === "different message" ? randomUUID() : message,
                  },
                ],
              );

            if (proof === "older duplicate") {
              await db.query(
                `insert into public.support_messages
                   (tenant_id, id, conversation_id, type, direction, author, body, inbound_email_id, created_at)
                 select tenant_id, $3, conversation_id, type, direction, author, body,
                        inbound_email_id, created_at - interval '1 minute'
                   from public.support_messages where tenant_id=$1 and id=$2`,
                [tenant, message, randomUUID()],
              );
            }

            if (proof !== "missing" && proof !== "different run subject") {
              await receipt(failed.dispatch_request_id);
            }

            if (proof === "conflicting" || proof === "different run subject") {
              const other = randomUUID();
              await db.query(
                `insert into public.workflow_dispatch_requests
                   (tenant_id, id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status)
                 values ($1,$2,'email','email/inbound-email.process.requested','email_inbound_message',$3,$4,'dispatched')`,
                [
                  tenant,
                  other,
                  proof === "conflicting" ? inbound : randomUUID(),
                  `another-run/${other}`,
                ],
              );
              await receipt(other);
            }

            const recovered =
              proof === "matching" || proof === "older duplicate";

            const rows = await afterHandover(
              tenant,
              reply,
              proof === "older duplicate" ? 3 : 2,
            );

            expect(
              rows.find(
                (row) => row.dispatch_request_id === failed.dispatch_request_id,
              ),
            ).toEqual({
              ...failed,
              state: recovered ? "completed" : "processing",
              last_error_code: recovered ? null : "inbound_routing_unconfirmed",
            });
          }),
      );

      it("keeps the earlier failure separate from a successful routing retry", () =>
        tx(async (tenant) => {
          const reply = await failedReply(tenant);
          const { inbound, conversation, failed } = reply;
          await expect(
            ok("ADMIN", "support_retry_inbound_routing", [
              tenant,
              inbound,
              failed.dispatch_request_id,
            ]),
          ).resolves.toEqual({ status: "queued_for_recovery" });

          const retry = await dispatch(
            tenant,
            inbound,
            `inbound-email-resume/${inbound}/1`,
          );

          const routed = await routeMail(db, tenant, inbound, mail);
          expect(routed.r).toMatchObject({
            outcome: "routed",
            conversation_id: conversation,
          });
          await expect(
            work(db, "inbound_email_link_support_message", [
              tenant,
              inbound,
              conversation,
              readColumn(routed.r, "message_id"),
            ]),
          ).resolves.toMatchObject({ r: { linked: true } });
          await expect(afterHandover(tenant, reply)).resolves.toEqual([
            failed,
            { ...retry, state: "completed", last_error_code: null },
          ]);
        }));
    });

    it("keeps a new reply marked until its page is read, and refuses to close before that", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        await deliver(db, tenant, { answers: OUR_REPLY });
        await ok("CARER", "sealed_care_intake", [intake, 4]);
        await expect(intakes("CARER")).resolves.toMatchObject({
          items: [{ id: intake, new_reply: true }],
        });
        await expect(
          call("CARER", "set_sealed_care_intake_closed", [intake, true]),
        ).resolves.toMatchObject({
          code: "55000",
          hint: "SEALED_CARE_INTAKE_NEW_REPLY",
        });
        await expect(intakes("CARER")).resolves.toMatchObject({
          items: [{ id: intake, new_reply: true, closed_at: null }],
        });
        await ok("CARER", "sealed_care_intake", [intake, null]);
        await expect(
          ok("CARER", "set_sealed_care_intake_closed", [intake, true]),
        ).resolves.toEqual({ changed: true });
      }));

    it.each<{ name: string; mail: Mail }>([
      { name: "answers our reply", mail: { answers: OUR_REPLY, subject: "?" } },
      {
        name: "names an older message only among its references",
        mail: { references: ["<else@x>", FIRST_MAIL], from: "else@x.test" },
      },
    ])(
      "seals a later reply that $name before Support can show it",
      ({ mail }) =>
        tx(async (tenant) => {
          const { intake } = await handedOver(tenant);
          const before = await seenBy("AGENT");
          await ok("CARER", "set_sealed_care_intake_closed", [intake, true]);
          await ok("CARER", "set_sealed_care_intake_closed", [intake, false]);
          const inbound = await receive(db, tenant, mail);
          await expect(
            readBody(db, tenant, inbound, mail),
          ).resolves.toMatchObject({
            r: { status: "available", updated: true },
          });
          await expect(placesThatSay(SECRET)).resolves.toEqual([]);
          await expect(
            work(db, "inbound_email_record_attachments", [
              tenant,
              inbound,
              "unless_retrying:available",
              1,
              3,
              null,
            ]),
          ).resolves.toMatchObject({
            r: { status: "available", updated: true },
          });
          await expect(
            readBody(db, tenant, inbound, { text: `${SECRET} twice` }),
          ).resolves.toMatchObject({ r: { updated: true } });
          await expect(
            routeMail(db, tenant, inbound, mail),
          ).resolves.toMatchObject({
            r: { outcome: "routed", created: false },
          });
          await expect(
            work(db, "inbound_email_ensure_routing_review", [
              tenant,
              inbound,
              "no_route",
              [],
            ]),
          ).resolves.toMatchObject({ r: { created: false } });
          await expect(placesThatSay(SECRET)).resolves.toEqual([]);
          await expect(seenBy("AGENT")).resolves.toEqual(before);

          const { items } = await intakes("CARER");
          expect(items).toMatchObject([{ id: intake, new_reply: true }]);
          const sealed = await messages(intake);
          expect(sealed).toHaveLength(4);
          expect(sealed[3]).toMatchObject({
            message_no: 4,
            kind: "received",
            text: `${SECRET} again`,
            arrived_after: true,
            file_count: 3,
          });
          await expect(intakes("CARER")).resolves.toMatchObject({
            items: [{ new_reply: false }],
          });
        }),
    );

    it("lets a closed intake wait again when an answer comes, and leaves other mail to Support", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        await ok("CARER", "set_sealed_care_intake_closed", [intake, true]);

        const elsewhere = [
          { from: "someone.else@x.test" },
          { subject: "A question about my gift" },
          { subject: "Re:" },
          {},
        ];

        for (const mail of elsewhere) {
          const { conversation } = await deliver(db, tenant, mail);
          expect(conversation).toMatch(/^conv-/);
        }

        await expect(intakes("CARER")).resolves.toMatchObject({ items: [] });
        await deliver(db, tenant, { answers: FIRST_MAIL });
        await expect(intakes("CARER")).resolves.toMatchObject({
          items: [{ id: intake, new_reply: true, closed_at: null }],
        });
      }));

    it("leaves an answer that names an ordinary thread and has a different subject in Support", () =>
      tx(async (tenant) => {
        await handedOver(tenant);

        const other = await deliver(db, tenant, {
          subject: "Travel dates",
          messageId: "<travel@field.example.test>",
        });

        const answer = await deliver(db, tenant, {
          answers: "<travel@field.example.test>",
          subject: "Re: Travel dates",
        });

        expect(answer.conversation).toBe(other.conversation);
      }));

    async function expectPlace(
      tenant: string,
      inbound: string,
      expected: "support" | "review" | "failed" | "care",
    ) {
      const { rows } = await db.query(
        `select i.id, to_jsonb(i)->>'source' as source, i.transferred_by, i.conversation_id
           from private.sealed_care_intake_messages m
           join private.sealed_care_intakes i on i.tenant_id=m.tenant_id and i.id=m.intake_id
          where m.tenant_id=$1 and m.inbound_email_id=$2`,
        [tenant, inbound],
      );

      await db.query("savepoint read_place");
      await actAs(db, id, "AGENT");

      const visible = await db.query(
        `select
           (select count(*)::int from public.support_messages where tenant_id=$1 and inbound_email_id=$2) as messages,
           (select count(*)::int from public.support_inbound_routing_reviews where tenant_id=$1 and inbound_email_id=$2 and status='pending') as reviews,
           (select count(*)::int from public.email_inbound_messages where tenant_id=$1 and id=$2) as anchors`,
        [tenant, inbound],
      );

      await db.query("rollback to savepoint read_place");
      expect(visible.rows).toEqual([
        {
          messages: Number(expected === "support"),
          reviews: Number(expected === "review"),
          anchors: Number(expected !== "care"),
        },
      ]);
      expect(rows).toHaveLength(Number(expected === "care"));

      if (expected !== "care") {
        return null;
      }

      const entry = readRow(rows[0]);
      const intake = readText(entry.id);
      expect((await intakes("CARER")).items.map((item) => item.id)).toContain(
        intake,
      );
      await expect(open("AGENT", intake)).resolves.toMatchObject({
        code: "42501",
      });

      return entry;
    }

    async function expectSeparate(tenant: string, inbound: string) {
      const entry = await expectPlace(tenant, inbound, "care");
      expect(entry).toMatchObject({
        source: "email",
        transferred_by: null,
        conversation_id: null,
      });
      const intake = readText(entry?.id);
      const detail = await ok("CARER", "sealed_care_intake", [intake, null]);
      expect(detail).toMatchObject({
        source: "email",
        transferred_by_name: null,
      });
      expect(detail.messages).toHaveLength(1);

      return intake;
    }

    const failBody = (tenant: string, inbound: string) =>
      work(db, "inbound_email_record_body", [
        tenant,
        inbound,
        "failed",
        null,
        null,
        null,
        null,
        null,
        null,
        "unavailable",
      ]);

    it.each([false, true])(
      "routes a reply to an outside receipt to Support with an unrelated handover present = %s",
      (unrelated) =>
        tx(async (tenant) => {
          if (unrelated) {
            await handedOver(tenant);
          }

          const mail = {
            from: "another@outside.example.test",
            answers: "<receipt@outside.example.test>",
            subject: "Re: Receipt",
          };

          const inbound = await receive(db, tenant, mail);
          await readBody(db, tenant, inbound, mail);
          await expect(
            routeMail(db, tenant, inbound, mail),
          ).resolves.toMatchObject({
            code: null,
            r: { outcome: "routed", created: true },
          });
          await expectPlace(tenant, inbound, "support");
        }),
    );

    async function verifyTransfer(conversation: string) {
      await expect(transfer(conversation)).resolves.toMatchObject({
        code: null,
        r: TRANSFERRED,
      });
    }

    async function checkAddress(
      tenant: string,
      inbound: string,
      reason: string,
      created: boolean,
    ) {
      await expect(
        work(db, "inbound_email_ensure_routing_review", [
          tenant,
          inbound,
          reason,
          reason === "no_route" ? [] : ["inbox", "travel"],
        ]),
      ).resolves.toMatchObject({ code: null, r: { created } });
    }

    type Delivery = {
      inbound: string;
      mail: Mail;
      place: "support" | "thread" | "separate";
      reason: string;
    };

    async function checkDelivery(
      tenant: string,
      conversation: string,
      { inbound, mail, place, reason }: Delivery,
    ) {
      if (place === "support" && reason !== "inbox") {
        await expectPlace(tenant, inbound, "review");

        return;
      }

      const target = place === "support" ? "support" : "care";

      const routing =
        place === "support"
          ? { created: true }
          : { created: false, conversation_id: "withdrawn" };

      await expect(routeMail(db, tenant, inbound, mail)).resolves.toMatchObject(
        { code: null, r: { outcome: "routed", ...routing } },
      );

      const record = await expectPlace(tenant, inbound, target);

      if (place === "support") {
        return;
      }

      const attached = place === "thread";

      expect(record).toMatchObject({
        conversation_id: attached ? conversation : null,
        source: attached ? "support" : "email",
      });

      const intake = attached
        ? readText(record?.id)
        : await expectSeparate(tenant, inbound);

      expect((await messages(intake)).map((message) => message.text)).toContain(
        `${SECRET} again`,
      );
    }

    async function checkSenderWhileFetching(
      privateMail: string,
      ordinary: string,
    ) {
      for (const status of ["pending", "processing"]) {
        await db.query(
          "update public.email_inbound_messages set body_retrieval_status=$1 where id=any($2::uuid[])",
          [status, [privateMail, ordinary]],
        );
        await actAs(db, id, "AGENT");

        const found = await db.query(
          "select id,from_email from public.email_inbound_messages where id=any($1::uuid[])",
          [[privateMail, ordinary]],
        );

        const pending =
          "select id from authz.staff_pending_support_mail() as id where id=any($1::uuid[])";

        const ids = [[privateMail, ordinary]];
        const allowed = await db.query(pending, ids);
        await clearCaller(db);
        await actAs(db, id, "BRAVO");
        const otherTenant = await db.query(pending, ids);
        await clearCaller(db);

        expect(found.rows).toEqual([
          { id: ordinary, from_email: "other@outside.example.test" },
        ]);
        expect(allowed.rows).toEqual([{ id: ordinary }]);
        expect(otherTenant.rows).toEqual([]);
      }
    }

    it.each(["before", "after"])(
      "leaves each address and thread decision readable in just one place with the body fetched %s handover",
      (arrival) =>
        tx(async (tenant) => {
          await receiver("CARER");
          const { conversation } = await seedConversation(db, tenant);
          const other = "<ordinary@outside.example.test>";
          await deliver(db, tenant, {
            subject: "Travel dates",
            messageId: other,
          });
          await db.query(
            `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'travel', 'Travel', 'travel@org.example.test', 'travel@org.example.test', 'Travel', false)`,
            [tenant],
          );

          if (arrival === "after") {
            await verifyTransfer(conversation);
          }

          const decisions = [
            { mail: { references: [FIRST_MAIL, OUR_REPLY] }, place: "thread" },
            {
              mail: { answers: OUR_REPLY, references: [other] },
              place: "separate",
            },
            { mail: { answers: `${FIRST_MAIL}${other}` }, place: "separate" },
            {
              mail: {
                from: `Wren <${SENDER}>`,
                subject: `Re: FWD: ${SUBJECT}`,
              },
              place: "separate",
            },
            {
              mail: {
                answers: "<unknown@outside.example.test>",
                subject: "Changed subject",
              },
              place: "separate",
            },
            {
              mail: {
                answers: "<unknown@outside.example.test>",
                references: [other],
                subject: "Travel dates",
              },
              place: "separate",
            },
            {
              mail: {
                answers: FIRST_MAIL,
                references: ["<unknown@outside.example.test>"],
              },
              place: "thread",
            },
            { mail: { subject: "New request" }, place: "support" },
            {
              mail: {
                from: "someone@outside.example.test",
                answers: "<receipt@outside.example.test>",
              },
              place: "support",
            },
          ] as const;

          const received: Delivery[] = [];

          for (const { mail, place } of decisions) {
            for (const reason of ["inbox", "no_route", "ambiguous"] as const) {
              const envelope: Mail = {
                ...mail,
                references: "references" in mail ? [...mail.references] : [],
              };

              const inbound = await receive(db, tenant, envelope);
              received.push({ inbound, mail: envelope, place, reason });

              const addresses = {
                inbox: ["help@org.example.test"],
                no_route: ["unknown@org.example.test"],
                ambiguous: ["help@org.example.test", "travel@org.example.test"],
              }[reason];

              await db.query(
                "update public.email_inbound_messages set to_recipients=$2 where id=$1",
                [inbound, addresses],
              );
              await expect(
                readBody(db, tenant, inbound, envelope),
              ).resolves.toMatchObject({ code: null, r: { updated: true } });

              if (reason !== "inbox") {
                await checkAddress(
                  tenant,
                  inbound,
                  reason,
                  arrival === "before" || place === "support",
                );
              }
            }
          }

          if (arrival === "before") {
            await verifyTransfer(conversation);
          }

          for (const delivery of received) {
            await checkDelivery(tenant, conversation, delivery);
          }
        }),
    );

    it.each(["empty", "transport", "available"] as const)(
      "keeps a new writer's reply to a closed intake private after empty text, then %s",
      (last) =>
        tx(async (tenant) => {
          const { intake } = await handedOver(tenant);
          await ok("CARER", "set_sealed_care_intake_closed", [intake, true]);
          const from = "new-writer@outside.example.test";
          const inbound = await receive(db, tenant, { from });

          const ordinary = await receive(db, tenant, {
            from: "other@outside.example.test",
          });

          const messageId = "<no-text@outside.example.test>";

          const attempt = (empty: boolean) =>
            work(db, "inbound_email_record_body", [
              tenant,
              inbound,
              "attempt_failed",
              empty ? 1 : 2,
              null,
              null,
              empty ? messageId : null,
              empty && last !== "transport" ? FIRST_MAIL : null,
              empty && last === "transport" ? [OUR_REPLY] : null,
              empty ? "provider returned empty body" : "unavailable",
            ]);

          const attempts =
            last === "transport" ? ["empty", "transport"] : ["empty"];

          for (const response of attempts) {
            await expect(attempt(response === "empty")).resolves.toMatchObject({
              code: null,
              r: { updated: true },
            });
            await checkSenderWhileFetching(inbound, ordinary);
          }

          const finish =
            last === "available"
              ? readBody(db, tenant, inbound, {
                  from,
                  messageId,
                  answers: FIRST_MAIL,
                  text: "Text arrived",
                })
              : failBody(tenant, inbound);

          await expect(finish).resolves.toMatchObject({
            code: null,
            r: { updated: true },
          });
          await failBody(tenant, inbound);
          await expect(
            expectPlace(tenant, inbound, "care"),
          ).resolves.toMatchObject({ id: intake });
          await expect(intakes("CARER")).resolves.toMatchObject({
            items: [{ id: intake, new_reply: true, closed_at: null }],
          });

          const expectedText = {
            empty: "This email contained no text.",
            transport: "The message text could not be fetched.",
            available: "Text arrived",
          };

          expect((await messages(intake)).at(-1)).toMatchObject({
            text: expectedText[last],
          });
          const next = await deliver(db, tenant, { from, answers: messageId });
          await expect(
            expectPlace(tenant, next.inbound, "care"),
          ).resolves.toMatchObject({ id: intake });
        }),
    );

    it.each(["before", "after"])(
      "protects a known sender during retrieval and makes a failed fetch readable %s handover",
      (order) =>
        tx(async (tenant) => {
          await receiver("CARER");
          const { conversation } = await seedConversation(db, tenant);

          if (order === "after") {
            await verifyTransfer(conversation);
          }

          const privateMail = await receive(db, tenant, {
            subject: "A new subject",
          });

          const ordinary = await receive(db, tenant, {
            from: "other@outside.example.test",
          });

          if (order === "after") {
            await checkSenderWhileFetching(privateMail, ordinary);
          }

          await expect(failBody(tenant, privateMail)).resolves.toMatchObject({
            code: null,
            r: { updated: true },
          });
          await expect(failBody(tenant, ordinary)).resolves.toMatchObject({
            code: null,
            r: { updated: true },
          });

          if (order === "before") {
            await verifyTransfer(conversation);
          }

          await expectPlace(tenant, ordinary, "failed");
          const intake = await expectSeparate(tenant, privateMail);
          await expect(messages(intake)).resolves.toMatchObject([
            { text: "The message text could not be fetched." },
          ]);
        }),
    );

    it("keeps independent same-subject mail out of the intake when the worker finishes first", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);
        const separate = await deliver(db, tenant);

        expect(separate.outcome).toBe("routed");
        expect.soft(separate.conversation).not.toBe(conversation);
        await transfer(conversation);
        await expect(messages(await onlyIntake())).resolves.toHaveLength(3);

        const retained = await db.query(
          "select conversation_id from public.support_messages where tenant_id = $1 and inbound_email_id = $2",
          [tenant, separate.inbound],
        );

        expect(retained.rows).toEqual([
          { conversation_id: separate.conversation },
        ]);
      }));

    it("cannot choose between ordinary threads just before one is handed over", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);
        const other = "<travel@field.example.test>";
        await deliver(db, tenant, {
          subject: "Travel dates",
          messageId: other,
        });
        const mail = { answers: other, references: [FIRST_MAIL] };
        const inbound = await receive(db, tenant, mail);
        await readBody(db, tenant, inbound, mail);
        await expect(
          routeMail(db, tenant, inbound, mail),
        ).resolves.toMatchObject({
          code: null,
          r: { outcome: "routed", created: true },
        });
        await transfer(conversation);
        await expectPlace(tenant, inbound, "support");
        await expect(messages(await onlyIntake())).resolves.toHaveLength(3);

        const result = await db.query(
          "select email_headers->>'inReplyTo' as parent, email_headers->'references' as refs from public.support_messages where tenant_id=$1 and inbound_email_id=$2",
          [tenant, inbound],
        );

        expect(result.rows).toEqual([{ parent: other, refs: [FIRST_MAIL] }]);
      }));

    it("opens a new conversation for an ordinary reply when the selected route names another inbox", () =>
      tx(async (tenant) => {
        const { conversation } = await seedConversation(db, tenant);
        await db.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'travel', 'Travel', 'travel@org.example.test', 'travel@org.example.test', 'Travel', false)`,
          [tenant],
        );
        await db.query(
          "update public.support_conversations set inbox_id = 'travel' where tenant_id = $1 and id = $2",
          [tenant, conversation],
        );
        const mail = { answers: OUR_REPLY };
        const inbound = await receive(db, tenant, mail);
        await readBody(db, tenant, inbound, mail);
        await expect(
          routeMail(db, tenant, inbound, mail),
        ).resolves.toMatchObject({
          code: null,
          r: { outcome: "routed", created: true },
        });
        await expectPlace(tenant, inbound, "support");
      }));

    it("accepts multiple matching references to a single ordinary thread before transfer", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);

        const next = await deliver(db, tenant, {
          answers: OUR_REPLY,
          references: [FIRST_MAIL, OUR_REPLY],
          subject: "New subject",
        });

        expect(next.conversation).toBe(conversation);
        await transfer(conversation);
        await expect(messages(await onlyIntake())).resolves.toHaveLength(4);
      }));

    it.each(["direct", "matching address"])(
      "keeps a separate intake out of Support when someone saves a route (%s)",
      (via) =>
        tx(async (tenant) => {
          await handedOver(tenant);
          const held = await receive(db, tenant);
          await readBody(db, tenant, held, {});

          const hold = (mail: string) =>
            work(db, "inbound_email_ensure_routing_review", [
              tenant,
              mail,
              "no_route",
              [],
            ]);

          await expect(hold(held)).resolves.toMatchObject({
            r: { created: false },
          });

          const save = (mail: string) =>
            call("AGENT", "support_save_inbound_route_and_resume", [
              tenant,
              mail,
              "inbox",
              "recipient",
              "help@org.example.test",
              false,
            ]);

          const ordinary = { subject: "Directions to the office" };
          const other = await receive(db, tenant, ordinary);
          await readBody(db, tenant, other, ordinary);
          await hold(other);

          const expected =
            via === "direct"
              ? { code: "P0002" }
              : {
                  code: null,
                  r: { status: "saved", resumed_pending_reviews: 0 },
                };

          await expect(
            save(via === "direct" ? held : other),
          ).resolves.toMatchObject(expected);
          await expectSeparate(tenant, held);

          const dispatch = await db.query(
            "select 1 from public.workflow_dispatch_requests where tenant_id = $1 and subject_id = $2",
            [tenant, held],
          );

          expect(dispatch.rows).toEqual([]);
        }),
    );

    it("withdraws reply evidence with the rest of the received mail", () =>
      tx(async (tenant) => {
        await handedOver(tenant);
        const inbound = await receive(db, tenant, { answers: FIRST_MAIL });

        await work(db, "inbound_email_record_body", [
          tenant,
          inbound,
          "automatic:available",
          1,
          "Away",
          null,
          null,
          FIRST_MAIL,
          [],
          null,
        ]);

        const { rows } = await db.query(
          "select withdrawn_at is not null as withdrawn, reply_kind from public.email_inbound_messages where id=$1",
          [inbound],
        );

        expect(rows).toEqual([{ withdrawn: true, reply_kind: null }]);
      }));

    it("shows ordinary mail once its body and headers have arrived", () =>
      tx(async (tenant) => {
        await handedOver(tenant);
        const mail = { subject: "Directions to the office" };
        const inbound = await receive(db, tenant, mail);
        await readBody(db, tenant, inbound, mail);
        await actAs(db, id, "AGENT");

        const visible = await db.query(
          "select from_email, subject from public.email_inbound_messages where id = $1",
          [inbound],
        );

        expect(visible.rows).toEqual([
          { from_email: SENDER, subject: mail.subject },
        ]);
      }));

    it.each(["first", "last"])(
      "keeps both messages with Care when the earlier parent arrives %s",
      (arrival) =>
        tx(async (tenant) => {
          const { intake } = await handedOver(tenant);

          const parent = {
            messageId: "<late-parent@field.example.test>",
            answers: FIRST_MAIL,
            text: "Earlier reply",
          };

          const child = {
            answers: parent.messageId,
            subject: "A different subject",
            text: "Later reply",
          };

          const save = async (mail: Mail) => {
            const inbound = await receive(db, tenant, mail);
            await expect(
              readBody(db, tenant, inbound, mail),
            ).resolves.toMatchObject({ code: null, r: { updated: true } });
            const record = await expectPlace(tenant, inbound, "care");
            await expect(
              routeMail(db, tenant, inbound, mail),
            ).resolves.toMatchObject({
              r: {
                outcome: "routed",
                created: false,
                conversation_id: "withdrawn",
              },
            });

            return { inbound, record };
          };

          const early = await save(arrival === "first" ? parent : child);
          const late = await save(arrival === "first" ? child : parent);
          const earlier = arrival === "first" ? early : late;
          const later = arrival === "first" ? late : early;
          expect(earlier.record?.id).toBe(intake);

          const laterIntake =
            arrival === "last"
              ? await expectSeparate(tenant, later.inbound)
              : intake;

          expect(later.record?.id).toBe(laterIntake);
          expect(laterIntake === intake).toBe(arrival === "first");
          expect(
            (await messages(laterIntake)).map((message) => message.text),
          ).toContain(child.text);
          const thread = await messages(intake);
          expect(thread.map((m) => m.text)).toContain(parent.text);
          expect(thread).toHaveLength(arrival === "first" ? 5 : 4);
        }),
    );

    it("keeps one separate intake on redelivery and counts it while no carer receives", () =>
      tx(async (tenant) => {
        await handedOver(tenant);
        await receiver("CARER", "CARER", false);
        const inbound = await receive(db, tenant);
        await readBody(db, tenant, inbound, {});
        await readBody(db, tenant, inbound, { text: "duplicate" });
        await expect(intakes("OUTSIDE")).resolves.toMatchObject({
          items: [],
          waiting_for_receiver: 2,
        });
        await receiver("SECOND");

        const mail = (await intakes("SECOND")).items.find(
          (item) => item.subject === `Re: ${SUBJECT}`,
        );

        const intake = readText(mail?.id);
        await expect(messages(intake, "SECOND")).resolves.toMatchObject([
          { text: `${SECRET} again` },
        ]);
        await ok("SECOND", "set_sealed_care_intake_closed", [intake, true]);
        await expect(intakes("SECOND", true)).resolves.toMatchObject({
          items: [{ id: intake }],
        });
      }));

    it("does not join or expose two sealed threads when one mail names both", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        const separate = await receive(db, tenant);
        await readBody(db, tenant, separate, {
          messageId: "<second@outside.example.test>",
        });
        const earlier = await expectSeparate(tenant, separate);
        const mixed = await receive(db, tenant);
        await readBody(db, tenant, mixed, {
          answers: FIRST_MAIL,
          references: ["<second@outside.example.test>"],
        });
        const latest = await expectSeparate(tenant, mixed);
        expect(new Set([intake, earlier, latest]).size).toBe(3);
        await expect(messages(intake)).resolves.toHaveLength(3);
        await expect(messages(earlier)).resolves.toHaveLength(1);
      }));

    it("gives a separate message to Care for a sender who wrote a later reply in the sealed conversation", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        const from = "someone@outside.example.test";
        const first = await receive(db, tenant, { from });
        await readBody(db, tenant, first, { from, answers: FIRST_MAIL });
        await expect(expectPlace(tenant, first, "care")).resolves.toMatchObject(
          { id: intake },
        );

        const next = await receive(db, tenant, {
          from,
          subject: "Unrelated subject",
        });

        await readBody(db, tenant, next, {
          from,
          answers: "<other@outside.example.test>",
        });
        await expectSeparate(tenant, next);
      }));

    it("hands over a conversation whose one received message is stored twice", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation, inbound } = await seedConversation(db, tenant);
        await db.query(
          `insert into public.support_messages (tenant_id, id, conversation_id, type, direction, author, body, inbound_email_id)
           values ($1, 'twice', $2, 'email', 'inbound', '{"name":"Wren"}', '{"text":"Quokka first"}', $3)`,
          [tenant, conversation, inbound],
        );
        await expect(transfer(conversation)).resolves.toMatchObject({
          code: null,
        });
        await expect(messages(await onlyIntake())).resolves.toHaveLength(4);
        await expect(placesThatSay(SECRET)).resolves.toEqual([]);
      }));

    it("pages a long conversation and a long list", () =>
      tx(async (tenant) => {
        await receiver("CARER");
        const { conversation } = await seedConversation(db, tenant);
        await db.query(
          `insert into public.support_messages (tenant_id, id, conversation_id, type, direction, author, body, posted_at)
           select $1, 'more-' || n, $2, 'email', 'inbound', '{"name":"Wren"}', jsonb_build_object('text', 'More ' || n), timestamptz '2027-02-01' + n * interval '1 minute'
             from generate_series(1, 60) n`,
          [tenant, conversation],
        );
        await transfer(conversation);
        const intake = await onlyIntake();
        const last = await ok("CARER", "sealed_care_intake", [intake, null]);
        expect(last.messages).toHaveLength(50);
        expect(last.next_before_no).toBe(14);

        const first = await ok("CARER", "sealed_care_intake", [
          intake,
          last.next_before_no,
        ]);

        expect(first.messages).toHaveLength(13);
        expect(first.next_before_no).toBeNull();

        await db.query(
          `insert into private.sealed_care_intakes (tenant_id, conversation_id, subject, sender_email, transferred_by, support_record)
           select $1, 'list-' || n, 'Listed', 'x@x.test', $2, '{}' from generate_series(1, 50) n`,
          [tenant, id.AGENT],
        );
        const page = await intakes("CARER");
        expect(page.items).toHaveLength(50);
        expect(page).toMatchObject({ has_more: true });
        const end = page.items.at(-1);

        const rest = await ok("CARER", "sealed_care_intakes", [
          false,
          end?.last_arrived_at,
          end?.id,
        ]);

        expect(rest).toMatchObject({
          items: [{ id: intake }],
          has_more: false,
        });
      }));

    it("reaches the removal of Support records only through a sealed copy, and only for the guard", () =>
      tx(async (tenant) => {
        const { conversation } = await seedConversation(db, tenant);

        const { rows } = await db.query(
          `select p.proname as name, p.prosecdef as definer,
                  (select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text) from aclexplode(p.proacl) a) as grantees
             from pg_proc p where p.pronamespace = 'private'::regnamespace
              and p.proname in ('withdraw_support_conversation', 'withdraw_sealed_mail', 'record_withdrawn_mail_files', 'inbound_email_is_withdrawn')
            order by 1`,
        );

        expect(rows).toHaveLength(4);
        expect(
          readRows(rows).every(
            (row) =>
              row.definer === true &&
              JSON.stringify(row.grantees) === '["postgres","tenant_guard"]',
          ),
        ).toBe(true);

        await db.query("savepoint guard");
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [tenant]);
        await expect(
          db.query("select private.withdraw_support_conversation($1, $2)", [
            tenant,
            randomUUID(),
          ]),
        ).rejects.toMatchObject({ code: "P0002" });
        await db.query("rollback to savepoint guard");
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [id.TB]);

        for (const helper of [
          "withdraw_support_conversation",
          "withdraw_sealed_mail",
        ]) {
          await db.query("savepoint other");
          await expect(
            db.query(`select private.${helper}($1, $2)`, [
              tenant,
              randomUUID(),
            ]),
          ).rejects.toMatchObject({ code: "42501" });
          await db.query("rollback to savepoint other");
        }

        await db.query("rollback to savepoint guard");

        const left = await db.query(
          "select 1 from public.support_conversations where id = $1",
          [conversation],
        );

        expect(left.rows).toHaveLength(1);
      }));

    it("allows rollback after an ordinary reply to two threads before anyone uses Care", () =>
      tx(async (tenant) => {
        await seedConversation(db, tenant);
        const other = "<other@field.example.test>";
        await deliver(db, tenant, { subject: "Dates", messageId: other });
        const mail = { answers: other, references: [FIRST_MAIL] };
        const inbound = await receive(db, tenant, mail);
        await readBody(db, tenant, inbound, mail);
        await expect(
          routeMail(db, tenant, inbound, mail),
        ).resolves.toMatchObject({
          r: { outcome: "routed", created: true },
        });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await rollBackLaterMigrations(db);
        await db.query(migrationBody(ROLLBACK));

        const { rows } = await db.query(
          "select id from public.support_messages where inbound_email_id=$1",
          [inbound],
        );

        expect(rows).toHaveLength(1);
      }));

    it("dispatch handover: a body saved before the guard was installed seals inside route and stays sealed on replay", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        const mail = { answers: OUR_REPLY, subject: "?" };
        const inbound = await receive(db, tenant, mail);
        const request = await startDispatch(db, tenant, inbound);
        await db.query(
          `update public.email_inbound_messages
              set in_reply_to_header = $3, body_retrieval_status='available',
                  parsed_text=$4, message_id_header=$5
            where tenant_id=$1 and id=$2`,
          [
            tenant,
            inbound,
            OUR_REPLY,
            SECRET,
            `<${inbound}@field.example.test>`,
          ],
        );
        await expect(messages(intake)).resolves.toHaveLength(3);

        for (let attempt = 0; attempt < 2; attempt++) {
          await expect(
            routeMail(db, tenant, inbound, mail, request),
          ).resolves.toMatchObject({
            r: { outcome: "routed", created: false, message_id: "withdrawn" },
          });

          const receipt = await db.query(
            `select verb from public.support_audit_log
              where tenant_id = $1 and metadata ->> 'inboundEmailId' = $2`,
            [tenant, inbound],
          );

          expect(receipt.rows).toEqual([]);
          await expect(messages(intake)).resolves.toHaveLength(4);
        }
      }));

    it("dispatch handover: the current worker can finish file counts without reopening Support", () =>
      tx(async (tenant) => {
        const { intake } = await handedOver(tenant);
        const mail = { answers: OUR_REPLY, subject: "?" };
        const inbound = await receive(db, tenant, mail);
        const request = await startDispatch(db, tenant, inbound);
        const target = [tenant, inbound, request];
        await expect(
          readBody(db, tenant, inbound, mail, request),
        ).resolves.toMatchObject({
          r: { status: "available", updated: true },
        });
        await expect(messages(intake)).resolves.toHaveLength(4);
        await expect(
          work(db, "inbound_email_dispatch_state", target),
        ).resolves.toMatchObject({
          r: { outcome: "current" },
        });
        await expect(
          work(db, "inbound_email_dispatch_state", [
            tenant,
            inbound,
            randomUUID(),
          ]),
        ).resolves.toMatchObject({
          r: { outcome: "superseded" },
        });
        await expect(
          work(db, "inbound_email_record_attachments", [
            tenant,
            inbound,
            "unless_retrying:available",
            1,
            3,
            null,
          ]),
        ).resolves.toMatchObject({ r: { updated: true } });
        const sealed = await messages(intake);
        expect(sealed[3]).toMatchObject({ file_count: 3 });
        await expect(
          routeMail(db, tenant, inbound, mail, request),
        ).resolves.toMatchObject({
          r: { outcome: "routed", created: false, message_id: "withdrawn" },
        });
        await expect(
          work(db, "inbound_email_record_routing_failure", target),
        ).resolves.toMatchObject({
          r: { outcome: "unchanged" },
        });
        await expect(
          work(db, "inbound_email_review_dispatch", [
            ...target,
            "no_route",
            [],
          ]),
        ).resolves.toMatchObject({
          r: { created: false },
        });

        const receipt = await db.query(
          `select verb, metadata ->> 'supportMessageId' as message from public.support_audit_log
             where tenant_id = $1 and metadata ->> 'inboundEmailId' = $2`,
          [tenant, inbound],
        );

        expect(receipt.rows).toEqual([]);
        await expect(messages(intake)).resolves.toHaveLength(4);
      }));

    it("goes back only without records, restores the mail steps, and goes forward again", async () => {
      const definitions = async () => {
        const { rows } = await db.query(
          `select proname as name, pg_get_functiondef(oid) as text, proowner::regrole::text as owner, proacl::text as acl
             from pg_proc where (pronamespace = 'tenant_guard'::regnamespace and proname = any($1))
                            or oid = 'public.admin_workflow_run_summaries()'::regprocedure order by 1`,
          [REPLACED_GUARD_FUNCTIONS],
        );

        return readRows(rows);
      };

      const back = migrationBody(ROLLBACK);
      await tx(async (tenant) => {
        await handedOver(tenant);
        await expect(db.query(back)).rejects.toMatchObject({ code: "55000" });
      });

      await db.query("begin");

      try {
        const forward = await definitions();
        await rollBackLaterMigrations(db);
        await db.query(
          "delete from private.sealed_care_log where intake_id is not null or action like 'receiver%'",
        );
        await db.query("delete from private.sealed_care_intake_messages");
        await db.query("delete from private.sealed_care_intakes");
        await db.query("delete from private.sealed_care_receivers");
        await db.query(back);

        const { rows } = await db.query(
          `select to_regclass('private.sealed_care_intakes') as intakes,
                  to_regprocedure('public.transfer_support_conversation(text)') as transfer,
                  (select count(*)::int from pg_attribute where attrelid = 'public.email_inbound_messages'::regclass and attname = 'withdrawn_at') as mark`,
        );

        expect(rows).toEqual([{ intakes: null, transfer: null, mark: 0 }]);
        const earlier = await definitions();
        expect(earlier).toHaveLength(REPLACED_GUARD_FUNCTIONS.length + 1);
        expect(JSON.stringify(earlier)).not.toContain("routing_outcomes");
        expect(JSON.stringify(earlier)).not.toContain("handover");
        await db.query(migrationBody(MIGRATION));
        await db.query(migrationBody(`supabase/migrations/${REPLY_PLANS}`));
        await db.query(laterWorkflowReaders.forward);
        await db.query(migrationBody(`supabase/migrations/${CASE_FILES}`));
        await expect(definitions()).resolves.toEqual(forward);
      } finally {
        await db.query("rollback");
      }

      expect(readFileSync(MIGRATION, "utf-8")).toContain(
        "rollback_20270357366577",
      );
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2899: a handover meets something else at the same moment (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    const id = fixture();

    beforeAll(async () => {
      await db.connect();
      await other.connect();
      await insertFixture(db, id);
      await db.query("begin");

      const named = await run(db, id, "CARER", "set_sealed_care_receiver", [
        id.CARER,
        true,
      ]);

      assert.isNull(named.code, named.message);
      await db.query("commit");
    });

    afterAll(async () => {
      await db.query("rollback");
      await other.query("rollback");
      await removeTenantsAndLogins(db, {
        tenants: [readText(id.TA), readText(id.TB)],
        users: Object.keys(PEOPLE).map((person) => readText(id[person])),
      });
      await db.end();
      await other.end();
    });

    async function backendPid(client: Client) {
      const { rows } = await client.query("select pg_backend_pid() as pid");

      return readInteger(readColumn(rows[0], "pid"));
    }

    function expectWaiting(observer: Client, pid: number) {
      return expect
        .poll(
          async () => {
            const { rows } = await observer.query(
              "select cardinality(pg_blocking_pids($1)) > 0 as blocked",
              [pid],
            );

            return readColumn(rows[0], "blocked");
          },
          { timeout: 20_000 },
        )
        .toBe(true);
    }

    async function whileHeld<Held>(
      hold: () => Promise<Held>,
      ask: () => Promise<Answer>,
      meanwhile?: () => Promise<QueryResult>,
    ) {
      await db.query("begin");
      await other.query("begin");
      const pid = await backendPid(other);

      try {
        await hold();
        const asked = ask();
        await expectWaiting(db, pid);
        await meanwhile?.();
        await db.query("commit");
        const answer = await asked;
        await other.query("commit");

        return answer;
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    }

    async function conversationOf() {
      const tenant = readText(id.TA);
      await db.query("begin");
      const key = randomUUID();
      const reply = `<reply-${key}@support.example.test>`;

      const seeded = await seedConversation(db, tenant, {
        subject: `${SECRET} ${key}`,
        first: `<first-${key}@field.example.test>`,
        reply,
      });

      await db.query("commit");

      return { tenant, reply, ...seeded };
    }

    async function left(conversation: string) {
      const { rows } = await db.query(
        `select (select count(*)::int from public.support_messages where conversation_id = $1) as in_support,
                (select count(*)::int from private.sealed_care_intakes where conversation_id = $1) as intakes,
                (select count(*)::int from private.sealed_care_intake_messages m join private.sealed_care_intakes i on i.id = m.intake_id where i.conversation_id = $1) as sealed`,
        [conversation],
      );

      return readRow(rows[0]);
    }

    const give = (client: Client, conversation: string, who: Person) =>
      run(client, id, who, "transfer_support_conversation", [conversation]);

    const finish = async (client: Client, request: Promise<Answer>) => {
      const result = await request;
      await client.query("commit");

      return result;
    };

    it("handles a concurrent handover and retry of closed work without a deadlock", async () => {
      const { tenant, conversation } = await conversationOf();
      const gate = new Client({ connectionString: ADMIN_URL });
      await gate.connect();

      try {
        await gate.query(
          "update public.support_conversations set status='resolved' where tenant_id=$1 and id=$2",
          [tenant, conversation],
        );

        const batch = await gate.query(
          `update public.support_bulk_move_operations
           set status='partial', items=jsonb_build_array(jsonb_build_object('conversationId',$2::text,'status','failed','code','resolved_confirmation_required','message','Confirm the move of closed work.'))
           where tenant_id=$1 and items @> jsonb_build_array(jsonb_build_object('conversationId',$2::text))
           returning id`,
          [tenant, conversation],
        );

        const batchId = readText(readColumn(batch.rows[0], "id"));
        await gate.query("begin");
        await gate.query(
          "select 1 from public.support_conversations where tenant_id=$1 and id=$2 for update",
          [tenant, conversation],
        );
        await db.query("begin");
        await other.query("begin");

        await db.query("set local statement_timeout='45s'");
        await other.query("set local statement_timeout='45s'");

        const transferPid = await backendPid(db);
        const retryPid = await backendPid(other);
        const transferAction = finish(db, give(db, conversation, "AGENT"));
        await expectWaiting(gate, transferPid);

        const retryAction = finish(
          other,
          run(other, id, "COLLEAGUE", "support_retry_bulk_move", [
            tenant,
            batchId,
            true,
          ]),
        );

        await expectWaiting(gate, retryPid);
        await gate.query("commit");

        const [handover, retry] = await Promise.all([
          transferAction,
          retryAction,
        ]);

        expect(handover).toMatchObject({ code: null, r: TRANSFERRED });
        expect(retry).toMatchObject({
          code: null,
          r: { status: "nothing_to_retry" },
        });
        await expect(left(conversation)).resolves.toEqual({
          in_support: 0,
          intakes: 1,
          sealed: 3,
        });
      } finally {
        await gate.query("rollback");
        await gate.end();
      }
    });

    it("dispatch handover: a route saved for two of its replies does not deadlock", async () => {
      const { tenant, conversation, reply } = await conversationOf();
      const mail = { answers: reply };
      const replies: string[] = [];

      for (const reason of ["no_route", "ambiguous"]) {
        const inbound = await receive(db, tenant, mail);
        const request = await startDispatch(db, tenant, inbound);
        await db.query("begin");
        const body = await readBody(db, tenant, inbound, mail, request);
        expect(body.code, body.message).toBeNull();

        const held = await work(db, "inbound_email_review_dispatch", [
          tenant,
          inbound,
          request,
          reason,
          [],
        ]);

        expect(held.code, held.message).toBeNull();
        await db.query("commit");
        replies.push(inbound);
      }

      const gate = new Client({ connectionString: ADMIN_URL });
      await gate.connect();

      try {
        await gate.query("begin");
        await gate.query(
          "lock table public.support_inbound_routes in share mode",
        );
        await db.query("begin");
        await other.query("begin");
        const savePid = await backendPid(db);
        const handoverPid = await backendPid(other);

        const saving = finish(
          db,
          run(db, id, "COLLEAGUE", "support_save_inbound_route_and_resume", [
            tenant,
            replies[1],
            "inbox",
            "recipient",
            "help@org.example.test",
          ]),
        );

        await expectWaiting(gate, savePid);
        const handing = finish(other, give(other, conversation, "AGENT"));
        await expectWaiting(gate, handoverPid);
        await gate.query("commit");
        const [saved, handed] = await Promise.all([saving, handing]);
        expect(saved.code, saved.message).toBeNull();
        expect(handed).toMatchObject({ code: null, r: TRANSFERRED });
        await expect(left(conversation)).resolves.toEqual({
          in_support: 0,
          intakes: 1,
          sealed: 5,
        });
      } finally {
        await gate.query("rollback");
        await db.query("rollback");
        await other.query("rollback");
        await gate.query(
          "delete from public.support_inbound_routes where tenant_id = $1",
          [tenant],
        );
        await gate.end();
      }
    });

    it.each(["body", "review", "route"])(
      "dispatch handover: %s waits before locking the message",
      async (operation) => {
        const { tenant, reply } = await conversationOf();
        const mail = { answers: reply };
        const inbound = await receive(db, tenant, mail);
        const request = await startDispatch(db, tenant, inbound);
        let available = 0;

        const answer = await whileHeld(
          () =>
            run(db, id, "CARER", "set_sealed_care_receiver", [id.CARER, true]),
          () => {
            if (operation === "route") {
              return routeMail(other, tenant, inbound, mail, request);
            }

            if (operation === "review") {
              return work(other, "inbound_email_review_dispatch", [
                tenant,
                inbound,
                request,
                "no_route",
                [],
              ]);
            }

            return readBody(other, tenant, inbound, mail, request);
          },
          async () => {
            const free = await db.query(
              "select 1 from public.email_inbound_messages where id = $1 for update skip locked",
              [inbound],
            );

            available = free.rows.length;

            return free;
          },
        );

        assert.isNull(answer.code, answer.message);
        expect(available).toBe(1);
      },
    );

    it("makes one intake when two colleagues hand over at once", async () => {
      const { conversation } = await conversationOf();

      const second = await whileHeld(
        () => give(db, conversation, "AGENT"),
        () => give(other, conversation, "COLLEAGUE"),
      );

      expect(second).toMatchObject({ code: null, r: TRANSFERRED });
      await expect(left(conversation)).resolves.toEqual({
        in_support: 0,
        intakes: 1,
        sealed: 3,
      });
    });

    it("starts one case for one conversation when the same request names two", async () => {
      const intakeOf = async () => {
        const { conversation } = await conversationOf();
        await db.query("begin");

        const given = await give(db, conversation, "AGENT");

        expect(given).toMatchObject({ code: null, r: TRANSFERRED });
        await db.query("commit");

        const { rows } = await db.query(
          "select id from private.sealed_care_intakes where conversation_id = $1",
          [conversation],
        );

        return readText(readColumn(rows[0], "id"));
      };

      const [first, second] = [await intakeOf(), await intakeOf()];
      const request = randomUUID();

      const start = (client: Client, intake: string) =>
        run(client, id, "CARER", "start_sealed_care_case_from_intake", [
          intake,
          id.WORKER,
          request,
          "Support after a loss",
        ]);

      const late = await whileHeld(
        () => start(db, first),
        () => start(other, second),
      );

      expect(late).toMatchObject({ hint: "SEALED_CARE_REQUEST_REUSED" });

      const { rows } = await db.query(
        `select id, case_id is not null as linked from private.sealed_care_intakes
          where id = any($1::uuid[])`,
        [[first, second]],
      );

      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { id: first, linked: true },
          { id: second, linked: false },
        ]),
      );
    });

    it("tells a receiving carer nothing of a case that starts while they read again", async () => {
      const { conversation } = await conversationOf();
      await db.query("begin");
      await run(db, id, "CARER", "set_sealed_care_receiver", [id.SECOND, true]);
      await give(db, conversation, "AGENT");

      const { rows } = await db.query(
        "select id from private.sealed_care_intakes where conversation_id = $1",
        [conversation],
      );

      const intake = readText(readColumn(rows[0], "id"));

      const read = (client: Client) =>
        run(client, id, "SECOND", "sealed_care_intake", [intake, null]);

      await expect(read(db)).resolves.toMatchObject({
        r: { standing: "receiver", case: null },
      });
      await db.query("commit");

      const answer = await whileHeld(
        () =>
          run(db, id, "CARER", "start_sealed_care_case_from_intake", [
            intake,
            id.WORKER,
            randomUUID(),
            "A private purpose",
          ]),
        () => read(other),
      );

      await db.query("begin");
      await run(db, id, "CARER", "set_sealed_care_receiver", [
        id.SECOND,
        false,
      ]);
      await db.query("commit");

      expect(answer).toMatchObject(NOT_FOUND);
    });

    async function linkedCaseWithIncomingReply() {
      const { tenant, conversation, reply } = await conversationOf();
      await db.query("begin");
      await expect(give(db, conversation, "AGENT")).resolves.toMatchObject({
        code: null,
        r: TRANSFERRED,
      });

      const { rows } = await db.query(
        "select id from private.sealed_care_intakes where tenant_id = $1 and conversation_id = $2",
        [tenant, conversation],
      );

      const intake = readText(readColumn(rows[0], "id"));

      const started = await run(
        db,
        id,
        "CARER",
        "start_sealed_care_case_from_intake",
        [intake, id.WORKER, randomUUID(), "Support after a loss"],
      );

      expect(started.code, started.message).toBeNull();
      const caseId = readText(readColumn(started.r, "id"));
      const mail = { answers: reply, subject: "A different subject" };
      const inbound = await receive(db, tenant, mail);
      await db.query("commit");

      return {
        caseId,
        conversation,
        intake,
        close: (client: Client) =>
          run(client, id, "CARER", "set_sealed_care_case_closed", [
            caseId,
            true,
          ]),
        record: (client: Client) => readBody(client, tenant, inbound, mail),
      };
    }

    it("refuses to close a linked case when a reply commits while the lead waits", async () => {
      const { caseId, close, record } = await linkedCaseWithIncomingReply();

      const answer = await whileHeld(
        async () => {
          await expect(record(db)).resolves.toMatchObject({
            code: null,
            r: { updated: true },
          });
        },
        () => close(other),
      );

      expect(answer).toMatchObject({
        code: "55000",
        hint: "SEALED_CARE_INTAKE_NEW_REPLY",
      });

      const { rows } = await db.query(
        `select c.closed_at, i.reply_waiting_since is not null as unread,
                (select count(*)::int from private.sealed_care_log l
                  where l.tenant_id = c.tenant_id and l.case_id = c.id and l.action = 'case_closed') as closures
           from private.sealed_care_cases c
           join private.sealed_care_intakes i on i.tenant_id = c.tenant_id and i.case_id = c.id
          where c.tenant_id = $1 and c.id = $2`,
        [id.TA, caseId],
      );

      expect(rows).toEqual([{ closed_at: null, unread: true, closures: 0 }]);
    });

    it("keeps a reply naming a sealed message with the case when closure commits first", async () => {
      const { conversation, intake, close, record } =
        await linkedCaseWithIncomingReply();

      const answer = await whileHeld(
        async () => {
          await expect(close(db)).resolves.toMatchObject({
            code: null,
            r: { changed: true },
          });
        },
        () => record(other),
      );

      expect(answer).toMatchObject({ code: null, r: { updated: true } });
      await expect(left(conversation)).resolves.toEqual({
        in_support: 0,
        intakes: 1,
        sealed: 4,
      });
      await db.query("begin");

      const waiting = await run(db, id, "CARER", "sealed_care_intakes", [
        false,
        null,
        null,
      ]);

      await db.query("rollback");
      expect(waiting.code, waiting.message).toBeNull();
      expect(readColumn(waiting.r, "items")).toContainEqual(
        expect.objectContaining({
          id: intake,
          new_reply: true,
          personnel_id: id.WORKER,
        }),
      );
    });

    it("refuses a reply that was being written while the conversation was handed over", async () => {
      const { conversation } = await conversationOf();

      const reply = await whileHeld(
        () => give(db, conversation, "AGENT"),
        () =>
          run(other, id, "COLLEAGUE", "support_send_reply", [
            id.TA,
            conversation,
            "send",
            null,
            "",
            "Hello",
            "[]",
          ]),
      );

      expect(reply).toMatchObject({ code: "P0002" });
      await expect(left(conversation)).resolves.toMatchObject({ sealed: 3 });
    });

    it.each(["move first", "handover first"])(
      "lets a move to another inbox and a handover follow each other: %s",
      async (order) => {
        const { tenant, conversation } = await conversationOf();
        await db.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'billing', 'Billing', 'billing@org.example.test', 'billing@org.example.test', 'Billing', false)
           on conflict do nothing`,
          [tenant],
        );

        const move = (client: Client) =>
          run(client, id, "COLLEAGUE", "support_move_conversation", [
            tenant,
            conversation,
            "billing",
            "Wrong inbox",
            false,
          ]);

        const second =
          order === "move first"
            ? await whileHeld(
                () => move(db),
                () => give(other, conversation, "AGENT"),
              )
            : await whileHeld(
                () => give(db, conversation, "AGENT"),
                () => move(other),
              );

        expect(second).toMatchObject({
          code: null,
          r:
            order === "move first"
              ? TRANSFERRED
              : { status: "failed", code: "conversation_not_found" },
        });
        await expect(left(conversation)).resolves.toMatchObject({
          in_support: 0,
          intakes: 1,
        });
      },
    );

    it("carries a reply along that was being written first", async () => {
      const { conversation } = await conversationOf();

      const answer = await whileHeld(
        () =>
          run(db, id, "COLLEAGUE", "support_send_reply", [
            id.TA,
            conversation,
            "send",
            null,
            "",
            "Hello",
            "[]",
          ]),
        () => give(other, conversation, "AGENT"),
      );

      expect(answer).toMatchObject({ code: null });
      await expect(left(conversation)).resolves.toEqual({
        in_support: 0,
        intakes: 1,
        sealed: 4,
      });
    });

    it.each(["reply first", "parent first"])(
      "preserves both ordinary messages without waiting for a missing parent (%s)",
      async (order) => {
        const tenant = readText(id.TA);
        const messageId = `<${randomUUID()}@field.example.test>`;
        const from = "visitor@outside.example.test";
        const parent = { messageId, from, subject: "A free-standing request" };

        const child = {
          answers: messageId,
          from,
          subject: "Re: A free-standing request",
        };

        const parentId = await receive(db, tenant, parent);
        const childId = await receive(db, tenant, child);

        await db.query("begin");
        await readBody(db, tenant, parentId, parent);
        await readBody(db, tenant, childId, child);
        await db.query("commit");

        const result =
          order === "reply first"
            ? await whileHeld(
                () => routeMail(db, tenant, childId, child),
                () => routeMail(other, tenant, parentId, parent),
              )
            : await whileHeld(
                () => routeMail(db, tenant, parentId, parent),
                () => routeMail(other, tenant, childId, child),
              );

        expect(result.code, result.message).toBeNull();

        const saved = await db.query(
          `select count(distinct conversation_id)::int as threads, count(*)::int as copies
             from public.support_messages
            where tenant_id=$1 and inbound_email_id=any($2::uuid[])`,
          [tenant, [parentId, childId]],
        );

        expect(saved.rows).toEqual([
          { threads: order === "reply first" ? 2 : 1, copies: 2 },
        ]);
        await db.query("begin");
        const replay = await routeMail(db, tenant, childId, child);
        await db.query("rollback");

        expect(replay.r).toMatchObject({ outcome: "routed", created: false });
      },
    );

    it.each(["child first", "parent first"])(
      "keeps a nested reply private while its parent and the route commit together (%s)",
      async (order) => {
        const { tenant, conversation, reply } = await conversationOf();

        await db.query("begin");
        const transferred = await give(db, conversation, "AGENT");
        expect(transferred.code).toBeNull();
        await db.query("commit");

        const messageId = `<${randomUUID()}@field.example.test>`;
        const parent = { messageId, answers: reply, subject: "A new subject" };
        const child = { answers: messageId, subject: "Another subject" };
        const parentId = await receive(db, tenant, parent);
        const childId = await receive(db, tenant, child);

        await db.query("begin");
        await readBody(db, tenant, childId, child);
        await db.query("commit");

        const result =
          order === "child first"
            ? await whileHeld(
                () => routeMail(db, tenant, childId, child),
                () => readBody(other, tenant, parentId, parent),
              )
            : await whileHeld(
                () => readBody(db, tenant, parentId, parent),
                () => routeMail(other, tenant, childId, child),
              );

        expect(result.code).toBeNull();
        await expect(left(conversation)).resolves.toEqual({
          in_support: 0,
          intakes: 1,
          sealed: 4,
        });

        const separate = await db.query(
          `select i.transferred_by, m.body_text from private.sealed_care_intakes i
            join private.sealed_care_intake_messages m on m.tenant_id=i.tenant_id and m.intake_id=i.id
           where i.tenant_id=$1 and i.conversation_id is null and m.inbound_email_id=$2`,
          [tenant, childId],
        );

        expect(separate.rows).toEqual([
          { transferred_by: null, body_text: `${SECRET} again` },
        ]);

        const links = await db.query(
          "select support_message_id from public.email_inbound_messages where tenant_id = $1 and id = any($2::uuid[])",
          [tenant, [parentId, childId]],
        );

        expect(links.rows).toEqual([
          { support_message_id: "withdrawn" },
          { support_message_id: "withdrawn" },
        ]);
      },
    );

    it.each(["mail first", "handover first"])(
      "dispatch handover: seals a concurrent reply without a public receipt, %s",
      async (order) => {
        const { tenant, conversation, reply } = await conversationOf();
        const mail = { answers: reply };
        const inbound = await receive(db, tenant, mail);
        const request = await startDispatch(db, tenant, inbound);

        await db.query("begin");
        await expect(
          readBody(db, tenant, inbound, mail, request),
        ).resolves.toMatchObject({
          code: null,
          r: { status: "available", updated: true },
        });
        await db.query("commit");

        const route = async (client: Client) => {
          const result = await routeMail(
            client,
            tenant,
            inbound,
            mail,
            request,
          );

          expect(result).toMatchObject({
            code: null,
            r: { outcome: "routed" },
          });

          return result;
        };

        const outcome =
          order === "mail first"
            ? await whileHeld(
                () => route(db),
                () => give(other, conversation, "AGENT"),
              )
            : await whileHeld(
                () => give(db, conversation, "AGENT"),
                () => route(other),
              );

        expect(outcome).toMatchObject({ code: null });
        await expect(left(conversation)).resolves.toEqual({
          in_support: 0,
          intakes: 1,
          sealed: 4,
        });

        const check = await db.query(
          `select (select count(*)::int from private.sealed_care_intake_messages where tenant_id = $1 and inbound_email_id = $2) as sealed,
                  (select count(*)::int from public.support_messages where tenant_id = $1 and inbound_email_id = $2) as messages,
                  (select count(*)::int from public.support_audit_log where tenant_id = $1 and metadata ->> 'inboundEmailId' = $2::uuid::text) as audits`,
          [tenant, inbound],
        );

        expect(check.rows).toEqual([{ sealed: 1, messages: 0, audits: 0 }]);
      },
    );

    it.each(["mail first", "handover first"])(
      "seals an answer that arrives at the same moment: %s",
      async (order) => {
        const { tenant, conversation, reply } = await conversationOf();
        const mail = { answers: reply };
        const inbound = await receive(db, tenant, mail);
        await db.query("begin");
        await readBody(db, tenant, inbound, mail);
        await db.query("commit");

        const outcome =
          order === "mail first"
            ? await whileHeld(
                () => routeMail(db, tenant, inbound, mail),
                () => give(other, conversation, "AGENT"),
              )
            : await whileHeld(
                () => give(db, conversation, "AGENT"),
                () => routeMail(other, tenant, inbound, mail),
              );

        expect(outcome).toMatchObject({ code: null });
        await expect(left(conversation)).resolves.toEqual({
          in_support: 0,
          intakes: 1,
          sealed: 4,
        });
      },
    );

    it("holds nothing that a second try at a message's files needs while it waits for that message", async () => {
      const { conversation, inbound } = await conversationOf();

      const answer = await whileHeld(
        () =>
          db.query(
            "select 1 from public.email_inbound_messages where id = $1 for update",
            [inbound],
          ),
        () => give(other, conversation, "AGENT"),
        () =>
          db.query(
            "select 1 from public.support_conversations where id = $1 for key share nowait",
            [conversation],
          ),
      );

      expect(answer).toMatchObject({ code: null, r: TRANSFERRED });
      await expect(left(conversation)).resolves.toEqual({
        in_support: 0,
        intakes: 1,
        sealed: 3,
      });
    });

    it("refuses when the last receiving carer is taken off while it runs", async () => {
      const { conversation } = await conversationOf();

      const answer = await whileHeld(
        () =>
          run(db, id, "CARER", "set_sealed_care_receiver", [id.CARER, false]),
        () => give(other, conversation, "AGENT"),
      );

      expect(answer).toMatchObject({ hint: "SUPPORT_TRANSFER_UNAVAILABLE" });
      await expect(left(conversation)).resolves.toMatchObject({ intakes: 0 });
    });

    it.each([
      ["body", "different messages"],
      ["body", "same message"],
      ["qualified body", "different messages"],
      ["qualified body", "same message"],
      ["route", "different messages"],
      ["route", "same message"],
    ] as const)(
      "dispatch handover: concurrent %s writes on %s do not deadlock on the handover lock",
      async (operation, target) => {
        const tenant = readText(id.TA);
        const firstMail = { subject: `First ${randomUUID()}` };
        const secondMail = { subject: `Second ${randomUUID()}` };
        const firstInbound = await receive(db, tenant, firstMail);
        const firstRequest = await startDispatch(db, tenant, firstInbound);

        const secondInbound =
          target === "different messages"
            ? await receive(db, tenant, secondMail)
            : firstInbound;

        const secondRequest =
          target === "different messages"
            ? await startDispatch(db, tenant, secondInbound)
            : firstRequest;

        const targetMail =
          target === "different messages" ? secondMail : firstMail;

        if (operation === "route") {
          await db.query("begin");
          await readBody(db, tenant, firstInbound, firstMail, firstRequest);

          if (target === "different messages") {
            await readBody(
              db,
              tenant,
              secondInbound,
              secondMail,
              secondRequest,
            );
          }

          await db.query("commit");
        }

        const blocker = new Client({ connectionString: ADMIN_URL });
        await blocker.connect();

        try {
          await blocker.query("begin");
          await blocker.query(
            "select 1 from public.email_inbound_messages where tenant_id = $1 and id = $2 for no key update",
            [tenant, firstInbound],
          );

          await db.query("begin");
          await other.query("begin");
          const firstPid = await backendPid(db);
          const secondPid = await backendPid(other);

          const runStep = (
            client: Client,
            inbound: string,
            mail: Mail,
            request: string,
          ) => {
            if (operation === "route") {
              return routeMail(client, tenant, inbound, mail, request);
            }

            return readBody(
              client,
              tenant,
              inbound,
              mail,
              request,
              operation === "qualified body" ? "human:available" : "available",
            );
          };

          const firstDone = runStep(
            db,
            firstInbound,
            firstMail,
            firstRequest,
          ).then(async (result) => {
            await db.query(result.code ? "rollback" : "commit");

            return result;
          });

          await expectWaiting(blocker, firstPid);

          const secondDone = runStep(
            other,
            secondInbound,
            targetMail,
            secondRequest,
          ).then(async (result) => {
            await other.query(result.code ? "rollback" : "commit");

            return result;
          });

          await expectWaiting(blocker, secondPid);
          await blocker.query("commit");

          const [firstResult, secondResult] = await Promise.all([
            firstDone,
            secondDone,
          ]);

          expect(firstResult.code, firstResult.message).toBeNull();
          expect(secondResult.code, secondResult.message).toBeNull();
        } finally {
          await blocker.query("rollback").catch(() => {});
          await db.query("rollback").catch(() => {});
          await other.query("rollback").catch(() => {});
          await blocker.end();
        }
      },
    );
  },
);
