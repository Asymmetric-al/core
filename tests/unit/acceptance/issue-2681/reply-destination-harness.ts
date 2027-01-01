import { randomBytes, randomUUID } from "node:crypto";

import type { SupportCommandPorts } from "../../../../packages/api/src/admin/support-hub/conflict";
import type { JsonObject, RpcClient } from "@asym/database/types";
import { sendPreparedEmail } from "@asym/email";
import { Client, DatabaseError, escapeIdentifier } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { z } from "zod";

import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { deliverFrozenMail } from "../../../../packages/api/src/email/frozen-mail";
import type {
  FrozenMailDependencies,
  FrozenMailPurpose,
  FrozenMailSender,
} from "../../../../packages/api/src/email/frozen-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import {
  confirmMailboxCheck,
  startMailboxCheck,
} from "../../../../packages/api/src/email/reply-mailbox";
import type { ReplyCheckPorts } from "../../../../packages/api/src/email/reply-check-parts";
import { replyCheckServer } from "../../../../packages/api/src/email/reply-check-server";
import {
  listInboundAttachments,
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { createProviderSession } from "../shared/provider-session";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import {
  ADMIN_URL,
  holdMailPart,
  MAIL_PART_WAIT_MS,
  releaseMailPart,
  serviceClient,
} from "./wp8b-3-p3-harness";

const API_KEY = "re_fixture_not_a_key";
const INBOX = "support";

export const DEFAULT_REPLY = "replies@home.example.test";

export const OUTSIDE = "outside.example.test";

export const newMailbox = () =>
  `Jane.${randomBytes(4).toString("hex")}@${OUTSIDE}`;

const sentSchema = z.looseObject({
  from: z.string(),
  to: z.string(),
  reply_to: z.string().optional(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.object({ name: z.string(), value: z.string() })),
});

export type SentMail = z.infer<typeof sentSchema>;

export const codeIn = (mail: SentMail | undefined) =>
  readText(/ASYM(?:-[0-9A-HJKMNP-TV-Z]{4}){4}/.exec(mail?.text ?? "")?.[0]);

interface Answer {
  data: unknown;
  error: { code?: string; message: string; hint?: string } | null;
}

type Call = (name: string, args: JsonObject) => Promise<Answer>;

type Read = (sql: string, args: unknown[]) => Promise<unknown[]>;

export interface Person {
  login: string;
  assignment: string;
  session: string;
  call: Call;
  reads: Read;
  ports: ReplyCheckPorts & SupportCommandPorts;
}

export interface Home {
  tenant: string;
  domain: string;
  ada: Person;
}

export interface Arrival {
  from: string;
  to: string;
  cc?: string[];
  subject: string;
  headers?: Record<string, string>;
  text?: string | null;
  html?: string | null;
  attachments?: { filename: string; content_type: string }[];
}

const argsSchema = z.record(z.string(), z.json());

export const fetchOver = (call: Call): typeof fetch =>
  async function answer(input, init) {
    const request = new Request(input, init);

    const { data, error } = await call(
      readText(/\/rpc\/(\w+)$/.exec(new URL(request.url).pathname)?.[1]),
      argsSchema.parse(await request.json()),
    );

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  };

export const answersLost = (call: Call) =>
  createFakeSupabaseClient(async (input, init) => {
    await fetchOver(call)(input, init);
    throw new TypeError("fetch failed");
  });

export const andThen = (call: Call, work: () => Promise<void>) =>
  createFakeSupabaseClient(async (input, init) => {
    const answer = await fetchOver(call)(input, init);
    await work();

    return answer;
  });

export const unreachable = createFakeSupabaseClient(() =>
  Promise.reject(new TypeError("fetch failed")),
);

const signedIn =
  (claims: JsonObject, headers: JsonObject): Read =>
  async (sql, args) => {
    const connection = new Client({ connectionString: ADMIN_URL });
    await connection.connect();

    try {
      await connection.query("BEGIN");
      await connection.query(
        "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [JSON.stringify(claims), JSON.stringify(headers)],
      );
      await connection.query("SET LOCAL ROLE authenticated");

      const { rows }: { rows: unknown[] } = await connection.query(sql, args);
      await connection.query("COMMIT");

      return rows;
    } finally {
      await connection.end();
    }
  };

const callsWith =
  (reads: Read): Call =>
  async (name, args) => {
    const slots = Object.keys(args).map(
      (key, index) => `${escapeIdentifier(key)} => $${index + 1}`,
    );

    try {
      const [row] = await reads(
        `SELECT public.${escapeIdentifier(name)}(${slots.join(", ")}) AS answer`,
        Object.values(args),
      );

      return { data: readRow(row).answer, error: null };
    } catch (error) {
      if (!(error instanceof DatabaseError)) {
        throw error;
      }

      const { code, message, hint } = error;

      return { data: null, error: { code, message, hint } };
    }
  };

export function replyDestinationHomes(db: Client) {
  const tenants: string[] = [];
  const users: string[] = [];
  const steps: (Response | Error)[] = [];
  const calls: SentMail[] = [];
  const warned: string[] = [];
  const server = serviceClient(ADMIN_URL);
  const worker = createFakeSupabaseClient(fetchOver(server.rpc));
  const inbound = dispatchClient(server);

  const rowOf = async (sql: string, args: unknown[] = []) =>
    readRow((await db.query(sql, args)).rows[0]);

  const rowsOf = async (sql: string, args: unknown[] = []) =>
    readRows((await db.query(sql, args)).rows);

  const countOf = async (sql: string, args: unknown[] = []) =>
    Number((await rowOf(`SELECT count(*) AS n FROM ${sql}`, args)).n);

  const forgetMail = () => {
    calls.length = 0;
  };

  const provider = async (_url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(sentSchema.parse(await new Response(init?.body).json()));
    const step = steps.shift() ?? Response.json({ id: `msg_${randomUUID()}` });

    if (step instanceof Error) {
      throw step;
    }

    return step;
  };

  async function readSender(tenantId: string): Promise<FrozenMailSender> {
    const row = await rowOf(
      `SELECT id, is_connected, default_from_email, default_from_name, reply_to_email, resend_api_key_encrypted
         FROM public.tenant_email_settings WHERE tenant_id = $1`,
      [tenantId],
    );

    return {
      id: readText(row.id),
      is_connected: row.is_connected === true,
      default_from_email: readText(row.default_from_email),
      default_from_name: readText(row.default_from_name),
      reply_to_email: readText(row.reply_to_email),
      resend_api_key_encrypted: readText(row.resend_api_key_encrypted),
    };
  }

  const mail: FrozenMailDependencies = {
    isEnabled: () => true,
    readSender,
    sendPreparedEmail,
    audit: async () => undefined,
  };

  const mailRow = (tenant: string, purpose: FrozenMailPurpose) =>
    rowOf(
      `SELECT l.id, l.status, l.error_code, l.resend_message_id, f.sealed IS NOT NULL AS sealed
         FROM public.email_send_logs AS l
         JOIN private.mail_frozen_messages AS f ON f.send_log_id = l.id
        WHERE l.tenant_id = $1 AND l.purpose = $2`,
      [tenant, purpose],
    );

  async function schedule(
    purpose: "reply_mailbox_check" | "reply_route_check",
    minutes = 3,
  ) {
    await db.query(
      `UPDATE public.email_send_logs
          SET requested_at = requested_at - make_interval(mins => $1),
              claimed_at = claimed_at - make_interval(mins => $1) WHERE purpose = $2`,
      [minutes, purpose],
    );
    await db.query("SELECT public.mail_delivery_sweep(0, $1, $1)", [purpose]);

    return await retryFrozenMail(worker, purpose, mail);
  }

  const tables = async () =>
    (
      await rowsOf(
        `SELECT format('%I.%I', n.nspname, c.relname) AS name
           FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('auth', 'authz', 'platform', 'private', 'public')
          ORDER BY 1`,
      )
    ).map(({ name }) => readText(name));

  async function rowsPerTable() {
    const parts = (await tables()).map(
      (table) => `SELECT '${table}' AS name, count(*)::int AS n FROM ${table}`,
    );

    return new Map(
      (await rowsOf(parts.join(" UNION ALL "))).map(({ name, n }) => [
        readText(name),
        Number(n),
      ]),
    );
  }

  async function tablesThatGrow(work: () => Promise<void>) {
    const before = await rowsPerTable();
    await work();

    return [...(await rowsPerTable())]
      .flatMap(([name, count]) => (count === before.get(name) ? [] : [name]))
      .toSorted();
  }

  const serverOver = (client: RpcClient) =>
    replyCheckServer({ client: () => client, readSender });

  async function person(
    tenant: string,
    { admin = true, role = "staff", proved = true } = {},
  ): Promise<Person> {
    const login = randomUUID();
    users.push(login);
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
      login,
      `${login}@staff.example.test`,
    ]);

    const assignment = readRowId(
      await rowOf(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [login, tenant, role, role === "staff" ? "development" : null, admin],
      ),
    );

    const session = await createProviderSession(
      db,
      login,
      proved && role === "staff" ? tenant : undefined,
    );

    const reads = signedIn(
      { session_id: session, sub: login, role: "authenticated" },
      { "x-asym-tenant": tenant, "x-asym-assignment": assignment },
    );

    const call = callsWith(reads);

    return {
      login,
      assignment,
      session,
      call,
      reads,
      ports: {
        tenantId: tenant,
        actorId: login,
        session: createFakeSupabaseClient(fetchOver(call)),
        ...serverOver(worker),
        isEnabled: () => true,
        deliver: async (record) => {
          await deliverFrozenMail(worker, record, mail);
        },
        warn: (signal) => {
          warned.push(signal);
        },
      },
    };
  }

  async function newTenant(label: string) {
    const tenant = randomUUID();
    const domain = `d${tenant.slice(0, 8)}.example.test`;
    tenants.push(tenant);
    await db.query(
      "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
      [tenant, `Reply ${label}`],
    );
    await db.query(
      `INSERT INTO public.tenant_email_settings
         (tenant_id, is_connected, default_from_email, default_from_name, resend_api_key_encrypted,
          reply_to_email, inbound_domain_proven, inbound_domain_proven_at)
       VALUES ($1, true, 'office@' || $2::text, 'Hope Mission', $3, $4, $2::text, now())`,
      [tenant, domain, encryptResendApiKey(API_KEY), DEFAULT_REPLY],
    );
    await db.query(
      `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
       VALUES ($1, $2, 'Support', 'support@' || $3::text, 'support@' || $3::text, 'Support')`,
      [tenant, INBOX, domain],
    );

    return { tenant, domain };
  }

  const receiveAt = async (tenant: string, address: string) => {
    await db.query(
      `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
       VALUES ($1, 'arrivals', 'Arrivals', $2, $2, 'Arrivals')`,
      [tenant, address],
    );
  };

  async function newHome(label: string): Promise<Home> {
    const { tenant, domain } = await newTenant(label);

    return { tenant, domain, ada: await person(tenant) };
  }

  async function arrives(
    tenant: string,
    message: Arrival,
    header = `<${randomUUID()}@out.example.test>`,
  ) {
    const { data, error } = await server.rpc("mail_inbound_store", {
      p_message: {
        tenant_id: tenant,
        resend_email_id: randomUUID(),
        event_id: randomUUID(),
        received_at: new Date().toISOString(),
        from_email: message.from,
        subject: message.subject,
        to_recipients: [message.to],
        cc_recipients: message.cc ?? [],
        bcc_recipients: [],
        payload: {
          message_id: header,
          from: message.from,
          to: [message.to],
          cc: message.cc ?? [],
          subject: message.subject,
          attachments: message.attachments ?? [],
        },
      },
    });

    if (error) {
      throw new Error(error.message);
    }

    return { id: readRowId(data), header };
  }

  async function reported(event: JsonObject) {
    await expect(
      server.rpc("mail_delivery_apply_event", {
        p_event: { event_id: randomUUID(), recipients: [], ...event },
      }),
    ).resolves.toMatchObject({ error: null, data: { attached: true } });
  }

  async function named(
    mailId: string,
    header = `<${randomUUID()}@mail.example.test>`,
  ) {
    const { resend_message_id: message } = await rowOf(
      "SELECT resend_message_id FROM public.email_send_logs WHERE id = $1",
      [mailId],
    );

    await reported({
      type: "email.delivered",
      message_id: readText(message),
      rfc_message_id: header,
    });

    return header;
  }

  async function comesBack(tenant: string, purpose: FrozenMailPurpose) {
    const { resend_message_id: message } = await mailRow(tenant, purpose);
    await reported({ type: "email.bounced", message_id: readText(message) });
  }

  async function fetches(
    tenant: string,
    arrival: { id: string; header: string },
    message: Arrival,
  ) {
    const target = { tenantId: tenant, inboundEmailRowId: arrival.id };
    const asked: string[] = [];

    const source = {
      apiKey: API_KEY,
      tenantKey: async () => API_KEY,
      fetchReceivedEmail: async () => {
        asked.push("body");

        return {
          success: true,
          data: {
            text: message.text ?? null,
            html: message.html ?? null,
            headers: { "Message-ID": arrival.header, ...message.headers },
          },
        };
      },
      fetchAttachments: async () => {
        asked.push("attachments");

        return { success: true, data: message.attachments ?? [] };
      },
    };

    await retrieveInboundBody(inbound, source, target);
    await listInboundAttachments(inbound, source, target);

    return asked;
  }

  async function processes(
    tenant: string,
    arrival: { id: string; header: string },
    message: Arrival,
    beforeRouting: () => Promise<void> = async () => undefined,
  ) {
    const asked = await fetches(tenant, arrival, message);
    await beforeRouting();

    const { status } = await routeReadyInboundEmail(
      inbound,
      { tenantId: tenant, inboundEmailRowId: arrival.id },
      undefined,
      async () => ({ kind: "inbox", inboxId: INBOX, source: "fixture" }),
    );

    return { asked, status };
  }

  async function holding(
    work: (holder: Client, waited: () => Promise<void>) => Promise<void>,
  ) {
    const holder = new Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      await holder.query("BEGIN");

      const { pid } = readRow(
        (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0],
      );

      await work(holder, async () => {
        await vi.waitFor(
          async () => {
            await expect(
              countOf(
                "pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))",
                [pid],
              ),
            ).resolves.toBeGreaterThan(0);
          },
          { interval: 50, timeout: 20_000 },
        );
      });
    } finally {
      await holder.end();
    }
  }

  async function withFunction(
    signature: string,
    definition: string,
    work: () => Promise<void>,
  ) {
    const [earlier] = await rowsOf(
      `SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc AS p
        WHERE p.oid = to_regprocedure($1)`,
      [signature],
    );

    await db.query(
      `CREATE OR REPLACE FUNCTION ${definition};
       GRANT EXECUTE ON FUNCTION ${signature} TO tenant_guard`,
    );

    try {
      await work();
    } finally {
      await db.query(
        earlier ? readText(earlier.definition) : `DROP FUNCTION ${signature}`,
      );
    }
  }

  async function without(signature: string, work: () => Promise<void>) {
    const { there } = await rowOf(
      "SELECT to_regprocedure($1) IS NOT NULL AS there",
      [signature],
    );

    if (there !== true) {
      await work();

      return;
    }

    const name = signature.slice("private.".length, signature.indexOf("("));
    const away = signature.replace("(", "_away(");
    await db.query(`ALTER FUNCTION ${signature} RENAME TO ${name}_away`);

    try {
      await work();
    } finally {
      await db.query(`ALTER FUNCTION ${away} RENAME TO ${name}`);
    }
  }

  const start = (
    { ports }: Pick<Person, "ports">,
    mailbox: string,
    change: { requestId?: string; label?: string | null } = {},
  ) =>
    startMailboxCheck(ports, {
      requestId: randomUUID(),
      mailbox,
      label: null,
      ...change,
    });

  async function codeFor(asker: Person, mailbox: string) {
    const requestId = randomUUID();
    await expect(start(asker, mailbox, { requestId })).resolves.toStrictEqual({
      outcome: "started",
      checkId: requestId,
    });

    return { checkId: requestId, code: codeIn(calls.at(-1)) };
  }

  const confirm = ({ ports }: Person, checkId: string, code: string) =>
    confirmMailboxCheck(ports, checkId, { code });

  const later = async (tenant: string, minutes: number) => {
    await db.query(
      `UPDATE private.reply_mailbox_checks
          SET started_at = started_at - make_interval(mins => $2),
              issued_at = issued_at - make_interval(mins => $2),
              expires_at = expires_at - make_interval(mins => $2),
              matched_at = matched_at - make_interval(mins => $2)
        WHERE tenant_id = $1`,
      [tenant, minutes],
    );
  };

  const proofs = (tenant: string) =>
    rowsOf(
      `SELECT d.address, d.method, r.revision, r.proved_by
         FROM private.reply_destination_revisions AS r
         JOIN private.reply_destinations AS d ON d.id = r.destination_id
        WHERE r.tenant_id = $1 ORDER BY r.proved_at`,
      [tenant],
    );

  const audited = async (tenant: string) =>
    (
      await rowsOf(
        "SELECT action FROM public.audit_logs WHERE tenant_id = $1 ORDER BY created_at, action",
        [tenant],
      )
    ).map(({ action }) => action);

  return {
    db,
    tenants,
    users,
    steps,
    calls,
    forgetMail,
    warned,
    server,
    worker,
    mail,
    mailRow,
    schedule,
    tables,
    tablesThatGrow,
    provider,
    rowOf,
    rowsOf,
    countOf,
    person,
    newTenant,
    newHome,
    receiveAt,
    arrives,
    named,
    comesBack,
    fetches,
    processes,
    serverOver,
    holding,
    withFunction,
    without,
    start,
    codeFor,
    confirm,
    later,
    proofs,
    audited,
  };
}

export function useReplyDestinationHomes(label: string) {
  const db = new Client({ connectionString: ADMIN_URL });
  const homes = replyDestinationHomes(db);
  let current: Home | undefined;

  beforeAll(async () => {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));
    vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
    await db.connect();
    await holdMailPart(db);
  }, MAIL_PART_WAIT_MS);

  beforeEach(async () => {
    vi.stubGlobal("fetch", homes.provider);
    homes.steps.length = 0;
    homes.forgetMail();
    homes.warned.length = 0;
    current = await homes.newHome(label);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();

    try {
      await removeTenantsAndLogins(db, homes);
    } finally {
      await releaseMailPart(db);
      await db.end();
    }
  }, 300_000);

  return {
    ...homes,
    home() {
      if (!current) {
        throw new Error("Ask for the home inside a test");
      }

      return current;
    },
  };
}
