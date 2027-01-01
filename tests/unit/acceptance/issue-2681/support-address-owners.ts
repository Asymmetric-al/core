import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readRows, readText } from "../../../fixtures/pg-results";

const MARK = "address_owner_doubles";

const TABLES = `
  CREATE SCHEMA IF NOT EXISTS address_owner_doubles;
  CREATE TABLE IF NOT EXISTS address_owner_doubles.connections (
    tenant_id uuid NOT NULL, connection_id uuid NOT NULL, revision integer NOT NULL, state text NOT NULL,
    reason text, receiving_domain text, domain_state text NOT NULL,
    checked_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS address_owner_doubles.records (
    tenant_id uuid NOT NULL, receiving_domain text NOT NULL, record_type text NOT NULL, name text NOT NULL,
    value text NOT NULL, priority integer, status text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS address_owner_doubles.proofs (
    tenant_id uuid NOT NULL, method text NOT NULL, address text NOT NULL, setup_id uuid, generation integer,
    proof_id uuid NOT NULL, state text NOT NULL, reason text, new_message_at timestamptz, reply_at timestamptz,
    proved_at timestamptz, expires_at timestamptz, lost_reason text,
    position bigint GENERATED ALWAYS AS IDENTITY);
  CREATE TABLE IF NOT EXISTS address_owner_doubles.evidence (
    tenant_id uuid NOT NULL, inbound_email_id uuid NOT NULL, receiving_address text, received_at timestamptz,
    reason text, sender_domain text);
  CREATE TABLE IF NOT EXISTS address_owner_doubles.checks (
    tenant_id uuid NOT NULL, inbound_email_id uuid NOT NULL, check_id uuid NOT NULL, part text NOT NULL,
    outcome text NOT NULL);
`;

const DOUBLES = {
  "private.mail_receiving_connections(uuid)": `
    CREATE FUNCTION private.mail_receiving_connections(p_tenant_id uuid)
    RETURNS TABLE (connection_id uuid, revision integer, state text, reason text, receiving_domain text,
                   domain_state text, environment text, domain_checked_at timestamptz, domain_expires_at timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT c.connection_id, c.revision, c.state, c.reason, c.receiving_domain, c.domain_state, 'test',
             c.checked_at, NULL::timestamptz
        FROM address_owner_doubles.connections AS c WHERE c.tenant_id = p_tenant_id
    $$`,
  "private.lock_mail_receiving(uuid)": `
    CREATE FUNCTION private.lock_mail_receiving(p_tenant_id uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      PERFORM 1 FROM address_owner_doubles.connections AS c WHERE c.tenant_id = p_tenant_id FOR SHARE;
    END;
    $$`,
  "private.mail_receiving_domain_records(uuid, uuid, text)": `
    CREATE FUNCTION private.mail_receiving_domain_records(p_tenant_id uuid, p_connection_id uuid, p_receiving_domain text)
    RETURNS TABLE (record_type text, name text, value text, priority integer, status text, checked_at timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT r.record_type, r.name, r.value, r.priority, r.status, r.checked_at
        FROM address_owner_doubles.records AS r
       WHERE r.tenant_id = p_tenant_id AND r.receiving_domain = p_receiving_domain
         AND EXISTS (SELECT FROM address_owner_doubles.connections AS c
                      WHERE c.tenant_id = p_tenant_id AND c.connection_id = p_connection_id)
    $$`,
  "private.mail_reply_destination_state(uuid, text, text, uuid, integer)": `
    CREATE FUNCTION private.mail_reply_destination_state(
      p_tenant_id uuid, p_method text, p_address text, p_setup_id uuid, p_generation integer)
    RETURNS TABLE (proof_id uuid, revision integer, state text, reason text, new_message_at timestamptz,
                   reply_at timestamptz, proved_at timestamptz, expires_at timestamptz)
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
      SELECT p.proof_id, CASE WHEN p.proof_id IS NOT NULL THEN 1 END,
             COALESCE(CASE WHEN p.lost_reason IS NOT NULL THEN 'expired' END, p.state, 'missing'),
             COALESCE(p.lost_reason, p.reason), p.new_message_at, p.reply_at, p.proved_at, p.expires_at
        FROM (SELECT) AS always
        LEFT JOIN LATERAL (
          SELECT newest.* FROM address_owner_doubles.proofs AS newest
           WHERE newest.tenant_id = p_tenant_id AND newest.method = p_method AND newest.address = p_address
             AND newest.setup_id IS NOT DISTINCT FROM p_setup_id
             AND newest.generation IS NOT DISTINCT FROM p_generation
           ORDER BY newest.position DESC LIMIT 1) AS p ON true
    $$`,
  "private.mail_reply_proof_current(uuid, uuid)": `
    CREATE FUNCTION private.mail_reply_proof_current(p_tenant_id uuid, p_proof_id uuid)
    RETURNS TABLE (address text, revision integer, is_current boolean, reason text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT p.address, 1, p.lost_reason IS NULL, p.lost_reason
        FROM address_owner_doubles.proofs AS p
       WHERE p.tenant_id = p_tenant_id AND p.proof_id = p_proof_id AND p.proved_at IS NOT NULL
    $$`,
  "private.mail_receiving_evidence(uuid, uuid)": `
    CREATE FUNCTION private.mail_receiving_evidence(p_tenant_id uuid, p_inbound_email_id uuid)
    RETURNS TABLE (connection_id uuid, connection_revision integer, receiving_address text, received_at timestamptz,
                   reason text, sender_domain text, sender_reason text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT NULL::uuid, NULL::integer, e.receiving_address, e.received_at,
             CASE WHEN e.inbound_email_id IS NULL THEN 'not_received_here' ELSE e.reason END,
             e.sender_domain, CASE WHEN e.sender_domain IS NULL THEN 'not_proved' END
        FROM public.email_inbound_messages AS m
        LEFT JOIN address_owner_doubles.evidence AS e ON e.tenant_id = m.tenant_id AND e.inbound_email_id = m.id
       WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
    $$`,
  "private.mail_reply_check_match(uuid, uuid)": `
    CREATE FUNCTION private.mail_reply_check_match(p_tenant_id uuid, p_inbound_email_id uuid)
    RETURNS TABLE (check_id uuid, setup_id uuid, generation integer, "check" text, outcome text)
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
      SELECT c.check_id, NULL::uuid, NULL::integer, c.part, c.outcome
        FROM address_owner_doubles.checks AS c
       WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id
    $$`,
} as const;

