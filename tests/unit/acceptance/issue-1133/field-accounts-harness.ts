import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { z } from "zod";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { leftovers } from "../issue-2681/money-proofs-lane-harness";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

export type FieldAccountCaller = Omit<Staff, "user"> & { user: string };

export function fieldAccountCallerOf(
  who: FieldAccountCaller,
  kind: Parameters<typeof callerOf>[1],
) {
  return {
    ...callerOf({ ...who, user: randomUUID() }, kind),
    userId: who.user,
  };
}

export const READ_DOORWAY =
  "SELECT public.read_field_accounts_doorway(p_tenant_id => $1, p_legal_entity_id => $2) AS r";

const doorwayArguments = z.strictObject({
  p_tenant_id: z.string(),
  p_legal_entity_id: z.string().nullable(),
});

export async function callFieldAccounts(
  db: Client,
  who: FieldAccountCaller,
  name: string,
  args: unknown,
) {
  z.literal("read_field_accounts_doorway").parse(name);
  const { p_tenant_id, p_legal_entity_id } = doorwayArguments.parse(args);

  const answer = await asCaller(db, who, READ_DOORWAY, [
    p_tenant_id,
    p_legal_entity_id,
  ]);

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

export function fieldAccountsFor(
  db: Client,
  who: FieldAccountCaller,
  { tenantId = who.tenant } = {},
) {
  const calls: string[] = [];

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        fieldAccountCallerOf(who, "finance"),
        async (name, args) => {
          calls.push(name);

          return await callFieldAccounts(db, who, name, args);
        },
      ),
    },
  });

  return {
    service: createFieldAccountOperationsService({ tenantId }, database),
    calls,
  };
}

export async function storedRows(db: Client, tenants: string[]) {
  await role(db, null);

  const { "private.staff_session_proofs": _fixtureSignIns, ...rows } =
    await leftovers(db, { tenants, users: [] });

  return rows;
}
