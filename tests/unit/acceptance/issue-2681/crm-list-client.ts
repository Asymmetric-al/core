import { escapeIdentifier, escapeLiteral } from "pg";
import { z } from "zod";

import { listAdminCrmRecords } from "../../../../packages/api/src/admin/crm/service";
import { parseAdminCrmParams } from "../../../../packages/api/src/admin/crm/query";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { asCaller, role } from "./wp8a-rest1-harness";
import { readRow, readText } from "./postgres-result";
import type { Staff } from "./wp8a-rest1-harness";
import type { Json } from "@asym/database/types";
import type { Client } from "pg";

const RESERVED = new Set(["select", "order", "limit", "or"]);

const COMPARISON = new Map([
  ["eq", "="],
  ["gt", ">"],
  ["lt", "<"],
]);

const splitTopLevel = (list: string) =>
  [
    ...list.matchAll(
      /(?:"(?:[^"\\]|\\.)*"|\((?:"(?:[^"\\]|\\.)*"|[^)])*\)|[^,])+/g,
    ),
  ].map(([part]) => part);

const unquote = (value: string) =>
  value.startsWith('"') ? value.slice(1, -1).replaceAll(/\\(.)/g, "$1") : value;

function condition(column: string, test: string): string {
  const name = escapeIdentifier(column);

  if (test === "is.null") {
    return `${name} IS NULL`;
  }

  if (test === "not.is.null") {
    return `${name} IS NOT NULL`;
  }

  const [, operator = "", value = ""] = /^([a-z]+)\.(.*)$/s.exec(test) ?? [];
  const comparison = COMPARISON.get(operator);

  if (comparison) {
    return `${name} ${comparison} ${escapeLiteral(unquote(value))}`;
  }

  if (operator === "in") {
    const values = splitTopLevel(value.slice(1, -1)).map((item) =>
      escapeLiteral(unquote(item)),
    );

    return `${name} IN (${values.join(", ")})`;
  }

  if (operator === "ov") {
    return `${name} && ${escapeLiteral(value)}`;
  }

  throw new Error(`Unexpected filter: ${column}=${test}`);
}

function branch(part: string): string {
  const all = /^and\((.*)\)$/s.exec(part);

  if (all) {
    return `(${splitTopLevel(all[1] ?? "")
      .map(branch)
      .join(" AND ")})`;
  }

  const [, column = "", test = ""] = /^([a-z_]+)\.(.*)$/s.exec(part) ?? [];

  return condition(column, test);
}

function ordering(order: string) {
  const terms = order.split(",").map((term) => {
    const [column = "", direction, nulls] = term.split(".");

    return `${escapeIdentifier(column)} ${direction === "desc" ? "DESC" : "ASC"}${nulls ? ` NULLS ${nulls === "nullsfirst" ? "FIRST" : "LAST"}` : ""}`;
  });

  return `ORDER BY ${terms.join(", ")}`;
}

function clauses(query: URLSearchParams) {
  const where = [...query].flatMap(([name, test]) =>
    RESERVED.has(name) ? [] : condition(name, test),
  );

  const either = query.get("or");
  const order = query.get("order");
  const limit = query.get("limit");

  if (either) {
    where.push(
      `(${splitTopLevel(either.slice(1, -1)).map(branch).join(" OR ")})`,
    );
  }

  return [
    where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
    order ? ordering(order) : "",
    limit ? `LIMIT ${Number(limit)}` : "",
  ].join(" ");
}

const columns = (query: URLSearchParams) =>
  (query.get("select") ?? "*")
    .split(",")
    .map((column) =>
      column === "*" ? column : escapeIdentifier(column.trim()),
    )
    .join(", ");

type Arguments = Record<string, Json | undefined>;

export type ListCall = { target: string; args: Arguments };

export function crmListClient(db: Client, who: Staff) {
  const calls: ListCall[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  async function source(target: string, args: Arguments) {
    const names = Object.keys(args);

    if (names.length === 0) {
      return `public.${escapeIdentifier(target)}`;
    }

    await role(db, null);

    const { rows } = await db.query<{ name: string; type: string }>(
      `SELECT a.name, pg_catalog.format_type(a.type, NULL) AS type
         FROM pg_catalog.pg_proc AS p
        CROSS JOIN LATERAL ROWS FROM (pg_catalog.unnest(p.proargnames), pg_catalog.unnest(p.proargtypes::oid[]))
                AS a(name, type)
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1 AND a.name = ANY($2::text[])`,
      [target, names],
    );

    if (rows.length !== names.length) {
      throw new Error(`No public.${target} takes ${names.join(", ")}`);
    }

    const typed = rows.map((r) => `${escapeIdentifier(r.name)} ${r.type}`);

    const passed = rows.map(
      (r) => `${escapeIdentifier(r.name)} := b.${escapeIdentifier(r.name)}`,
    );

    return `(SELECT ${escapeLiteral(JSON.stringify(args))}::json AS body) AS p,
      LATERAL json_to_record(p.body) AS b(${typed.join(", ")}),
      LATERAL public.${escapeIdentifier(target)}(${passed.join(", ")}) AS answer`;
  }

  async function answer(input: RequestInfo | URL, init?: RequestInit) {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname)?.[1];
    const target = rpc ?? pathname.slice("/rest/v1/".length);

    const args = rpc
      ? await parsePostgrestJsonBody(init, z.record(z.string(), z.json()))
      : {};

    calls.push({ target, args });

    const from = await source(target, args);

    const list = searchParams.get("select")
      ? columns(searchParams)
      : "answer.*";

    const result = await asCaller(
      db,
      who,
      `SELECT COALESCE(json_agg(page), '[]')::text AS body
         FROM (SELECT ${list} FROM ${from} ${clauses(searchParams)}) AS page`,
    );

    return result.ok
      ? new Response(readText(readRow(result.rows[0]).body), {
          headers: { "content-type": "application/json" },
        })
      : Response.json(
          { code: result.code, message: result.message },
          { status: 400 },
        );
  }

  const client = createFakeSupabaseClient((input, init) => {
    const next = queue.then(() => answer(input, init));
    queue = next.catch(() => undefined);

    return next;
  });

  return {
    calls,
    page(query: Record<string, string>, after?: string | null) {
      return listAdminCrmRecords(
        client,
        who.tenant,
        parseAdminCrmParams(
          new URLSearchParams(after ? { ...query, after } : query),
        ),
      );
    },
  };
}
