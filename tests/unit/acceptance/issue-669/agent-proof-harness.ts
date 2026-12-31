import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";

import { readRow, readRowId, readRows } from "../issue-2681/postgres-result";
import { attempt, enterAs, role } from "../issue-2681/wp8a-rest1-harness";
import type { Row, Staff } from "../issue-2681/wp8a-rest1-harness";
import { LENDABLE, administrators, made } from "./agent-commands-harness";
import { newTenant, one } from "./nhi-harness";

export const BEGIN_AGENT_COMMAND =
  "tenant_guard.begin_agent_command(uuid,bytea,text,text)";

export const TAKE_REQUEST = "tenant_guard.take_agent_request(uuid,bytea,text)";

export const AGENT_ENTRIES = [
  "tenant_guard.agent_can_view_accounting(uuid,bytea,text)",
  "tenant_guard.agent_read_accounting_report(uuid,bytea,text,date,date)",
  "tenant_guard.agent_read_accounting_report_gaps(uuid,bytea,text,date)",
  TAKE_REQUEST,
];

const BEGIN = "SELECT * FROM tenant_guard.begin_agent_command($1, $2, $3, $4)";

export type ConnectionValues = {
  tenant_id?: string;
  service_account_id?: string;
  credential_epoch?: number;
  legal_entity_id?: string | null;
  capabilities?: readonly (string | null)[] | null;
  issued_for_host?: string;
  host_generation?: string;
  client_id?: string;
  client_name?: string;
  allowed_by_assignment_id?: string;
  expires_at?: string;
  ended_at?: string | null;
  end_cause?: string | null;
};

export const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

export async function addRow(db: pg.Client, table: string, row: Row) {
  const columns = Object.keys(row);

  const { rows } = await db.query(
    `INSERT INTO ${table} (${columns.join(", ")})
     VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING *`,
    Object.values(row),
  );

  return readRow(rows[0]);
}

export async function entityOf(db: pg.Client, tenant: string, name: string) {
  await role(db, null);

  return readRowId(
    await addRow(db, "public.legal_entities", {
      tenant_id: tenant,
      name,
      legal_name: name,
      country_code: "US",
      currency: "usd",
    }),
  );
}

export async function claimName(
  db: pg.Client,
  { tenant, site }: { tenant: string; site: string },
  host: string,
) {
  const { generation } = await one(
    db,
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project,
       control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
     VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())
     RETURNING generation::text AS generation`,
    [host, tenant, site],
  );

  return String(generation);
}

export async function websiteOf(db: pg.Client, tenant: string, host: string) {
  await role(db, null);

  const site = readRowId(
    await addRow(db, "public.sites", {
      tenant_id: tenant,
      name: "Website",
      is_default: true,
    }),
  );

  const generation = await claimName(db, { tenant, site }, host);
  await db.query("UPDATE public.sites SET primary_domain = $2 WHERE id = $1", [
    site,
    host,
  ]);

  return { site, host, generation };
}

export async function switchOffAddressTriggers(db: pg.Client) {
  await role(db, null);
  await db.query(
    `SET CONSTRAINTS public.sites_primary_domain_fk, public.donor_portal_hosts_primary_domain_fk IMMEDIATE;
     SET CONSTRAINTS public.sites_primary_domain_fk, public.donor_portal_hosts_primary_domain_fk DEFERRED;
     ALTER TABLE public.site_domains
       DISABLE TRIGGER site_domains_end_agent_connections,
       DISABLE TRIGGER site_domains_removed_end_agent_connections;
     ALTER TABLE public.sites DISABLE TRIGGER sites_end_agent_connections`,
  );
}

export async function renameWebsite(
  db: pg.Client,
  { site, host }: Awaited<ReturnType<typeof websiteOf>>,
) {
  const next = `c-${randomUUID()}.example`;
  await role(db, null);
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query("UPDATE public.site_domains SET host = $2 WHERE host = $1", [
    host,
    next,
  ]);
  await db.query("UPDATE public.sites SET primary_domain = $2 WHERE id = $1", [
    site,
    next,
  ]);
  await db.query("SET LOCAL session_replication_role = origin");
}

export type World = Awaited<ReturnType<typeof books>>;

export async function books(db: pg.Client) {
  const { tenant, anna, ben } = await administrators(db);
  const agent = await made(db, anna, { name: "Books" });

  return {
    tenant,
    anna,
    ben,
    agent,
    north: await entityOf(db, tenant, "North"),
    website: await websiteOf(db, tenant, `a-${randomUUID()}.example`),
  };
}

export const connectionRow = (
  {
    tenant,
    anna,
    agent,
    north,
    website,
  }: Pick<World, "north" | "website"> & {
    tenant: string;
    anna: Pick<Staff, "assignment">;
    agent: { id: string };
  },
  values: ConnectionValues = {},
) => ({
  tenant_id: tenant,
  service_account_id: agent.id,
  credential_epoch: 0,
  legal_entity_id: north,
  capabilities: [LENDABLE],
  issued_for_host: website.host,
  host_generation: website.generation,
  client_id: "https://client.example/metadata",
  client_name: "A program",
  allowed_by_assignment_id: anna.assignment,
  expires_at: inMinutes(60 * 24 * 30),
  ...values,
});

export async function issueToken(
  db: pg.Client,
  tenant: string,
  connection: string,
  expiresAt = inMinutes(15),
) {
  const secret = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(secret).digest();

  return {
    secret,
    digest,
    token: readRowId(
      await addRow(db, "authz.agent_tokens", {
        tenant_id: tenant,
        connection_id: connection,
        access_digest: digest,
        access_expires_at: expiresAt,
        refresh_digest: randomBytes(32),
        refresh_expires_at: inMinutes(60),
      }),
    ),
  };
}

export async function connect(
  db: pg.Client,
  world: Parameters<typeof connectionRow>[0],
  values: ConnectionValues = {},
) {
  await role(db, null);

  const connection = readRowId(
    await addRow(db, "authz.agent_connections", connectionRow(world, values)),
  );

  return {
    connection,
    ...(await issueToken(db, world.tenant, connection)),
  };
}

export type Connected = Awaited<ReturnType<typeof connect>>;

export type AgentRequest = {
  tenant: string;
  digest: Buffer | null;
  address: string | null;
  capability?: string | null;
};

export async function begin(db: pg.Client, asked: AgentRequest) {
  await enterAs(db, "tenant_guard", asked.tenant);

  return await attempt(db, BEGIN, [
    asked.tenant,
    asked.digest,
    asked.address,
    asked.capability === undefined ? LENDABLE : asked.capability,
  ]);
}

export async function request(
  db: pg.Client,
  { tenant, website }: Pick<World, "tenant" | "website">,
  { digest }: Pick<Connected, "digest">,
  asked: Partial<AgentRequest> = {},
) {
  return await begin(db, { tenant, digest, address: website.host, ...asked });
}

export const refusedWith = (refusal: "credential" | "right" | "busy") => ({
  ok: true,
  rows: [
    {
      person: null,
      agent_id: null,
      connection_id: null,
      token_id: null,
      legal_entity_id: null,
      refusal,
    },
  ],
});

export async function refusals(db: pg.Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT user_id, resource_type, resource_id, details, acted_by_agent, token_id, human_owner_id
       FROM public.audit_logs
      WHERE tenant_id = $1 AND action = 'agent_request_refused'
      ORDER BY created_at, cmin::text::int`,
    [tenant],
  );

  return readRows(rows);
}

export async function otherOrganization(db: pg.Client) {
  const tenant = await newTenant(db);

  return { tenant, entity: await entityOf(db, tenant, "South") };
}
