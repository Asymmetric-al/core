import { randomUUID } from "node:crypto";

import { Client } from "pg";

import type { SupportCommandPorts } from "../../../../packages/api/src/admin/support-hub/conflict";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readRowId, readText } from "../../../fixtures/pg-results";
import { createProviderSession } from "../shared/provider-session";
import { ADMIN_URL, sessionClient } from "./wp8b-3-p3-harness";

export type Person = {
  login: string;
  email: string;
  ports: SupportCommandPorts;
  call: ReturnType<typeof sessionClient>["rpc"];
};

export type Desk = {
  tenant: string;
  inbox: string;
  admin: Person;
  ana: Person;
  ben: Person;
};

type Protection = {
  level: "standard" | "restricted";
  alias: string | null;
  unpublished: boolean;
};

export const RESTRICTED: Protection = {
  level: "restricted",
  alias: "Friend L",
  unpublished: false,
};

export const UNNAMED: Protection = {
  level: "standard",
  alias: null,
  unpublished: true,
};

export function supportDesks(db: Client) {
  const tenants: string[] = [];
  const users: string[] = [];

  const rowOf = async (sql: string, args: unknown[] = []) =>
    readRow((await db.query(sql, args)).rows[0]);

  async function person(
    tenant: string,
    name: string | null,
    {
      role = "staff",
      admin = false,
      staffRole = "development",
      assignmentId = readText(randomUUID()),
    } = {},
  ): Promise<Person> {
    const login = randomUUID();
    const email = `${name ?? "nameless"}-${login}@staff.example.test`;
    users.push(login);
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
      login,
      email,
    ]);
    await db.query(
      `INSERT INTO public.profiles (id, user_id, email, display_name)
       VALUES ($1, $1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, display_name = excluded.display_name,
         full_name = NULL, first_name = NULL, last_name = NULL`,
      [login, email, name],
    );

    const assignment = readRowId(
      await rowOf(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          login,
          tenant,
          role,
          role === "staff" ? staffRole : null,
          admin,
          assignmentId,
        ],
      ),
    );

    const session = await createProviderSession(
      db,
      login,
      role === "staff" ? tenant : undefined,
    );

    const client = sessionClient(ADMIN_URL, {
      claims: JSON.stringify({
        session_id: session,
        sub: login,
        role: "authenticated",
      }),
      headers: JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
      }),
    });

    return {
      login,
      email,
      call: client.rpc,
      ports: {
        tenantId: tenant,
        session: createFakeSupabaseClient(async (input, init) => {
          const { pathname } = postgrestRequestUrl(input);

          const { data, error } = await client.rpc(
            readText(/\/rpc\/(\w+)$/.exec(pathname)?.[1]),
            readRow(await new Response(init?.body).json()),
          );

          return error
            ? Response.json(error, { status: 400 })
            : Response.json(data);
        }),
      },
    };
  }

  async function newInbox(tenant: string, name: string) {
    const inbox = `inbox-${randomUUID()}`;
    await db.query(
      `INSERT INTO public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
       VALUES ($1, $2, $3, $2 || '@help.example.test', 'help@help.example.test', 'Help')`,
      [tenant, inbox, name],
    );

    return inbox;
  }

  async function newDesk(label: string): Promise<Desk> {
    const tenant = randomUUID();
    tenants.push(tenant);
    await db.query(
      "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
      [tenant, `Support ${label}`],
    );

    return {
      tenant,
      inbox: await newInbox(tenant, "Help"),
      admin: await person(tenant, "Ada", { admin: true }),
      ana: await person(tenant, "Ana"),
      ben: await person(tenant, "Ben"),
    };
  }

  const leaves = ({ login }: Person) =>
    db.query(
      "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
      [login],
    );

  async function restrict(
    { login }: Person,
    tenant: string,
    { level, alias, unpublished } = RESTRICTED,
  ) {
    const party = randomUUID();
    await db.query(
      `INSERT INTO public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias, do_not_publish)
       VALUES ($1, $2, 'Legal Lena', $3, 'manual', $4, $5)`,
      [party, tenant, level, alias, unpublished],
    );
    await db.query(
      `WITH entity AS (
         INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency) VALUES ($1, 'Desk', 'Desk Inc.', 'US', 'usd') RETURNING id
       )
       INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id)
       SELECT $1, $2, entity.id FROM entity`,
      [tenant, party],
    );
    await db.query(
      "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
      [tenant, login, party],
    );
  }

  async function agent({ login, email }: Person, tenant: string) {
    const id = `agent-${randomUUID()}`;
    await db.query(
      `INSERT INTO public.support_agents (tenant_id, id, user_id, name, email)
       VALUES ($1, $2, $3, split_part($4::text, '-', 1), $4)`,
      [tenant, id, login, email],
    );

    return id;
  }

  const covers = ({ login }: Person, { tenant, inbox }: Desk) =>
    db.query(
      "INSERT INTO private.support_inbox_cover (tenant_id, inbox_id, user_id) VALUES ($1, $2, $3)",
      [tenant, inbox, login],
    );

  async function conversation({ tenant, inbox }: Desk) {
    const id = `conv-${randomUUID()}`;
    await db.query(
      `INSERT INTO public.support_conversations (tenant_id, id, inbox_id, subject, external_contact_email)
       VALUES ($1, $2, $3, 'A question', 'jane@writer.example.test')`,
      [tenant, id, inbox],
    );

    return id;
  }

  async function holding<Result>(
    work: (
      holder: Client,
      waitedFor: (requests?: number) => Promise<void>,
    ) => Promise<Result>,
  ) {
    const holder = new Client({ connectionString: ADMIN_URL });
    await holder.connect();

    try {
      await holder.query("BEGIN");

      const { pid } = readRow(
        (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0],
      );

      return await work(holder, async (requests = 1) => {
        for (;;) {
          const waiting = await db.query(
            "SELECT pid FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))",
            [pid],
          );

          if (waiting.rows.length >= requests) {
            return;
          }

          await db.query("SELECT pg_sleep(0.05)");
        }
      });
    } finally {
      await holder.end();
    }
  }

  return {
    tenants,
    users,
    rowOf,
    person,
    newInbox,
    newDesk,
    leaves,
    restrict,
    agent,
    covers,
    conversation,
    holding,
  };
}
