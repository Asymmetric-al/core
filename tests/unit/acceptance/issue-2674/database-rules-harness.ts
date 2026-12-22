import type { Client } from "pg";

import { readRowId } from "../../../fixtures/pg-results";
import { asRoleInTx } from "../issue-2681/eve-human-commands-harness";
import { attempt } from "../issue-2681/wp8a-p2r1a-harness";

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
    `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`,
  );
  const answer = await asRoleInTx(db, "service_role", sql, params);
  await db.query("SELECT set_config('request.jwt.claims', '', true)");

  return answer;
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
