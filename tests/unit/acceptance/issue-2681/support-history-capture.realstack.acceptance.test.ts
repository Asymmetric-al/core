import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { migrationBody } from "../issue-2674/harness";
import { migration } from "../issue-2675/harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { fixtureSessionId } from "../shared/provider-session";
import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, mailSide } from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const MIGRATION = "_al559_support_history";

const SUBJECT = "Zanzibar shipment";

const WORDS = ["@", "Zanzibar", "Quokka", "Marmalade", "Wombat", "invoice"];

const POSTED = "2026-12-24T09:30:00.123Z";

const RECEIVED = "2026-12-24T08:15:00.456Z";

type Worker = { login: string; assignment: string; agent: string };

type Desk = MailSide & {
  first: Worker;
  second: Worker;
  inbox: string;
  conversation: string;
  macro: string;
  inbound: string;
};

type Columns = Record<string, string | boolean>;

type Line = {
  support_message_id: string;
  direction: string;
  status: string;
  actor_kind: string;
  actor_user_id: string | null;
  occurred_at: unknown;
};

type Generated = {
  id: unknown;
  correlation_id: unknown;
  created_at: unknown;
  updated_at: unknown;
};

const GENERATED: Generated = {
  id: expect.any(String),
  correlation_id: expect.any(String),
  created_at: expect.any(Date),
  updated_at: expect.any(Date),
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-559 one history row for each support message",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let a: Desk;
    let b: Desk;

    async function worker(tenant: string, name: string): Promise<Worker> {
      const login = randomUUID();
      const agent = `agent-${randomUUID()}`;
      const email = `${name.toLowerCase()}-${login}@staff.example.test`;
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
        login,
        email,
      ]);

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role)
             VALUES ($1, $2, 'staff', 'development') RETURNING id`,
            [login, tenant],
          )
        ).rows[0],
      );

      await db.query(
        `INSERT INTO public.support_agents (tenant_id, id, user_id, name, email)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant, agent, login, name, email],
      );

      return { login, assignment, agent };
    }

    async function desk(label: string): Promise<Desk> {
      const side = await mailSide(db, label);
      const inbox = `inbox-${randomUUID()}`;
      const conversation = `conv-${randomUUID()}`;
      const macro = `macro-${randomUUID()}`;
      await db.query(
        `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         VALUES ($1, $2, 'Help', $2 || '@inbox.example.test', 'help@example.test', 'Help')`,
        [side.tenant, inbox],
      );
      await db.query(
        `INSERT INTO public.support_conversations (tenant_id, id, inbox_id, subject, external_contact_email)
         VALUES ($1, $2, $3, $4, 'quokka@writer.example.test')`,
        [side.tenant, conversation, inbox, SUBJECT],
      );
      await db.query(
        "INSERT INTO public.support_macros (tenant_id, id, name, actions) VALUES ($1, $2, 'Close with note', $3)",
        [
          side.tenant,
          macro,
          JSON.stringify([
            { kind: "set_status", status: "pending" },
            { kind: "add_private_note", bodyText: "Macro Marmalade" },
          ]),
        ],
      );

      const inbound = readRowId(
        (
          await db.query(
            `INSERT INTO public.email_inbound_messages
               (tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, payload)
             VALUES ($1, gen_random_uuid()::text, 'email.received', 'quokka@writer.example.test', $2,
               ARRAY['help@example.test'], '{}') RETURNING id`,
            [side.tenant, SUBJECT],
          )
        ).rows[0],
      );

      return {
        ...side,
        inbox,
        conversation,
        macro,
        inbound,
        first: await worker(side.tenant, "Wombat"),
        second: await worker(side.tenant, "Trombone"),
      };
    }

    beforeAll(() => db.connect());
    beforeEach(async () => {
      await db.query("BEGIN");
      a = await desk("SupportA");
      b = await desk("SupportB");
    });
    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => db.end());

    async function enter(side: Desk, who: Worker, on: Client) {
      const session = await fixtureSessionId(
        on,
        "authenticated",
        who.login,
        side.tenant,
      );

      await on.query(
        "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [
          JSON.stringify({
            session_id: session,
            sub: who.login,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": side.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await on.query("SET LOCAL ROLE authenticated");
    }

    async function asStaff(
      side: Desk,
      sql: string,
      args: unknown[],
      { who = side.first, on = db } = {},
    ) {
      await enter(side, who, on);
      const { rows } = await on.query(`SELECT ${sql} AS result`, args);
      await on.query("RESET ROLE");

      return readRow(readRow(rows[0]).result);
    }

    const stored = (answer: ReturnType<typeof readRow>) =>
      readRowId(answer.message);

    const reply = async (
      side: Desk,
      mode = "send",
      as: { who?: Worker; on?: Client } = {},
    ) =>
      stored(
        await asStaff(
          side,
          "public.support_send_reply($1, $2, $3, NULL, '<p>Dear Quokka</p>', 'Dear Quokka', $4)",
          [
            side.tenant,
            side.conversation,
            mode,
            JSON.stringify([{ filename: "invoice.pdf", sizeBytes: 12 }]),
          ],
          as,
        ),
      );

    const note = async (side: Desk) =>
      stored(
        await asStaff(
          side,
          "public.support_add_private_note($1, $2, 'Private Marmalade')",
          [side.tenant, side.conversation],
        ),
      );

    const macro = (side: Desk) =>
      asStaff(side, "public.support_run_macro($1, $2, $3)", [
        side.tenant,
        side.conversation,
        side.macro,
      ]);

    async function receive(side: Desk, on = db, parent: string | null = null) {
      await on.query("SET LOCAL ROLE service_role");

      const { rows } = await on.query(
        `SELECT public.inbound_email_route_to_support_hub($1, $2, $3, 'quokka@writer.example.test', 'Quokka',
           ARRAY['help@example.test'], '{}', '{}', $4, '<marmalade@writer.example.test>', $6, '{}',
           'Marmalade arrived', NULL, $5) AS result`,
        [side.tenant, side.inbound, side.inbox, SUBJECT, RECEIVED, parent],
      );

      await on.query("RESET ROLE");

      return readRow(readRow(rows[0]).result);
    }

    const mailIn = async (side: Desk) =>
      readText((await receive(side)).message_id);

    async function store(side: Desk, change: Columns = {}) {
      const columns = {
        tenant_id: side.tenant,
        id: `msg-${randomUUID()}`,
        conversation_id: side.conversation,
        type: "email",
        direction: "outbound",
        delivery_state: "queued",
        author: JSON.stringify({ id: side.first.agent, name: "Wombat" }),
        body: "{}",
        posted_at: POSTED,
        ...change,
      } satisfies Columns;

      const names = Object.keys(columns);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.support_messages (${names.join(", ")})
             VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING id`,
            Object.values(columns),
          )
        ).rows[0],
      );
    }

    async function messages(side: Desk) {
      return readRows(
        (
          await db.query(
            "SELECT id, type FROM public.support_messages WHERE tenant_id = $1",
            [side.tenant],
          )
        ).rows,
      ).map((row) => ({ id: readRowId(row), type: readText(row.type) }));
    }

    async function history(side: Desk) {
      return readRows(
        (
          await db.query(
            "SELECT * FROM public.communication_events WHERE tenant_id = $1 ORDER BY created_at, id",
            [side.tenant],
          )
        ).rows,
      );
    }

    async function lineOf(side: Desk, message: string) {
      const lines = (await history(side)).filter(
        (row) => row.support_message_id === message,
      );

      expect(lines, `history rows of ${message}`).toHaveLength(1);

      return lines[0];
    }

    async function refusedBy(constraint: string, work: () => Promise<string>) {
      await db.query("SAVEPOINT refused");
      await expect(work()).rejects.toMatchObject({ constraint });
      await db.query("ROLLBACK TO SAVEPOINT refused");
    }

    const forceFailure = (table: string) =>
      db.query(
        `ALTER TABLE public.${table} ADD CONSTRAINT forced_failure CHECK (false) NOT VALID`,
      );

    const line = (side: Desk, facts: Line) => ({
      ...GENERATED,
      tenant_id: side.tenant,
      scope_kind: "tenant",
      scope_owner_id: side.tenant,
      recipient_kind: "support_conversation",
      recipient_party_id: null,
      recipient_user_id: null,
      recipient_conversation_id: side.conversation,
      channel: "support",
      kind: "support_message",
      reason: null,
      email_send_log_id: null,
      consent_snapshot: null,
      visibility: "staff_only",
      retention_class: "operational",
      site_id: null,
      rendered_locale: null,
      complained_at: null,
      delivery_conflict: null,
      delivery_conflict_at: null,
      idempotency_key: `support/${facts.support_message_id}`,
      ...facts,
    });

    const inboundLine = (side: Desk, message: string) =>
      line(side, {
        support_message_id: message,
        direction: "inbound",
        status: "recorded",
        actor_kind: "recipient",
        actor_user_id: null,
        occurred_at: new Date(RECEIVED),
      });

    const replyLine = (side: Desk, message: string, who = side.first) =>
      line(side, {
        support_message_id: message,
        direction: "outbound",
        status: "not_sent",
        actor_kind: "staff",
        actor_user_id: who.login,
        occurred_at: expect.any(Date),
      });

    const noteLine = (side: Desk, message: string) =>
      line(side, {
        support_message_id: message,
        direction: "internal",
        status: "recorded",
        actor_kind: "staff",
        actor_user_id: side.first.login,
        occurred_at: expect.any(Date),
      });

    it("records a mail that came in as written by the person outside", async () => {
      const parent = "<parent@writer.example.test>";

      const sent = await store(a, {
        email_headers: JSON.stringify({ messageId: parent }),
      });

      const answer = await receive(a, db, parent);
      expect(answer).toMatchObject({
        created: false,
        outcome: "routed",
        conversation_id: a.conversation,
      });

      await expect(history(a)).resolves.toHaveLength(2);
      await expect(lineOf(a, sent)).resolves.toEqual(replyLine(a, sent));
      const mail = readText(answer.message_id);
      await expect(lineOf(a, mail)).resolves.toEqual(inboundLine(a, mail));
      await expect(history(b)).resolves.toEqual([]);
    });

    it("records a mail that opens a new conversation under that conversation", async () => {
      await db.query(
        "UPDATE public.support_conversations SET status = 'resolved' WHERE tenant_id = $1",
        [a.tenant],
      );
      const answer = await receive(a);
      expect(answer).toMatchObject({ created: true });
      expect(answer.conversation_id).not.toBe(a.conversation);

      await expect(history(a)).resolves.toEqual([
        {
          ...inboundLine(a, readText(answer.message_id)),
          recipient_conversation_id: answer.conversation_id,
        },
      ]);
    });

    it("records a staff reply as not sent, because no mail goes out", async () => {
      const message = await reply(a);

      await expect(history(a)).resolves.toEqual([replyLine(a, message)]);
      await expect(history(b)).resolves.toEqual([]);
    });

    it("records a private note as internal", async () => {
      const message = await note(a);

      await expect(history(a)).resolves.toEqual([noteLine(a, message)]);
    });

    it("records the note that a macro writes", async () => {
      await expect(macro(a)).resolves.toMatchObject({ ok: true });
      const [message, ...others] = await messages(a);
      expect(others).toEqual([]);

      await expect(history(a)).resolves.toEqual([
        noteLine(a, readText(message?.id)),
      ]);
    });

    it("leaves no row for a draft, also when its state changes later", async () => {
      const draft = await reply(a, "draft");
      await expect(history(a)).resolves.toEqual([]);

      await db.query(
        "UPDATE public.support_messages SET delivery_state = 'queued' WHERE tenant_id = $1 AND id = $2",
        [a.tenant, draft],
      );

      await expect(history(a)).resolves.toEqual([]);
    });

    it("turns one mail, one reply, one draft, one note and one macro with a note into four rows", async () => {
      const received = await receive(a);
      const mail = readText(received.message_id);
      expect(received.created).toBe(true);
      expect(received.conversation_id).not.toBe(a.conversation);
      const answer = await reply(a);
      await reply(a, "draft");
      const typed = await note(a);
      await macro(a);

      const [byMacro, ...others] = (await messages(a)).filter(
        ({ id, type }) => type === "note" && id !== typed,
      );

      expect(others).toEqual([]);
      const macroNote = readText(byMacro?.id);
      await expect(history(a)).resolves.toHaveLength(4);
      await expect(lineOf(a, mail)).resolves.toEqual({
        ...inboundLine(a, mail),
        recipient_conversation_id: received.conversation_id,
      });
      await expect(lineOf(a, answer)).resolves.toEqual(replyLine(a, answer));
      await expect(lineOf(a, typed)).resolves.toEqual(noteLine(a, typed));
      await expect(lineOf(a, macroNote)).resolves.toEqual(
        noteLine(a, macroNote),
      );
    });

    it("holds no address, name, subject, text or file name of a message", async () => {
      await receive(a);
      await reply(a);
      await note(a);
      await macro(a);

      const rows = await history(a);
      expect(rows).toHaveLength(4);
      const text = JSON.stringify(rows);
      expect(WORDS.filter((word) => text.includes(word))).toEqual([]);

      const messagesAsText = await db.query(
        `SELECT string_agg(m::text || c::text || coalesce(f::text, ''), '') AS source
           FROM public.support_messages m
           JOIN public.support_conversations c ON (c.tenant_id, c.id) = (m.tenant_id, m.conversation_id)
           LEFT JOIN public.support_message_attachments f ON (f.tenant_id, f.message_id) = (m.tenant_id, m.id)
          WHERE m.tenant_id = $1`,
        [a.tenant],
      );

      const source = readText(readRow(messagesAsText.rows[0]).source);
      expect(WORDS.filter((word) => !source.includes(word))).toEqual([]);
    });

    it.each([
      ["outbound", "email", true, "internal", "recorded", "staff"],
      ["inbound", "note", true, "internal", "recorded", "staff"],
      ["outbound", "note", false, "internal", "recorded", "staff"],
      ["inbound", "note", false, "internal", "recorded", "staff"],
      ["outbound", "email", false, "outbound", "not_sent", "staff"],
      ["inbound", "email", false, "inbound", "recorded", "recipient"],
      ["outbound", "system", false, "internal", "recorded", "system"],
      ["inbound", "system", false, "internal", "recorded", "system"],
      ["outbound", "system", true, "internal", "recorded", "system"],
    ])(
      "reads a stored %s %s message with is_private %s as %s, %s, by %s",
      async (direction, type, hidden, reads, status, actor) => {
        const message = await store(a, {
          direction,
          type,
          is_private: hidden,
          delivery_state: "delivered",
        });

        await expect(history(a)).resolves.toEqual([
          line(a, {
            support_message_id: message,
            direction: reads,
            status,
            actor_kind: actor,
            actor_user_id: actor === "staff" ? a.first.login : null,
            occurred_at: new Date(POSTED),
          }),
        ]);
      },
    );

    it.each([
      "queued",
      "stored",
      "sending",
      "sent",
      "delivered",
      "bounced",
      "failed",
    ])(
      "says not sent for a reply stored as %s without a mail record",
      async (state) => {
        const message = await store(a, { delivery_state: state });

        await expect(lineOf(a, message)).resolves.toMatchObject({
          direction: "outbound",
          status: "not_sent",
        });
      },
    );

    it.each([
      ["an agent without a login", () => ({ id: "agent-none" })],
      ["an author without an agent", () => ({ id: "agent-unknown" })],
      ["an author without an ID", () => ({ name: "Wombat" })],
      [
        "an agent of another organization",
        () => ({ id: b.first.agent, email: "wombat@staff.example.test" }),
      ],
    ])("names no login for %s", async (_case, author) => {
      await db.query(
        `INSERT INTO public.support_agents (tenant_id, id, name, email)
         VALUES ($1, 'agent-none', 'Wombat', 'none@staff.example.test')`,
        [a.tenant],
      );
      const message = await store(a, { author: JSON.stringify(author()) });

      await expect(history(a)).resolves.toEqual([
        {
          ...replyLine(a, message),
          actor_kind: "system",
          actor_user_id: null,
        },
      ]);
    });

    it("names the login of its own organization when two organizations use one agent ID", async () => {
      for (const side of [a, b]) {
        await db.query(
          `INSERT INTO public.support_agents (tenant_id, id, user_id, name, email)
           VALUES ($1, 'agent-shared', $2, 'Wombat', 'shared@staff.example.test')`,
          [side.tenant, side.second.login],
        );
      }

      const author = JSON.stringify({ id: "agent-shared" });
      const ofA = await store(a, { author });
      const ofB = await store(b, { author });

      await expect(history(a)).resolves.toEqual([replyLine(a, ofA, a.second)]);
      await expect(history(b)).resolves.toEqual([replyLine(b, ofB, b.second)]);
    });

    it("leaves the row of a mailed reply to its mail record", async () => {
      await db.query("SET LOCAL ROLE service_role");

      const { rows } = await db.query(
        "SELECT public.mail_delivery_open($1, $2) AS result",
        [
          a.tenant,
          JSON.stringify({
            purpose: "correction_notice",
            source_kind: "operation_audit_event",
            source_id: randomUUID(),
            staged_gift_id: null,
            recipient_kind: "donor",
            recipient_id: a.donor,
            submission_key: `support-fixture/${randomUUID()}`,
            consent: { allowed: true },
            sender_ready: true,
            requested_at: new Date().toISOString(),
            request_digest: "a".repeat(64),
          }),
        ],
      );

      await db.query("RESET ROLE");
      const mail = readRowId(readRow(rows[0]).result);
      const mailed = await store(a, { outbound_send_log_id: mail });

      await expect(messages(a)).resolves.toEqual([
        { id: mailed, type: "email" },
      ]);
      await expect(history(a)).resolves.toEqual([
        expect.objectContaining({
          email_send_log_id: mail,
          support_message_id: null,
          status: "queued",
        }),
      ]);
    });

    it.each([
      ["a mail", mailIn],
      ["a reply", reply],
      ["a note", note],
    ])(
      "leaves no message when the history refuses %s",
      async (_case, act: (side: Desk) => Promise<string>) => {
        await forceFailure("communication_events");
        await refusedBy("forced_failure", () => act(a));

        await expect(messages(a)).resolves.toEqual([]);
        await expect(history(a)).resolves.toEqual([]);
      },
    );

    it("reports the failed step of a macro when the history refuses its note", async () => {
      await forceFailure("communication_events");

      await expect(macro(a)).resolves.toMatchObject({
        ok: false,
        outcomes: [{ status: "ok" }, { status: "failed" }],
      });
      await expect(messages(a)).resolves.toEqual([]);
      await expect(history(a)).resolves.toEqual([]);
    });

    it("leaves neither message nor row when a later step of the command fails", async () => {
      await forceFailure("support_audit_log");
      await refusedBy("forced_failure", () => reply(a));

      await expect(messages(a)).resolves.toEqual([]);
      await expect(history(a)).resolves.toEqual([]);
    });

    it("changes nothing in the message that a command stored", async () => {
      const { message } = await asStaff(
        a,
        "public.support_send_reply($1, $2, 'send', NULL, '<p>Yes</p>', 'Yes')",
        [a.tenant, a.conversation],
      );

      const { rows } = await db.query(
        "SELECT to_jsonb(m) AS now FROM public.support_messages m WHERE tenant_id = $1",
        [a.tenant],
      );

      expect(readRow(rows[0]).now).toEqual(message);
      expect(message).toMatchObject({ delivery_state: "queued" });
    });

    it("adds no row for older messages, and keeps the written rows through a rollback", async () => {
      const forward = migration(MIGRATION);
      const rollback = forward.replace("migrations/", "migrations/rollback_");
      const kept = await reply(a);
      const before = await history(a);
      expect(before).toHaveLength(1);

      await db.query(migrationBody(rollback));
      const without = await reply(a);
      await expect(history(a)).resolves.toEqual(before);

      await db.query(migrationBody(forward));
      await expect(history(a)).resolves.toEqual(before);
      const after = await reply(a);

      expect(
        new Set((await history(a)).map((row) => row.support_message_id)),
      ).toEqual(new Set([kept, after]));
      expect((await messages(a)).map(({ id }) => id)).toContain(without);
    });

    it("lets no request role call the writer or touch the history", async () => {
      const { rows } = await db.query(
        `SELECT r.rolname,
                has_function_privilege(r.oid, 'private.record_support_communication()', 'EXECUTE') AS calls,
                has_table_privilege(r.oid, 'public.communication_events', 'SELECT, INSERT, UPDATE, DELETE') AS touches
           FROM pg_roles r
          WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
          ORDER BY r.rolname COLLATE "C"`,
      );

      expect(rows).toEqual(
        ["anon", "authenticated", "service_role", "tenant_guard"].map(
          (rolname) => ({ rolname, calls: false, touches: false }),
        ),
      );
    });

    describe("with two connections", () => {
      const other = new Client({ connectionString: ADMIN_URL });

      beforeAll(() => other.connect());

      afterAll(() => other.end());

      async function committed(work: () => Promise<void>) {
        const made = {
          tenants: [a.tenant, b.tenant],
          users: [a, b].flatMap((side) => [
            side.first.login,
            side.second.login,
          ]),
        };

        await db.query("COMMIT");

        try {
          await work();
        } finally {
          await other.query("ROLLBACK");
          await db.query("ROLLBACK");
          await removeTenantsAndLogins(db, made);
        }

        await expect(leftovers(db, made)).resolves.toEqual({});
        await expect(foreignKeyOrphans(db)).resolves.toMatchObject({
          orphans: [],
        });
      }

      async function secondWaits<T>(
        first: () => Promise<T>,
        second: () => Promise<T>,
      ) {
        const { rows } = await other.query("SELECT pg_backend_pid() AS pid");
        const { pid } = readRow(rows[0]);
        await db.query("BEGIN");
        await other.query("BEGIN");
        const done = await first();
        const waiting = second();

        await expect
          .poll(async () =>
            readRows(
              (
                await db.query(
                  "SELECT cardinality(pg_blocking_pids($1)) AS blockers",
                  [pid],
                )
              ).rows,
            ),
          )
          .toEqual([{ blockers: 1 }]);
        await db.query("COMMIT");
        const answers = [done, await waiting] as const;
        await other.query("COMMIT");

        return answers;
      }

      it("gives two replies to one conversation at the same moment a row each", () =>
        committed(async () => {
          const [one, two] = await secondWaits(
            () => reply(a),
            () => reply(a, "send", { who: a.second, on: other }),
          );

          await expect(history(a)).resolves.toHaveLength(2);
          await expect(lineOf(a, one)).resolves.toEqual(replyLine(a, one));
          await expect(lineOf(a, two)).resolves.toEqual(
            replyLine(a, two, a.second),
          );
        }));

      it("gives a mail that two workers process at the same moment one message and one row", () =>
        committed(async () => {
          const [one, two] = await secondWaits(
            () => receive(a),
            () => receive(a, other),
          );

          expect(two.message_id).toBe(one.message_id);
          expect(two.conversation_id).toBe(one.conversation_id);
          expect(one.conversation_id).not.toBe(a.conversation);
          await expect(messages(a)).resolves.toHaveLength(1);
          await expect(history(a)).resolves.toEqual([
            {
              ...inboundLine(a, readText(one.message_id)),
              recipient_conversation_id: one.conversation_id,
            },
          ]);
        }));
    });
  },
);
