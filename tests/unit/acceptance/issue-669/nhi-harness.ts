import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type pg from "pg";

import { readRow, readRowId } from "../issue-2681/postgres-result";
import {
  attempt,
  enterAs,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import { createProviderSession } from "../shared/provider-session";

export const MIGRATION =
  "supabase/migrations/20270357363150_al2310_service_accounts.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357363150_al2310_service_accounts.sql";

export const TABLES = [
  "authz.service_accounts",
  "authz.service_account_capability_grants",
] as const;

export const TOUCH = "authz.set_service_account_updated_at()";

export const migrationText = () => readFileSync(MIGRATION, "utf-8");

function transactionBody(sql: string) {
  const start = sql.indexOf("\nBEGIN;\n");
  const end = sql.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end === -1) {
    throw new Error("The migration does not run in one transaction");
  }

  return sql.slice(start + "\nBEGIN;\n".length, end);
}

export const forward = () => transactionBody(migrationText());

export const backward = () => transactionBody(readFileSync(ROLLBACK, "utf-8"));

const LIVE_AGENT = "20270357364365_al2311_live_agent.sql";

export const liveAgentForward = () =>
  transactionBody(readFileSync(`supabase/migrations/${LIVE_AGENT}`, "utf-8"));

export const liveAgentBackward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/rollback_${LIVE_AGENT}`, "utf-8"),
  );

const LIMIT_STOP = "20270357365578_al2310_make_limit_stop_agents.sql";

export const limitStopForward = () =>
  transactionBody(readFileSync(`supabase/migrations/${LIMIT_STOP}`, "utf-8"));

export const limitStopBackward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/rollback_${LIMIT_STOP}`, "utf-8"),
  );

const QUEUE_AUDIT = "20270357366420_al2898_agent_queue_and_audit.sql";

export const queueAuditForward = () =>
  transactionBody(readFileSync(`supabase/migrations/${QUEUE_AUDIT}`, "utf-8"));

export const queueAuditBackward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/rollback_${QUEUE_AUDIT}`, "utf-8"),
  );

const CONSENT = "20270357366659_al2898_agent_consent_commands.sql";

export const consentForward = () =>
  transactionBody(readFileSync(`supabase/migrations/${CONSENT}`, "utf-8"));

export const consentBackward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/rollback_${CONSENT}`, "utf-8"),
  );

const EXCHANGES = "20270357366450_al2898_agent_exchanges.sql";

const REFUSAL_COUNT = "20270357366685_al2898_refusal_count.sql";

