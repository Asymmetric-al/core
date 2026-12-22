import type { Client } from "pg";

import { readRowId } from "../../../fixtures/pg-results";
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
