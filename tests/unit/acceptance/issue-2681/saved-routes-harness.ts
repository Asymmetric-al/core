import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import {
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";
import { createProviderSession } from "../shared/provider-session";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";

const requestSchema = z.looseObject({
  id: z.uuid(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  context: z.record(z.string(), z.json()),
  status: z.string(),
});

const answerSchema = z.looseObject({
  status: z.string(),
  route_id: z.uuid().nullable(),
  primary_request: requestSchema.nullable(),
  resumed_requests: z.array(requestSchema),
  resumed_pending_reviews: z.int(),
  continuation_request: requestSchema.nullish(),
});

export type Person = {
  user: string;
  profile: string;
  claims: string;
  headers: string;
};

export type Desk = {
  tenant: string;
  domain: string;
  help: string;
  gifts: string;
  ana: Person;
  ben: Person;
  admin: Person;
};

export type Choice = {
  email: string;
  inbox: string;
  value: string;
  scope?: "recipient" | "alias" | "domain_default";
};

export function savedRoutes(url: string) {
  const db = new Client({ connectionString: url });
  const tenants: string[] = [];
  const users: string[] = [];

  async function rowOf(
    sql: string,
    args: (string | (string | null)[] | number | boolean | null)[] = [],
    on = db,
  ) {
    return readRow((await on.query(sql, args)).rows[0]);
  }

  async function call(
    client: Client,
    name: string,
    args: JsonObject,
    who?: Person,
  ) {
    const names = Object.keys(args);
    await client.query("SAVEPOINT command");

    try {
      await client.query(
        "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [who?.claims ?? "", who?.headers ?? "{}"],
      );
      await client.query(
        `SET LOCAL ROLE ${who ? "authenticated" : "service_role"}`,
      );

      const { rows } = await client.query(
        `SELECT public.${name}(${names.map((key, at) => `${key} => $${at + 1}`).join(", ")}) AS answer`,
        Object.values(args),
      );

      await client.query("RESET ROLE");

      return z.json().parse(readColumn(rows[0], "answer"));
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT command");

      throw error;
    }
  }

  async function connected<Answer>(
    work: (on: Client) => Promise<Answer>,
    end: "COMMIT" | "ROLLBACK" = "COMMIT",
  ) {
    const client = new Client({ connectionString: url });
    await client.connect();

    try {
      await client.query("BEGIN");
      const answer = await work(client);
      await client.query(end);

      return answer;
    } finally {
      await client.end();
    }
  }

  async function person(
    tenant: string,
    name: string,
    administrator = false,
  ): Promise<Person> {
    const user = randomUUID();
    const email = `${name.toLowerCase()}-${user}@staff.example.test`;
    users.push(user);
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
      user,
      email,
    ]);

    const assignment = readRowId(
      await rowOf(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
         VALUES ($1, $2, 'staff', 'development', $3) RETURNING id`,
        [user, tenant, administrator],
      ),
    );

    await db.query(
      `INSERT INTO public.support_agents (tenant_id, id, user_id, name, email)
       VALUES ($1, 'agent-' || gen_random_uuid(), $2, $3, $4)`,
      [tenant, user, name, email],
    );

    return {
      user,
      profile: readRowId(
        await rowOf("SELECT id FROM public.profiles WHERE user_id = $1", [
          user,
        ]),
      ),
      claims: JSON.stringify({
        session_id: await createProviderSession(db, user, tenant),
        sub: user,
        role: "authenticated",
      }),
      headers: JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
      }),
    };
  }

  async function newDesk(): Promise<Desk> {
    const tenant = randomUUID();
    const domain = `d${tenant.slice(0, 8)}.example.test`;
    tenants.push(tenant);
    await db.query(
      "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Hope Mission', $1::uuid::text)",
      [tenant],
    );

    const inbox = async (name: string) =>
      readRowId(
        await rowOf(
          `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
           VALUES ($1, 'inbox-' || gen_random_uuid(), $2, lower($2) || '@' || $3::text, lower($2) || '@' || $3::text, $2)
           RETURNING id`,
          [tenant, name, domain],
        ),
      );

    return {
      tenant,
      domain,
      help: await inbox("Help"),
      gifts: await inbox("Gifts"),
      ana: await person(tenant, "Ana"),
      ben: await person(tenant, "Ben"),
      admin: await person(tenant, "Ada", true),
    };
  }

  const received = async (desk: Desk, ...to: string[]) =>
    readRowId(
      await rowOf(
        `INSERT INTO public.email_inbound_messages
           (tenant_id, resend_email_id, from_email, subject, to_recipients, body_retrieval_status)
         VALUES ($1, gen_random_uuid()::text, 'jane@writer.example.test', 'Question', $2, 'available')
         RETURNING id`,
        [desk.tenant, to],
      ),
    );

  const review = async (desk: Desk, email: string, on?: Client) => {
    const ensure = (client: Client) =>
      call(client, "inbound_email_ensure_routing_review", {
        p_expected_tenant_id: desk.tenant,
        p_inbound_email_id: email,
        p_reason: "no_route",
        p_candidate_inbox_ids: [],
      });

    return await (on ? ensure(on) : connected(ensure));
  };

  const started = async (
    desk: Desk,
    email: string,
    key = `inbound-email-row/${email}`,
  ) =>
    readRowId(
      await rowOf(
        `INSERT INTO public.workflow_dispatch_requests
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
         VALUES ($1, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', $2, $3)
         RETURNING id`,
        [desk.tenant, email, key],
      ),
    );

  async function waiting(desk: Desk, ...to: string[]) {
    const email = await received(desk, ...to);
    await review(desk, email);

    return email;
  }

  async function manyWaiting(desk: Desk, count: number, to: string) {
    const { rows } = await db.query(
      `WITH mail AS (
         INSERT INTO public.email_inbound_messages
           (tenant_id, resend_email_id, from_email, subject, to_recipients, body_retrieval_status)
         SELECT $1::uuid, gen_random_uuid()::text, 'jane@writer.example.test', n::text, ARRAY[$2::text], 'available'
           FROM generate_series(1, $3::integer) AS n
         RETURNING id, subject
       ), review AS (
         INSERT INTO public.support_inbound_routing_reviews (tenant_id, inbound_email_id, reason, created_at)
         SELECT $1::uuid, id, 'no_route', now() - interval '1 day' + make_interval(secs => subject::integer)
           FROM mail
       )
       SELECT id FROM mail ORDER BY subject::integer`,
      [desk.tenant, to, count],
    );

    return readRows(rows).map(readRowId);
  }

  async function save(
    who: Person,
    desk: Desk,
    { email, inbox, value, scope = "recipient" }: Choice,
    on?: Client,
  ) {
    const command = (client: Client) =>
      call(
        client,
        "support_save_inbound_route_and_resume",
        {
          p_tenant_id: desk.tenant,
          p_inbound_email_id: email,
          p_inbox_id: inbox,
          p_scope: scope,
          p_match_value: value,
          p_domain_default_confirmed: scope === "domain_default",
        },
        who,
      );

    return answerSchema.parse(await (on ? command(on) : connected(command)));
  }

  async function edit(
    desk: Desk,
    route: string | null,
    change: { inbox?: string; active?: boolean },
    on?: Client,
  ) {
    const command = (client: Client) =>
      call(
        client,
        "support_update_inbound_route",
        {
          p_tenant_id: desk.tenant,
          p_route_id: route,
          p_inbox_id: change.inbox ?? null,
          p_is_active: change.active ?? null,
        },
        desk.admin,
      );

    return await (on ? command(on) : connected(command));
  }

  const addRoute = async (
    desk: Desk,
    value: string,
    inbox: string,
    { scope = "recipient", active = true } = {},
    on = db,
  ) =>
    readRowId(
      await rowOf(
        "INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [desk.tenant, scope, value, inbox, active],
        on,
      ),
    );

  const recordsOf = (desk: Desk, on = db) =>
    rowOf(
      `SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.email_inbound_messages AS r WHERE r.tenant_id = $1) AS mail,
              (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.support_inbound_routes AS r WHERE r.tenant_id = $1) AS routes,
              (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.support_inbound_routing_reviews AS r WHERE r.tenant_id = $1) AS reviews,
              (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.workflow_dispatch_requests AS r WHERE r.tenant_id = $1) AS requests,
              (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.support_audit_log AS r WHERE r.tenant_id = $1) AS history`,
      [desk.tenant],
      on,
    );

  const routeOf = (id: string | null) =>
    rowOf(
      "SELECT scope, match_value, inbox_id, is_active, created_by_profile_id FROM public.support_inbound_routes WHERE id = $1",
      [id],
    );

  const mailOf = (email: string) =>
    rowOf(
      "SELECT initial_dispatch_request_id AS request, body_retrieval_status AS body, body_retrieval_error AS error FROM public.email_inbound_messages WHERE id = $1",
      [email],
    );

  const reviewsOf = async (email: string, on = db) =>
    readRows(
      (
        await on.query(
          "SELECT status, resolved_by_profile_id, resolved_route_id FROM public.support_inbound_routing_reviews WHERE inbound_email_id = $1 ORDER BY created_at, id",
          [email],
        )
      ).rows,
    );

  const requestsOf = async (email: string, on = db) =>
    readRows(
      (
        await on.query(
          "SELECT id FROM public.workflow_dispatch_requests WHERE subject_id = $1 ORDER BY created_at, id",
          [email],
        )
      ).rows,
    ).map(readRowId);

  const stillWaiting = async (desk: Desk) =>
    readRows(
      (
        await db.query(
          "SELECT inbound_email_id AS id FROM public.support_inbound_routing_reviews WHERE tenant_id = $1 AND status = 'pending' ORDER BY created_at, id",
          [desk.tenant],
        )
      ).rows,
    ).map(readRowId);

  const historyOf = async (desk: Desk) =>
    readRows(
      (
        await db.query(
          "SELECT actor_profile_id, verb, metadata FROM public.support_audit_log WHERE tenant_id = $1 ORDER BY created_at, id",
          [desk.tenant],
        )
      ).rows,
    );

  async function gaveUp(
    email: string,
    request: string | null,
    step: "sending" | "body" | "routing" = "routing",
  ) {
    await db.query(
      "UPDATE public.workflow_dispatch_requests SET status = $2 WHERE id = $1",
      [request, step === "sending" ? "dead_letter" : "dispatched"],
    );

    if (step === "body") {
      await db.query(
        "UPDATE public.email_inbound_messages SET body_retrieval_status = 'failed', body_retrieval_error = 'outage' WHERE id = $1",
        [email],
      );
    }

    if (step === "routing") {
      await db.query(
        "UPDATE public.email_inbound_messages SET routing_failure_dispatch_id = $2 WHERE id = $1",
        [email, request],
      );
    }
  }

  const judging = (desk: Desk, email: string) => async (worker: Client) => {
    await worker.query("SELECT tenant_guard.lock_support_handover($1, false)", [
      desk.tenant,
    ]);
    await worker.query(
      "SELECT FROM public.email_inbound_messages WHERE id = $1 FOR NO KEY UPDATE",
      [email],
    );
  };

  async function afterWaiting<First, Second, Last>(
    first: (on: Client) => Promise<First>,
    second: () => Promise<Second>,
    last?: (on: Client) => Promise<Last>,
  ): Promise<{ early: First; late: Second }> {
    const { early, blocked } = await connected(async (holder) => {
      const pid = readInteger(
        (await rowOf("SELECT pg_backend_pid() AS pid", [], holder)).pid,
      );

      const answer = await first(holder);
      const late = second();

      await expect
        .poll(
          async () =>
            (
              await rowOf(
                "SELECT count(*)::integer AS n FROM pg_stat_activity WHERE $1::integer = ANY (pg_blocking_pids(pid))",
                [pid],
              )
            ).n,
          { timeout: 20_000 },
        )
        .toBe(1);
      await last?.(holder);

      return { early: answer, blocked: { late } };
    });

    return { early, late: await blocked.late };
  }

  async function reserved<Answer>(
    address: string,
    work: (on: Client) => Promise<Answer>,
  ) {
    return await connected(async (on) => {
      await on.query(
        `CREATE OR REPLACE FUNCTION private.support_address_reserved(p_tenant_id uuid, p_address text)
         RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
         AS $$ SELECT pg_catalog.lower(p_address) = '${address.toLowerCase()}' $$`,
      );

      return await work(on);
    }, "ROLLBACK");
  }

  return {
    db,
    open: () => db.connect(),
    close: async () => {
      try {
        await removeTenantsAndLogins(db, { tenants, users });
      } finally {
        await db.end();
      }
    },
    addRoute,
    afterWaiting,
    call,
    connected,
    edit,
    gaveUp,
    historyOf,
    judging,
    mailOf,
    manyWaiting,
    newDesk,
    received,
    recordsOf,
    requestsOf,
    reserved,
    review,
    reviewsOf,
    routeOf,
    rowOf,
    save,
    started,
    stillWaiting,
    waiting,
  };
}