export const refusalCountForward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/${REFUSAL_COUNT}`, "utf-8"),
  );

export const refusalCountBackward = () =>
  transactionBody(
    readFileSync(`supabase/migrations/rollback_${REFUSAL_COUNT}`, "utf-8"),
  );

const STAFF_NAMES = [
  "20270357366941_al2687_staff_names.sql",
  "20270357366956_al2687_erased_staff_names.sql",
  "20270357366957_al2687_retained_author_names.sql",
  "20270357366963_al2687_remaining_staff_readers.sql",
];

export const exchangesForward = () =>
  [
    transactionBody(readFileSync(`supabase/migrations/${EXCHANGES}`, "utf-8")),
    consentForward(),
    refusalCountForward(),
    ...STAFF_NAMES.map((name) =>
      transactionBody(readFileSync(`supabase/migrations/${name}`, "utf-8")),
    ),
  ].join("\n");

export const exchangesBackward = () =>
  [
    ...STAFF_NAMES.toReversed().map((name) =>
      transactionBody(
        readFileSync(`supabase/migrations/rollback_${name}`, "utf-8"),
      ),
    ),
    refusalCountBackward(),
    consentBackward(),
    transactionBody(
      readFileSync(`supabase/migrations/rollback_${EXCHANGES}`, "utf-8"),
    ),
  ].join("\n");

const AGENT_PROOF = "20270357366430_al2898_begin_agent_command.sql";

const AGENT_READS = "20270357366440_al2898_agent_reads.sql";

const ENDPOINT_PROOF = "20270357366767_al2898_agent_endpoint_proof.sql";

export const agentReadsForward = () =>
  [AGENT_READS, ENDPOINT_PROOF]
    .map((name) =>
      transactionBody(readFileSync(`supabase/migrations/${name}`, "utf-8")),
    )
    .join("\n");

export const agentReadsBackward = () =>
  [ENDPOINT_PROOF, AGENT_READS]
    .map((name) =>
      transactionBody(
        readFileSync(`supabase/migrations/rollback_${name}`, "utf-8"),
      ),
    )
    .join("\n");

export const agentProofForward = () =>
  [
    transactionBody(
      readFileSync(`supabase/migrations/${AGENT_PROOF}`, "utf-8"),
    ),
    agentReadsForward(),
  ].join("\n");

export const agentProofBackward = () =>
  [
    agentReadsBackward(),
    transactionBody(
      readFileSync(`supabase/migrations/rollback_${AGENT_PROOF}`, "utf-8"),
    ),
  ].join("\n");

export async function offerToAgents(
  db: pg.Client,
  capabilities: readonly string[],
) {
  await role(db, null);
  await db.query(
    `CREATE OR REPLACE FUNCTION authz.agent_capabilities() RETURNS text[]
     LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
     AS $$ SELECT '{${capabilities.join(",")}}'::text[] $$`,
  );
}

export const STOPPED_FIELDS =
  "is_active = false, stopped_at = clock_timestamp(), stop_cause = 'person'";

export const LIVE_AGENT_CHECK =
  "tenant_guard.lock_live_agent(uuid,uuid,uuid,bigint,text)";

export const REFUSED = {
  ok: false,
  code: "42501",
  message:
    "tenant_guard: the caller does not hold the authority this command requires",
};

type Membership = Pick<Staff, "tenant" | "assignment">;

export type AccountValues = {
  tenant_id?: string;
  owner_membership_id?: string | null;
  display_name?: string;
  is_active?: boolean;
  stopped_at?: string | null;
  stop_cause?: string | null;
  credential_epoch?: number;
  sender_constraint?: string | null;
  updated_at?: string;
};

export type GrantValues = {
  tenant_id?: string;
  capability?: string;
  granted_by_assignment_id?: string | null;
  expires_at?: string | null;
};

const insertInto = (
  table: string,
  row: AccountValues | (GrantValues & { service_account_id: string }),
) => {
  const columns = Object.keys(row);

  return {
    sql: `INSERT INTO ${table} (${columns.join(", ")})
          VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})
          RETURNING id`,
    values: Object.values(row),
  };
};

export async function tryAccount(
  db: pg.Client,
  owner: Membership,
  values: AccountValues = {},
) {
  await role(db, null);

  const { sql, values: given } = insertInto("authz.service_accounts", {
    tenant_id: owner.tenant,
    owner_membership_id: owner.assignment,
    display_name: `Agent ${randomUUID()}`,
    ...values,
  });

  return await attempt(db, sql, given);
}

export async function accountOf(
  db: pg.Client,
  owner: Membership,
  values: AccountValues = {},
) {
  const added = await tryAccount(db, owner, values);

  if (!added.ok) {
    throw new Error(`no account: ${added.code} ${added.message}`);
  }

  return readRowId(added.rows[0]);
}

export async function tryGrant(
  db: pg.Client,
  granter: Membership,
  account: string,
  values: GrantValues = {},
) {
  await role(db, null);

  const { sql, values: given } = insertInto(
    "authz.service_account_capability_grants",
    {
      service_account_id: account,
      tenant_id: granter.tenant,
      capability: "admin.crm.manage",
      granted_by_assignment_id: granter.assignment,
      ...values,
    },
  );

  return await attempt(db, sql, given);
}

export async function grantTo(
  db: pg.Client,
  granter: Membership,
  account: string,
  values: GrantValues = {},
) {
  const added = await tryGrant(db, granter, account, values);

  if (!added.ok) {
    throw new Error(`no grant: ${added.code} ${added.message}`);
  }

  return readRowId(added.rows[0]);
}

export async function operatorOf(db: pg.Client) {
  const operator: string = randomUUID();
  await role(db, null);
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [operator]);
  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'al-2310', 'Suspends an organization')",
    [operator],
  );

  return { operator, session: await createProviderSession(db, operator) };
}

export async function setStatusAsOperator(
  db: pg.Client,
  { operator, session }: Awaited<ReturnType<typeof operatorOf>>,
  tenant: string,
  status: "active" | "suspended",
) {
  await db.query(
    "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', '', true)",
    [
      JSON.stringify({
        sub: operator,
        role: "authenticated",
        aal: "aal2",
        session_id: session,
      }),
    ],
  );
  await db.query("SET LOCAL ROLE authenticated");
  await db.query("SELECT public.set_tenant_status($1::uuid, $2, 'AL-2310')", [
    tenant,
    status,
  ]);
  await role(db, null);
}

export async function removeOperator(db: pg.Client, operator: string) {
  await db.query("DELETE FROM authz.platform_operators WHERE user_id = $1", [
    operator,
  ]);
}

export type AgentClaim = {
  tenant: string | null;
  agent: string | null;
  owner: string | null;
  epoch: number | null;
  capability: string | null;
};

const ASK = "SELECT * FROM tenant_guard.lock_live_agent($1, $2, $3, $4, $5)";

const valuesOf = ({ tenant, agent, owner, epoch, capability }: AgentClaim) => [
  tenant,
  agent,
  owner,
  epoch,
  capability,
];

export const lockAgent = (db: pg.Client, claim: AgentClaim) =>
  attempt(db, ASK, valuesOf(claim));

export const lockAgentOrThrow = (db: pg.Client, claim: AgentClaim) =>
  db.query(ASK, valuesOf(claim));

export async function actAsAgent(
  db: pg.Client,
  claim: AgentClaim & { tenant: string },
) {
  await enterAs(db, "tenant_guard", claim.tenant);

  return await lockAgent(db, claim);
}

export async function one(db: pg.Client, sql: string, values: unknown[] = []) {
  return readRow((await db.query(sql, values)).rows[0]);
}

export async function newTenant(db: pg.Client) {
  await role(db, null);
  const tenant = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Agents at work', $1::uuid::text)",
    [tenant],
  );

  return tenant;
}

export async function organization(db: pg.Client) {
  const tenant = await newTenant(db);

  return {
    tenant,
    admin: await staff(db, { tenant }, "admin"),
    owner: await staff(db, { tenant }, "finance"),
  };
}

export async function agentAtWork(db: pg.Client, capability: string) {
  const { tenant, admin, owner } = await organization(db);
  const agent = await accountOf(db, owner);
  await grantTo(db, admin, agent, { capability });

  return {
    tenant,
    admin,
    owner,
    claim: { tenant, agent, owner: owner.assignment, epoch: 0, capability },
  };
}

export async function memberOf(
  db: pg.Client,
  tenant: string,
  memberRole: "donor" | "missionary",
): Promise<Staff> {
  const user = randomUUID();
  await role(db, null);
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, `al2310-${user}@example.test`],
  );

  const row = await one(
    db,
    "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, $3) RETURNING id",
    [user, tenant, memberRole],
  );

  return { user, assignment: readRowId(row), tenant };
}
