import { createHash, randomUUID } from "node:crypto";

import { DatabaseError } from "pg";
import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { fixtureSessionId } from "../shared/provider-session";

const PEOPLE = {
  ADMIN: ["TA", "staff", "development", true],
  COLLEAGUE: ["TA", "staff", "finance", true],
  AGENT: ["TA", "staff", "development", false],
  CARER: ["TA", "staff", "member_care", false],
  DONOR: ["TA", "donor", null, false],
  BRAVO: ["TB", "staff", "development", true],
} as const;

export type Person = keyof typeof PEOPLE;

export type Ids = Record<string, string>;

export type Answer = {
  code: string | null;
  message: string;
  value: unknown;
};

export function newIds(): Ids {
  const people = Object.keys(PEOPLE);

  return Object.fromEntries(
    ["TA", "TB", ...people, ...people.map((person) => `m${person}`)].map(
      (name) => [name, randomUUID()],
    ),
  );
}

export const domainOf = (tenant: unknown) => `${readText(tenant)}.example.test`;

export async function insertPeople(db: Client, id: Ids) {
  for (const tenant of ["TA", "TB"]) {
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'Receiving', 'recv-' || $1::uuid::text)",
      [id[tenant]],
    );
    await db.query(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
      [id[tenant]],
    );
    await db.query(
      `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
       values ($1, 'inbox', 'Help', $2, $2, 'Help', true)`,
      [id[tenant], `help@${domainOf(id[tenant])}`],
    );
  }

  for (const [person, [tenant, role, staffRole, admin]] of Object.entries(
    PEOPLE,
  )) {
    await db.query("insert into auth.users (id) values ($1)", [id[person]]);
    await db.query("delete from authz.memberships where user_id = $1", [
      id[person],
    ]);
    await db.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, $3, $4, $5, $6)`,
      [id[`m${person}`], id[person], id[tenant], role, staffRole, admin],
    );
  }
}

export async function clearCaller(db: Client) {
  await db.query("reset role");
  await db.query(
    `select set_config('request.jwt.claims', '', true),
            set_config('request.headers', '', true),
            set_config('app.current_tenant_id', '', true)`,
  );
}

export async function actAs(db: Client, id: Ids, who: Person) {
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

export async function attempt(
  db: Client,
  enter: () => Promise<void>,
  sql: string,
  values: readonly unknown[] = [],
): Promise<Answer & { rows: ReturnType<typeof readRows> }> {
  await db.query("savepoint attempt");

  try {
    await enter();
    const result = await db.query(sql, [...values]);
    await clearCaller(db);
    await db.query("release savepoint attempt");
    const rows = readRows(result.rows);

    return { code: null, message: "", rows, value: rows[0]?.answer };
  } catch (error) {
    await db.query("rollback to savepoint attempt");

    if (!(error instanceof DatabaseError)) {
      throw error;
    }

    return {
      code: error.code ?? "?",
      message: error.message,
      rows: [],
      value: undefined,
    };
  }
}

const commandArguments = z.record(z.string(), z.json());

const JSON_ARGUMENTS = new Set([
  "p_check",
  "p_consent",
  "p_event",
  "p_key",
  "p_message",
  "p_origin",
  "p_request",
]);

export const serverClient = (db: Client, administrator?: Ids) =>
  createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const command = /^\/rest\/v1\/rpc\/(\w+)$/u.exec(pathname)?.[1];
    const given = await parsePostgrestJsonBody(init, commandArguments);

    if (!command) {
      throw new Error(`The server may only run commands, not ${pathname}`);
    }

    const answer = await attempt(
      db,
      async () => {
        if (administrator) {
          await actAs(db, administrator, "ADMIN");

          return;
        }

        await db.query("set local role service_role");
      },
      `select public.${command}(${Object.keys(given)
        .map((name, index) => `${name} => $${index + 1}`)
        .join(", ")}) as answer`,
      Object.entries(given).map(([name, value]) =>
        JSON_ARGUMENTS.has(name) ? JSON.stringify(value) : value,
      ),
    );

    return answer.code === null
      ? Response.json(answer.value)
      : Response.json(
          { code: answer.code, message: answer.message },
          { status: 400 },
        );
  });

const callOf = (fn: string, count: number) =>
  `select ${fn}(${Array.from({ length: count }, (_, index) => `$${index + 1}`).join(", ")}) as answer`;

export const asPerson = (
  db: Client,
  id: Ids,
  who: Person,
  sql: string,
  values: readonly unknown[] = [],
) => attempt(db, () => actAs(db, id, who), sql, values);

export const asServer = (
  db: Client,
  fn: string,
  values: readonly unknown[] = [],
) =>
  attempt(
    db,
    async () => {
      await db.query("set local role service_role");
    },
    callOf(`public.${fn}`, values.length),
    values,
  );

export async function serverOk(
  db: Client,
  fn: string,
  values: readonly unknown[] = [],
) {
  const answer = await asServer(db, fn, values);
  expect(answer.code, `${fn}: ${answer.message}`).toBeNull();

  return readRow(answer.value);
}

export const MAIL_SERVER = `inbound-${randomUUID()}.example.test`;

export async function qualify(
  db: Client,
  server: string,
  fact: "receiving_address" | "sender_domain" = "receiving_address",
) {
  const made = "A made-up fact for a test on a disposable database.";

  await db.query(
    `insert into private.mail_receiving_sources
       (fact, mail_server, written_as, download_host, provenance, exclusivity, absence, ambiguity, recorded_in)
     values ($3, $1, $1, 'raw.example.test', $2, $2, $2, $2, 'fixture')`,
    [server, made, fact],
  );
}

export async function inTransaction(
  db: Client,
  body: (id: Ids) => Promise<void>,
) {
  const id = newIds();
  await db.query("begin");

  try {
    await insertPeople(db, id);
    await qualify(db, MAIL_SERVER);
    await body(id);
  } finally {
    await db.query("rollback");
  }
}

export const idOf = (row: unknown) => readText(readColumn(row, "id"));

export const ENVIRONMENT = "local";

export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const sealedOf = (plain: string) => `sealed:${plain}:${randomUUID()}`;

const plainOf = (sealed: unknown) => readText(sealed).split(":")[1] ?? "";

export async function connectSender(
  db: Client,
  tenant: unknown,
  key: string,
  proven: string | null = null,
  seal: (plain: string) => string = sealedOf,
) {
  await db.query(
    `insert into public.tenant_email_settings as s
       (tenant_id, is_connected, connection_verified_at, default_from_email, default_from_name,
        resend_api_key_encrypted, resend_api_key_hint, inbound_domain_proven, inbound_domain_proven_at)
     values ($1, true, clock_timestamp(), $2, 'News', $3, $4, $5, case when $5::text is not null then now() end)
     on conflict (tenant_id) do update
       set is_connected = true, connection_verified_at = excluded.connection_verified_at,
           resend_api_key_encrypted = excluded.resend_api_key_encrypted,
           resend_api_key_hint = excluded.resend_api_key_hint,
           inbound_domain_proven = excluded.inbound_domain_proven,
           inbound_domain_proven_at = excluded.inbound_domain_proven_at`,
    [tenant, `news@${domainOf(tenant)}`, seal(key), key.slice(-4), proven],
  );
}

export async function sendMail(
  db: Client,
  tenant: unknown,
  mail: { status?: string; ago?: string; sealed?: boolean } = {},
) {
  const message = `sent_${randomUUID()}`;
  const log = randomUUID();

  const { rows } = await db.query(
    `select encode(sha256(convert_to(resend_api_key_encrypted, 'UTF8')), 'hex') as credential
       from public.tenant_email_settings where tenant_id = $1`,
    [tenant],
  );

  const credential = readText(readColumn(rows[0], "credential"));

  await db.query(
    `insert into public.email_send_logs
       (id, tenant_id, idempotency_key, correlation_id, status, resend_message_id, requested_at, sent_at, metadata)
     values ($1, $2, $1::uuid::text, $1::uuid::text, $3, $4, now() - $5::interval, now() - $5::interval, $6)`,
    [
      log,
      tenant,
      mail.status ?? "sent",
      message,
      mail.ago ?? "2 minutes",
      mail.sealed ? {} : { connection_key: credential },
    ],
  );

  if (mail.sealed) {
    await db.query(
      `insert into private.mail_frozen_messages
         (id, tenant_id, send_log_id, environment, envelope_version, artifact_version, renderer_version,
          request_sha256, recipient_ref, profile_ref, connection_sha256, credential_sha256, key_id, sealed, expires_at)
       values ($1, $2, $3, 'local', 'mail@1', 'letter@1', 'letter@1', $4, 'person', 'person', $4, $4, 'key', 'text',
               clock_timestamp() + interval '1 hour')`,
      [randomUUID(), tenant, log, credential],
    );
  }

  return message;
}

export const callerOf = (id: Ids, who: Person) => [
  id[`m${who}`],
  id[who],
  ENVIRONMENT,
];

export const receivingStatus = (db: Client, id: Ids, who: Person = "ADMIN") =>
  serverOk(db, "mail_receiving_status", callerOf(id, who));

interface SealedKey {
  id: string;
  sealed: string;
  key_id: string;
  fingerprint: string;
  hint: string;
}

export const keyOf = (plain: string): SealedKey => ({
  id: randomUUID(),
  sealed: sealedOf(plain),
  key_id: "fixture",
  fingerprint: digest(plain),
  hint: plain.slice(-4),
});

export async function comparedKey(
  db: Client,
  tenant: unknown,
  key: SealedKey,
): Promise<string> {
  const { rows } = await db.query<{ sealed: string | null }>(
    "select resend_api_key_encrypted as sealed from public.tenant_email_settings where tenant_id = $1",
    [tenant],
  );

  return JSON.stringify({ ...key, compared_with: rows[0]?.sealed ?? null });
}

export async function saveKey(
  db: Client,
  id: Ids,
  plain: string,
  who: Person = "ADMIN",
  key = keyOf(plain),
) {
  const { revision } = await receivingStatus(db, id, who);
  const tenant = id[who === "BRAVO" ? "TB" : "TA"];

  return await serverOk(db, "mail_receiving_save_key", [
    ...callerOf(id, who),
    revision,
    await comparedKey(db, tenant, key),
  ]);
}

export const impactOf = (
  status: Awaited<ReturnType<typeof receivingStatus>>,
) => ({
  revision: status.revision,
  movedDomains: status.moved_domains,
  waitingMessages: status.waiting_messages,
  lookupSince: status.lookup_since,
});

export async function changeReceiving(
  db: Client,
  id: Ids,
  change: string,
  who: Person = "ADMIN",
  domain: string | null = null,
) {
  const status = await receivingStatus(db, id, who);

  return await serverOk(db, "mail_receiving_change", [
    ...callerOf(id, who),
    status.revision,
    change,
    domain,
    impactOf(status),
  ]);
}

export async function letTimePass(db: Client, tenant: unknown, time: string) {
  for (const statement of [
    "update private.tenant_resend_evidence set checked_at = checked_at - $2::interval where tenant_id = $1",
    `update private.tenant_resend_secret_revisions
        set overlap_until = overlap_until - $2::interval where tenant_id = $1`,
    "update private.tenant_resend_receiving set paused_at = paused_at - $2::interval where tenant_id = $1",
    `update private.tenant_resend_lookups
        set since = since - $2::interval, begun_at = begun_at - $2::interval,
            complete_until = complete_until - $2::interval where tenant_id = $1`,
  ]) {
    await db.query(statement, [tenant, time]);
  }
}

export type Asked = ReturnType<typeof readRow>;

interface DomainItem {
  name: string;
  state: string;
  server: string;
  records: typeof RECORDS;
}

export interface Found {
  account?: {
    outcome?: string;
    message_id?: string | null;
    webhook_id?: string | null;
    known_account?: boolean;
    sending_fingerprint?: string;
  };
  address?: {
    outcome?: string;
    webhook_id?: string;
    created_at?: string | null;
    missing_events?: string[];
    secret?: SealedKey;
  } | null;
  domains?: {
    outcome?: string;
    complete?: boolean;
    items?: DomainItem[];
  } | null;
  routes?: string[];
  held?: string[];
  signing?: string;
}

const RECORDS = [
  {
    record_type: "MX",
    name: "in",
    value: MAIL_SERVER,
    priority: 10,
    status: "verified",
  },
];

export const domainItem = (
  name: string,
  state = "ready",
  more: Partial<DomainItem> = {},
): DomainItem => ({
  name,
  state,
  server: MAIL_SERVER,
  records: RECORDS,
  ...more,
});

const webhookAt = (route: unknown) => `webhook_${readText(route)}`;

export function factsOf(asked: Asked, tenant: unknown, found: Found = {}) {
  const signing = found.signing ?? "signing-one";
  const receivingDomain = `in.${domainOf(tenant)}`;

  return {
    key_id: readColumn(asked, "key", "id"),
    asked_at: asked.asked_at,
    account: {
      outcome: "same",
      message_id: readRows([readColumn(asked, "sent")].flat())[0]?.id ?? null,
      webhook_id: null,
      known_account: false,
      sending_fingerprint: digest(plainOf(asked.sending_key)),
      sending_verified_at: asked.sending_verified_at,
      ...found.account,
    },
    other_webhooks: (found.routes ?? []).map(webhookAt),
    domains_held: found.held ?? [receivingDomain, domainOf(tenant)],
    address:
      found.address === null
        ? null
        : {
            outcome: "ready",
            webhook_id: webhookAt(asked.route_id),
            created_at: null,
            missing_events: [],
            secret:
              asked.signing !== null &&
              digest(signing) === readColumn(asked, "signing", "fingerprint")
                ? null
                : keyOf(signing),
            ...found.address,
          },
    domains:
      found.domains === null
        ? null
        : {
            outcome: "read",
            complete: true,
            items: [domainItem(receivingDomain)],
            ...found.domains,
          },
  };
}

export async function askCheck(db: Client, id: Ids, who: Person = "ADMIN") {
  await letTimePass(db, id[PEOPLE[who][0]], "1 minute");

  return await serverOk(db, "mail_receiving_check_context", callerOf(id, who));
}

export const recordCheck = (
  db: Client,
  id: Ids,
  asked: Asked,
  found: Found = {},
  who: Person = "ADMIN",
) =>
  serverOk(db, "mail_receiving_record_check", [
    ...callerOf(id, who),
    asked.revision,
    JSON.stringify(factsOf(asked, id[PEOPLE[who][0]], found)),
  ]);

export async function checkReceiving(
  db: Client,
  id: Ids,
  found: Found = {},
  who: Person = "ADMIN",
) {
  return await recordCheck(db, id, await askCheck(db, id, who), found, who);
}

export async function askDomain(db: Client, id: Ids, who: Person = "ADMIN") {
  await letTimePass(db, id[PEOPLE[who][0]], "1 minute");

  return await serverOk(db, "mail_receiving_domain_context", callerOf(id, who));
}

export const recordDomain = (
  db: Client,
  id: Ids,
  asked: Asked,
  finding: { name: string; outcome: string; item: DomainItem | null },
  who: Person = "ADMIN",
) =>
  serverOk(db, "mail_receiving_record_domain", [
    ...callerOf(id, who),
    JSON.stringify({
      key_id: readColumn(asked, "key", "id"),
      asked_at: asked.asked_at,
      ...finding,
    }),
  ]);

export async function checkDomain(
  db: Client,
  id: Ids,
  finding: DomainItem | { name: string; outcome: string },
  who: Person = "ADMIN",
) {
  const asked = await askDomain(db, id, who);

  return await recordDomain(
    db,
    id,
    asked,
    "outcome" in finding
      ? { ...finding, item: null }
      : { name: finding.name, outcome: "read", item: finding },
    who,
  );
}

export async function makeReady(db: Client, id: Ids, who: Person = "ADMIN") {
  const tenant = id[PEOPLE[who][0]];
  await connectSender(db, tenant, `sending-${who}`, domainOf(tenant));
  await sendMail(db, tenant);
  await saveKey(db, id, `receiving-${who}`, who);

  await expect(checkReceiving(db, id, {}, who)).resolves.toEqual({
    outcome: "recorded",
    state: "ready",
  });
}
