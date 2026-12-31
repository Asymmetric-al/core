import { randomBytes, randomUUID } from "node:crypto";

import type { getAuthContext } from "@asym/auth/context";
import {
  sealedCareIntakeSchema,
  sealedCareIntakesSchema,
} from "@asym/database/sealed-care";
import type { Json } from "@asym/database/types";
import { sendPreparedEmail } from "@asym/email";
import { Client } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  readReplyDesk,
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { deliverFrozenMail } from "../../../../packages/api/src/email/frozen-mail";
import type {
  FrozenMailDependencies,
  FrozenMailSender,
} from "../../../../packages/api/src/email/frozen-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import {
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { createProviderSession } from "../shared/provider-session";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { dispatchClient, dispatchTransport } from "./wp8b-3-inbound-transport";
import {
  ADMIN_URL,
  holdMailPart,
  IN_MIGRATE_JOB,
  MAIL_PART_WAIT_MS,
  mailSide,
  releaseMailPart,
  serviceClient,
  sessionClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";

const FORWARD = [
  "supabase/migrations/20270357366768_al1743_support_reply.sql",
  "supabase/migrations/20270357366769_al1743_validate_support_reply_checks.sql",
];

const ROLLBACK =
  "supabase/migrations/rollback_20270357366768_al1743_support_reply.sql";

const RETRIES = "supabase/migrations/20270357366658_al897_frozen_retries.sql";

const UNDO_RETRIES =
  "supabase/migrations/rollback_20270357366658_al897_frozen_retries.sql";

const EARLIER_ROLLBACKS = [
  "supabase/migrations/rollback_20270357366577_al2899_support_handover.sql",
  "supabase/migrations/rollback_20270357366583_al2671_support_reply_plans.sql",
];

const EARLIER = new Set<unknown>([
  "private.frozen_mail_state",
  "private.mail_open_frozen",
  "tenant_guard.mail_frozen_claim",
]);

const API_KEY = "re_fixture_not_a_key";

const WRITER = "jane@writer.example.test";

const ANSWERS = "answers@home.example.test";

const SUBJECT = "Question about my gift";

const OURS = "<111-222-333@mail.example.test>";

const OTHER_DIGEST = "0".repeat(64);

const sentSchema = z.looseObject({
  from: z.string(),
  to: z.string(),
  reply_to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  headers: z.record(z.string(), z.string()),
  tags: z.array(z.object({ name: z.string(), value: z.string() })),
});

type Person = {
  login: string;
  assignment: string;
  agent: string;
  answer: typeof fetch;
  ports: ReplyMailPorts;
};

type Desk = MailSide & {
  domain: string;
  inbox: string;
  first: Person;
  second: Person;
};

type Incoming = {
  answersTo?: string[] | null;
  from?: string;
  to?: string[];
  cc?: string[];
  header?: string;
  thread?: string;
  earlier?: string[];
  subject?: string;
  kind?: "human" | "automatic" | "delivery_report";
};

const words = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1743 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const tenants: string[] = [];
    const users: string[] = [];
    const steps: (Response | Promise<Response>)[] = [];
    const calls: z.infer<typeof sentSchema>[] = [];
    let desk: Desk;

    const accepted = () => Response.json({ id: `msg_${randomUUID()}` });

    const provider = async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(sentSchema.parse(await new Response(init?.body).json()));

      return (await steps.shift()) ?? accepted();
    };

    const callBegun = () =>
      expect.poll(() => calls.length, { timeout: 20_000 }).toBe(1);

    async function rowOf(sql: string, args: unknown[] = [], on = db) {
      return readRow((await on.query(sql, args)).rows[0]);
    }

    const countOf = async (sql: string, args: unknown[]) =>
      Number((await rowOf(`SELECT count(*) AS n FROM ${sql}`, args)).n);

    async function blockedBy(holder: number) {
      const waiting = async () =>
        Number(
          (
            await rowOf(
              "SELECT max(pid) AS pid FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))",
              [holder],
            )
          ).pid,
        );

      await expect.poll(waiting, { timeout: 20_000 }).toBeGreaterThan(0);

      return await waiting();
    }

    async function holding(
      work: (holder: Client, pid: number) => Promise<void>,
    ) {
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        await holder.query("BEGIN");

        const { pid } = await rowOf(
          "SELECT pg_backend_pid() AS pid",
          [],
          holder,
        );

        await work(holder, Number(pid));
      } finally {
        await holder.end();
      }
    }

    async function readSender(tenantId: string): Promise<FrozenMailSender> {
      const row = await rowOf(
        `SELECT id, default_from_email, default_from_name, resend_api_key_encrypted
           FROM public.tenant_email_settings WHERE tenant_id = $1`,
        [tenantId],
      );

      return {
        id: readText(row.id),
        is_connected: true,
        default_from_email: readText(row.default_from_email),
        default_from_name: readText(row.default_from_name),
        reply_to_email: null,
        resend_api_key_encrypted: readText(row.resend_api_key_encrypted),
      };
    }

    const answering =
      (client: ReturnType<typeof serviceClient>): typeof fetch =>
      async (input, init) => {
        const { pathname } = postgrestRequestUrl(input);

        const { data, error } = await client.rpc(
          readText(/\/rpc\/(\w+)$/.exec(pathname)?.[1]),
          readRow(await new Response(init?.body).json()),
        );

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      };

    const answerWorker = answering(serviceClient(ADMIN_URL));
    const worker = createFakeSupabaseClient(answerWorker);

    const mail: FrozenMailDependencies = {
      isEnabled: () => true,
      readSender,
      sendPreparedEmail,
      audit: async () => undefined,
    };

    const deliver: ReplyMailPorts["deliver"] = async (record) => {
      await deliverFrozenMail(
        worker,
        { ...record, purpose: "support_reply" },
        mail,
      );
    };

    async function sessionOf(
      login: string,
      tenant: string,
      assignment: string,
      role: string,
    ) {
      const session = await createProviderSession(
        db,
        login,
        role === "staff" ? tenant : undefined,
      );

      return answering(
        sessionClient(ADMIN_URL, {
          claims: JSON.stringify({
            session_id: session,
            sub: login,
            role: "authenticated",
          }),
          headers: JSON.stringify({
            "x-asym-tenant": tenant,
            "x-asym-assignment": assignment,
          }),
        }),
      );
    }

    async function person(
      tenant: string,
      name: string,
      { role = "staff", staffRole = "development", agent = true } = {},
    ): Promise<Person> {
      const login = randomUUID();
      const email = `${name.toLowerCase()}-${login}@staff.example.test`;
      users.push(login);
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
        login,
        email,
      ]);

      const assignment = readRowId(
        await rowOf(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [login, tenant, role, role === "staff" ? staffRole : null],
        ),
      );

      const id = `agent-${randomUUID()}`;

      if (agent) {
        await db.query(
          `INSERT INTO public.support_agents (tenant_id, id, user_id, name, email, title)
           VALUES ($1, $2, $3, $4, $5, 'Donor care')`,
          [tenant, id, login, name, email],
        );
      }

      const answer = await sessionOf(login, tenant, assignment, role);

      return {
        login,
        assignment,
        agent: id,
        answer,
        ports: {
          tenantId: tenant,
          session: createFakeSupabaseClient(answer),
          isEnabled: () => true,
          readSender,
          deliver,
        },
      };
    }

    async function newDesk(label: string): Promise<Desk> {
      const side = await mailSide(db, label);
      tenants.push(side.tenant);
      const domain = `d${side.tenant.slice(0, 8)}.example.test`;
      const inbox = `inbox-${randomUUID()}`;
      await db.query(
        `INSERT INTO public.tenant_email_settings
           (tenant_id, is_connected, default_from_email, default_from_name, resend_api_key_encrypted,
            inbound_domain_proven, inbound_domain_proven_at)
         VALUES ($1, true, 'office@' || $2::text, 'Hope Mission', $3, $2::text, now())`,
        [side.tenant, domain, encryptResendApiKey(API_KEY)],
      );
      await db.query(
        `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         VALUES ($1, $2, 'Help', 'help@' || $3::text, 'helpdesk@' || $3::text, 'Help')`,
        [side.tenant, inbox, domain],
      );

      return {
        ...side,
        domain,
        inbox,
        first: await person(side.tenant, "Ana"),
        second: await person(side.tenant, "Ben"),
      };
    }

    async function store(
      side: Desk,
      {
        answersTo = [],
        from = WRITER,
        to = [`help@${side.domain}`],
        cc = [],
        header = `<${randomUUID()}@writer.example.test>`,
        thread,
        earlier = [],
        subject = SUBJECT,
        kind,
      }: Incoming,
    ) {
      const references = thread ? [...earlier, thread] : [];

      const inbound = readRowId(
        await rowOf(
          `INSERT INTO public.email_inbound_messages
             (tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, cc_recipients,
              message_id_header, references_headers, payload)
           VALUES ($1, gen_random_uuid()::text, 'email.received', $2, $3, $4, $5, $6, $7, '{}') RETURNING id`,
          [side.tenant, from, subject, to, cc, header, references],
        ),
      );

      if (answersTo) {
        const { error } = await worker.rpc("inbound_email_record_reply_to", {
          p_expected_tenant_id: side.tenant,
          p_inbound_email_id: inbound,
          p_reply_to: answersTo,
        });

        if (error) {
          throw new Error(error.message);
        }
      }

      if (kind) {
        const { error } = await worker.rpc("inbound_email_record_body", {
          p_expected_tenant_id: side.tenant,
          p_inbound_email_id: inbound,
          p_status: `${kind}:available`,
          p_attempts: 1,
          p_parsed_text: "Away until Monday",
          p_parsed_html: null,
          p_message_id_header: header,
          p_in_reply_to_header: thread ?? null,
          p_references_headers: references,
          p_error: null,
        });

        if (error) {
          throw new Error(error.message);
        }
      }

      return { inbound, header, references, to, cc, subject };
    }

    async function receive(side: Desk, incoming: Incoming = {}) {
      const { inbound, header, references, to, cc, subject } = await store(
        side,
        incoming,
      );

      const { data } = await serviceClient(ADMIN_URL).rpc(
        "inbound_email_route_to_support_hub",
        {
          p_expected_tenant_id: side.tenant,
          p_inbound_email_id: inbound,
          p_inbox_id: side.inbox,
          p_from_address: WRITER,
          p_from_name: "Jane",
          p_to_addresses: to,
          p_cc_addresses: cc,
          p_bcc_addresses: [],
          p_subject: subject,
          p_message_id_header: header,
          p_in_reply_to_header: incoming.thread ?? null,
          p_references_headers: references,
          p_body_text: "Did my gift arrive?",
          p_body_html: null,
          p_received_at: new Date().toISOString(),
        },
      );

      const routed = readRow(data);

      return {
        inbound,
        header,
        conversation: readText(routed.conversation_id),
        message: readText(routed.message_id),
      };
    }

    const workerNow = () => dispatchClient(serviceClient(ADMIN_URL));

    function workerAhead() {
      const dispatch = dispatchTransport(() => serviceClient(ADMIN_URL));

      return createFakeSupabaseClient(async (input, init) =>
        postgrestRequestUrl(input).pathname.endsWith("_answered_inbox")
          ? Response.json(
              { code: "PGRST202", message: "Could not find the function" },
              { status: 404 },
            )
          : await dispatch(input, init),
      );
    }

    async function arrive(
      side: Desk,
      incoming: Incoming = {},
      connect = workerNow,
    ) {
      const { inbound, header } = await store(side, {
        kind: "human",
        ...incoming,
      });

      const outcome = await routeReadyInboundEmail(connect(), {
        tenantId: side.tenant,
        inboundEmailRowId: inbound,
      });

      return { ...outcome, header };
    }

    async function shown(who: Person, conversation: string) {
      const seen = await readReplyDesk(who.ports, conversation);

      if (!seen.enabled) {
        throw new Error("Replies are off");
      }

      return seen.target;
    }

    async function draft(
      who: Person,
      conversation: string,
      change: Partial<Parameters<typeof saveReplyDraft>[2]> & {
        text?: string;
      } = {},
    ) {
      const target = await shown(who, conversation);
      const { text = "It did. Thank you!", ...rest } = change;

      const input = {
        draftId: randomUUID(),
        revision: 0,
        answersMessageId: target.messageId,
        messagesSeen: target.messagesSeen,
        fingerprint: target.fingerprint,
        body: words(text),
        withSignature: false,
        ...rest,
      };

      return {
        input,
        ...(await saveReplyDraft(who.ports, conversation, input)),
      };
    }

    function readyReview({
      review,
    }: Awaited<ReturnType<typeof saveReplyDraft>>) {
      if (!review.ready) {
        throw new Error(review.problem.message);
      }

      return review;
    }

    async function reviewed(...args: Parameters<typeof draft>) {
      const saved = await draft(...args);

      return {
        draftId: saved.draft.id,
        revision: saved.draft.revision,
        digest: readyReview(saved).digest,
      };
    }

    const queueOnly = (who: Person): ReplyMailPorts => ({
      ...who.ports,
      deliver: async () => undefined,
    });

    const beforeTaking = (
      who: Person,
      change: () => Promise<object | undefined>,
      asked: Record<string, Json> = {},
    ): ReplyMailPorts => ({
      ...who.ports,
      session: createFakeSupabaseClient(async (input, init) => {
        if (
          !postgrestRequestUrl(input).pathname.endsWith("support_admit_reply")
        ) {
          return await who.answer(input, init);
        }

        await change();
        const request = readRow(await new Response(init?.body).json());

        return await who.answer(input, {
          ...init,
          body: JSON.stringify({ ...request, ...asked }),
        });
      }),
    });

    async function sent(side: Desk, incoming?: Incoming) {
      const { conversation } = await receive(side, incoming);
      const request = await reviewed(side.first, conversation);

      return {
        conversation,
        request,
        message: await sendPreparedReply(
          side.first.ports,
          conversation,
          request,
        ),
      };
    }

    async function queued(side: Desk, incoming?: Incoming, text?: string) {
      const { conversation, inbound } = await receive(side, incoming);
      const request = await reviewed(side.first, conversation, { text });

      const message = await sendPreparedReply(
        queueOnly(side.first),
        conversation,
        request,
      );

      return { conversation, inbound, request, message };
    }

    const receiptOf = (
      conversation: string,
      { draftId }: { draftId: string },
    ) => ({
      status: 201,
      body: {
        message: { id: `msg-reply-${draftId}`, conversationId: conversation },
      },
    });

    const problemOf = async (who: Person, conversation: string) => {
      const seen = await readReplyDesk(who.ports, conversation);

      return seen.enabled ? seen.target.problem?.code : "off";
    };

    const stateOf = async (message: string) =>
      (
        await rowOf(
          "SELECT delivery_state FROM public.support_messages WHERE id = $1",
          [message],
        )
      ).delivery_state;

    const conversationOf = (id: string) =>
      rowOf(
        `SELECT status, assignee_agent_id, snoozed_until, priority, unread_count, message_count, resolved_at
           FROM public.support_conversations WHERE id = $1`,
        [id],
      );

    const logOf = (tenant: string) =>
      rowOf(
        `SELECT id, status, error_code, resend_message_id
           FROM public.email_send_logs WHERE tenant_id = $1 AND purpose = 'support_reply'`,
        [tenant],
      );

    const recordOf = async () => ({
      tenantId: desk.tenant,
      recordId: readText((await logOf(desk.tenant)).id),
    });

    const leftNothing = async (side: Desk) => {
      await expect(
        countOf("private.support_reply_sends WHERE tenant_id = $1", [
          side.tenant,
        ]),
      ).resolves.toBe(0);
      await expect(
        countOf(
          "public.email_send_logs WHERE tenant_id = $1 AND purpose = 'support_reply'",
          [side.tenant],
        ),
      ).resolves.toBe(0);
      await expect(
        countOf(
          "public.support_messages WHERE tenant_id = $1 AND direction = 'outbound' AND NOT is_private",
          [side.tenant],
        ),
      ).resolves.toBe(0);
      expect(calls).toStrictEqual([]);
    };

    async function protect(
      side: Desk,
      level = "restricted",
      unpublished = false,
      alias: string | null = "Brother Paul",
    ) {
      const created = await db.query(
        `WITH entity AS (
           INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name)
           VALUES ($1, 'Hope Mission', 'US', 'usd', 'Hope Mission') RETURNING id
         ), party AS (
           INSERT INTO public.parties (tenant_id, display_name, security_level, do_not_publish, public_alias)
           VALUES ($1, 'Ana Field', $3, $4, $5) RETURNING id
         ), link AS (
           INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           SELECT $1, $2, id, 'account_claim' FROM party
         )
         INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
         SELECT $1, entity.id, party.id FROM entity CROSS JOIN party RETURNING id`,
        [side.tenant, side.first.login, level, unpublished, alias],
      );

      expect(created.rows).toHaveLength(1);

      return created;
    }

    const moveAway = (side: Desk) =>
      db.query(
        `WITH other AS (
           INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
           VALUES ($1, 'inbox-' || gen_random_uuid(), 'Gifts', 'gifts@' || $2::text, 'giving@' || $2::text, 'Gifts')
           RETURNING id
         )
         UPDATE public.support_conversations AS c SET inbox_id = other.id FROM other WHERE c.tenant_id = $1`,
        [side.tenant, side.domain],
      );

    const suppress = (side: Desk, email: string) =>
      db.query(
        `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
         VALUES ($1, $2, 'bounce', 'resend_event')`,
        [side.tenant, email],
      );

    const providerSays = async (
      side: Desk,
      type: string,
      minutes = 0,
      header: string | null = null,
    ) => {
      const { resend_message_id: message } = await logOf(side.tenant);

      const { error } = await serviceClient(ADMIN_URL).rpc(
        "mail_delivery_apply_event",
        {
          p_event: {
            event_id: randomUUID(),
            type,
            message_id: readText(message),
            rfc_message_id: header,
            occurred_at: new Date(Date.now() + minutes * 60_000).toISOString(),
            recipients: [],
          },
        },
      );

      expect(error).toBeNull();
    };

    const SERVICE_KEY = "fixture-service-role-key";
    const path = "/api/admin/support/conversations";

    async function routeOf(who: Person, tenant: string) {
      vi.resetModules();
      vi.stubEnv("SUPPORT_REPLY_SENDING_ENABLED", "true");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);

          if (new URL(request.url).hostname === "api.resend.com") {
            return await provider(input, init);
          }

          return request.headers.get("apikey") === SERVICE_KEY
            ? await answerWorker(input, init)
            : await who.answer(input, init);
        },
      );

      const route =
        await import("../../../../apps/admin/app/api/admin/support/conversations/[id]/email-reply/route");

      const { runWithSupportRouteServices, supportRouteServices } =
        await import("../../../../packages/api/src/admin/support-hub/route-services");

      const readAuth: typeof getAuthContext = async () => ({
        userId: who.login,
        email: "ana@staff.example.test",
        tenantId: tenant,
        role: "admin",
        assignment: {
          assignmentId: who.assignment,
          tenantId: tenant,
          userId: who.login,
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
          revision: "1",
        },
        memberships: membershipsForRole("admin", tenant),
        profileId: null,
        isAuthenticated: true,
      });

      return async (
        method: "GET" | "PATCH" | "POST",
        conversation: string,
        body?: Json,
      ) => {
        const answer = await runWithSupportRouteServices(
          { ...supportRouteServices(), readAuth },
          () =>
            route[method](
              new Request(
                `https://admin.example.test${path}/${conversation}/email-reply`,
                {
                  method,
                  headers: {
                    "content-type": "application/json",
                    cookie: "__Host-sb-127-auth-token=session",
                    authorization: "Bearer fixture",
                  },
                  ...(body !== undefined && { body: JSON.stringify(body) }),
                },
              ),
              { params: Promise.resolve({ id: conversation }) },
            ),
        );

        return { status: answer.status, body: readRow(await answer.json()) };
      };
    }

    beforeAll(async () => {
      vi.stubEnv(
        "RESEND_ENCRYPTION_KEY",
        randomBytes(32).toString("base64url"),
      );
      vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    beforeEach(async () => {
      vi.stubGlobal("fetch", provider);
      steps.length = 0;
      calls.length = 0;
      await db.query(
        `UPDATE public.email_send_logs SET status = 'unknown', error_code = 'outcome_unknown'
          WHERE tenant_id = ANY ($1::uuid[]) AND purpose = 'support_reply'
            AND status IN ('pending', 'submitting')`,
        [tenants],
      );
      desk = await newDesk("Reply");
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      vi.unstubAllEnvs();

      try {
        await removeTenantsAndLogins(db, { tenants, users });
      } finally {
        await releaseMailPart(db);
        await db.end();
      }
    }, 300_000);

    describe("sending", () => {
      it("answers where the message asked, once, and leaves the conversation as it was", async () => {
        const earlier = "<first@writer.example.test>";

        const { conversation, header, message } = await receive(desk, {
          answersTo: [`Jane <${ANSWERS}>`],
          cc: ["Husband <john@writer.example.test>"],
          thread: earlier,
        });

        await db.query(
          `UPDATE public.support_conversations
              SET assignee_agent_id = $2, snoozed_until = now() + INTERVAL '1 day', status = 'pending'
            WHERE id = $1`,
          [conversation, desk.second.agent],
        );
        const before = await conversationOf(conversation);

        const seen = await readReplyDesk(desk.first.ports, conversation);

        expect(seen).toMatchObject({
          enabled: true,
          draft: null,
          target: {
            messageId: message,
            to: ANSWERS,
            from: WRITER,
            others: 1,
            subject: `Re: ${SUBJECT}`,
            senderEmail: `office@${desk.domain}`,
            problem: null,
          },
        });

        const reply = await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation, { withSignature: true }),
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          from: `Hope Mission <office@${desk.domain}>`,
          to: ANSWERS,
          reply_to: `help@${desk.domain}`,
          subject: `Re: ${SUBJECT}`,
          headers: {
            "In-Reply-To": header,
            References: `${earlier} ${header}`,
          },
          tags: [{ name: "asym_record", value: "1" }],
        });
        expect(calls[0]?.text).toMatch(
          /^It did\. Thank you!\n\nAna\nDonor care/,
        );
        expect(calls[0]).not.toHaveProperty("cc");

        await expect(stateOf(reply.id)).resolves.toBe("sent");
        await expect(conversationOf(conversation)).resolves.toStrictEqual({
          ...before,
          message_count: 2,
        });
        await expect(
          rowOf(
            `SELECT status, actor_kind, actor_user_id, direction, kind, recipient_conversation_id
               FROM public.communication_events WHERE tenant_id = $1 AND direction = 'outbound'`,
            [desk.tenant],
          ),
        ).resolves.toStrictEqual({
          status: "sent",
          actor_kind: "staff",
          actor_user_id: desk.first.login,
          direction: "outbound",
          kind: "support_message",
          recipient_conversation_id: conversation,
        });
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
      });

      it("is queued until the mail service takes it", async () => {
        const { conversation, message, request } = await queued(desk);

        expect(message).toStrictEqual({
          id: `msg-reply-${request.draftId}`,
          conversationId: conversation,
        });
        await expect(
          rowOf(
            "SELECT delivery_state, direction, outbound_send_log_id FROM public.support_messages WHERE id = $1",
            [message.id],
          ),
        ).resolves.toStrictEqual({
          delivery_state: "queued",
          direction: "outbound",
          outbound_send_log_id: (await logOf(desk.tenant)).id,
        });
        expect(calls).toStrictEqual([]);

        await db.query(
          "UPDATE public.email_send_logs SET requested_at = requested_at - INTERVAL '1 hour' WHERE tenant_id = $1",
          [desk.tenant],
        );

        const run = await retryFrozenMail(worker, "support_reply", mail);

        expect(run.sent).toBeGreaterThanOrEqual(1);
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it("answers a repeat with the same reply and calls nobody", async () => {
        const { conversation, message, request } = await sent(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        expect(calls).toHaveLength(1);
      });

      it("hands a reply to the mail service on a repeat when nobody did before", async () => {
        const { conversation, message, request } = await queued(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        expect(calls).toHaveLength(1);
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it("refuses a repeat that was reviewed as another email", async () => {
        const { conversation, request } = await sent(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, {
            ...request,
            digest: OTHER_DIGEST,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("takes one of two emails when both were reviewed and arrive together", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const both = Promise.withResolvers<{ waiting: number }>();
        let waiting = 0;

        const together = async () => {
          waiting += 1;

          if (waiting === 2) {
            both.resolve({ waiting });
          }

          return await both.promise;
        };

        const requests: Record<string, Json>[] = [
          {},
          { p_reviewed_sha256: OTHER_DIGEST },
        ];

        const outcomes = await Promise.allSettled(
          requests.map((asked) =>
            sendPreparedReply(
              beforeTaking(desk.first, together, asked),
              conversation,
              request,
            ),
          ),
        );

        expect(
          outcomes.filter(({ status }) => status === "rejected"),
        ).toMatchObject([{ reason: { code: "draft_sent" } }]);
        expect(calls).toHaveLength(1);
      });

      it("takes a draft once when two clicks arrive together", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        const answers = await Promise.all(
          [1, 2, 3].map(() =>
            sendPreparedReply(desk.first.ports, conversation, request),
          ),
        );

        expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
        expect(calls).toHaveLength(1);
        await expect(
          countOf(
            "public.support_messages WHERE tenant_id = $1 AND direction = 'outbound'",
            [desk.tenant],
          ),
        ).resolves.toBe(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          message_count: 2,
        });
      });

      it("brings the answer to our reply back into the same conversation", async () => {
        const { conversation } = await sent(desk);
        const references = readText(calls[0]?.headers.References);

        await expect(
          receive(desk, { thread: references, subject: "Something else" }),
        ).resolves.toMatchObject({ conversation });
      });

      it("knows an answer that names nothing but our reply", async () => {
        const { conversation } = await sent(desk);
        await providerSays(desk, "email.sent", 0, OURS);

        await expect(
          receive(desk, { thread: OURS, subject: "Something else" }),
        ).resolves.toMatchObject({ conversation });
      });

      it("recovers a dispatched answer in the moved conversation once after losing the routing response", async () => {
        const { conversation, request, message } = await sent(desk);
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        await providerSays(desk, "email.sent", 0, OURS);
        await moveAway(desk);
        const { inbound } = await store(desk, { answersTo: null });

        const row = await rowOf(
          "SELECT resend_email_id FROM public.email_inbound_messages WHERE id = $1",
          [inbound],
        );

        const client = workerNow();

        const queuedAnswer = await dispatchInboundMessage(
          client,
          desk.tenant,
          inbound,
          readText(row.resend_email_id),
          async () => ({
            dispatched: true,
            eventIds: ["received"],
            error: null,
          }),
        );

        if (queuedAnswer.outcome !== "dispatched") {
          throw new Error("Expected the inbound answer to be dispatched");
        }

        const run = {
          tenantId: desk.tenant,
          inboundEmailRowId: inbound,
          dispatchRequestId: queuedAnswer.request.id,
        };

        await expect(
          retrieveInboundBody(
            client,
            {
              apiKey: API_KEY,
              fetchReceivedEmail: async () => ({
                success: true,
                data: {
                  headers: { "In-Reply-To": OURS },
                  reply_to: [ANSWERS],
                  text: "Thank you for checking.",
                },
              }),
              fetchAttachments: vi.fn(),
            },
            run,
          ),
        ).resolves.toMatchObject({ status: "available" });
        const transport = dispatchTransport(() => serviceClient(ADMIN_URL));

        const interrupted = createFakeSupabaseClient(async (input, init) => {
          const response = await transport(input, init);

          if (
            response.ok &&
            postgrestRequestUrl(input).pathname.endsWith(
              "/inbound_email_route_dispatch",
            )
          ) {
            return Response.json({ message: "lost response" }, { status: 502 });
          }

          return response;
        });

        await expect(routeReadyInboundEmail(interrupted, run)).rejects.toThrow(
          "inbound_route_to_support_hub_failed: lost response",
        );
        const recovered = await routeReadyInboundEmail(client, run);
        expect(recovered).toMatchObject({
          status: "already_routed",
          conversationId: conversation,
        });
        expect(recovered.messageId).toBeTypeOf("string");
        await expect(
          routeReadyInboundEmail(client, run),
        ).resolves.toMatchObject({
          status: "already_routed",
          conversationId: conversation,
          messageId: recovered.messageId,
        });
        await expect(shown(desk.first, conversation)).resolves.toMatchObject({
          messageId: recovered.messageId,
          to: ANSWERS,
        });
        await expect(
          countOf("public.support_messages WHERE inbound_email_id = $1", [
            inbound,
          ]),
        ).resolves.toBe(1);
        await expect(
          countOf(
            "public.support_audit_log WHERE verb = 'inbound_routing_settled' AND metadata ->> 'dispatchRequestId' = $1",
            [run.dispatchRequestId],
          ),
        ).resolves.toBe(1);
        expect(calls).toHaveLength(1);
      });

      it.each(["help", "helpdesk"])(
        "finds the conversation in the inbox it moved to when our %s address is answered",
        async (name) => {
          const { conversation } = await sent(desk);
          await providerSays(desk, "email.sent", 0, OURS);
          await moveAway(desk);

          await expect(
            arrive(desk, { thread: OURS, to: [`${name}@${desk.domain}`] }),
          ).resolves.toMatchObject({
            status: "routed",
            conversationId: conversation,
          });
        },
      );

      it.each([
        ["names it", workerNow],
        ["cannot name it yet", workerAhead],
      ])(
        "finds the inbox a conversation moved to by the writer's own email when the database %s",
        async (_when, connect) => {
          const { conversationId, header } = await arrive(desk);
          await moveAway(desk);

          await expect(
            arrive(desk, { thread: header }, connect),
          ).resolves.toMatchObject({ status: "routed", conversationId });
        },
      );

      it.each<[string, (other: string) => Incoming, Incoming?]>([
        ["at once", (other) => ({ thread: `${OURS} ${other}` })],
        [
          "and our reply came earlier in its thread",
          (other) => ({ thread: other, earlier: [OURS] }),
        ],
        [
          "by the one Message-ID that both hold",
          (other) => ({ thread: other }),
          { header: "<question-1@writer.example.test>" },
        ],
      ])(
        "starts a conversation of its own where it was sent when an answer names two, %s",
        async (_where, naming, first = {}) => {
          const { conversation } = await sent(desk, first);
          await providerSays(desk, "email.sent", 0, OURS);
          const other = await arrive(desk, first);
          await moveAway(desk);

          const answer = await arrive(desk, naming(other.header));

          expect(answer.status).toBe("routed");
          expect([conversation, other.conversationId]).not.toContain(
            answer.conversationId,
          );
          await expect(
            countOf(
              "public.support_conversations WHERE tenant_id = $1 AND inbox_id = $2",
              [desk.tenant, desk.inbox],
            ),
          ).resolves.toBe(1);
        },
      );

      it("never reads a private note", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          `INSERT INTO public.support_messages
             (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body, posted_at)
           VALUES ($1, 'note-' || $2, $2, 'note', 'outbound', true, 'stored', '{}',
             '{"text": "Secret note", "html": "<p>Secret note</p>"}', now())`,
          [desk.tenant, conversation],
        );

        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(JSON.stringify(calls)).not.toContain("Secret note");
        expect(calls).toHaveLength(1);
      });
    });

    describe("which message it answers", () => {
      const DAEMON = "mailer-daemon@writer.example.test";

      it("is the newest one that a person wrote", async () => {
        const { conversation, header, message } = await receive(desk);
        await receive(desk, { thread: header, kind: "automatic" });
        await receive(desk, {
          thread: header,
          kind: "delivery_report",
          from: DAEMON,
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: { messageId: message, to: WRITER, problem: null },
        });
        await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation),
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          to: WRITER,
          headers: { "In-Reply-To": header },
        });
      });

      it.each(["automatic", "delivery_report"] as const)(
        "waits for a look when mail that is %s came after the review",
        async (kind) => {
          const { conversation, header } = await receive(desk);
          const request = await reviewed(desk.first, conversation);
          await receive(desk, { thread: header, kind });

          await expect(
            sendPreparedReply(desk.first.ports, conversation, request),
          ).rejects.toMatchObject({ code: "newer_message" });
          await leftNothing(desk);
        },
      );

      it("is an automatic one when nobody wrote", async () => {
        const { conversation, message } = await receive(desk, {
          kind: "automatic",
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: { messageId: message, to: WRITER, problem: null },
        });
      });

      it("is never a delivery report", async () => {
        const { conversation } = await receive(desk, {
          kind: "delivery_report",
          from: DAEMON,
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: {
            messageId: null,
            to: null,
            problem: { code: "no_email_to_answer" },
          },
        });
      });
    });

    describe("a writer who goes by another name in public", () => {
      it.each([
        ["their alias when restricted", "restricted", false, "Brother Paul"],
        ["their alias when not published", "standard", true, "Brother Paul"],
        ["the alias they go by in public", "standard", false, "Brother Paul"],
        ["no name when they have none in public", "standard", true, null],
      ])(
        "signs with %s, and never with an address",
        async (_name, level, unpublished, alias) => {
          const { conversation } = await receive(desk);

          const earlier = await reviewed(desk.first, conversation, {
            withSignature: true,
          });

          await protect(desk, level, unpublished, alias);

          await expect(
            sendPreparedReply(desk.first.ports, conversation, earlier),
          ).rejects.toMatchObject({ code: "review_changed" });

          const { id } = await sendPreparedReply(
            desk.first.ports,
            conversation,
            await reviewed(desk.first, conversation, {
              draftId: earlier.draftId,
              revision: earlier.revision,
              withSignature: true,
            }),
          );

          expect(calls).toHaveLength(1);
          expect(calls[0]?.text).toContain(
            alias
              ? "Thank you!\n\nBrother Paul\nDonor care"
              : "Thank you!\n\nDonor care",
          );
          expect(JSON.stringify(calls)).not.toMatch(/Ana|staff\.example/u);
          await expect(
            rowOf("SELECT author FROM public.support_messages WHERE id = $1", [
              id,
            ]),
          ).resolves.toMatchObject({
            author: {
              id: desk.first.agent,
              name: alias ?? "Name withheld",
              email: null,
              avatarUrl: null,
            },
          });
        },
      );

      it.each([
        ["restricted", false],
        ["standard", true],
      ])(
        "fills in their alias where the text names the agent (%s, not published: %s)",
        async (level, unpublished) => {
          await protect(desk, level, unpublished);
          const { conversation } = await receive(desk);

          const saved = await draft(desk.first, conversation, {
            text: "{{agent.name}} read your letter.",
          });

          const { digest, html } = readyReview(saved);

          const { id } = await sendPreparedReply(
            desk.first.ports,
            conversation,
            {
              draftId: saved.draft.id,
              revision: saved.draft.revision,
              digest,
            },
          );

          const stored = await rowOf(
            "SELECT body ->> 'text' AS text, body ->> 'html' AS html FROM public.support_messages WHERE id = $1",
            [id],
          );

          expect(calls).toHaveLength(1);

          for (const version of [
            html,
            calls[0]?.html,
            calls[0]?.text,
            stored.html,
            stored.text,
          ]) {
            expect(version).toContain("Brother Paul read your letter.");
          }

          expect(JSON.stringify([html, calls, stored])).not.toMatch(
            /Ana|staff\.example/u,
          );
        },
      );

      it("asks for other words where the text names an agent without a public name", async () => {
        await protect(desk, "standard", true, null);
        const { conversation } = await receive(desk);

        const { review } = await draft(desk.first, conversation, {
          text: "{{agent.name}} read your letter.",
        });

        expect(review).toMatchObject({
          ready: false,
          problem: { code: "field_empty" },
        });
        expect(JSON.stringify(review)).not.toMatch(/Ana|staff\.example/u);
      });

      it("signs like any agent when their pages may show who they are", async () => {
        const { conversation } = await receive(desk);
        await protect(desk, "sensitive", false, null);

        await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation, { withSignature: true }),
        );

        expect(calls[0]?.text).toContain("Thank you!\n\nAna\nDonor care\nana-");
      });

      it("goes without a name when the directory holds none", async () => {
        await db.query(
          "UPDATE public.support_agents SET name = ' ' WHERE id = $1",
          [desk.first.agent],
        );
        const { message } = await sent(desk);

        await expect(
          rowOf("SELECT author FROM public.support_messages WHERE id = $1", [
            message.id,
          ]),
        ).resolves.toMatchObject({ author: { name: "Name withheld" } });
      });

      it("looks again when that happens just before the reply is taken", async () => {
        const { conversation } = await receive(desk);

        const request = await reviewed(desk.first, conversation, {
          withSignature: true,
        });

        await expect(
          sendPreparedReply(
            beforeTaking(desk.first, () => protect(desk)),
            conversation,
            request,
          ),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);
      });
    });

    describe("what a person reviewed", () => {
      it("stops when a newer message arrived, and goes on after a new look", async () => {
        const { conversation, header } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await receive(desk, { thread: header });

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "newer_message" });
        await leftNothing(desk);

        const again = await reviewed(desk.first, conversation, {
          draftId: request.draftId,
          revision: request.revision,
        });

        await sendPreparedReply(desk.first.ports, conversation, again);

        expect(calls).toHaveLength(1);
      });

      it("stops the second of two colleagues, keeps their draft, and goes on after a new look", async () => {
        const { conversation } = await receive(desk);
        const text = "Ben would say this";
        const first = await reviewed(desk.first, conversation);
        const second = await reviewed(desk.second, conversation, { text });

        await sendPreparedReply(desk.first.ports, conversation, first);
        await expect(
          sendPreparedReply(desk.second.ports, conversation, second),
        ).rejects.toMatchObject({ code: "newer_message" });
        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({
          draft: {
            id: second.draftId,
            revision: second.revision,
            body: words(text),
          },
        });
        expect(calls).toHaveLength(1);

        const again = await reviewed(desk.second, conversation, {
          draftId: second.draftId,
          revision: second.revision,
          text,
        });

        await sendPreparedReply(desk.second.ports, conversation, again);

        expect(calls).toHaveLength(2);
      });

      it("lets one through when two colleagues send at the same moment", async () => {
        const { conversation } = await receive(desk);
        const first = await reviewed(desk.first, conversation);
        const second = await reviewed(desk.second, conversation);

        const outcomes = await Promise.allSettled([
          sendPreparedReply(desk.first.ports, conversation, first),
          sendPreparedReply(desk.second.ports, conversation, second),
        ]);

        const refused = outcomes.filter(({ status }) => status === "rejected");

        expect(refused).toMatchObject([{ reason: { code: "newer_message" } }]);
        expect(calls).toHaveLength(1);
      });

      it("goes on after a colleague's unsent draft", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          `INSERT INTO public.support_messages
             (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body)
           VALUES ($1, 'draft-' || $2, $2, 'email', 'outbound', false, 'draft', '{}', '{"text": "Not yet"}')`,
          [desk.tenant, conversation],
        );

        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(calls).toHaveLength(1);
      });

      it("stops when the email would look different", async () => {
        const { conversation } = await receive(desk);

        const request = await reviewed(desk.first, conversation, {
          withSignature: true,
        });

        await db.query(
          "UPDATE public.support_agents SET title = 'Accounts' WHERE id = $1",
          [desk.first.agent],
        );

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);
      });

      it("stops when the conversation moved to another inbox, and goes on after a new look", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await moveAway(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);

        const again = await reviewed(desk.first, conversation, {
          draftId: request.draftId,
          revision: request.revision,
        });

        await sendPreparedReply(desk.first.ports, conversation, again);

        expect(calls).toMatchObject([{ reply_to: `gifts@${desk.domain}` }]);
      });

      it.each<
        [string, (inbound: string) => Promise<object | undefined>, object]
      >([
        [
          "nothing changed",
          async () => undefined,
          { changed: false, target: { to: WRITER } },
        ],
        [
          "the message turned out to want its answers elsewhere",
          async (inbound) =>
            await worker.rpc("inbound_email_record_reply_to", {
              p_expected_tenant_id: desk.tenant,
              p_inbound_email_id: inbound,
              p_reply_to: [ANSWERS],
            }),
          { changed: true, target: { to: ANSWERS, from: WRITER } },
        ],
        [
          "the organization writes under another name",
          () =>
            db.query(
              "UPDATE public.tenant_email_settings SET default_from_name = 'Hope Mission West' WHERE tenant_id = $1",
              [desk.tenant],
            ),
          { changed: true, target: { senderName: "Hope Mission West" } },
        ],
        [
          "the conversation moved to another inbox",
          () => moveAway(desk),
          { changed: true, target: { to: WRITER } },
        ],
        [
          "the writer goes by another name in public",
          () => protect(desk),
          { changed: true, target: { to: WRITER } },
        ],
      ])(
        "says whether the email still goes the way it was shown when %s before the first save",
        async (_name, change, review) => {
          const { conversation, inbound } = await receive(desk);
          const { fingerprint } = await shown(desk.first, conversation);
          await change(inbound);

          const saved = await draft(desk.first, conversation, { fingerprint });
          const { digest, target } = readyReview(saved);

          expect(saved.review).toMatchObject(review);

          await sendPreparedReply(desk.first.ports, conversation, {
            draftId: saved.draft.id,
            revision: saved.draft.revision,
            digest,
          });

          expect(calls).toMatchObject([
            {
              from: `${target.senderName} <${target.senderEmail}>`,
              subject: target.subject,
              to: target.to,
            },
          ]);
        },
      );

      it("stops when the draft was changed in another window", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        const later = {
          draftId: request.draftId,
          revision: request.revision,
          text: "Changed elsewhere",
        };

        const changed = await draft(desk.first, conversation, later);

        expect(changed.draft.revision).toBe(2);
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          draft(desk.first, conversation, { ...later, text: "Older window" }),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          saveReplyDraft(desk.first.ports, conversation, changed.input),
        ).resolves.toMatchObject({ draft: { revision: 2 } });
        await leftNothing(desk);
      });

      it("does not bring a sent draft back", async () => {
        const { conversation, request } = await sent(desk);

        await expect(
          draft(desk.first, conversation, {
            draftId: request.draftId,
            revision: request.revision,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        await expect(
          sendPreparedReply(desk.first.ports, conversation, {
            ...request,
            revision: 7,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("keeps the draft when the email cannot be prepared for another reason", async () => {
        const warned = vi.spyOn(console, "warn").mockReturnValue();
        const { conversation } = await receive(desk);

        const ports: ReplyMailPorts = {
          ...desk.first.ports,
          readSender: async () => {
            throw new Error("no answer for ana@staff.example.test");
          },
        };

        await expect(
          draft({ ...desk.first, ports }, conversation),
        ).resolves.toMatchObject({
          draft: { revision: 1 },
          review: { ready: false, problem: { code: "review_unavailable" } },
        });
        expect(JSON.stringify(warned.mock.calls)).not.toContain("ana@");
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { revision: 1 } });
      });

      it("keeps an unready draft and says what is missing", async () => {
        const { conversation } = await receive(desk);
        const saved = await draft(desk.first, conversation, { text: " " });

        expect(saved.review).toMatchObject({
          ready: false,
          problem: { code: "body_missing" },
        });
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { id: saved.draft.id } });
      });
    });

    describe("who may write", () => {
      it("keeps a draft from everyone but its writer", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
        await expect(
          sendPreparedReply(desk.second.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          draft(desk.second, conversation, { draftId: request.draftId }),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await leftNothing(desk);
      });

      it("leaves the draft with its writer when the conversation goes to a colleague", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          "UPDATE public.support_conversations SET assignee_agent_id = $2 WHERE id = $1",
          [conversation, desk.second.agent],
        );

        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(calls).toHaveLength(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          assignee_agent_id: desk.second.agent,
        });
        await expect(
          sendPreparedReply(desk.second.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("keeps organizations apart", async () => {
        const other = await newDesk("ReplyB");
        const { conversation, inbound } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.first, conversation);

        const input = {
          draftId: randomUUID(),
          revision: 0,
          answersMessageId: null,
          messagesSeen: 0,
          fingerprint,
          body: words("Hello"),
          withSignature: false,
        };

        const strangers: [ReplyMailPorts, string][] = [
          [other.first.ports, "P0002"],
          [{ ...other.first.ports, tenantId: desk.tenant }, "42501"],
        ];

        for (const [ports, code] of strangers) {
          for (const attempt of [
            () => readReplyDesk(ports, conversation),
            () => saveReplyDraft(ports, conversation, input),
            () => sendPreparedReply(ports, conversation, request),
          ]) {
            await expect(attempt()).rejects.toMatchObject({ code });
          }
        }

        await expect(
          worker.rpc("inbound_email_record_reply_to", {
            p_expected_tenant_id: other.tenant,
            p_inbound_email_id: inbound,
            p_reply_to: ["thief@example.test"],
          }),
        ).resolves.toMatchObject({ error: { code: "42501" } });
        await expect(
          worker.rpc("inbound_email_answered_inbox", {
            p_expected_tenant_id: other.tenant,
            p_inbound_email_id: inbound,
          }),
        ).resolves.toMatchObject({ error: { code: "42501" } });
        await leftNothing(desk);
      });

      it.each([
        ["staff who are not agents", { agent: false }],
        ["a worker", { role: "missionary", agent: false }],
        ["a donor", { role: "donor", agent: false }],
      ])("refuses %s", async (_who, kind) => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.first, conversation);
        const outsider = await person(desk.tenant, "Cora", kind);

        await expect(
          sendPreparedReply(outsider.ports, conversation, request),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(
          saveReplyDraft(outsider.ports, conversation, {
            draftId: randomUUID(),
            revision: 0,
            answersMessageId: null,
            messagesSeen: 0,
            fingerprint,
            body: words("Hello"),
            withSignature: false,
          }),
        ).rejects.toMatchObject({ code: "42501" });
        await leftNothing(desk);
      });

      it("refuses an agent who was switched off", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          "UPDATE public.support_agents SET is_active = false WHERE id = $1",
          [desk.first.agent],
        );

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "42501" });
        await leftNothing(desk);
      });

      it("refuses an agent who is switched off while the taking waits", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          const ports = beforeTaking(desk.first, () =>
            holder.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [desk.first.agent],
            ),
          );

          const switchOff = async () => {
            await blockedBy(pid);
            await holder.query("COMMIT");
          };

          await expect(
            Promise.allSettled([
              sendPreparedReply(ports, conversation, request),
              switchOff(),
            ]),
          ).resolves.toMatchObject([
            { status: "rejected", reason: { code: "42501" } },
            { status: "fulfilled" },
          ]);
        });

        await leftNothing(desk);
      });

      it("lets its writer be switched off only after the reply is taken, and then sends nothing", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const changer = new Client({ connectionString: ADMIN_URL });
        await changer.connect();

        try {
          await holding(async (holder, pid) => {
            await holder.query(
              "SELECT id FROM public.support_messages WHERE id = $1 FOR UPDATE",
              [message],
            );

            const switchedOff = Promise.withResolvers<undefined>();

            const sending = sendPreparedReply(
              {
                ...desk.first.ports,
                deliver: async (record) => {
                  await switchedOff.promise;
                  await desk.first.ports.deliver(record);
                },
              },
              conversation,
              request,
            );

            const taking = await blockedBy(pid);

            const switching = changer.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [desk.first.agent],
            );

            await blockedBy(taking);
            await holder.query("ROLLBACK");
            await switching;
            switchedOff.resolve(undefined);
            const { id } = await sending;
            await expect(stateOf(id)).resolves.toBe("not_sent");
          });
        } finally {
          await changer.end();
        }

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });
        expect(calls).toStrictEqual([]);
      });

      it.each(["authenticated", "service_role", "anon"])(
        "gives %s no way to the tables",
        async (role) => {
          for (const table of ["support_reply_drafts", "support_reply_sends"]) {
            await db.query("BEGIN");
            await db.query(`SET LOCAL ROLE ${role}`);
            await expect(
              db.query(`SELECT FROM private.${table}`),
            ).rejects.toMatchObject({ code: "42501" });
            await db.query("ROLLBACK");
          }
        },
      );
    });

    describe("where a reply may go", () => {
      it.each<[string, string | undefined, Incoming]>([
        ["its sender when it names none", undefined, { answersTo: [] }],
        [
          "nobody when nobody looked",
          "reply_address_unknown",
          { answersTo: null },
        ],
        [
          "nobody when it names two",
          "reply_address_unclear",
          { answersTo: [ANSWERS, WRITER] },
        ],
        [
          "nobody when one line names two",
          "reply_address_unclear",
          {
            answersTo: [
              "Jane <jane@home.example.test>, Office <office@home.example.test>",
            ],
          },
        ],
        [
          "nobody when its sender line names two",
          "reply_address_unclear",
          { from: "jane@home.example.test, Office <office@home.example.test>" },
        ],
        [
          "the one address beside a name that holds a comma and an address",
          undefined,
          { answersTo: [`"Doe, jane@old.example.test" <${ANSWERS}>`] },
        ],
        [
          "nobody when it cannot be read",
          "reply_address_unclear",
          { answersTo: ["not an address"] },
        ],
        [
          "nobody when the sender is not known",
          "reply_address_unclear",
          { from: "unknown@example.invalid" },
        ],
        [
          "nobody when it cannot be compared with the blocked addresses",
          "reply_address_unclear",
          { answersTo: ["\uFB01nance@home.example.test"] },
        ],
        [
          "nobody when its sender cannot be compared with them",
          "reply_address_unclear",
          { from: "Jane <\uFF21lice@writer.example.test>" },
        ],
      ])("answers %s", async (_what, code, incoming) => {
        const { conversation } = await receive(desk, incoming);

        await expect(problemOf(desk.first, conversation)).resolves.toBe(code);
      });

      it.each(["help", "helpdesk", "office"])(
        "never answers our own %s address",
        async (name) => {
          const { conversation } = await receive(desk, {
            answersTo: [`${name.toUpperCase()}@${desk.domain}`],
          });

          await expect(problemOf(desk.first, conversation)).resolves.toBe(
            "reply_address_ours",
          );
        },
      );

      it.each([
        [
          "an inbox gives for its answers",
          "UPDATE public.support_inboxes SET reply_to_address = 'Help <' || $2::text || '>' WHERE tenant_id = $1",
          "reply_address_ours",
        ],
        [
          "the organization gives for its answers",
          "UPDATE public.tenant_email_settings SET reply_to_email = $2::text WHERE tenant_id = $1",
          "reply_address_ours",
        ],
        [
          "a saved route brings here",
          `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
           SELECT tenant_id, 'alias', $2::text, id FROM public.support_inboxes WHERE tenant_id = $1`,
          "reply_address_ours",
        ],
        [
          "a route brought here before it was switched off",
          `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id, is_active)
           SELECT tenant_id, 'recipient', $2::text, id, false FROM public.support_inboxes WHERE tenant_id = $1`,
          undefined,
        ],
      ])("knows an address that %s", async (_which, sql, code) => {
        const ours = `care@${desk.domain}`;
        await db.query(sql, [desk.tenant, ours]);

        const { conversation } = await receive(desk, {
          answersTo: [`Care <${ours.toUpperCase()}>`],
        });

        await expect(problemOf(desk.first, conversation)).resolves.toBe(code);
      });

      it("has no email to answer in a conversation without one", async () => {
        const conversation = `conv-${randomUUID()}`;
        await db.query(
          `INSERT INTO public.support_conversations (tenant_id, id, inbox_id, subject, external_contact_email)
           VALUES ($1, $2, $3, 'By phone', $4)`,
          [desk.tenant, conversation, desk.inbox, WRITER],
        );

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "no_email_to_answer",
        );
      });

      it("needs a way back that is proved and belongs to one organization", async () => {
        const { conversation } = await receive(desk);
        const other = await newDesk("ReplyB");

        const settings = (sql: string, tenant: string, args: unknown[] = []) =>
          db.query(
            `UPDATE public.tenant_email_settings SET ${sql} WHERE tenant_id = $1`,
            [tenant, ...args],
          );

        await settings(
          "default_from_email = 'office@' || $2::text, inbound_domain_proven = $2",
          other.tenant,
          [desk.domain],
        );
        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "return_route_missing",
        );

        await settings("is_connected = false", other.tenant);
        await expect(
          problemOf(desk.first, conversation),
        ).resolves.toBeUndefined();

        const request = await reviewed(desk.first, conversation);
        await settings("inbound_domain_proven = NULL", desk.tenant);
        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "return_route_missing",
        );
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "return_route_missing" });
        await leftNothing(desk);
      });

      it("does not write to an address that is blocked", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await suppress(desk, WRITER);

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "suppressed",
        );
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "suppressed" });
        await leftNothing(desk);
      });

      it("does not write to a donor who asked for no contact", async () => {
        const { conversation } = await receive(desk, {
          answersTo: [desk.email],
        });

        await db.query(
          "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
          [desk.donor],
        );

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "do_not_contact",
        );
      });
    });

    describe("what became of it", () => {
      const resolve = (conversation: string) =>
        db.query(
          "UPDATE public.support_conversations SET status = 'resolved', resolved_at = now() WHERE id = $1",
          [conversation],
        );

      it("shows the provider's facts and opens a resolved conversation once", async () => {
        const { conversation, message } = await sent(desk);
        await resolve(conversation);

        await providerSays(desk, "email.delivered", 1);
        await expect(stateOf(message.id)).resolves.toBe("delivered");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "resolved",
        });

        await providerSays(desk, "email.bounced", 2);
        await expect(stateOf(message.id)).resolves.toBe("bounced");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
          resolved_at: null,
        });
        await expect(
          countOf(
            "public.support_audit_log WHERE conversation_id = $1 AND verb = 'reply_reopened'",
            [conversation],
          ),
        ).resolves.toBe(1);
      });

      it.each([
        ["older failure is reported late", "email.delivered", "email.failed"],
        ["earlier failure was wrong", "email.failed", "email.delivered"],
      ])("says delivered when an %s", async (_name, first, second) => {
        const { message } = await sent(desk);

        for (const type of [first, second]) {
          await providerSays(desk, type, type === "email.failed" ? 1 : 2);
        }

        await expect(stateOf(message.id)).resolves.toBe("delivered");
      });

      it("opens a conversation again only the first time", async () => {
        const { conversation, message } = await sent(desk);

        await resolve(conversation);
        await providerSays(desk, "email.failed", 1);
        await expect(stateOf(message.id)).resolves.toBe("failed");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
        });
        await resolve(conversation);
        await providerSays(desk, "email.bounced", 2);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "resolved",
        });
      });

      it("may be on its way until the mail service answers", async () => {
        const { message } = await queued(desk);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const delivering = deliver(await recordOf());
        await callBegun();
        await expect(stateOf(message.id)).resolves.toBe("sending");

        answer.resolve(accepted());
        await delivering;
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it.each([
        ["failed", "missing_required_field"],
        ["unknown", "validation_error"],
      ])(
        "is %s when the mail service answers the first call with %s",
        async (state, name) => {
          steps.push(
            Response.json(
              { name, message: "No", statusCode: 422 },
              { status: 422 },
            ),
          );

          const { message } = await sent(desk);

          await expect(stateOf(message.id)).resolves.toBe(state);
          expect(calls).toHaveLength(1);
        },
      );

      describe("when the mail service does not take it at once", () => {
        const no =
          (statusCode: number, name: string, headers = {}) =>
          () =>
            Response.json(
              { name, message: "No", statusCode },
              { status: statusCode, headers },
            );

        const busy = no(500, "internal_server_error");
        const limit = no(429, "rate_limit_exceeded");

        const wait = () =>
          db.query(
            "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes', requested_at = requested_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
            [desk.tenant],
          );

        const nextRun = () => retryFrozenMail(worker, "support_reply", mail);

        async function replyMeeting(answers: (() => Response)[]) {
          const { message } = await queued(desk);
          let count = 0;

          vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
            const { from } = sentSchema.parse(
              await new Response(init?.body).json(),
            );

            if (!from.includes(desk.domain)) {
              return accepted();
            }

            count += 1;

            return (answers[count - 1] ?? accepted)();
          });

          return { calls: () => count, state: () => stateOf(message.id) };
        }

        it.each<[string, number, string, (() => Response)[]]>([
          ["failed", 1, "a limit", [limit]],
          ["failed", 1, "a used-up quota", [no(429, "monthly_quota_exceeded")]],
          ["unknown", 2, "no answer, then a limit", [busy, limit]],
          ["unknown", 3, "no answer three times", [busy, busy, busy]],
          ["sent", 2, "no answer, then a yes", [busy, accepted]],
        ])(
          "ends as %s with %i of at most three calls after %s",
          async (ending, number, _name, answers) => {
            const reply = await replyMeeting(answers);
            await deliver(await recordOf());

            for (let run = 0; run < 4; run += 1) {
              await wait();
              await nextRun();
            }

            await expect(reply.state()).resolves.toBe(ending);
            expect(reply.calls()).toBe(number);
          },
        );

        it("waits at least as long as the mail service asks", async () => {
          const reply = await replyMeeting([
            no(500, "internal_server_error", { "Retry-After": "900" }),
          ]);

          await deliver(await recordOf());
          await nextRun();
          await wait();
          await nextRun();
          expect(reply.calls()).toBe(1);
          await expect(reply.state()).resolves.toBe("sending");

          await wait();
          await nextRun();
          expect(reply.calls()).toBe(2);
          await expect(reply.state()).resolves.toBe("sent");
        });

        it.each([
          [
            "key",
            "RESEND_ENCRYPTION_KEY",
            randomBytes(32).toString("base64url"),
          ],
          ["environment", "VERCEL_ENV", "preview"],
        ])(
          "waits for a worker of its own %s",
          async (_name, variable, other) => {
            const reply = await replyMeeting([]);
            const own = process.env[variable];
            await wait();
            vi.stubEnv(variable, other);

            try {
              await expect(nextRun()).resolves.toMatchObject({ listed: 0 });
            } finally {
              vi.stubEnv(variable, own);
            }

            expect(reply.calls()).toBe(0);
            await expect(reply.state()).resolves.toBe("queued");

            await nextRun();
            expect(reply.calls()).toBe(1);
            await expect(reply.state()).resolves.toBe("sent");
          },
        );
      });

      it("opens a resolved conversation when nobody can say whether it left", async () => {
        const { conversation, message } = await queued(desk);
        await resolve(conversation);
        vi.stubGlobal("fetch", async () => {
          throw new TypeError("fetch failed");
        });

        for (const state of ["sending", "sending", "unknown"]) {
          await deliver(await recordOf());
          await expect(stateOf(message.id)).resolves.toBe(state);
          await db.query(
            "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
            [desk.tenant],
          );
        }

        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
          resolved_at: null,
        });
      });

      it.each<[string, string, (side: Desk) => Promise<QueryResult>]>([
        ["suppressed", "suppressed", (side) => suppress(side, WRITER)],
        [
          "not_sent",
          "author_inactive",
          (side) =>
            db.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [side.first.agent],
            ),
        ],
        [
          "not_sent",
          "author_inactive",
          (side) =>
            db.query(
              "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
              [side.first.login],
            ),
        ],
        [
          "not_sent",
          "return_route_missing",
          (side) =>
            db.query(
              "UPDATE public.tenant_email_settings SET inbound_domain_proven = NULL WHERE tenant_id = $1",
              [side.tenant],
            ),
        ],
        ["not_sent", "profile_changed", (side) => protect(side)],
        ["not_sent", "profile_changed", moveAway],
      ])(
        "ends as %s when the check before the call says %s",
        async (state, code, change) => {
          const { conversation, message } = await queued(desk);
          await resolve(conversation);
          await change(desk);
          await deliver(await recordOf());

          expect(calls).toStrictEqual([]);
          await expect(stateOf(message.id)).resolves.toBe(state);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: state,
            error_code: code,
          });
          await expect(conversationOf(conversation)).resolves.toMatchObject({
            status: "open",
          });
        },
      );
    });

    describe("who may still write when the mail service is called", () => {
      const suspend = (on: Client, status = "suspended") =>
        on.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
          desk.tenant,
          status,
        ]);

      const changes: [string, string, (on: Client) => Promise<QueryResult>][] =
        [
          ["the organization is suspended", "organization_inactive", suspend],
          [
            "the membership is revoked",
            "author_inactive",
            (on) =>
              on.query(
                "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
                [desk.first.assignment],
              ),
          ],
          [
            "the agent is switched off",
            "author_inactive",
            (on) =>
              on.query(
                "UPDATE public.support_agents SET is_active = false WHERE id = $1",
                [desk.first.agent],
              ),
          ],
          [
            "the public name changes",
            "profile_changed",
            (on) =>
              on.query(
                "UPDATE public.parties SET public_alias = 'Brother Mark' WHERE tenant_id = $1",
                [desk.tenant],
              ),
          ],
        ];

      it("sends nothing once the organization is suspended", async () => {
        await queued(desk);
        await suspend(db);
        await deliver(await recordOf());

        expect(calls).toStrictEqual([]);
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "organization_inactive",
        });
      });

      it("still says that nobody knows when a call may have left before the suspension", async () => {
        await queued(desk);
        const record = await recordOf();
        vi.stubGlobal("fetch", async () => {
          throw new TypeError("fetch failed");
        });
        await deliver(record);
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
          [desk.tenant],
        );
        await suspend(db);
        await deliver(record);

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "unknown",
        });
      });

      it.each(changes)(
        "waits for the change and sends nothing when %s first",
        async (_name, code, change) => {
          await protect(desk);
          await queued(desk);
          const record = await recordOf();

          await holding(async (holder, pid) => {
            await change(holder);
            const delivering = deliver(record);
            await blockedBy(pid);
            await holder.query("COMMIT");
            await delivering;
          });

          expect(calls).toStrictEqual([]);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: "not_sent",
            error_code: code,
          });
        },
      );

      it.each(changes)(
        "makes the change wait for a call that was allowed before %s",
        async (_name, _code, change) => {
          await protect(desk);
          await queued(desk);
          const record = await recordOf();
          const changer = new Client({ connectionString: ADMIN_URL });
          await changer.connect();

          try {
            await holding(async (holder, pid) => {
              await holder.query(
                "SELECT id FROM public.email_send_logs WHERE id = $1 FOR UPDATE",
                [record.recordId],
              );
              const delivering = deliver(record);
              const claiming = await blockedBy(pid);
              const changing = change(changer);
              await blockedBy(claiming);
              await holder.query("ROLLBACK");
              await delivering;
              await changing;
            });
          } finally {
            await changer.end();
          }

          expect(calls).toHaveLength(1);
        },
      );
    });

    describe("through the route", () => {
      it("takes a reply from the first word to the mail service", async () => {
        const { conversation, message } = await receive(desk);
        const ask = await routeOf(desk.first, desk.tenant);
        const draftId = randomUUID();

        const opened = await ask("GET", conversation);

        expect(opened).toMatchObject({
          status: 200,
          body: { enabled: true, target: { to: WRITER, messageId: message } },
        });

        const saved = await ask("PATCH", conversation, {
          draftId,
          revision: 0,
          answersMessageId: message,
          messagesSeen: 1,
          fingerprint: readText(readRow(opened.body.target).fingerprint),
          body: words("It did, {{donor.name}}."),
          withSignature: false,
        });

        expect(saved).toMatchObject({
          status: 200,
          body: { review: { ready: true, hasFields: true } },
        });

        const { digest } = readRow(saved.body.review);
        const request = { draftId, revision: 1, digest: readText(digest) };
        const taken = await ask("POST", conversation, request);

        expect(taken).toStrictEqual(receiptOf(conversation, request));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ to: WRITER });
        expect(calls[0]?.text).toContain("It did, Jane.");
        await expect(stateOf(`msg-reply-${draftId}`)).resolves.toBe("sent");

        await expect(ask("POST", conversation, request)).resolves.toStrictEqual(
          taken,
        );
        expect(calls).toHaveLength(1);
        await expect(ask("GET", conversation)).resolves.toMatchObject({
          body: { draft: null },
        });
      });

      it("says no more than that the reply was taken when its writer loses their place meanwhile", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const ask = await routeOf(desk.first, desk.tenant);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const asking = ask("POST", conversation, request);
        await callBegun();
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [desk.first.assignment],
        );
        answer.resolve(accepted());

        await expect(asking).resolves.toStrictEqual(
          receiptOf(conversation, request),
        );
      });

      it("answers a stranger's draft and an unknown conversation without a word about them", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const ask = await routeOf(desk.second, desk.tenant);

        await expect(ask("POST", conversation, request)).resolves.toMatchObject(
          { status: 409, body: { code: "draft_changed" } },
        );
        await expect(ask("GET", randomUUID())).resolves.toMatchObject({
          status: 404,
        });
        expect(calls).toStrictEqual([]);
      });
    });

    describe("handing the conversation to Member Care", () => {
      const WORDS = "Quokka sends you a hug";
      const UNSENT = "Numbat would add this";
      let carer: Person;

      const transfer = async (conversation: string) =>
        await desk.first.ports.session.rpc("transfer_support_conversation", {
          p_conversation_id: conversation,
        });

      async function handOver(conversation: string) {
        await expect(transfer(conversation)).resolves.toMatchObject({
          error: null,
          data: { transferred: true },
        });
      }

      async function sealed() {
        const list = await carer.ports.session.rpc("sealed_care_intakes", {
          p_closed: false,
          p_before: null,
          p_before_id: null,
        });

        const { items } = sealedCareIntakesSchema.parse(list.data);
        expect(items).toHaveLength(1);

        const intake = await carer.ports.session.rpc("sealed_care_intake", {
          p_intake_id: readText(items[0]?.id),
          p_before_no: null,
        });

        return sealedCareIntakeSchema.parse(intake.data).messages;
      }

      const replyReached = async () =>
        (await sealed()).find(({ kind }) => kind === "reply")?.was_sent;

      const age = () =>
        db.query(
          "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
          [desk.tenant],
        );

      beforeEach(async () => {
        carer = await person(desk.tenant, "Cam", {
          staffRole: "member_care",
          agent: false,
        });

        const { error } = await carer.ports.session.rpc(
          "set_sealed_care_receiver",
          { p_user_id: carer.login, p_receives: true },
        );

        if (error) {
          throw new Error(error.message);
        }
      });

      it("ends a reply that waits, and leaves none of it outside the sealed copy", async () => {
        const { conversation, inbound } = await queued(
          desk,
          { answersTo: [ANSWERS] },
          WORDS,
        );

        await draft(desk.second, conversation, { text: UNSENT });
        await handOver(conversation);

        await expect(
          worker.rpc("inbound_email_record_reply_to", {
            p_expected_tenant_id: desk.tenant,
            p_inbound_email_id: inbound,
            p_reply_to: [ANSWERS],
          }),
        ).resolves.toMatchObject({ error: null, data: { updated: false } });
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "conversation_transferred",
          resend_message_id: null,
        });
        await deliver(await recordOf());
        await retryFrozenMail(worker, "support_reply", mail);
        expect(calls).toStrictEqual([]);

        await expect(
          rowOf(
            "SELECT sealed, calls, purged_at IS NOT NULL AS purged FROM private.mail_frozen_messages WHERE tenant_id = $1",
            [desk.tenant],
          ),
        ).resolves.toStrictEqual({ sealed: null, calls: 0, purged: true });

        for (const table of [
          "public.support_conversations",
          "public.support_messages",
          "public.support_audit_log",
          "public.communication_events",
          "private.support_reply_drafts",
          "private.support_reply_sends",
        ]) {
          await expect(
            countOf(`${table} WHERE tenant_id = $1`, [desk.tenant]),
            table,
          ).resolves.toBe(0);
        }

        for (const table of [
          "public.email_inbound_messages",
          "public.email_send_logs",
          "private.mail_frozen_messages",
        ]) {
          await expect(
            countOf(
              `${table} AS t WHERE t.tenant_id = $1 AND to_jsonb(t)::text ~ $2`,
              [
                desk.tenant,
                [WORDS, UNSENT, WRITER, ANSWERS, SUBJECT].join("|"),
              ],
            ),
            table,
          ).resolves.toBe(0);
        }

        await expect(sealed()).resolves.toMatchObject([
          { kind: "received", was_sent: null },
          { kind: "reply", was_sent: false, text: WORDS },
        ]);
        await expect(
          countOf(
            "private.sealed_care_intakes WHERE tenant_id = $1 AND support_record -> 'reply_drafts' @? '$[*].body' AND (support_record -> 'reply_drafts')::text ~ $2",
            [desk.tenant, UNSENT],
          ),
        ).resolves.toBe(1);
      });

      it.each<[string, () => Response, string, boolean]>([
        ["accepts it", accepted, "sent", true],
        [
          "refuses it",
          () =>
            Response.json(
              {
                name: "missing_required_field",
                message: "No",
                statusCode: 422,
              },
              { status: 422 },
            ),
          "unknown",
          false,
        ],
        [
          "returns an ambiguous validation error",
          () =>
            Response.json(
              { name: "validation_error", message: "No", statusCode: 422 },
              { status: 422 },
            ),
          "unknown",
          false,
        ],
        [
          "never answers",
          () => {
            throw new TypeError("fetch failed");
          },
          "unknown",
          false,
        ],
      ])(
        "says what became of a call that had begun when the provider %s, and calls no more",
        async (_name, answer, status, reached) => {
          const { conversation } = await queued(desk);
          const record = await recordOf();
          const begun = Promise.withResolvers<undefined>();
          const answered = Promise.withResolvers<undefined>();
          let called = 0;

          vi.stubGlobal("fetch", async () => {
            called += 1;
            begun.resolve(undefined);
            await answered.promise;

            return answer();
          });
          const sending = deliver(record);
          await begun.promise;
          await handOver(conversation);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: "unknown",
          });
          await expect(
            countOf(
              "private.mail_frozen_messages WHERE tenant_id = $1 AND sealed IS NOT NULL",
              [desk.tenant],
            ),
          ).resolves.toBe(0);
          await expect(replyReached()).resolves.toBe(false);

          answered.resolve(undefined);
          await sending;
          await expect(logOf(desk.tenant)).resolves.toMatchObject({ status });
          await expect(replyReached()).resolves.toBe(reached);

          await age();
          await deliver(record);
          await retryFrozenMail(worker, "support_reply", mail);
          expect(called).toBe(1);
        },
      );

      it("says no more than that the reply was taken to whoever still waits for the mail service", async () => {
        const { conversation } = await receive(desk, { answersTo: [ANSWERS] });

        const request = await reviewed(desk.first, conversation, {
          text: WORDS,
        });

        const ask = await routeOf(desk.first, desk.tenant);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const asking = ask("POST", conversation, request);
        await callBegun();
        await handOver(conversation);
        answer.resolve(accepted());

        await expect(asking).resolves.toStrictEqual(
          receiptOf(conversation, request),
        );
        await expect(ask("POST", conversation, request)).resolves.toMatchObject(
          { status: 404 },
        );
        await expect(replyReached()).resolves.toBe(true);
      });

      it("ends the replies of the entered organization only", async () => {
        const other = await newDesk("ReplyB");
        const { conversation } = await queued(desk);
        await db.query("BEGIN");

        try {
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [other.tenant]);
          await expect(
            db.query("SELECT private.end_replies_before_handover($1, $2)", [
              desk.tenant,
              conversation,
            ]),
          ).rejects.toMatchObject({ code: "42501" });
        } finally {
          await db.query("ROLLBACK");
        }

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "pending",
        });
      });

      type Report = [type: string, minute: number];

      const delivered: Report = ["email.delivered", 1];
      const failed: Report = ["email.failed", 2];
      const bounced: Report = ["email.bounced", 3];
      const opened: Report = ["email.opened", 3];

      it.each<[string, Report[], string, Report[], boolean]>([
        ["was delivered", [delivered], "delivered", [], true],
        [
          "failed before it was delivered",
          [
            ["email.failed", 1],
            ["email.delivered", 2],
          ],
          "delivered",
          [],
          true,
        ],
        [
          "was delivered then reported failed before handover",
          [delivered, failed],
          "delivered",
          [],
          true,
        ],
        [
          "was delivered before handover and reported failed afterwards",
          [delivered],
          "delivered",
          [failed],
          true,
        ],
        [
          "was delivered then reported failed after handover",
          [],
          "sent",
          [delivered, failed],
          true,
        ],
        [
          "had both reports arrive out of order before handover",
          [failed, delivered],
          "delivered",
          [],
          true,
        ],
        [
          "had its earlier delivery reported after handover",
          [failed],
          "failed",
          [delivered],
          true,
        ],
        [
          "had both reports arrive out of order after handover",
          [],
          "sent",
          [failed, delivered],
          true,
        ],
        [
          "had three conflicting reports before handover",
          [delivered, failed, bounced],
          "delivered",
          [],
          true,
        ],
        [
          "already had a delivery conflict when handed over",
          [delivered, failed],
          "delivered",
          [bounced],
          true,
        ],
        [
          "had its first conflict after handover",
          [delivered],
          "delivered",
          [failed, bounced],
          true,
        ],
        ["failed after handover", [], "sent", [failed], false],
        ["was opened after a failure", [failed], "failed", [opened], false],
        ["is delayed", [["email.delivery_delayed", 1]], "delayed", [], true],
        ["came back before", [bounced], "bounced", [], false],
        ["came back afterwards", [], "sent", [bounced], false],
        [
          "came back after delivery",
          [delivered],
          "delivered",
          [bounced],
          false,
        ],
        ["was reported as spam", [], "sent", [["email.complained", 1]], true],
      ])(
        "tells Member Care about a sent reply that %s",
        async (_name, before, liveState, after, reached) => {
          const { conversation, message } = await sent(desk);

          for (const [type, minute] of before) {
            await providerSays(desk, type, minute);
          }

          await expect(stateOf(message.id)).resolves.toBe(liveState);
          await handOver(conversation);

          for (const [type, minute] of after) {
            await providerSays(desk, type, minute);
          }

          await expect(replyReached()).resolves.toBe(reached);
        },
      );

      it("waits for what the provider is just reporting, and neither blocks the other", async () => {
        const { conversation } = await sent(desk);
        const { id, resend_message_id: message } = await logOf(desk.tenant);
        await db.query(
          "UPDATE public.support_conversations SET status = 'resolved', resolved_at = now() WHERE id = $1",
          [conversation],
        );

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.email_send_logs WHERE id = $1 FOR UPDATE",
            [id],
          );
          await holder.query(
            "SELECT id FROM public.communication_events WHERE email_send_log_id = $1 FOR NO KEY UPDATE",
            [id],
          );
          const handing = handOver(conversation);
          await blockedBy(pid);
          await holder.query("SELECT public.mail_delivery_apply_event($1)", [
            {
              event_id: randomUUID(),
              type: "email.bounced",
              message_id: message,
              occurred_at: new Date().toISOString(),
              recipients: [],
            },
          ]);
          await holder.query("COMMIT");
          await handing;
        });

        await expect(replyReached()).resolves.toBe(false);
      });

      it("also ends a reply that is being taken at the same moment", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.support_messages WHERE id = $1 FOR UPDATE",
            [message],
          );

          const sending = sendPreparedReply(
            queueOnly(desk.first),
            conversation,
            request,
          );

          const taking = await blockedBy(pid);
          const handing = handOver(conversation);
          await blockedBy(taking);
          await holder.query("ROLLBACK");
          await expect(sending).resolves.toMatchObject({
            conversationId: conversation,
          });
          await handing;
        });

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "conversation_transferred",
        });
        await expect(replyReached()).resolves.toBe(false);
      });

      it("leaves the answer to an ordinary reply in Support", async () => {
        const other = await receive(desk, { subject: "Something private" });
        await handOver(other.conversation);

        const { conversation } = await sent(desk);
        await providerSays(desk, "email.sent", 0, OURS);
        const earlier = readText(calls[0]?.headers.References);

        await expect(
          receive(desk, { kind: "human", thread: `${earlier} ${OURS}` }),
        ).resolves.toMatchObject({ conversation });
        await expect(sealed()).resolves.toHaveLength(1);
      });

      it.each(["before", "after"])(
        "keeps an answer from another address with the sealed copy when our reply is reported %s the handover",
        async (moment) => {
          const { conversation } = await sent(desk);
          const report = () => providerSays(desk, "email.delivered", 1, OURS);

          if (moment === "before") {
            await report();
          }

          await handOver(conversation);

          if (moment === "after") {
            await report();
          }

          await expect(
            receive(desk, {
              kind: "human",
              from: "john@writer.example.test",
              thread: OURS,
              subject: "Something else",
            }),
          ).resolves.toMatchObject({ conversation: "withdrawn" });
          await expect(sealed()).resolves.toMatchObject([
            { kind: "received" },
            { kind: "reply" },
            { kind: "received" },
          ]);
        },
      );

      it.each<[string, (intake: string) => Promise<object | undefined>]>([
        ["while Member Care works on it", async () => undefined],
        [
          "after Member Care closed it",
          (intake) =>
            db.query(
              "UPDATE private.sealed_care_intakes SET closed_at = now(), closed_by = $2 WHERE id = $1",
              [intake, carer.login],
            ),
        ],
      ])(
        "keeps an answer from where we wrote with Member Care %s, when nobody reported our reply yet",
        async (_when, change) => {
          const { conversation } = await sent(desk, { answersTo: [ANSWERS] });
          await handOver(conversation);

          await change(
            readRowId(
              await rowOf(
                "SELECT id FROM private.sealed_care_intakes WHERE tenant_id = $1",
                [desk.tenant],
              ),
            ),
          );

          await expect(
            receive(desk, {
              kind: "human",
              from: `Jane <${ANSWERS.toUpperCase()}>`,
              thread: OURS,
              subject: "Something else",
            }),
          ).resolves.toMatchObject({ conversation: "withdrawn" });
          await expect(
            countOf("public.support_conversations WHERE tenant_id = $1", [
              desk.tenant,
            ]),
          ).resolves.toBe(0);
          await expect(
            countOf(
              "public.email_inbound_messages AS m WHERE m.tenant_id = $1 AND to_jsonb(m)::text ~* $2",
              [desk.tenant, ANSWERS],
            ),
          ).resolves.toBe(0);
        },
      );

      it("leaves mail with Support from an address our reply never reached", async () => {
        const { conversation } = await queued(desk, { answersTo: [ANSWERS] });
        await handOver(conversation);

        const later = await receive(desk, {
          kind: "human",
          from: ANSWERS,
          thread: OURS,
          subject: "Something else",
        });

        expect(later.conversation).toMatch(/^conv-/u);
      });

      it("takes no draft and no reply for a conversation that has left", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.second, conversation);
        await handOver(conversation);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "P0002" });
        await expect(
          saveReplyDraft(desk.second.ports, conversation, {
            draftId: randomUUID(),
            revision: 0,
            answersMessageId: null,
            messagesSeen: 1,
            fingerprint,
            body: words(WORDS),
            withSignature: false,
          }),
        ).rejects.toMatchObject({ code: "P0002" });
        expect(calls).toStrictEqual([]);
      });
    });

    describe("rolling back", () => {
      const functions = async () =>
        readRows(
          (
            await db.query(
              `SELECT n.nspname || '.' || p.proname AS name, p.prosrc
                 FROM pg_catalog.pg_proc AS p
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                WHERE p.prosrc ~ 'support_reply|sealed_reply|reply_to_addresses|before_handover|written_to|IN .''sent'', ''delayed'', ''delivered'''
                ORDER BY 1`,
            )
          ).rows,
        );

      const endLiveReplies = () =>
        db.query(
          "UPDATE public.email_send_logs SET status = 'not_sent' WHERE status IN ('pending', 'submitting') AND purpose = 'support_reply'",
        );

      it("waits for a live reply, then goes down and up again", async () => {
        const { message } = await queued(desk);
        await db.query("BEGIN");

        try {
          await db.query("SAVEPOINT live");
          await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject(
            { code: "55000", message: "support_reply_still_live" },
          );
          await db.query("ROLLBACK TO SAVEPOINT live");

          const newestFirst: unknown = expect.stringMatching(
            /roll back 20270357366768 first$/,
          );

          for (const file of EARLIER_ROLLBACKS) {
            await expect(db.query(migrationBody(file))).rejects.toMatchObject({
              code: "55000",
              message: newestFirst,
            });
            await db.query("ROLLBACK TO SAVEPOINT live");
          }

          await endLiveReplies();
          const before = await functions();
          await db.query(migrationBody(ROLLBACK));

          await expect(functions()).resolves.toStrictEqual(
            before.filter(({ name }) => EARLIER.has(name)),
          );
          await expect(stateOf(message.id)).resolves.toBe("not_sent");

          for (const file of FORWARD) {
            await db.query(migrationBody(file));
          }

          await expect(functions()).resolves.toStrictEqual(before);
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it.each([
        {
          order:
            "goes down before the shared retry rules, and up again after them",
          files: [ROLLBACK, UNDO_RETRIES, RETRIES, ...FORWARD],
        },
        {
          order: "stays while the shared retry rules go down and up again",
          files: [UNDO_RETRIES, RETRIES],
        },
      ])("$order", async ({ files }) => {
        const { message } = await queued(desk);
        steps.push(
          Response.json(
            { name: "internal_server_error", message: "No", statusCode: 500 },
            { status: 500 },
          ),
        );
        await deliver(await recordOf());
        await db.query("BEGIN");

        try {
          await db.query("SAVEPOINT live");

          for (const [file, refusal] of [
            [ROLLBACK, "support_reply_still_live"],
            [UNDO_RETRIES, "frozen_mail_calls_still_live"],
          ] as const) {
            await expect(db.query(migrationBody(file))).rejects.toMatchObject({
              code: "55000",
              message: refusal,
            });
            await db.query("ROLLBACK TO SAVEPOINT live");
          }

          await db.query(
            "UPDATE public.email_send_logs SET status = 'unknown' WHERE status IN ('pending', 'submitting') AND purpose = 'support_reply'",
          );
          await expect(stateOf(message.id)).resolves.toBe("unknown");
          const before = await functions();

          for (const file of files) {
            await db.query(migrationBody(file));
          }

          await expect(functions()).resolves.toStrictEqual(before);
          await expect(stateOf(message.id)).resolves.toBe("unknown");
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it("adds its reason to the history and keeps what other mail added", async () => {
        const reasons = async () =>
          readText(
            (
              await rowOf(
                "SELECT pg_catalog.pg_get_constraintdef(oid) AS allowed FROM pg_catalog.pg_constraint WHERE conname = 'communication_events_reason_check'",
              )
            ).allowed,
          );

        await db.query("BEGIN");

        try {
          await endLiveReplies();
          await db.query(migrationBody(ROLLBACK));

          const others = (await reasons()).replace(
            "'support_reply'",
            "'another_mail'",
          );

          await db.query(
            `ALTER TABLE public.communication_events
               DROP CONSTRAINT communication_events_reason_check,
               ADD CONSTRAINT communication_events_reason_check ${others} NOT VALID`,
          );

          for (const file of FORWARD) {
            await db.query(migrationBody(file));
          }

          await expect(reasons()).resolves.toBe(
            others.replace(
              "'another_mail'::text",
              "'another_mail'::text, 'support_reply'::text",
            ),
          );
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });

    it("says nothing about replies while the switch is off", async () => {
      const { conversation } = await receive(desk);

      const off: ReplyMailPorts = {
        ...desk.first.ports,
        isEnabled: () => false,
      };

      await expect(readReplyDesk(off, conversation)).resolves.toStrictEqual({
        enabled: false,
      });

      const request = await reviewed(desk.first, conversation);

      await expect(
        sendPreparedReply(off, conversation, request),
      ).rejects.toMatchObject({ code: "sending_off" });
      await leftNothing(desk);
    });
  },
);
