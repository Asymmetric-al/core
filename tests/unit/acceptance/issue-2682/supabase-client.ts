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

const requestBody = z.record(z.string(), z.json());

const signatureRow = z.object({
  many: z.boolean(),
  lists: z.array(z.string()),
});

function rowsAskedFor(target: string, searchParams: URLSearchParams) {
  const values: string[] = [];

  const tests = [...searchParams].flatMap(([name, test]) => {
    if (name === "select") {
      return [];
    }

    if (test === "is.null") {
      return [`${escapeIdentifier(name)} is null`];
    }

    if (!test.startsWith("eq.")) {
      throw new Error(`Unexpected filter: ${name}=${test}`);
    }

    return [`${escapeIdentifier(name)} = $${values.push(test.slice(3))}`];
  });

  return {
    sql: `select to_jsonb(r) as r, true as many
            from (select ${searchParams.get("select") ?? "*"} from public.${escapeIdentifier(target)}
                   where ${tests.join(" and ")}) r`,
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
       from pg_proc p where p.oid = $1::regproc`,
    [fn],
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

export function supabaseOver(ask: Ask) {
  let last: Promise<unknown> = Promise.resolve();

  async function inTurn(sql: string, values: unknown[]) {
    const answer = last.then(async () => await ask(sql, values));
    last = answer.catch(() => null);

    return await answer;
  }

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const [target = "", name] = pathname.slice("/rest/v1/".length).split("/");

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
