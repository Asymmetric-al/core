import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { z } from "zod";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import type { Caller } from "../../packages/api/admin/organization-funds-fixture";
import { asCaller, role, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";

export const DOORWAY_CALLS = {
  read_accounting_doorway:
    "SELECT public.read_accounting_doorway(p_tenant_id => $1, p_legal_entity_id => $2) AS r",
  start_accounting_setup:
    "SELECT public.start_accounting_setup(p_tenant_id => $1, p_legal_entity_id => $2, p_expected_revision => $3, p_command_id => $4, p_correlation_id => $5) AS r",
} as const;

const ARGUMENTS = {
  read_accounting_doorway: ["p_tenant_id", "p_legal_entity_id"],
  start_accounting_setup: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

const doorwayCall = z.enum([
  "read_accounting_doorway",
  "start_accounting_setup",
]);

export async function callDoorway(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  const call = doorwayCall.parse(name);
  const names = ARGUMENTS[call];

  if (Object.keys(args).sort().join(",") !== [...names].sort().join(",")) {
    throw new Error(`Unexpected arguments for ${call}`);
  }

  const answer = await asCaller(
    db,
    who,
    DOORWAY_CALLS[call],
    names.map((key) => args[key] ?? null),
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

export function callerOf(
  who: Staff,
  kind: "finance" | "admin" | "development",
) {
  const caller: Caller = {
    tenantId: who.tenant,
    userId: who.user,
    profileId: randomUUID(),
    email: "staff@example.test",
    assignmentId: who.assignment,
    role: "staff",
    staffRole: kind === "admin" ? "finance" : kind,
    isTenantAdmin: kind === "admin",
    revision: "1",
  };

  return caller;
}

export function serviceFor(
  db: Client,
  who: Staff,
  { tenantId = who.tenant, correlationId = randomUUID() } = {},
) {
  const calls: string[] = [];
  const caller = callerOf(who, "finance");

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(caller, async (name, args) => {
        calls.push(name);

        return await callDoorway(db, who, name, args);
      }),
    },
  });

  const service = createAccountingOperationsService(
    { tenantId, correlationId },
    database,
  );

  return { service, calls };
}

function hashDerivedId() {
  const id = randomUUID();

  return `${id.slice(0, 19)}6${id.slice(20)}`;
}

export async function oneEntityTenant(db: Client) {
  await role(db, null);
  const tenant = randomUUID();
  const entity = hashDerivedId();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Quiet org', $1::uuid::text)",
    [tenant],
  );
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, 'Quiet org', 'US', 'usd', 'Quiet Org Inc.')`,
    [entity, tenant],
  );

  return { tenant, entity, finance: await staff(db, { tenant }, "finance") };
}

export async function provisionedTenant(db: Client) {
  await role(db, null);
  const tenant = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Quiet org', $1::uuid::text)",
    [tenant],
  );

  const { rows } = await db.query(
    "SELECT legal_entity_id FROM private.create_legal_entity_with_starter_funds($1, 'Quiet org', 'US', 'usd', 'Quiet Org Inc.')",
    [tenant],
  );

  return {
    tenant,
    entity: readText(readRow(rows[0]).legal_entity_id),
    finance: await staff(db, { tenant }, "finance"),
  };
}

export async function addEntity(db: Client, tenant: string) {
  await role(db, null);
  const entity = randomUUID();
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, 'Second', 'US', 'usd', 'Second Inc.')`,
    [entity, tenant],
  );

  return entity;
}

export async function grantAllEntities(db: Client, who: Staff) {
  await role(db, null);
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope)
     VALUES ($1, $2, 'all_legal_entities')`,
    [who.tenant, who.assignment],
  );
}

export async function rootsOf(db: Client, tenants: string[]) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT tenant_id, legal_entity_id, revision::int, start_command_id, started_by, started_by_assignment_id
           FROM public.accounting_roots WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      )
    ).rows,
  );
}

export async function effectsOf(db: Client, sides: Pick<Side, "tenant">[]) {
  await role(db, null);

  const counts = readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM public.accounting_roots WHERE tenant_id = ANY($1::uuid[])) AS roots,
                (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[])) AS audits`,
        [sides.map((side) => side.tenant)],
      )
    ).rows[0],
  );

  return {
    roots: readInteger(counts.roots),
    audits: readInteger(counts.audits),
  };
}
