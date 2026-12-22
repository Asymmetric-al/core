import { Client } from "pg";

import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  asRoleInTx,
} from "../issue-2681/eve-human-commands-harness";
import { attempt, inTx } from "../issue-2681/wp8a-p2r1a-harness";

export type Values = Record<string, string | number | null>;

const insertSql = (table: string, values: Values) => {
  const columns = Object.keys(values);

  return `INSERT INTO public.${table} (${columns.join(", ")})
          VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING *`;
};

export const emptyRefusal = (table: string, column: string) =>
  `23502 null value in column "${column}" of relation "${table}" violates not-null constraint`;

export function tableWrites(db: Client) {
  const outcome = async (sql: string, params: unknown[] = []) => {
    const result = await attempt(db, sql, params);

    return result.ok
      ? `accepted ${result.rows.length}`
      : `${result.code} ${result.constraint ?? result.message}`;
  };

  return {
    outcome,

    insert: (table: string, values: Values) =>
      outcome(insertSql(table, values), Object.values(values)),

    create: async (table: string, values: Values) =>
      readRowId(
        (await db.query(insertSql(table, values), Object.values(values)))
          .rows[0],
      ),

    change: (table: string, id: string, column: string, value: string) =>
      outcome(
        `UPDATE public.${table} SET ${column} = $2 WHERE id = $1 RETURNING id`,
        [id, value],
      ),
  };
}

export async function asService(
  db: Client,
  sql: string,
  params: unknown[] = [],
) {
  await db.query(
    `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
            set_config('request.jwt.claim.role', 'service_role', true),
            set_config('app.current_tenant_id', '', true)`,
  );
  const answer = await asRoleInTx(db, "service_role", sql, params);
  await db.query(
    `SELECT set_config('request.jwt.claims', '', true),
            set_config('request.jwt.claim.role', '', true)`,
  );

  return answer;
}

export async function committing<T>(db: Client, fn: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const answer = await fn();
    await db.query("COMMIT");

    return answer;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export const eveSwitch = (db: Client, name: string, on: boolean) =>
  db.query(
    `UPDATE public.eve_governance_state
        SET emergency_off = CASE WHEN $1 = 'emergency_off' THEN $2 ELSE emergency_off END,
            kill_switch_state = CASE WHEN kill_switch_state ? $1
              THEN kill_switch_state || jsonb_build_object($1::text, $2::boolean)
              ELSE kill_switch_state END
      WHERE id = 'global'`,
    [name, on],
  );

export const openEveGovernance = (db: Client) =>
  db.query(
    `UPDATE public.eve_governance_state
        SET release_enabled = true, emergency_off = false, policy_status = 'ready',
            kill_switch_state = (SELECT jsonb_object_agg(name, false)
                                   FROM jsonb_object_keys(kill_switch_state) AS name)
      WHERE id = 'global'`,
  );

export async function eveSession(
  db: Client,
  owner: { tenant: string; user?: string },
) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO public.eve_session_ownership
       (session_id, tenant_id, owner_actor_id, owner_profile_id, actor_role, identity_mode,
        initiator_type, initiator_id)
     VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $2) RETURNING session_id AS id`,
    owner.user === undefined
      ? [owner.tenant, "eve-service", null, null, "service", "schedule"]
      : [
          owner.tenant,
          owner.user,
          owner.user,
          "admin",
          "admin",
          "authenticated_admin",
        ],
  );

  return readRowId(rows[0]);
}

export async function heldAgainst(sql: string) {
  const other = new Client({ connectionString: ADMIN_URL });
  await other.connect();

  try {
    const answer = await inTx(other, () =>
      attempt(other, `${sql} FOR NO KEY UPDATE NOWAIT`),
    );

    return answer.ok ? "free" : answer.code;
  } finally {
    await other.end();
  }
}

export const GOVERNANCE_ROW =
  "SELECT 1 FROM public.eve_governance_state WHERE id = 'global'";
