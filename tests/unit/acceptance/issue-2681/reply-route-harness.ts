import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll } from "vitest";

import type { ReplyCheckPorts } from "../../../../packages/api/src/email/reply-check-parts";
import {
  acceptRouteCheck,
  readRouteCheck,
  startRouteCheck,
} from "../../../../packages/api/src/email/reply-route";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  newMailbox,
  useReplyDestinationHomes,
} from "./reply-destination-harness";
import type { Arrival, Home, Person } from "./reply-destination-harness";
import { ADMIN_URL } from "./wp8b-3-p3-harness";

const DOUBLES = `
  CREATE SCHEMA reply_route_doubles;
  CREATE TABLE reply_route_doubles.earlier (signature text PRIMARY KEY, definition text);
  CREATE TABLE reply_route_doubles.setups (
    tenant_id uuid NOT NULL, id uuid NOT NULL, generation integer NOT NULL, path text NOT NULL,
    public_address text NOT NULL, receiving_address text, connection_id uuid, inbox_id text, state text NOT NULL,
    PRIMARY KEY (tenant_id, id));
  CREATE TABLE reply_route_doubles.connections (
    tenant_id uuid NOT NULL, connection_id uuid NOT NULL, revision integer NOT NULL, state text NOT NULL,
    receiving_domain text NOT NULL, domain_state text NOT NULL, environment text NOT NULL);
  CREATE TABLE reply_route_doubles.evidence (
    tenant_id uuid NOT NULL, inbound_email_id uuid NOT NULL, connection_id uuid, connection_revision integer,
    receiving_address text, received_at timestamptz, reason text);
`;

const OWNERS = {
  "private.support_address_generation(uuid, uuid)": `
    private.support_address_generation(p_tenant_id uuid, p_setup_id uuid)
    RETURNS TABLE (generation integer, path text, public_address text, receiving_address text, connection_id uuid,
                   inbox_id text, state text)
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
      SELECT s.generation, s.path, s.public_address, s.receiving_address, s.connection_id, s.inbox_id, s.state
        FROM reply_route_doubles.setups AS s
       WHERE s.tenant_id = p_tenant_id AND s.id = p_setup_id FOR SHARE
    $$`,
  "private.support_address_target(uuid, text)": `
    private.support_address_target(p_tenant_id uuid, p_receiving_address text)
    RETURNS TABLE (setup_id uuid, generation integer, inbox_id text, public_address text, state text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT s.id, s.generation, s.inbox_id, s.public_address,
             CASE s.state WHEN 'canceled' THEN 'retired' ELSE s.state END
        FROM reply_route_doubles.setups AS s
       WHERE s.tenant_id = p_tenant_id AND s.receiving_address = p_receiving_address
    $$`,
  "private.mail_receiving_connections(uuid)": `
    private.mail_receiving_connections(p_tenant_id uuid)
    RETURNS TABLE (connection_id uuid, revision integer, state text, reason text, receiving_domain text,
                   domain_state text, environment text, domain_checked_at timestamptz, domain_expires_at timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT c.connection_id, c.revision, c.state, NULL::text, c.receiving_domain, c.domain_state, c.environment,
             now(), now() + interval '24 hours'
        FROM reply_route_doubles.connections AS c WHERE c.tenant_id = p_tenant_id
    $$`,
  "private.lock_mail_receiving(uuid)": `
    private.lock_mail_receiving(p_tenant_id uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      PERFORM 1 FROM reply_route_doubles.connections AS c WHERE c.tenant_id = p_tenant_id FOR SHARE;
    END;
    $$`,
  "private.mail_receiving_evidence(uuid, uuid)": `
    private.mail_receiving_evidence(p_tenant_id uuid, p_inbound_email_id uuid)
    RETURNS TABLE (connection_id uuid, connection_revision integer, receiving_address text, received_at timestamptz,
                   reason text, sender_domain text, sender_reason text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT e.connection_id, e.connection_revision, e.receiving_address, COALESCE(e.received_at, m.received_at),
             CASE WHEN e.inbound_email_id IS NULL THEN 'not_received_here' ELSE e.reason END,
             NULL::text, 'source_unqualified'
        FROM public.email_inbound_messages AS m
        LEFT JOIN reply_route_doubles.evidence AS e ON e.tenant_id = m.tenant_id AND e.inbound_email_id = m.id
       WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
    $$`,
} as const;

