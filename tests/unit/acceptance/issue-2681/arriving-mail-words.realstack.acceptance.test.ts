import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import {
  asPerson,
  asServer,
  domainOf,
  idOf,
  inTransaction,
  serverOk,
} from "./receiving-harness";
import type { Ids, Person } from "./receiving-harness";
import { RECEIVING_ONLY_NEWEST_FIRST } from "./support-address-migrations";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NAME = "20270357366821_al1806_arriving_mail_words";

const MIGRATION = `supabase/migrations/${NAME}.sql`;

const ROLLBACK = `supabase/migrations/rollback_${NAME}.sql`;

const WORDS = [
  "from_email",
  "subject",
  "to_recipients",
  "cc_recipients",
  "bcc_recipients",
];

const SENDER = "wren@field.example.test";

const SUBJECT = "Quokka: the code is 481516";

const TEXT = "Quokka: please call me";

const REFUSED = "42501";

const KINDS = [
  "waiting",
  "fetching",
  "body failed",
  "read",
  "routing failed",
  "needs a route",
  "in Support",
] as const;

type Kind = (typeof KINDS)[number];

const STATES: Record<Kind, string> = {
  waiting: "processing",
  fetching: "processing",
  "body failed": "failed",
  read: "processing",
  "routing failed": "processing",
  "needs a route": "action_required",
  "in Support": "completed",
};

