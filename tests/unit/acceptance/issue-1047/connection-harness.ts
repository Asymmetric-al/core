import { randomUUID } from "node:crypto";

import type { Database, Json, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import type { AccountingProvider } from "../../../../packages/api/src/admin/accounting/provider";
import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import type { Org } from "../issue-1041/accounting-policy-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { rowsOf } from "../issue-3702/native-books-harness";
import { createProviderSession } from "../shared/provider-session";
import { createFakeIntuit } from "./fake-intuit";

export const ATTEMPTS = "private.accounting_connection_attempts";

export const CANDIDATES = "private.accounting_connection_candidates";

export const GRANTS = "private.accounting_provider_grants";

export const CREDENTIALS = "private.accounting_grant_credentials";

export const CONNECTIONS = "private.accounting_destination_connections";

export const DESTINATIONS = "private.accounting_destinations";

export const KEYS = { current: "k".repeat(40) };

const ARGUMENTS = {
  read_accounting_book_changes: ["p_tenant_id", "p_legal_entity_id"],
  read_accounting_connection: ["p_tenant_id", "p_legal_entity_id"],
  begin_accounting_connection: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_provider",
    "p_environment",
    "p_scopes",
    "p_state_sha256",
    "p_correlation_id",
    "p_replaces_sequence",
  ],
  consume_accounting_connection: [
    "p_tenant_id",
    "p_provider",
    "p_environment",
    "p_state_sha256",
    "p_correlation_id",
  ],
  place_accounting_login: [
    "p_tenant_id",
    "p_attempt_id",
    "p_login_sha256",
    "p_login_issued_at",
    "p_correlation_id",
  ],
  stage_accounting_connection: [
    "p_tenant_id",
    "p_attempt_id",
    "p_companies",
    "p_reachable_ids",
    "p_sealed_credentials",
    "p_credential_key_id",
    "p_access_expires_at",
    "p_refresh_expires_at",
    "p_refresh_hard_expires_at",
    "p_correlation_id",
  ],
  reject_accounting_connection: [
    "p_tenant_id",
    "p_attempt_id",
    "p_reason",
    "p_correlation_id",
  ],
  confirm_accounting_connection: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_attempt_id",
    "p_candidate_id",
    "p_provider",
    "p_environment",
    "p_command_id",
    "p_correlation_id",
    "p_first_day",
    "p_reason",
  ],
} as const;

const ADDED = new Set(["p_replaces_sequence", "p_first_day", "p_reason"]);

export type ConnectionCall = keyof typeof ARGUMENTS;

const isConnectionCall = (name: string): name is ConnectionCall =>
  name in ARGUMENTS;

export interface SignedIn {
  who: Staff;
  session: string;
}

export async function signIn(db: Client, who: Staff): Promise<SignedIn> {
  await role(db, null);

  return {
    who,
    session: await createProviderSession(db, who.user, who.tenant),
  };
}

export async function callConnection(
  db: Client,
  { who, session }: SignedIn,
  name: string,
  args: JsonObject,
) {
  if (!isConnectionCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  const named = ARGUMENTS[name].filter(
    (argument) => argument in args || !ADDED.has(argument),
  );

  if (Object.keys(args).toSorted().join(",") !== named.toSorted().join(",")) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  await role(db, null);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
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

  const answer = await attempt(
    db,
    `SELECT public.${name}(${named
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    named.map((argument) =>
      argument === "p_companies"
        ? JSON.stringify(args[argument])
        : (args[argument] ?? null),
    ),
  );

  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export const connectionClientFor = (db: Client, signedIn: SignedIn) =>
  createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": signedIn.who.tenant,
        "x-asym-assignment": signedIn.who.assignment,
      },
      fetch: rpcFetch(
        callerOf(signedIn.who, "finance"),
        async (name, args) => await callConnection(db, signedIn, name, args),
      ),
    },
  });

export function connectionServiceFor(
  db: Client,
  signedIn: SignedIn,
  ...fakes: ({ provider: AccountingProvider } | null)[]
) {
  const { who } = signedIn;
  const providers = fakes.flatMap((fake) => (fake ? [fake.provider] : []));

  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    connectionClientFor(db, signedIn),
    providers.length > 0 ? { providers, keys: KEYS } : null,
  );
}

const SESSION_SWITCH = "al1047.may_connect";

const ANSWERS = {
  yes: "TRUE",
  no: "FALSE",
  in_told_sessions: `pg_catalog.current_setting('${SESSION_SWITCH}', TRUE) IS NOT DISTINCT FROM 'yes'`,
};

export async function tellSession(db: Client) {
  await db.query("SELECT set_config($1, 'yes', false)", [SESSION_SWITCH]);
}

export async function letBooksConnect(db: Client, to: keyof typeof ANSWERS) {
  await role(db, null);

  const { source } = readRow(
    (
      await db.query(
        "SELECT pg_get_functiondef('private.outside_books_can_connect(uuid, uuid)'::regprocedure) AS source",
      )
    ).rows[0],
  );

  const changed = readText(source).replace(
    /^\s*SELECT .*;$/mu,
    `  SELECT ${ANSWERS[to]};`,
  );

  if (!changed.includes(ANSWERS[to])) {
    throw new Error("Expected a switch with one answer");
  }

  await db.query(changed);
}

export async function connectionWorld(db: Client) {
  const org = await startedOrg(db);
  const signedIn = await signIn(db, org.finance);
  const intuit = createFakeIntuit();

  return {
    ...org,
    signedIn,
    intuit,
    service: connectionServiceFor(db, signedIn, intuit),
  };
}

export type World = Awaited<ReturnType<typeof connectionWorld>>;

type Service = ReturnType<typeof connectionServiceFor>;

export async function begun(service: Service, input: Json = {}) {
  const result = await service.beginConnection(input);

  if (result.outcome !== "applied") {
    throw new Error(`Expected the sign-in to begin: ${result.outcome}`);
  }

  return result.authorizationUrl;
}

export async function candidateOf(service: Service) {
  const result = await service.getConnection({});

  if (result.outcome !== "found" || !result.connection.candidate) {
    throw new Error("Expected a company to review");
  }

  return result.connection.candidate;
}

export async function reviewed(
  { service, intuit }: Pick<World, "service" | "intuit">,
  realm: string,
) {
  const answer = intuit.allow(await begun(service), realm);
  const result = await service.finishConnection(answer);

  if (result.outcome !== "review") {
    throw new Error(`Expected a company to review: ${JSON.stringify(result)}`);
  }

  return { answer, candidate: await candidateOf(service) };
}

export async function connectionEffects(db: Client, tenants: string[]) {
  const count = async (table: string) =>
    (await rowsOf(db, table, tenants)).length;

  return {
    connections: await count(CONNECTIONS),
    credentials: await count(CREDENTIALS),
    destinations: await count(DESTINATIONS),
    grants: await count(GRANTS),
  };
}

export const NOTHING = {
  connections: 0,
  credentials: 0,
  destinations: 0,
  grants: 0,
};

export const EVERYTHING = {
  connections: 1,
  credentials: 1,
  destinations: 1,
  grants: 1,
};

export async function auditActions(db: Client, org: Pick<Org, "tenant">) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT action, details FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE 'accounting_connection_%'
          ORDER BY action`,
        [org.tenant],
      )
    ).rows,
  );
}
