import { randomUUID } from "node:crypto";

import type pg from "pg";

import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  outcomeOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import { createProviderSession } from "../shared/provider-session";
import { newTenant, one } from "./nhi-harness";

export const LENDABLE = "accounting.view";

export const DAY = 86_400_000;

export const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString();

export type NewAgent = {
  tenant?: string;
  id?: string | null;
  name?: string | null;
  capabilities?: readonly (string | null)[] | null;
  expiresAt?: string | null;
};

const MAKE =
  "SELECT public.make_agent(p_tenant_id => $1, p_agent_id => $2, p_name => $3, p_capabilities => $4, p_expires_at => $5) AS r";

const SET =
  "SELECT public.set_agent_rights(p_tenant_id => $1, p_agent_id => $2, p_capabilities => $3, p_expires_at => $4, p_expected_updated_at => $5) AS r";

const STOP =
  "SELECT public.stop_agent(p_tenant_id => $1, p_agent_id => $2, p_reason => $3) AS r";

const LIST =
  "SELECT public.list_agents(p_tenant_id => $1, p_after_is_active => $2, p_after_made_at => $3, p_after_agent_id => $4) AS r";

export const makeCall = (who: Staff, asked: NewAgent = {}) => ({
  sql: MAKE,
  values: [
    asked.tenant ?? who.tenant,
    asked.id === undefined ? randomUUID() : asked.id,
    asked.name === undefined ? "Books" : asked.name,
    asked.capabilities === undefined ? [LENDABLE] : asked.capabilities,
    asked.expiresAt ?? null,
  ],
});

export async function makeAgent(
  db: pg.Client,
  who: Staff,
  asked: NewAgent = {},
) {
  const { sql, values } = makeCall(who, asked);

  return await asCaller(db, who, sql, values);
}

export type NewRights = {
  tenant?: string;
  capabilities?: readonly (string | null)[] | null;
  expiresAt?: string | null;
  version: string | null;
};

export const setRights = (
  db: pg.Client,
  who: Staff,
  agent: string | null,
  asked: NewRights,
) =>
  asCaller(db, who, SET, [
    asked.tenant ?? who.tenant,
    agent,
    asked.capabilities === undefined ? [LENDABLE] : asked.capabilities,
    asked.expiresAt ?? null,
    asked.version,
  ]);

export const stopAgent = (
  db: pg.Client,
  who: Staff,
  agent: string | null,
  { reason = null, tenant }: { reason?: string | null; tenant?: string } = {},
) => asCaller(db, who, STOP, [tenant ?? who.tenant, agent, reason]);

export const listAgents = (
  db: pg.Client,
  who: Staff,
  after: readonly unknown[] = [null, null, null],
  tenant = who.tenant,
) => asCaller(db, who, LIST, [tenant, ...after]);

export async function made(db: pg.Client, who: Staff, asked: NewAgent = {}) {
  const answer = outcomeOf(await makeAgent(db, who, asked));

  return {
    ...answer,
    changed: answer.changed,
    expires_at: answer.expires_at,
    id: readText(answer.agent_id),
    version: readText(answer.updated_at),
  };
}

export async function administrators(db: pg.Client) {
  const tenant = await newTenant(db);

  return {
    tenant,
    anna: await staff(db, { tenant }, "admin"),
    ben: await staff(db, { tenant }, "admin"),
  };
}

export async function agentRow(db: pg.Client, agent: string) {
  await role(db, null);

  return await one(
    db,
    `SELECT is_active, credential_epoch::int AS epoch, stop_cause,
            stopped_at IS NOT NULL AS has_stopped_at
       FROM authz.service_accounts WHERE id = $1`,
    [agent],
  );
}

export const LIVE = {
  is_active: true,
  epoch: 0,
  stop_cause: null,
  has_stopped_at: false,
};

export const stoppedBy = (
  cause: "person" | "owner_left" | "owner_changed",
) => ({
  is_active: false,
  epoch: 1,
  stop_cause: cause,
  has_stopped_at: true,
});

export async function agentAudits(db: pg.Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details,
                acted_by_agent, token_id, human_owner_id
           FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE 'agent%'
          ORDER BY created_at, cmin::text::int`,
        [tenant],
      )
    ).rows,
  );
}

export const nextTransaction = async (db: pg.Client) => {
  await role(db, null);
  await db.query(
    `SELECT set_config(name, '', true)
       FROM unnest(ARRAY['app.agent_id', 'app.agent_token_id', 'app.agent_owner_id']) AS name`,
  );
};

export async function inSession(
  db: pg.Client,
  who: Staff,
  session: string | null,
  sql: string,
  values: readonly unknown[],
) {
  await nextTransaction(db);
  await db.query(
    "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
    [
      JSON.stringify({
        session_id: session,
        sub: who.user,
        role: "authenticated",
      }),
      JSON.stringify({
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      }),
    ],
  );
  await role(db, "authenticated");
  const answer = await attempt(db, sql, [...values]);
  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
  );

  return answer;
}

export async function staleSession(db: pg.Client, who: Staff) {
  await role(db, null);
  const session = await createProviderSession(db, who.user, who.tenant);
  await db.query(
    "UPDATE private.staff_session_proofs SET proved_at = proved_at - interval '1 hour' WHERE session_id = $1",
    [session],
  );

  return session;
}

export const asStaleCaller = async (
  db: pg.Client,
  who: Staff,
  sql: string,
  values: readonly unknown[],
) => await inSession(db, who, await staleSession(db, who), sql, values);

export async function changeRole(
  db: pg.Client,
  admin: Staff,
  assignment: string,
  to: { staffRole: string; isAdmin: boolean },
) {
  await role(db, null);

  const { version } = await one(
    db,
    "SELECT updated_at::text AS version FROM authz.memberships WHERE id = $1",
    [assignment],
  );

  const answer = await asCaller(
    db,
    admin,
    "SELECT public.change_membership_role($1, $2, 'staff', $3, $4, 'Moves team', $5::timestamptz) AS r",
    [admin.tenant, assignment, to.staffRole, to.isAdmin, version],
  );

  return readText(outcomeOf(answer).membership_id);
}

export async function grantRows(db: pg.Client, agent: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT capability, granted_by_assignment_id AS giver, expires_at
           FROM authz.service_account_capability_grants
          WHERE service_account_id = $1 ORDER BY capability`,
        [agent],
      )
    ).rows,
  );
}

export async function insertLiveAgents(
  db: pg.Client,
  owner: Pick<Staff, "tenant" | "assignment">,
  count: number,
) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO authz.service_accounts (tenant_id, owner_membership_id, display_name)
     SELECT $1, $2, 'Agent ' || n FROM generate_series(1, $3) AS n RETURNING id`,
    [owner.tenant, owner.assignment, count],
  );

  return rows.map((row) => readRowId(readRow(row)));
}
