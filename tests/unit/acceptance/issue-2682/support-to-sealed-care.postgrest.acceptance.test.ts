import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { createAuditLogger } from "@asym/lib/audit/logger";
import type { Database, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  aroundEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET as getConversations } from "../../../../apps/admin/app/api/admin/support/conversations/route";
import { GET as getConversation } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/route";
import { PATCH as patchAssignee } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/assign/route";
import { PATCH as patchLabels } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/labels/route";
import { GET as getMessages } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/messages/route";
import { POST as postSupportNote } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/notes/route";
import { PATCH as patchPriority } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/priority/route";
import { POST as postReply } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/replies/route";
import { PATCH as patchStatus } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/status/route";
import { POST as postTransfer } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/transfer/route";
import { GET as getUnassigned } from "../../../../apps/admin/app/api/admin/support/conversations/unassigned/route";
import { GET as getCounts } from "../../../../apps/admin/app/api/admin/support/counts/route";
import { GET as getInboxes } from "../../../../apps/admin/app/api/admin/support/inboxes/route";
import { GET as getReports } from "../../../../apps/admin/app/api/admin/support/reports/route";
import { GET as getRecords } from "../../../../packages/api/src/admin/crm";
import { GET as getNotes } from "../../../../packages/api/src/admin/crm/notes";
import { GET as exportCrmReport } from "../../../../packages/api/src/admin/crm/reports/export";
import { GET as getDashboard } from "../../../../packages/api/src/admin/member-care/dashboard";
import { GET as getDirectory } from "../../../../packages/api/src/admin/member-care/directory";
import { GET as getDetail } from "../../../../packages/api/src/admin/member-care/directory-detail";
import { GET_REVIEWS as getReviews } from "../../../../packages/api/src/admin/member-care/emergency-access";
import {
  GET as getIntake,
  GET_LIST as getIntakes,
  GET_OF_CASE as getCaseIntakes,
  GET_RECEIVING as getReceiving,
  PATCH as patchIntake,
  POST_CASE as postIntakeCase,
  PUT_RECEIVER as putReceiver,
} from "../../../../packages/api/src/admin/member-care/intakes";
import {
  GET as getCase,
  GET_LOG as getLog,
  GET_PEOPLE as getPeople,
  POST_ENTRY as postEntry,
} from "../../../../packages/api/src/admin/member-care/sealed-case";
import { GET as getCases } from "../../../../packages/api/src/admin/member-care/sealed-cases";
import { GET as getMissionaries } from "../../../../packages/api/src/admin/missionary-directory";
import { GET as exportSupportReport } from "../../../../packages/api/src/admin/support-hub/report-export";
import { SUPPORT_REPORT_SLICES } from "../../../../packages/api/src/admin/support-hub/report-series";
import { GET as getWorkers } from "../../../../packages/api/src/admin/workers/read";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import {
  readColumn,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { removeSensitiveReads } from "../../../fixtures/sensitive-reads";

vi.hoisted(() => {
  const key = process.env.MEMBER_CARE_IT_ANON_KEY;

  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.MEMBER_CARE_IT_SUPABASE_URL,
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY,
  );
});

const url = process.env.MEMBER_CARE_IT_SUPABASE_URL;
const WORD = "Quokka";
const SENDER = "wren@field.example.test";
const SUBJECT = `${WORD}: I cannot go on`;
const PURPOSE = "Lantern-purpose";
const NOTE = "Lantern-note";
const SEALED_WORDS = new RegExp(`${WORD}|Lantern|${SENDER}`, "i");
const EXPORT_ACTIONS = ["crm_export_created", "support_report_exported"];

const EXPORT_PERIOD =
  "from=2026-11-01T00:00:00Z&to=2100-01-01T00:00:00Z&format=";

const PEOPLE = {
  helper: ["development", false, true],
  colleague: ["finance", false, true],
  administrator: ["development", true, true],
  carer: ["member_care", false, false],
  second: ["member_care", false, false],
  outsider: ["member_care", false, false],
} as const;

const OUTSIDE = ["helper", "colleague", "administrator", "outsider"] as const;

type Name = keyof typeof PEOPLE;

type Actor = { userId: string; token: string; assignment: string };

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string; assignmentId: string }> },
) => Promise<Response>;

type Ask = {
  id?: string;
  method?: string;
  search?: string;
  body?: JsonObject;
};

type Mail = { messageId: string; text: string; answers?: string };

const items = (value: unknown) => readRows(Array.isArray(value) ? value : []);

const post = (body: JsonObject = {}): Ask => ({ method: "POST", body });

