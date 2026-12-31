import { randomBytes, randomUUID } from "node:crypto";
import type { getAuthContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";
import { sendPreparedEmail } from "@asym/email";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { z } from "zod";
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
import { routeReadyInboundEmail } from "../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { readRow, readRowId, readText } from "../../../fixtures/pg-results";
import { createProviderSession } from "../shared/provider-session";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import {
  ADMIN_URL,
  holdMailPart,
  MAIL_PART_WAIT_MS,
  mailSide,
  releaseMailPart,
  serviceClient,
  sessionClient,
} from "./wp8b-3-p3-harness";
import {
  API_KEY,
  WRITER,
  SUBJECT,
  sentSchema,
  words,
} from "./support-reply-fixture";
import type { Person, Desk, Incoming } from "./support-reply-fixture";

export function supportReplyStack() {
  let desk: Desk;

  const db = new Client({ connectionString: ADMIN_URL });

  const tenants: string[] = [];

  const users: string[] = [];

  const steps: (Response | Promise<Response>)[] = [];

  const calls: z.infer<typeof sentSchema>[] = [];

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

  async function holding(work: (holder: Client, pid: number) => Promise<void>) {
    const holder = new Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      await holder.query("BEGIN");

      const { pid } = await rowOf("SELECT pg_backend_pid() AS pid", [], holder);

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
      to: target.to,
      body: words(text),
      withSignature: false,
      ...rest,
    };

    return {
      input,
      ...(await saveReplyDraft(who.ports, conversation, input)),
    };
  }

  function readyReview({ review }: Awaited<ReturnType<typeof saveReplyDraft>>) {
    if (!review.ready) {
      throw new Error(review.problem.message);
    }

    return review;
  }

  async function reviewed(...args: Parameters<typeof draft>) {
    const saved = await draft(...args);
    const { digest, target } = readyReview(saved);

    return {
      draftId: saved.draft.id,
      revision: saved.draft.revision,
      digest,
      to: target.to,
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
      message: await sendPreparedReply(side.first.ports, conversation, request),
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

  async function openDesk() {
    desk = await newDesk("Reply");

    return desk;
  }

  beforeAll(async () => {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));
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

  return {
    db,
    steps,
    calls,
    accepted,
    callBegun,
    rowOf,
    countOf,
    blockedBy,
    holding,
    worker,
    mail,
    deliver,
    person,
    newDesk,
    store,
    receive,
    workerNow,
    arrive,
    shown,
    draft,
    readyReview,
    reviewed,
    queueOnly,
    beforeTaking,
    sent,
    queued,
    receiptOf,
    stateOf,
    conversationOf,
    logOf,
    recordOf,
    leftNothing,
    protect,
    moveAway,
    providerSays,
    routeOf,
    openDesk,
  };
}
