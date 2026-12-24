import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { createProviderSession } from "../shared/provider-session";
import {
  callDoorway,
  callerOf,
  oneEntityTenant,
} from "./accounting-doorway-harness";
import type { CommittedFixtures } from "./accounting-source-readiness-harness";

export const POLICIES = "private.accounting_policy_versions";

export const GIFTS = "posted_contributions";

export const WITHIN = "within_contribution_income";

export const SEPARATE = "separate_reduction_line";

export const START = { refunds: WITHIN, lost_disputes: WITHIN };

export const COMBINATIONS = [
  START,
  { refunds: SEPARATE, lost_disputes: WITHIN },
  { refunds: WITHIN, lost_disputes: SEPARATE },
  { refunds: SEPARATE, lost_disputes: SEPARATE },
] as const;

export interface Org {
  tenant: string;
  entity: string;
  finance: Staff;
}

const ARGUMENTS = {
  read_accounting_policy: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_source_family",
    "p_contract_version",
    "p_choices",
  ],
  confirm_accounting_policy: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_source_family",
    "p_contract_version",
    "p_choices",
    "p_expected_version",
    "p_content_sha256",
    "p_accepted",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type PolicyCall = keyof typeof ARGUMENTS;

const isPolicyCall = (name: string): name is PolicyCall => name in ARGUMENTS;

export function policySql(call: PolicyCall) {
  return `SELECT public.${call}(${ARGUMENTS[call]
    .map((name, index) => `${name} => $${index + 1}`)
    .join(", ")}) AS r`;
}

export function policyParams(call: PolicyCall, args: JsonObject) {
  return ARGUMENTS[call].map((name) => {
    const value = args[name] ?? null;

    return name === "p_choices" && value !== null
      ? JSON.stringify(value)
      : value;
  });
}

export async function callAccounting(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isPolicyCall(name)) {
    return await callDoorway(db, who, name, args);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    policySql(name),
    policyParams(name, args),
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

export function policyServiceFor(
  db: Client,
  who: Staff,
  { tenantId = who.tenant, correlationId = randomUUID() } = {},
) {
  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        callerOf(who, "finance"),
        async (name, args) => await callAccounting(db, who, name, args),
      ),
    },
  });

  return createAccountingOperationsService(
    { tenantId, correlationId },
    database,
  );
}

export async function startedOrg(db: Client, given?: Org) {
  const org = given ?? (await oneEntityTenant(db));

  const { data } = await callDoorway(
    db,
    org.finance,
    "start_accounting_setup",
    {
      p_tenant_id: org.tenant,
      p_legal_entity_id: org.entity,
      p_expected_revision: 0,
      p_command_id: randomUUID(),
      p_correlation_id: randomUUID(),
    },
  );

  if (readRow(data).outcome !== "applied") {
    throw new Error("Expected accounting setup to start");
  }

  return org;
}

export async function read(
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) {
  return await callAccounting(db, who, "read_accounting_policy", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_source_family: GIFTS,
    p_contract_version: 1,
    p_choices: null,
    ...extra,
  });
}

export async function reviewed(
  db: Client,
  org: Org,
  choices: JsonObject = START,
) {
  const answer = readRow((await read(db, org, { p_choices: choices })).data);
  const proposed = readRow(answer.proposed);

  return {
    version: readInteger(answer.version),
    digest: readText(proposed.content_sha256),
    content: readRow(proposed.content),
  };
}

export async function confirmation(
  db: Client,
  org: Org,
  choices: JsonObject = START,
  extra: JsonObject = {},
) {
  const { version, digest } = await reviewed(db, org, choices);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_source_family: GIFTS,
    p_contract_version: 1,
    p_choices: choices,
    p_expected_version: version,
    p_content_sha256: digest,
    p_accepted: true,
    p_reason: version === 0 ? null : "Our accountant asked for this.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  } satisfies JsonObject;
}

