import { escapeIdentifier } from "pg";
import type { Client } from "pg";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRows } from "../issue-2681/postgres-result";
import type { Attempt } from "../issue-2681/wp8a-p2r1a-harness";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";

type Ask = (sql: string, values: unknown[]) => Promise<Attempt>;

const DATA = "/rest/v1/";

const requestBody = z.record(z.string(), z.json());

const signatureRow = z.object({
  many: z.boolean(),
  lists: z.array(z.string()),
});

const FILTERS = /^(eq|ilike|in)\.(.*)$/su;

function rowsAskedFor(target: string, searchParams: URLSearchParams) {
  const values: unknown[] = [];

  const where = [...searchParams].flatMap(([name, test]) => {
    if (["select", "order", "limit"].includes(name)) {
      return [];
    }

    const column = escapeIdentifier(name);

    if (test === "is.null") {
      return [`${column} is null`];
    }

    const [, filter, value = ""] = FILTERS.exec(test) ?? [];

    if (filter === undefined) {
      throw new Error(`Unexpected filter: ${name}=${test}`);
    }

    if (filter === "in") {
      const listed = value.slice(1, -1).replaceAll('"', "").split(",");

      return [`${column}::text = any($${values.push(listed)}::text[])`];
    }

    const operator = filter === "eq" ? "=" : "ilike";

    return [`${column} ${operator} $${values.push(value)}`];
  });

  const order = (searchParams.get("order") ?? "")
    .split(",")
    .filter(Boolean)
    .map((term) => {
      const [name = "", direction = "asc"] = term.split(".");

      return `${escapeIdentifier(name)} ${direction === "desc" ? "desc" : "asc"}`;
    });

  const columns = (searchParams.get("select") ?? "*")
    .split(",")
    .map((name) => (name === "*" ? "t.*" : `t.${escapeIdentifier(name)}`));

  return {
    sql: `select to_jsonb(r) as r, true as many
            from (select ${columns.join(", ")} from public.${escapeIdentifier(target)} t
                   where ${where.join(" and ")}
                   ${order.length > 0 ? `order by ${order.join(", ")}` : ""}
                   limit $${values.push(searchParams.get("limit"))}::int) r`,
    values,
  };
}

async function functionCalled(ask: Ask, name: string, init?: RequestInit) {
  const args = await parsePostgrestJsonBody(init, requestBody);
  const fn = `public.${escapeIdentifier(name)}`;

  const signature = await ask(
    `select p.proretset as many,
            to_jsonb(array(select p.proargnames[a.place]
                             from unnest(p.proargtypes) with ordinality a(type, place)
                             join pg_type t on t.oid = a.type
                            where t.typcategory = 'A')) as lists
       from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = $1
        and $2::text[] <@ coalesce(p.proargnames, '{}')
        and p.pronargs - p.pronargdefaults <= cardinality($2::text[])`,
    [name, Object.keys(args)],
  );

  const { many, lists } = signatureRow.parse(signature.rows[0]);

  const given = Object.keys(args).map(
    (arg, index) => `${escapeIdentifier(arg)} => $${index + 1}`,
  );

  return {
    sql: `select to_jsonb(r) as r, ${many} as many from ${fn}(${given.join(", ")}) r`,
    values: Object.entries(args).map(([arg, value]) =>
      value instanceof Object && !lists.includes(arg)
        ? JSON.stringify(value)
        : value,
    ),
  };
}

export async function asService(db: Client, sql: string, values: unknown[]) {
  await role(db, null);
  await db.query("select set_config('app.current_tenant_id','',true)");
  await role(db, "service_role");
  const answer = await attempt(db, sql, values);
  await role(db, null);

  return answer;
}

export function supabaseOver(ask: Ask, files?: typeof fetch) {
  let last: Promise<unknown> = Promise.resolve();

  async function inTurn(sql: string, values: unknown[]) {
    const answer = last.then(async () => await ask(sql, values));
    last = answer.catch(() => null);

    return await answer;
  }

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (files && !pathname.startsWith(DATA)) {
      return await files(input, init);
    }

    const [target = "", name] = pathname.slice(DATA.length).split("/");

    if (!name && !["GET", "HEAD"].includes(init?.method ?? "GET")) {
      throw new Error(`Unexpected write to a table: ${target}`);
    }

    const { sql, values } = name
      ? await functionCalled(inTurn, name, init)
      : rowsAskedFor(target, searchParams);

    const answer = await inTurn(sql, values);

    if (!answer.ok) {
      return Response.json(
        { code: answer.code, message: answer.message },
        { status: 400 },
      );
    }

    const rows = readRows(answer.rows);
    const wanted = new Headers(init?.headers).get("accept") ?? "";

    if (!wanted.startsWith("application/vnd.pgrst.object+json")) {
      return Response.json(
        rows[0]?.many === false ? rows[0].r : rows.map(({ r }) => r),
      );
    }

    return rows.length === 1
      ? Response.json(rows[0]?.r)
      : Response.json(
          {
            code: "PGRST116",
            message: "Cannot coerce the result to a single JSON object",
            details: `The result contains ${rows.length} rows`,
          },
          { status: 406 },
        );
  });
}
