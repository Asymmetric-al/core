import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import { z } from "zod";

import { dataToolsTestSchema } from "../shared/data-tools-commands";
import { readColumn } from "../../../fixtures/pg-results";
import { leaseRowSchema, requestRowSchema } from "./harness";
import type { Answer, World } from "./harness";

export const TABLE = "public.workflow_chunk_leases";
export const LEDGER = "public.workflow_dispatch_requests";

export const failureSchema = z.object({
  code: z.string(),
  message: z.string(),
});

const JSON_ARGUMENTS = new Set([
  "p_result",
  "p_items",
  "p_duplicates",
  "p_fields",
  "p_outcomes",
  "p_rows",
  "p_column_ends",
  "p_samples",
  "p_header_reads",
  "p_sheets",
  "p_changes",
  "p_decisions",
]);

export const call = async (
  client: pg.Client,
  name: string,
  args: JsonObject,
) => {
  const names = Object.keys(args);
  const list = names.map((key, index) => `${key} => $${index + 1}`);

  const values = names.map((key) => {
    const value = args[key];

    return JSON_ARGUMENTS.has(key) && value !== null
      ? JSON.stringify(value)
      : value;
  });

  const schema = dataToolsTestSchema(name);

  const result = await client.query(
    `select ${schema}.${name}(${list.join(", ")}) as answer`,
    values,
  );

  return z.json().parse(readColumn(result.rows[0], "answer"));
};

const refuseOpenTransaction = async (client: pg.Client) => {
  const { rows } = await client.query(
    "select now() = statement_timestamp() as alone",
  );

  if (readColumn(rows[0], "alone") !== true) {
    throw new Error(
      "asService commits, so it needs a connection without an open transaction. Use asServiceWithin inside one.",
    );
  }
};

export const asService = async (
  client: pg.Client,
  name: string,
  args: JsonObject,
): Promise<Answer> => {
  await refuseOpenTransaction(client);
  await client.query("begin");

  try {
    await client.query("set local role service_role");
    const data = await call(client, name, args);
    await client.query("commit");

    return { data };
  } catch (error) {
    await client.query("rollback");

    return failureSchema.parse(error);
  }
};

export const asServiceWithin = async (
  client: pg.Client,
  name: string,
  args: JsonObject,
): Promise<Answer> => {
  await client.query("savepoint service");

  try {
    await client.query("set local role service_role");
    const data = await call(client, name, args);
    await client.query("reset role");
    await client.query("release savepoint service");

    return { data };
  } catch (error) {
    await client.query("rollback to savepoint service");

    return failureSchema.parse(error);
  }
};

export function databaseWorld(db: pg.Client, A: string, B: string) {
  const clear = async () => {
    for (const table of [TABLE, LEDGER]) {
      await db.query(`delete from ${table} where tenant_id in ($1, $2)`, [
        A,
        B,
      ]);
    }
  };

  const rowsOf = async <Row>(table: string, schema: z.ZodType<Row>) => {
    const result = await db.query(
      `select to_jsonb(t) as row from ${table} as t
        where tenant_id in ($1, $2) order by created_at`,
      [A, B],
    );

    return result.rows.map((row) => schema.parse(readColumn(row, "row")));
  };

  const world: World = {
    A,
    B,
    rpc: async (name, args) => await asService(db, name, args),
    create: async (input) => {
      const { rows } = await db.query(
        `insert into ${LEDGER}
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (tenant_id, idempotency_key) do nothing
         returning to_jsonb(workflow_dispatch_requests) as row`,
        [
          input.tenantId,
          input.productArea,
          input.workflowName,
          input.subject.type,
          input.subject.id,
          input.idempotencyKey,
          input.context ?? {},
        ],
      );

      return rows.map((row) =>
        requestRowSchema.parse(readColumn(row, "row")),
      )[0];
    },
    requests: async () => await rowsOf(LEDGER, requestRowSchema),
    leases: async () => await rowsOf(TABLE, leaseRowSchema),
    read: async (query) => {
      const values: string[] = [A, B];
      const where: string[] = ["tenant_id in ($1, $2)"];

      for (const [column, filter] of query) {
        if (["select", "order", "limit"].includes(column)) {
          continue;
        }

        if (filter === "not.is.null") {
          where.push(`${pg.escapeIdentifier(column)} is not null`);
          continue;
        }

        const [operator, ...rest] = filter.split(".");

        if (operator === "in") {
          values.push(rest.join(".").slice(1, -1));
          where.push(
            `${pg.escapeIdentifier(column)} = any(string_to_array($${values.length}, ','))`,
          );
          continue;
        }

        const sign = new Map([
          ["eq", "="],
          ["lte", "<="],
        ]).get(operator ?? "");

        if (sign === undefined) {
          throw new Error(`Unexpected filter ${column}=${filter}`);
        }

        values.push(rest.join("."));
        where.push(`${pg.escapeIdentifier(column)} ${sign} $${values.length}`);
      }

      const orders = (query.get("order") ?? "created_at.asc")
        .split(",")
        .map((part) => {
          const [column = "", direction] = part.split(".");

          return `${pg.escapeIdentifier(column)} ${direction === "desc" ? "desc" : "asc"}`;
        });

      const result = await db.query(
        `select to_jsonb(t) as row from ${LEDGER} as t
          where ${where.join(" and ")}
          order by ${orders.join(", ")}
          limit ${Number(query.get("limit") ?? 1000)}`,
        values,
      );

      return result.rows.map((row) =>
        requestRowSchema.parse(readColumn(row, "row")),
      );
    },
    organizations: async (id) =>
      z
        .array(z.object({ status: z.string() }))
        .parse(
          (
            await db.query("select status from public.tenants where id = $1", [
              id,
            ])
          ).rows,
        ),
    setDeadline: async (requestId, secondsAgo) => {
      await db.query(
        `update ${LEDGER} set lease_expires_at = now() - make_interval(secs => $2) where id = $1`,
        [requestId, secondsAgo],
      );
    },
    setRequest: async (
      requestId,
      { status, dispatch_attempts, lease_expires_at: lease },
    ) => {
      await db.query(
        `update ${LEDGER} set status = coalesce($2, status),
                dispatch_attempts = coalesce($3, dispatch_attempts),
                lease_expires_at = case when $4 then null else lease_expires_at end
          where id = $1`,
        [requestId, status ?? null, dispatch_attempts ?? null, lease === null],
      );
    },
    expireLeases: async () => {
      for (const table of [TABLE, LEDGER]) {
        await db.query(
          `update ${table} set lease_expires_at = now() - interval '1 second'
            where tenant_id in ($1, $2) and lease_expires_at is not null`,
          [A, B],
        );
      }
    },
  };

  return { world, clear };
}