export async function confirm(
  db: Client,
  org: Org,
  choices: JsonObject = START,
  extra: JsonObject = {},
  who = org.finance,
) {
  return await callAccounting(
    db,
    who,
    "confirm_accounting_policy",
    await confirmation(db, org, choices, extra),
  );
}

const FIRST_RULES = new URL(
  "../../../../supabase/migrations/20270357312000_al3702_chart_of_accounts.sql",
  import.meta.url,
);

export async function underFirstRules<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef('private.accounting_policy_content(text, integer, jsonb)'::regprocedure) AS source",
  );

  const [first] =
    /CREATE OR REPLACE FUNCTION private\.accounting_policy_content\(.*?\n\$\$;/su.exec(
      readFileSync(FIRST_RULES, "utf-8"),
    ) ?? [];

  if (!first) {
    throw new Error("Expected the first rules");
  }

  await db.query(first);
  const answer = await run();
  await role(db, null);
  await db.query(readText(readRow(rows[0]).source));

  return answer;
}

export async function versionsOf(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT legal_entity_id, source_family, version::int, replaces_version::int,
                contract_version, rules_version, content, content_sha256, reason,
                confirmed_by, confirmed_by_assignment_id, command_id,
                effective_from::text, confirmed_at::text
           FROM ${POLICIES} WHERE tenant_id = $1 ORDER BY source_family, version`,
        [tenant],
      )
    ).rows,
  );
}

export async function policyEffects(db: Client, tenants: string[]) {
  await role(db, null);

  const { policies, audits } = readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM ${POLICIES} WHERE tenant_id = ANY($1::uuid[])) AS policies,
                (SELECT count(*)::int FROM public.audit_logs
                  WHERE tenant_id = ANY($1::uuid[]) AND action = 'accounting_policy_confirmed') AS audits`,
        [tenants],
      )
    ).rows[0],
  );

  return { policies: readInteger(policies), audits: readInteger(audits) };
}

export const NOTHING = { policies: 0, audits: 0 };

export async function policyAdmission(
  db: Client,
  { tenant, entity }: { tenant: string; entity: string },
  {
    family = GIFTS,
    contract = 1,
    event = "gift_posted",
  }: {
    family?: string | null;
    contract?: number | null;
    event?: string | null;
  } = {},
) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");

  const answer = readRow(
    (
      await db.query(
        `SELECT status, policy_version::int AS version, content_sha256 AS digest, content
           FROM private.accounting_policy_admission($1, $2, $3, $4, $5)`,
        [tenant, entity, family, contract, event],
      )
    ).rows[0],
  );

  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return answer;
}

export async function withTwoPolicySessions(
  db: Client,
  committed: CommittedFixtures,
  run: (sessions: {
    org: Org;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);

  try {
    await db.query("BEGIN");
    const org = await startedOrg(db);
    await role(db, null);
    await db.query("COMMIT");
    committed.tenants.push(org.tenant);
    committed.users.push(org.finance.user);
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}

const PROOF = {
  missing: "DELETE FROM private.staff_session_proofs WHERE session_id = $1",
  old: "UPDATE private.staff_session_proofs SET proved_at = clock_timestamp() - interval '1 day' WHERE session_id = $1",
} as const;

export async function askWithProof(
  db: Client,
  who: Staff,
  proof: keyof typeof PROOF,
  sql: string,
  params: unknown[],
) {
  await role(db, null);
  const session = await createProviderSession(db, who.user, who.tenant);
  await db.query(PROOF[proof], [session]);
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

  const answer = await attempt(db, sql, params);

  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
  );

  return answer;
}

export const confirmWithProof = async (
  db: Client,
  who: Staff,
  proof: keyof typeof PROOF,
  args: JsonObject,
) =>
  await askWithProof(
    db,
    who,
    proof,
    policySql("confirm_accounting_policy"),
    policyParams("confirm_accounting_policy", args),
  );