type OwnerFunction = keyof typeof DOUBLES;

type Connection = {
  state?: string;
  reason?: string | null;
  domains?: Record<string, string>;
};

type RouteProof = {
  state?: string;
  reason?: string | null;
  generation?: number;
};

export async function addressOwners(db: Client) {
  async function owned(condition: string) {
    const { rows } = await db.query(
      `SELECT name FROM unnest($1::text[]) AS list (name) WHERE ${condition}`,
      [Object.keys(DOUBLES)],
    );

    return readRows(rows).map(({ name }) => {
      const signature = readText(name);
      const bare = signature.slice("private.".length, signature.indexOf("("));

      return { signature, bare, aside: signature.replace("(", "_aside(") };
    });
  }

  async function leave() {
    const doubles = await owned(
      `obj_description(to_regprocedure(name), 'pg_proc') = '${MARK}'`,
    );

    for (const { signature } of doubles) {
      await db.query(`DROP FUNCTION ${signature}`);
    }

    const real = await owned(
      "to_regprocedure(replace(name, '(', '_aside(')) IS NOT NULL",
    );

    for (const { aside, bare } of real) {
      await db.query(`ALTER FUNCTION ${aside} RENAME TO ${bare}`);
    }

    await db.query("DROP SCHEMA IF EXISTS address_owner_doubles CASCADE");
  }

  await leave();
  await db.query(TABLES);

  try {
    const real = await owned("to_regprocedure(name) IS NOT NULL");

    for (const { signature, bare } of real) {
      await db.query(`ALTER FUNCTION ${signature} RENAME TO ${bare}_aside`);
    }

    for (const [name, definition] of Object.entries(DOUBLES)) {
      await db.query(definition);
      await db.query(`COMMENT ON FUNCTION ${name} IS '${MARK}'`);
      await db.query(
        `REVOKE ALL ON FUNCTION ${name} FROM PUBLIC, anon, authenticated, service_role`,
      );
      await db.query(`GRANT EXECUTE ON FUNCTION ${name} TO tenant_guard`);
    }
  } catch (error) {
    await leave();

    throw error;
  }

  async function connects(
    tenant: string,
    {
      state = "ready",
      reason = null,
      domains = { "inbound.harbor.example": "ready" },
    }: Connection = {},
  ) {
    const connection = randomUUID();

    await db.query(
      "DELETE FROM address_owner_doubles.connections WHERE tenant_id = $1",
      [tenant],
    );

    for (const [domain, domainState] of Object.entries(domains)) {
      await db.query(
        `INSERT INTO address_owner_doubles.connections
           (tenant_id, connection_id, revision, state, reason, receiving_domain, domain_state)
         VALUES ($1, $2, 1, $3, $4, $5, $6)`,
        [tenant, connection, state, reason, domain, domainState],
      );
    }

    return connection;
  }

  async function checked(tenant: string, domains: Record<string, string>) {
    await db.query(
      `UPDATE address_owner_doubles.connections AS c SET domain_state = d.value
         FROM jsonb_each_text($2::jsonb) AS d
        WHERE c.tenant_id = $1 AND c.receiving_domain = d.key`,
      [tenant, JSON.stringify(domains)],
    );
  }

  async function disconnects(session: Client, tenant: string) {
    await session.query(
      `UPDATE address_owner_doubles.connections SET state = 'unproved', reason = 'disconnected'
        WHERE tenant_id = $1`,
      [tenant],
    );
  }

  async function records(
    tenant: string,
    domain: string,
    wanted: { type: string; name: string; value: string; priority?: number }[],
  ) {
    for (const { type, name, value, priority = null } of wanted) {
      await db.query(
        `INSERT INTO address_owner_doubles.records
           (tenant_id, receiving_domain, record_type, name, value, priority, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
        [tenant, domain, type, name, value, priority],
      );
    }
  }

  async function mailbox(tenant: string, address: string, state = "proved") {
    await db.query(
      `DELETE FROM address_owner_doubles.proofs
        WHERE tenant_id = $1 AND method = 'external_mailbox' AND address = $2`,
      [tenant, address],
    );
    await db.query(
      `INSERT INTO address_owner_doubles.proofs (tenant_id, method, address, proof_id, state, proved_at)
       VALUES ($1, 'external_mailbox', $2, $3, $4, CASE $4 WHEN 'proved' THEN now() END)`,
      [tenant, address, randomUUID(), state],
    );
  }

  async function routeProof(
    tenant: string,
    { id, publicAddress }: SupportAddressSetup,
    { state = "proved", reason = null, generation }: RouteProof = {},
  ) {
    const proof = randomUUID();
    await db.query(
      `INSERT INTO address_owner_doubles.proofs
         (tenant_id, method, address, setup_id, generation, proof_id, state, reason, proved_at)
       SELECT $1, 'managed_route', $2, u.id, COALESCE($4, u.generation), $5, $6, $7,
              CASE $6 WHEN 'proved' THEN now() END
         FROM private.support_address_setups AS u WHERE u.tenant_id = $1 AND u.id = $3`,
      [tenant, publicAddress, id, generation ?? null, proof, state, reason],
    );

    return proof;
  }

  async function losesProof(proof: string, reason: string | null) {
    await db.query(
      "UPDATE address_owner_doubles.proofs SET lost_reason = $2 WHERE proof_id = $1",
      [proof, reason],
    );
  }

  async function provesAnother(proof: string, address: string) {
    await db.query(
      "UPDATE address_owner_doubles.proofs SET address = $2 WHERE proof_id = $1",
      [proof, address],
    );
  }

  async function provedLongAgo(proof: string) {
    await db.query(
      `UPDATE address_owner_doubles.proofs SET state = 'expired', reason = 'not_used_in_time'
        WHERE proof_id = $1`,
      [proof],
    );
  }

  async function evidence(
    tenant: string,
    mail: string,
    {
      address = null,
      reason = null,
      received = null,
      sender = null,
    }: {
      address?: string | null;
      reason?: string | null;
      received?: Date | null;
      sender?: string | null;
    },
  ) {
    await db.query(
      `DELETE FROM address_owner_doubles.evidence
        WHERE tenant_id = $1 AND inbound_email_id = $2`,
      [tenant, mail],
    );
    await db.query(
      `INSERT INTO address_owner_doubles.evidence
         (tenant_id, inbound_email_id, receiving_address, received_at, reason, sender_domain)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant, mail, address, received, reason, sender],
    );
  }

  async function isCheck(
    tenant: string,
    mail: string,
    outcome: string | null,
    part = "new_message",
  ) {
    await db.query(
      `DELETE FROM address_owner_doubles.checks
        WHERE tenant_id = $1 AND inbound_email_id = $2`,
      [tenant, mail],
    );

    if (outcome !== null) {
      await db.query(
        `INSERT INTO address_owner_doubles.checks
           (tenant_id, inbound_email_id, check_id, part, outcome)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant, mail, randomUUID(), part, outcome],
      );
    }
  }

  async function without(name: OwnerFunction, work: () => Promise<void>) {
    const [bare, parameters] = name.replace("private.", "").split("(");
    await db.query(`ALTER FUNCTION ${name} RENAME TO ${bare}_away`);

    try {
      await work();
    } finally {
      await db.query(
        `ALTER FUNCTION private.${bare}_away(${parameters} RENAME TO ${bare}`,
      );
    }
  }

  return {
    connects,
    checked,
    disconnects,
    records,
    mailbox,
    routeProof,
    losesProof,
    provesAnother,
    provedLongAgo,
    evidence,
    isCheck,
    without,
    leave,
  };
}

export type AddressOwners = Awaited<ReturnType<typeof addressOwners>>;