const patch = (body: JsonObject): Ask => ({ method: "PATCH", body });

const newRequest = () => ({ requestId: randomUUID() });

const privileged = vi.fn(() => {
  throw new Error("The story used the service key");
});

aroundEach(async (run) => {
  await withRequestStore(new NextRequest("http://localhost/api/admin"), () =>
    runWithOperationResources(
      { createAuditLogger, getAdminClient: privileged },
      run,
    ),
  );
});

describe.skipIf(!url && process.env.MEMBER_CARE_IT_REQUIRED !== "1")(
  "AL-2682: a cry for help reaches Support and becomes a sealed care case (PostgREST)",
  () => {
    const tenant = randomUUID();
    const worker = randomUUID();
    const actors = new Map<Name, Actor>();
    const key = process.env.MEMBER_CARE_IT_ANON_KEY ?? "";
    const serviceKey = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY ?? "";

    const db = new Client({
      connectionString: process.env.MEMBER_CARE_IT_ADMIN_DATABASE_URL,
    });

    const service = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };

    function actor(name: Name) {
      const found = actors.get(name);
      assert.isDefined(found);

      return found;
    }

    async function createActor(name: Name) {
      assert.isDefined(url);
      const email = `al2682-${name}-${randomUUID().slice(0, 8)}@example.test`;
      const password = `Al2682-${randomUUID()}`;

      const created = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: service,
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          user_metadata: { first_name: name, last_name: "Fixture" },
        }),
      });

      const userId = readRowId(await created.json());
      const assignment = randomUUID();
      const [role, admin, agent] = PEOPLE[name];
      await db.query("delete from authz.memberships where user_id = $1", [
        userId,
      ]);
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, $3, 'staff', $4, $5)`,
        [assignment, userId, tenant, role, admin],
      );

      if (agent) {
        await db.query(
          `insert into public.support_agents (tenant_id, id, user_id, name, email)
           values ($1, $2, $3, $2, $4)`,
          [tenant, name, userId, email],
        );
      }

      const client = createClient<Database>(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data } = await client.auth.signInWithPassword({
        email,
        password,
      });

      assert.isNotNull(data.session);
      actors.set(name, {
        userId,
        assignment,
        token: data.session.access_token,
      });
      await db.query(
        `insert into private.staff_sessions (session_id, last_seen_at)
         select id, clock_timestamp() from auth.sessions where user_id = $1
         on conflict (session_id) do update set last_seen_at = excluded.last_seen_at`,
        [userId],
      );
      await db.query(
        `insert into private.staff_session_proofs (session_id, tenant_id, proved_at, method)
         select id, $2, clock_timestamp(), 'password' from auth.sessions where user_id = $1`,
        [userId, tenant],
      );
    }

    async function ask(name: Name, handler: Handler, options: Ask = {}) {
      const caller = actor(name);
      const { id = worker, method = "GET", search = "", body } = options;

      const response = await handler(
        new NextRequest(new URL(`/api/admin/x${search}`, url), {
          method,
          headers: {
            authorization: `Bearer ${caller.token}`,
            "x-asym-role-class": "staff",
            "sec-fetch-site": "same-origin",
            "x-asym-tenant": tenant,
            "x-asym-assignment": caller.assignment,
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ id, assignmentId: id }) },
      );

      const text = await response.text();

      const received: unknown = response.headers
        .get("content-type")
        ?.startsWith("text/csv")
        ? { file: text }
        : JSON.parse(text);

      const answer = Array.isArray(received)
        ? { rows: received }
        : readRow(received);

      return {
        status: response.status,
        headers: Object.fromEntries(
          [...response.headers].filter(
            ([header]) =>
              header !== "x-request-id" && header !== "content-disposition",
          ),
        ),
        answer: Object.fromEntries(
          Object.entries(answer).filter(
            ([field]) => field !== "requestId" && field !== "generatedAt",
          ),
        ),
      };
    }

    async function ok(name: Name, handler: Handler, options: Ask = {}) {
      const result = await ask(name, handler, options);
      expect(result.status, JSON.stringify(result.answer)).toBeLessThan(300);

      return result.answer;
    }

    async function everythingSeenBy(name: Name) {
      const reads: [string, Handler, string?][] = [
        ["Support list", getConversations, "?status=all"],
        ["Support open list", getConversations, "?status=open"],
        ["Support search", getConversations, `?status=all&q=${WORD}`],
        ["Support search by sender", getConversations, `?q=${SENDER}`],
        ["Support unassigned", getUnassigned],
        ["Support unassigned search", getUnassigned, `?q=${WORD}`],
        ["Support unassigned search by sender", getUnassigned, `?q=${SENDER}`],
        ["Support counts", getCounts],
        ["Support inboxes", getInboxes],
        ["Support reports", getReports],
        ...SUPPORT_REPORT_SLICES.flatMap((slice) =>
          ["csv", "json"].map((format): [string, Handler, string] => [
            `Support export of ${slice} as ${format}`,
            exportSupportReport,
            `?slice=${slice}&${EXPORT_PERIOD}${format}`,
          ]),
        ),
        ["CRM records", getRecords],
        ["CRM search", getRecords, `?q=${WORD}`],
        ["CRM search for the worker", getRecords, "?q=Wyn"],
        ["CRM notes", getNotes],
        ["CRM export", exportCrmReport, "?slice=missionaries"],
        ["missionaries", getMissionaries],
        ["workers", getWorkers],
        ["care dashboard", getDashboard],
        ["care directory", getDirectory],
        ["care worker", getDetail],
        ["care cases", getCases],
        ["care reviews", getReviews],
        ["care conversations", getIntakes, "?closed=false"],
        ["closed care conversations", getIntakes, "?closed=true"],
      ];

      const seen = new Map<string, Awaited<ReturnType<typeof ask>>>();

      for (const [label, handler, search] of reads) {
        seen.set(label, await ask(name, handler, { search }));
      }

      return seen;
    }

    const everythingSeenOutside = async () =>
      new Map(
        await Promise.all(
          OUTSIDE.map(
            async (name) => [name, await everythingSeenBy(name)] as const,
          ),
        ),
      );

    async function sharedRows() {
      const { rows } = await db.query(
        `select (select count(*) from public.audit_logs
                  where tenant_id = $1 and action <> all($2))::int as audit,
                (select count(*) from public.support_audit_log where tenant_id = $1)::int as support,
                (select count(*) from public.crm_command_logs where tenant_id = $1)::int as commands,
                (select count(*) from public.notification_queue where tenant_id = $1)::int as queue`,
        [tenant, EXPORT_ACTIONS],
      );

      return readRows(rows);
    }

    async function asServer(fn: string, args: readonly unknown[]) {
      await db.query("begin");
      await db.query("set local role service_role");

      const { rows } = await db.query(
        `select public.${fn}(${args.map((_, index) => `$${index + 1}`).join(", ")}) as r`,
        [...args],
      );

      await db.query("commit");

      return readColumn(rows[0], "r");
    }

    async function mailArrives({ messageId, text, answers }: Mail) {
      const subject = answers ? `Re: ${SUBJECT}` : SUBJECT;
      const references = answers ? [answers] : [];

      const { rows } = await db.query(
        `insert into public.email_inbound_messages
           (tenant_id, resend_email_id, from_email, subject, to_recipients, received_at, payload)
         values ($1, gen_random_uuid()::text, $2, $3, '{help@example.test}', now(), $4) returning id`,
        [tenant, SENDER, subject, { subject }],
      );

      const inbound = readRowId(rows[0]);
      await asServer("inbound_email_record_body", [
        tenant,
        inbound,
        "available",
        1,
        text,
        null,
        messageId,
        answers ?? null,
        references,
        null,
      ]);

      const routed = await asServer("inbound_email_route_to_support_hub", [
        tenant,
        inbound,
        "inbox",
        SENDER,
        null,
        ["help@example.test"],
        [],
        [],
        subject,
        messageId,
        answers ?? null,
        references,
        text,
        null,
        "2026-12-26T09:00:00Z",
      ]);

      return readRow(routed);
    }

    beforeAll(async () => {
      await db.connect();
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2682', 'acc2682-' || $1::uuid::text)",
        [tenant],
      );
      await db.query(
        `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
        [tenant],
      );
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Wyn Worker')",
        [worker, tenant],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id, health_status)
         values ($1, $2, $2, $1, 'healthy')`,
        [worker, tenant],
      );

      for (const name of [
        "helper",
        "colleague",
        "administrator",
        "carer",
        "second",
        "outsider",
      ] as const) {
        await createActor(name);
      }

      for (const seed of [
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
         values ($1, 'inbox', 'Help', 'help@example.test', 'help@example.test', 'Help', true)`,
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, external_contact_email, assignee_agent_id,
            created_at, first_message_at, last_message_at, last_customer_message_at, last_message_direction)
         values ($1, 'other', 'inbox', 'Receipt', 'open', 'dana@example.test', 'helper',
                 '2026-11-20', '2026-11-20', '2026-11-20', '2099-01-01', 'inbound')`,
        `insert into public.support_messages
           (tenant_id, id, conversation_id, type, direction, delivery_state, author, body, posted_at)
         values ($1, 'asked', 'other', 'email', 'inbound', 'delivered', '{"id": "donor"}', '{"text": "Hi"}', '2026-11-20')`,
      ]) {
        await db.query(seed, [tenant]);
      }
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await removeSensitiveReads(
        db,
        [...actors.values()].map(({ userId }) => userId),
      );

      for (const table of [
        "private.sealed_care_log",
        "private.sealed_care_intake_messages",
        "private.sealed_care_intakes",
        "private.sealed_care_receivers",
        "private.sealed_care_entries",
        "private.sealed_care_participants",
        "private.sealed_care_cases",
        "private.staff_session_proofs",
        "public.communication_events",
        "public.email_inbound_messages",
        "public.support_inboxes",
        "public.support_agents",
        "public.ministry_profile_revisions",
        "public.missionaries",
        "public.parties",
        "authz.memberships",
      ]) {
        await db.query(`delete from ${table} where tenant_id = $1`, [tenant]);
      }

      for (const { userId } of actors.values()) {
        const removed = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
          method: "DELETE",
          headers: service,
        });

        if (!removed.ok) {
          throw new Error(`Couldn’t remove a fixture login: ${removed.status}`);
        }
      }

      await db.query(
        "update public.tenants set status = 'closed' where id = $1",
        [tenant],
      );
      await db.end();
    }, 60_000);

    async function sameAsUnknown(
      name: Name,
      id: string,
      calls: readonly (readonly [Handler, (id: string) => Ask])[],
      expected: { status: number; answer?: JsonObject },
    ) {
      for (const [handler, options] of calls) {
        const unknown = randomUUID();
        const answer = await ask(name, handler, { ...options(id), id });
        expect(answer).toEqual(expect.objectContaining(expected));
        expect(JSON.stringify(answer)).not.toMatch(SEALED_WORDS);
        await expect(
          ask(name, handler, { ...options(unknown), id: unknown }),
        ).resolves.toEqual(answer);
      }
    }

    it("takes a conversation from Support to a sealed case, and shows everybody else what they would see had it never been written", async () => {
      for (const name of ["carer", "second"] as const) {
        await ok(name, putReceiver, {
          method: "PUT",
          body: { userId: actor(name).userId, receives: true },
        });
      }

      const before = await everythingSeenOutside();

      for (const name of OUTSIDE) {
        expect(Object.fromEntries(before.get(name) ?? [])).toMatchObject({
          "Support list": { status: 200, answer: { conversations: [{}] } },
          "Support search": { status: 200, answer: { conversations: [] } },
          "Support unassigned": {
            status: 200,
            answer: { conversations: [], total: 0 },
          },
          "Support export of volume as csv": { status: 200 },
          "CRM export": { status: 200 },
          ...(name === "outsider"
            ? {
                "care dashboard": { status: 200 },
                "care cases": { status: 200, answer: { cases: [] } },
                "care conversations": { status: 200, answer: { items: [] } },
              }
            : {
                "care dashboard": { status: 403 },
                "care conversations": { status: 403 },
              }),
        });
      }

      const shared = await sharedRows();

      const { conversation_id } = await mailArrives({
        messageId: "<first@field.example.test>",
        text: `${WORD} first`,
      });

      const conversation = readText(conversation_id);
      await ok("helper", postSupportNote, {
        ...post({ conversationId: conversation, bodyText: `${WORD} note` }),
        id: conversation,
      });

      for (const [name, seen] of await everythingSeenOutside()) {
        expect(JSON.stringify(seen.get("Support search"))).toMatch(
          SEALED_WORDS,
        );
        expect(seen.get("Support counts")).not.toEqual(
          before.get(name)?.get("Support counts"),
        );

        for (const read of [
          "Support unassigned",
          "Support unassigned search",
          "Support unassigned search by sender",
        ]) {
          expect(seen.get(read), read).toMatchObject({
            answer: { conversations: [{ id: conversation }], total: 1 },
          });
        }
      }

      for (const name of ["helper", "colleague"] as const) {
        await expect(
          ok(name, postTransfer, { ...post(), id: conversation }),
        ).resolves.toEqual({ transferred: true });
      }

      async function nobodyElseSeesIt() {
        for (const [name, after] of await everythingSeenOutside()) {
          expect(after).toEqual(before.get(name));
          expect(JSON.stringify([...after])).not.toMatch(SEALED_WORDS);
        }

        await expect(sharedRows()).resolves.toEqual(shared);
      }

      await nobodyElseSeesIt();

      const waiting = await ok("carer", getIntakes, {
        search: "?closed=false",
      });

      expect(items(waiting.items)).toMatchObject([
        { subject: SUBJECT, sender_email: SENDER },
      ]);
      const intake = readRowId(items(waiting.items)[0]);

      for (const name of ["carer", "second"] as const) {
        const opened = await ok(name, getIntake, { id: intake });
        expect(items(opened.messages).map((message) => message.kind)).toEqual([
          "received",
          "note",
        ]);
        expect(JSON.stringify(opened.messages)).toContain(`${WORD} first`);
        expect(items(opened.people)).toHaveLength(2);
      }

      const started = await ok("carer", postIntakeCase, {
        ...post({ personnelId: worker, purpose: PURPOSE, ...newRequest() }),
        id: intake,
      });

      const caseId = readRowId(started);
      await ok("carer", postEntry, {
        ...post({ content: NOTE, ...newRequest() }),
        id: caseId,
      });
      await mailArrives({
        messageId: "<second@field.example.test>",
        text: `${WORD} later`,
        answers: "<first@field.example.test>",
      });

      await nobodyElseSeesIt();

      const answered = await ok("carer", getIntake, { id: intake });
      expect(items(answered.messages)).toHaveLength(3);
      expect(JSON.stringify(answered.messages)).toContain(`${WORD} later`);

      const ofCase = await ok("carer", getCaseIntakes, { id: caseId });
      expect(items(ofCase.items)).toMatchObject([{ id: intake }]);

      const messageWrites: [Handler, (id: string) => Ask][] = [
        [postSupportNote, (id) => post({ conversationId: id, bodyText: "Hi" })],
        [
          postReply,
          (id) =>
            post({
              conversationId: id,
              payload: { json: {}, text: "Hi", html: "" },
            }),
        ],
      ];

      const conversationActions: [Handler, (id: string) => Ask][] = [
        [
          patchAssignee,
          (id) =>
            patch({
              conversationId: id,
              assigneeAgentId: "helper",
              expectedAssigneeAgentId: null,
              ...newRequest(),
            }),
        ],
        [
          patchStatus,
          (id) => patch({ conversationId: id, status: "resolved" }),
        ],
        [
          patchPriority,
          (id) => patch({ conversationId: id, priority: "high" }),
        ],
        [
          patchLabels,
          (id) => patch({ conversationId: id, labelId: "label-finance" }),
        ],
      ];

      const missing = { status: 404, answer: { error: "Not found." } };

      for (const name of OUTSIDE) {
        const visit = await ask(name, getConversation, { id: conversation });
        expect(visit.status).toBe(410);
        expect(JSON.stringify(visit)).not.toMatch(/care|seal/i);
        await sameAsUnknown(name, conversation, [[getMessages, () => ({})]], {
          status: 200,
          answer: { messages: [] },
        });
        await sameAsUnknown(
          name,
          conversation,
          messageWrites,
          name === "outsider"
            ? { status: 403, answer: { error: "Forbidden." } }
            : missing,
        );
        await sameAsUnknown(name, conversation, conversationActions, missing);
      }

      const intakeCalls = [
        [getIntake, {}],
        [patchIntake, patch({ closed: true })],
        [
          postIntakeCase,
          post({ personnelId: worker, purpose: PURPOSE, ...newRequest() }),
        ],
      ] as const;

      const caseCalls = [
        [getCase, {}],
        [getLog, {}],
        [getPeople, {}],
        [getCaseIntakes, {}],
        [postEntry, post({ content: NOTE, ...newRequest() })],
      ] as const;

      for (const [name, status] of [
        ["second", 404],
        ["outsider", 404],
        ["helper", 403],
        ["administrator", 403],
      ] as const) {
        await sameAsUnknown(
          name,
          intake,
          intakeCalls.map(([handler, options]) => [handler, () => options]),
          { status },
        );
        await sameAsUnknown(
          name,
          caseId,
          caseCalls.map(([handler, options]) => [handler, () => options]),
          { status },
        );
      }

      await sameAsUnknown(
        "outsider",
        conversation,
        [[postTransfer, () => post()]],
        { status: 403 },
      );

      await expect(
        ok("second", getIntakes, { search: "?closed=false" }),
      ).resolves.toMatchObject({ items: [] });

      const receiving = await ok("outsider", getReceiving);
      expect(JSON.stringify(receiving)).not.toMatch(SEALED_WORDS);
      await nobodyElseSeesIt();
      expect(privileged).not.toHaveBeenCalled();
    }, 240_000);
  },
);