type OwnerFunction = keyof typeof OWNERS;

export interface Route {
  home: Home;
  setup: string;
  generation: number;
  connection: string;
  publicAddress: string;
  receivingAddress: string;
  mailbox: string;
  mailboxId: string;
}

export interface Evidence {
  address?: string | null;
  reason?: string | null;
  connection?: string;
  revision?: number;
  receivedAt?: Date;
}

export const TEST_SUBJECT = "Reply to this message to test your Support email";

export function useReplyRoutes(label: string) {
  const homes = useReplyDestinationHomes(label);
  const { db, rowOf, rowsOf } = homes;

  const definitionOf = async (signature: string) => {
    const [row] = await rowsOf(
      "SELECT pg_get_functiondef(to_regprocedure($1)::oid) AS definition WHERE to_regprocedure($1) IS NOT NULL",
      [signature],
    );

    return row ? readText(row.definition) : null;
  };

  async function putBack() {
    const { there } = await rowOf(
      "SELECT to_regnamespace('reply_route_doubles') IS NOT NULL AS there",
    );

    if (there !== true) {
      return;
    }

    for (const { signature, definition } of await rowsOf(
      "SELECT signature, definition FROM reply_route_doubles.earlier",
    )) {
      await db.query(
        definition === null
          ? `DROP FUNCTION IF EXISTS ${readText(signature)}`
          : readText(definition),
      );
    }

    await db.query("DROP SCHEMA reply_route_doubles CASCADE");
  }

  beforeAll(async () => {
    await putBack();
    await db.query("BEGIN");
    await db.query(DOUBLES);

    for (const [signature, definition] of Object.entries(OWNERS)) {
      await db.query(
        "INSERT INTO reply_route_doubles.earlier (signature, definition) VALUES ($1, $2)",
        [signature, await definitionOf(signature)],
      );
      await db.query(
        `CREATE OR REPLACE FUNCTION ${definition};
         REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated, service_role;
         GRANT EXECUTE ON FUNCTION ${signature} TO tenant_guard`,
      );
    }

    await db.query("COMMIT");
  });

  afterAll(putBack);

  const without = (signature: OwnerFunction, work: () => Promise<void>) =>
    homes.without(signature, work);

  async function asTenantGuard(tenant: string, sql: string, args: unknown[]) {
    const connection = new Client({ connectionString: ADMIN_URL });
    await connection.connect();

    try {
      await connection.query("BEGIN");
      await connection.query("SET LOCAL ROLE tenant_guard");
      await connection.query("SELECT tenant_guard.enter($1)", [tenant]);

      const rows = readRows((await connection.query(sql, args)).rows);
      await connection.query("COMMIT");

      return rows;
    } finally {
      await connection.end();
    }
  }

  async function provedMailbox(person: Person, mailbox = newMailbox()) {
    const { checkId, code } = await homes.codeFor(person, mailbox);
    await homes.confirm(person, checkId, code);

    return {
      mailbox,
      mailboxId: readRowId(
        await rowOf(
          `SELECT id FROM private.reply_destinations
            WHERE tenant_id = $1 AND method = 'external_mailbox' AND address = $2`,
          [person.ports.tenantId, mailbox],
        ),
      ),
    };
  }

  async function newRoute(
    home: Home = homes.home(),
    path: "existing" | "new" = "existing",
  ): Promise<Route> {
    const domain = `in.${home.domain}`;
    const setup = randomUUID();
    const connection = randomUUID();
    const receivingAddress = `in-${randomBytes(6).toString("hex")}@${domain}`;

    const publicAddress =
      path === "new" ? receivingAddress : `Help@public-${home.domain}`;

    await db.query(
      `INSERT INTO reply_route_doubles.connections
         (tenant_id, connection_id, revision, state, receiving_domain, domain_state, environment)
       VALUES ($1, $2, 1, 'ready', $3, 'ready', 'test')`,
      [home.tenant, connection, domain],
    );
    await db.query(
      `INSERT INTO reply_route_doubles.setups
         (tenant_id, id, generation, path, public_address, receiving_address, connection_id, inbox_id, state)
       VALUES ($1, $2, 1, $3, $4, $5, $6, 'support', 'capturing')`,
      [home.tenant, setup, path, publicAddress, receivingAddress, connection],
    );

    const proved = await provedMailbox(home.ada);
    homes.forgetMail();

    return {
      home,
      setup,
      generation: 1,
      connection,
      publicAddress,
      receivingAddress,
      ...proved,
    };
  }

  const changeSetup = async (route: Route, change: string) => {
    await db.query(
      `UPDATE reply_route_doubles.setups SET ${change} WHERE tenant_id = $1 AND id = $2`,
      [route.home.tenant, route.setup],
    );
  };

  const changeConnection = async (route: Route, change: string) => {
    await db.query(
      `UPDATE reply_route_doubles.connections SET ${change} WHERE tenant_id = $1`,
      [route.home.tenant],
    );
  };

  const startRoute = (
    route: Route,
    change: {
      by?: Person;
      ports?: Partial<ReplyCheckPorts>;
      requestId?: string;
      setupId?: string;
      generation?: number;
      testMailboxId?: string;
    } = {},
  ) => {
    const { by = route.home.ada, ports, ...request } = change;

    return startRouteCheck(
      { ...by.ports, ...ports },
      {
        requestId: randomUUID(),
        setupId: route.setup,
        generation: route.generation,
        testMailboxId: route.mailboxId,
        ...request,
      },
    );
  };

  const readRoute = ({ home: { ada }, setup }: Route, by: Person = ada) =>
    readRouteCheck(by.ports, setup);

  const checkOf = ({ home: { tenant }, setup }: Route) =>
    rowOf(
      `SELECT * FROM private.reply_route_checks
        WHERE tenant_id = $1 AND setup_id = $2 ORDER BY started_at DESC LIMIT 1`,
      [tenant, setup],
    );

  const mailOf = async ({ home: { tenant } }: Route, checkId: string) =>
    readRowId(
      await rowOf(
        "SELECT id FROM public.email_send_logs WHERE tenant_id = $1 AND idempotency_key = $2",
        [tenant, `reply-route-check/${checkId}`],
      ),
    );

  async function started(route: Route, requestId = randomUUID()) {
    const answer = await startRoute(route, { requestId });

    if (answer.outcome !== "started") {
      throw new Error(JSON.stringify(answer));
    }

    const { reference } = await checkOf(route);

    return {
      checkId: answer.checkId,
      reference: readText(reference),
      canary: await homes.named(await mailOf(route, answer.checkId)),
    };
  }

  const matchOf = async (tenant: string, inboundId: string) => {
    const [row] = await asTenantGuard(
      tenant,
      `SELECT m."check", m.outcome FROM private.mail_reply_check_match($1, $2) AS m`,
      [tenant, inboundId],
    );

    return row ? `${readText(row.check)}: ${readText(row.outcome)}` : null;
  };

  async function comes(
    { home: { tenant }, ...route }: Route,
    message: Partial<Arrival>,
    evidence: Evidence | null = {},
    header = `<${randomUUID()}@out.example.test>`,
  ) {
    const arrival: Arrival = {
      from: `Jane Doe <${route.mailbox}>`,
      to: route.publicAddress,
      subject: "Hello",
      text: "A few words.",
      ...message,
    };

    const id = readRowId(
      await rowOf(
        `INSERT INTO public.email_inbound_messages
           (tenant_id, resend_email_id, from_email, subject, to_recipients, cc_recipients, received_at, payload)
         VALUES ($1, gen_random_uuid()::text, $2, $3, $4, $5, now(), $6) RETURNING id`,
        [
          tenant,
          arrival.from,
          arrival.subject,
          [arrival.to],
          arrival.cc ?? [],
          { message_id: header, subject: arrival.subject },
        ],
      ),
    );

    await homes.fetches(tenant, { id, header }, arrival);

    if (evidence) {
      const {
        address = route.receivingAddress,
        reason = null,
        connection = route.connection,
        revision = 1,
        receivedAt = null,
      } = evidence;

      await db.query(
        `INSERT INTO reply_route_doubles.evidence
           (tenant_id, inbound_email_id, connection_id, connection_revision, receiving_address, received_at, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tenant, id, connection, revision, address, receivedAt, reason],
      );
    }

    return { id, outcome: await matchOf(tenant, id) };
  }

  const writes = (
    route: Route,
    reference: string,
    message: Partial<Arrival> = {},
    evidence?: Evidence | null,
  ) => comes(route, { subject: reference, ...message }, evidence);

  const replies = (
    route: Route,
    canary: string,
    message: Partial<Arrival> = {},
    evidence?: Evidence | null,
  ) =>
    comes(
      route,
      {
        subject: `Re: ${TEST_SUBJECT}`,
        headers: { "In-Reply-To": canary, References: canary },
        ...message,
      },
      evidence,
    );

  async function tested(route: Route, requestId = randomUUID()) {
    const check = await started(route, requestId);
    await writes(route, check.reference);
    await replies(route, check.canary);

    return check;
  }

  const accept = (
    route: Route,
    checkId: string,
    change: { by?: Person; requestId?: string; monitoredBy?: string } = {},
  ) => {
    const { by = route.home.ada, ...request } = change;

    return acceptRouteCheck(by.ports, checkId, {
      requestId: randomUUID(),
      monitoredBy: route.home.ada.login,
      ...request,
    });
  };

  const stateOf = async (
    { home: { tenant }, ...route }: Route,
    change: {
      method?: string;
      address?: string;
      setup?: string | null;
      generation?: number | null;
    } = {},
  ) => {
    const {
      method = "managed_route",
      address = route.publicAddress,
      setup = route.setup,
      generation = route.generation,
    } = change;

    const [row] = await asTenantGuard(
      tenant,
      "SELECT * FROM private.mail_reply_destination_state($1, $2, $3, $4, $5)",
      [tenant, method, address, setup, generation],
    );

    return readRow(row);
  };

  const proofNow = async (
    { home: { tenant } }: Pick<Route, "home">,
    proofId: string,
  ) => {
    const [row] = await asTenantGuard(
      tenant,
      "SELECT * FROM private.mail_reply_proof_current($1, $2)",
      [tenant, proofId],
    );

    return row;
  };

  const passes = async (
    { home: { tenant } }: Pick<Route, "home">,
    minutes: number,
  ) => {
    await db.query(
      `ALTER TABLE private.reply_route_checks DISABLE TRIGGER reply_route_checks_keep_facts;
       ALTER TABLE private.reply_destination_revisions DISABLE TRIGGER reply_destination_revisions_no_mutate`,
    );
    await db.query(
      `UPDATE private.reply_route_checks
          SET started_at = started_at - make_interval(mins => $2),
              expires_at = expires_at - make_interval(mins => $2),
              issued_at = issued_at - make_interval(mins => $2),
              new_message_at = new_message_at - make_interval(mins => $2),
              reply_at = reply_at - make_interval(mins => $2),
              ended_at = ended_at - make_interval(mins => $2)
        WHERE tenant_id = $1`,
      [tenant, minutes],
    );
    await db.query(
      `UPDATE private.reply_destination_revisions SET proved_at = proved_at - make_interval(mins => $2)
        WHERE tenant_id = $1`,
      [tenant, minutes],
    );
    await db.query(
      `ALTER TABLE private.reply_route_checks ENABLE ALWAYS TRIGGER reply_route_checks_keep_facts;
       ALTER TABLE private.reply_destination_revisions
         ENABLE ALWAYS TRIGGER reply_destination_revisions_no_mutate`,
    );
  };

  return {
    ...homes,
    asTenantGuard,
    without,
    provedMailbox,
    newRoute,
    changeSetup,
    changeConnection,
    startRoute,
    readRoute,
    started,
    checkOf,
    mailOf,
    matchOf,
    comes,
    writes,
    replies,
    tested,
    accept,
    stateOf,
    proofNow,
    passes,
  };
}