describe.skipIf(!ADMIN_URL)(
  "AL-1806: the words of arriving mail are read through Support only (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const store = async (tenant: string, name: string) => {
      const mail = {
        resend_email_id: `${name}-${tenant}`,
        event_id: `event-${name}-${tenant}`,
        from_email: SENDER,
        subject: SUBJECT,
        to_recipients: [`help@${domainOf(tenant)}`],
        cc_recipients: ["copy@field.example.test"],
        bcc_recipients: [],
        received_at: "2026-12-20T09:00:00Z",
      };

      const stored = await serverOk(db, "mail_inbound_store", [mail]);

      return { id: readText(stored.id), stored };
    };

    async function record(
      tenant: string,
      inbound: string,
      status: string,
      text: string | null,
    ) {
      await serverOk(db, "inbound_email_record_body", [
        tenant,
        inbound,
        status,
        1,
        text,
        null,
        `<${inbound}@field.example.test>`,
        null,
        [],
        status === "available" ? null : "provider_unavailable",
      ]);
    }

    async function dispatched(tenant: string, inbound: string) {
      const { rows } = await db.query(
        `insert into public.workflow_dispatch_requests
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, dispatched_at)
         values ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', $2::text,
                 'inbound-email-row/' || $2::text, 'dispatched', now())
         returning id`,
        [tenant, inbound],
      );

      return idOf(rows[0]);
    }

    async function route(tenant: string, inbound: string) {
      const routed = await serverOk(db, "inbound_email_route_to_support_hub", [
        tenant,
        inbound,
        "inbox",
        SENDER,
        null,
        [`help@${domainOf(tenant)}`],
        ["copy@field.example.test"],
        [],
        SUBJECT,
        `<${inbound}@field.example.test>`,
        null,
        [],
        TEXT,
        null,
        "2026-12-20T09:00:00Z",
      ]);

      await serverOk(db, "inbound_email_link_support_message", [
        tenant,
        inbound,
        routed.conversation_id,
        routed.message_id,
      ]);
    }

    async function everyKind(tenant: string) {
      await db.query(
        `insert into public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name, inbound_domain_proven)
         values ($1, true, $2, 'Help', $3)`,
        [tenant, `team@${domainOf(tenant)}`, domainOf(tenant)],
      );
      const messages = new Map<string, { kind: Kind; dispatch: string }>();

      for (const kind of KINDS) {
        const { id } = await store(tenant, kind);
        const dispatch = await dispatched(tenant, id);
        messages.set(id, { kind, dispatch });

        if (kind === "waiting") {
          continue;
        }

        if (kind === "fetching" || kind === "body failed") {
          await record(
            tenant,
            id,
            kind === "fetching" ? "attempt_failed" : "failed",
            null,
          );
          continue;
        }

        await record(tenant, id, "available", TEXT);

        if (kind === "routing failed") {
          await serverOk(db, "inbound_email_record_routing_failure", [
            tenant,
            id,
            dispatch,
          ]);
        }

        if (kind === "needs a route") {
          await serverOk(db, "inbound_email_ensure_routing_review", [
            tenant,
            id,
            "no_route",
            [],
          ]);
        }

        if (kind === "in Support") {
          await route(tenant, id);
        }
      }

      return messages;
    }

    const read = async (id: Ids, who: Person, sql: string) => {
      const answer = await asPerson(db, id, who, sql);
      expect(answer.code, answer.message).toBeNull();

      return answer.rows;
    };

    const whatStaffUse = async (id: Ids, who: Person = "AGENT") => ({
      rows: await read(
        id,
        who,
        `select id, body_retrieval_status, body_retrieval_attempts, body_retrieved_at, support_message_id, conversation_id,
                routing_failure_dispatch_id, attachment_count, attachment_retrieval_status, received_at, created_at
           from public.email_inbound_messages order by id`,
      ),
      reviews: await read(
        id,
        who,
        "select * from public.support_inbound_routing_reviews order by id",
      ),
      history: await read(
        id,
        who,
        "select verb, body, metadata, conversation_id, created_at from public.support_audit_log order by created_at, id",
      ),
      runs: await read(
        id,
        who,
        "select * from public.admin_workflow_run_summaries() order by dispatch_request_id",
      ),
      messages: await read(
        id,
        who,
        "select * from public.support_messages order by id",
      ),
      conversations: await read(
        id,
        who,
        "select * from public.support_conversations order by id",
      ),
    });

    it("keeps every row, state, review, history line and conversation that staff see today", () =>
      inTransaction(db, async (id) => {
        const tenant = readText(id.TA);
        const messages = await everyKind(tenant);

        await db.query("savepoint still_kept");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject({
          code: "55000",
          message: "arriving_mail_words: roll back 20270357366830 first",
        });
        await db.query("rollback to savepoint still_kept");

        await db.query("set constraints all immediate");

        for (const file of RECEIVING_ONLY_NEWEST_FIRST) {
          await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
        }

        await db.query(migrationBody(ROLLBACK));
        const before = await whatStaffUse(id);
        const earlier = await store(tenant, "stored before");

        await db.query(migrationBody(MIGRATION));
        const again = await store(tenant, "stored before");

        expect(again.stored).toEqual({ ...earlier.stored, created: false });
        await db.query(
          "delete from public.email_inbound_messages where id = $1",
          [earlier.id],
        );
        const after = await whatStaffUse(id);

        expect(after).toEqual(before);
        expect(after.rows).toHaveLength(KINDS.length);
        expect(
          Object.fromEntries(
            after.runs.map((run) => [
              messages.get(readText(run.subject_id))?.kind,
              run.state,
            ]),
          ),
        ).toEqual(STATES);
      }));

    it("shows a failed routing from the row and its history, and lets staff send it again", () =>
      inTransaction(db, async (id) => {
        const tenant = readText(id.TA);
        const messages = await everyKind(tenant);

        const [inbound, failed] =
          [...messages].find(([, { kind }]) => kind === "routing failed") ?? [];

        const { rows, history } = await whatStaffUse(id);

        expect(rows.find((row) => row.id === inbound)).toMatchObject({
          body_retrieval_status: "available",
          routing_failure_dispatch_id: failed?.dispatch,
          support_message_id: null,
        });
        expect(history).toEqual([
          expect.objectContaining({
            verb: "inbound_routing_failed",
            metadata: {
              inboundEmailId: inbound,
              dispatchRequestId: failed?.dispatch,
            },
          }),
        ]);

        const retry = await asPerson(
          db,
          id,
          "AGENT",
          "select public.support_retry_inbound_routing($1, $2, $3) as answer",
          [tenant, inbound, failed?.dispatch],
        );

        expect(retry.value).toEqual({ status: "queued_for_recovery" });
      }));

    it("keeps the words of every stored message from signed-in people", () =>
      inTransaction(db, async (id) => {
        await everyKind(readText(id.TA));

        for (const who of [
          "ADMIN",
          "AGENT",
          "CARER",
          "DONOR",
          "BRAVO",
        ] as const) {
          for (const column of [
            ...WORDS,
            "parsed_text",
            "parsed_html",
            "payload",
            "message_id_header",
            "in_reply_to_header",
            "references_headers",
            "reply_to_addresses",
          ]) {
            const shown = await asPerson(
              db,
              id,
              who,
              `select ${column} from public.email_inbound_messages`,
            );

            const guessed = await asPerson(
              db,
              id,
              who,
              `select id from public.email_inbound_messages where ${column}::text like '%Quokka%'`,
            );

            expect([who, column, shown.code, guessed.code]).toEqual([
              who,
              column,
              REFUSED,
              REFUSED,
            ]);
          }
        }

        const { rows, reviews, history, runs } = await whatStaffUse(id);

        expect(rows).toHaveLength(KINDS.length);
        expect(JSON.stringify({ rows, reviews, history, runs })).not.toMatch(
          /Quokka|wren@|copy@/,
        );
      }));

    it("gives staff the same words through the Support message once it exists", () =>
      inTransaction(db, async (id) => {
        const tenant = readText(id.TA);
        const messages = await everyKind(tenant);

        const [inbound] =
          [...messages].find(([, { kind }]) => kind === "in Support") ?? [];

        const [message] = await read(
          id,
          "AGENT",
          `select m.author, m.body, m.email_headers, c.subject, c.external_contact_email, m.posted_at
             from public.support_messages m
             join public.support_conversations c on c.tenant_id = m.tenant_id and c.id = m.conversation_id
            where m.inbound_email_id = '${inbound}'`,
        );

        const row = readRow(message);

        const stored = await db.query(
          "select from_email, subject, to_recipients, cc_recipients, parsed_text from public.email_inbound_messages where id = $1",
          [inbound],
        );

        expect(stored.rows).toEqual([
          {
            from_email: SENDER,
            subject: SUBJECT,
            to_recipients: [`help@${domainOf(tenant)}`],
            cc_recipients: ["copy@field.example.test"],
            parsed_text: TEXT,
          },
        ]);
        expect(row).toMatchObject({
          external_contact_email: SENDER,
          subject: SUBJECT,
          body: { text: TEXT },
        });
        expect(JSON.stringify([row.author, row.email_headers])).toContain(
          SENDER,
        );
        expect(JSON.stringify(row.email_headers)).toContain(
          `help@${domainOf(tenant)}`,
        );
        expect(JSON.stringify(row.email_headers)).toContain(
          "copy@field.example.test",
        );

        const other = await read(
          id,
          "BRAVO",
          "select id from public.support_messages",
        );

        expect(other).toEqual([]);
      }));

    it("leaves the worker its reading rights", () =>
      inTransaction(db, async (id) => {
        const tenant = readText(id.TA);
        await everyKind(tenant);

        const worker = await asServer(db, "mail_inbound_store", [
          {
            resend_email_id: `waiting-${tenant}`,
            event_id: "a later copy",
            to_recipients: [`help@${domainOf(tenant)}`],
          },
        ]);

        expect(worker.value).toMatchObject({ stored: true, created: false });

        for (const role of ["service_role", "tenant_guard"]) {
          const { rows } = await db.query(
            `select bool_and(has_column_privilege($1, 'public.email_inbound_messages', word, 'select')) as allowed
               from unnest($2::text[]) as word`,
            [role, WORDS],
          );

          expect(rows).toEqual([{ allowed: true }]);
        }
      }));
  },
);
