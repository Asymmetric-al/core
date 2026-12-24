import { expect } from "vitest";

import { offlineFetch } from "../../../../packages/api/tests/unit/offline-supabase";
import { readText } from "../../../fixtures/pg-results";
import { asCaller } from "../issue-2681/wp8a-rest1-harness";

import type { AssignmentRow } from "../../../../packages/auth/principal/types";
import type pg from "pg";
import { z } from "zod";

export type PostgrestCaller = {
  user: string;
  tenant: string;
  assignment: string;
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

const OPERATORS = new Map([
  ["eq", "="],
  ["neq", "<>"],
  ["gt", ">"],
  ["gte", ">="],
  ["lt", "<"],
  ["lte", "<="],
]);

const READ_PARAMS = new Set(["select", "order", "limit", "offset"]);

function identifier(name: string) {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`postgrest-over-pg: unsupported identifier ${name}`);
  }

  return `"${name}"`;
}

function selectList(value: string | null) {
  if (value === null || value.trim() === "*") {
    return "*";
  }

  return value
    .split(",")
    .map((column) => identifier(column.trim()))
    .join(", ");
}

function orderList(value: string) {
  return value
    .split(",")
    .map((term) => {
      const [column = "", direction = "asc", nulls] = term.trim().split(".");

      if (direction !== "asc" && direction !== "desc") {
        throw new Error(`postgrest-over-pg: unsupported order ${term}`);
      }

      let sql = `${identifier(column)} ${direction.toUpperCase()}`;

      if (nulls === "nullsfirst" || nulls === "nullslast") {
        sql += nulls === "nullsfirst" ? " NULLS FIRST" : " NULLS LAST";
      } else if (nulls !== undefined) {
        throw new Error(`postgrest-over-pg: unsupported order ${term}`);
      }

      return sql;
    })
    .join(", ");
}

function filterSql(column: string, value: string, params: unknown[]) {
  const dot = value.indexOf(".");
  const operator = value.slice(0, dot);
  const operand = value.slice(dot + 1);
  const target = `_postgrest_row.${identifier(column)}`;

  if (operator === "is") {
    if (!["null", "true", "false"].includes(operand)) {
      throw new Error(`postgrest-over-pg: unsupported is.${operand}`);
    }

    return `${target} IS ${operand.toUpperCase()}`;
  }

  if (operator === "in") {
    const list = operand.replace(/^\(/, "").replace(/\)$/, "");
    params.push(list === "" ? [] : list.split(","));

    return `${target}::text = ANY ($${params.length}::text[])`;
  }

  const sql = OPERATORS.get(operator);

  if (!sql) {
    throw new Error(`postgrest-over-pg: unsupported filter ${operator}`);
  }

  params.push(operand);

  return `${target} ${sql} $${params.length}`;
}

function splitTerms(list: string) {
  const terms: string[] = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < list.length; index += 1) {
    const character = list.charAt(index);

    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
    } else if (character === "," && depth === 0) {
      terms.push(list.slice(start, index));
      start = index + 1;
    }
  }

  return [...terms, list.slice(start)];
}

function logicSql(
  operator: "or" | "and",
  group: string,
  params: unknown[],
): string {
  const terms = splitTerms(group.slice(1, -1)).map((term) => {
    const nested = /^(or|and)(\(.*\))$/s.exec(term);

    if (nested?.[1] && nested[2]) {
      return logicSql(nested[1] === "or" ? "or" : "and", nested[2], params);
    }

    const dot = term.indexOf(".");

    return filterSql(term.slice(0, dot), term.slice(dot + 1), params);
  });

  return `(${terms.join(operator === "or" ? " OR " : " AND ")})`;
}

function readClauses(
  search: URLSearchParams,
  maxRows: number,
  params: unknown[],
) {
  const where: string[] = [];

  for (const [column, value] of search) {
    if (column === "or" || column === "and") {
      where.push(logicSql(column, value, params));
    } else if (!READ_PARAMS.has(column)) {
      where.push(filterSql(column, value, params));
    }
  }

  const order = search.get("order");
  const limit = search.get("limit");
  const offset = search.get("offset");

  return [
    where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
    order ? `ORDER BY ${orderList(order)}` : "",
    `LIMIT ${Math.min(limit === null ? maxRows : Number(limit), maxRows)}`,
    offset === null ? "" : `OFFSET ${Number(offset)}`,
  ].join(" ");
}

async function returnsSet(db: pg.Client, fn: string) {
  const found = await db.query<{ retset: boolean | null }>(
    `SELECT bool_or(p.proretset) AS retset
       FROM pg_catalog.pg_proc AS p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1`,
    [fn],
  );

  return found.rows[0]?.retset === true;
}

export function postgrestOverPg(options: {
  db: pg.Client;
  caller: PostgrestCaller;
  maxRows: number;
  seen?: URL[];
  refusals?: string[];
}) {
  const { db, caller, maxRows, seen, refusals } = options;

  const answer = async (address: URL, request: Request): Promise<Response> => {
    seen?.push(address);
    const params: unknown[] = [];
    const path = address.pathname.replace(/^\/rest\/v1\//, "");
    let source: string;
    let scalar = false;

    if (path.startsWith("rpc/")) {
      const fn = path.slice(4);
      const text = request.method === "POST" ? await request.text() : "";

      const args = Object.entries(
        z.record(z.string(), z.unknown()).parse(text ? JSON.parse(text) : {}),
      );

      const named = args.map(([name, value], index) => {
        params.push(value);

        return `${identifier(name)} => $${index + 1}`;
      });

      source = `public.${identifier(fn)}(${named.join(", ")})`;
      scalar = !(await returnsSet(db, fn));
    } else {
      source = `public.${identifier(path)}`;
    }

    const sql = scalar
      ? `SELECT pg_catalog.to_json(${source})::text AS body`
      : `SELECT COALESCE(pg_catalog.json_agg(_postgrest_page), '[]'::json)::text AS body
           FROM (SELECT ${selectList(address.searchParams.get("select"))}
                   FROM ${source} AS _postgrest_row
                   ${readClauses(address.searchParams, maxRows, params)}) AS _postgrest_page`;

    const outcome = await asCaller(db, caller, sql, params);

    if (!outcome.ok) {
      refusals?.push(`${path}: ${outcome.code} ${outcome.message}`);

      return Response.json(
        {
          code: outcome.code,
          message: outcome.message,
          details: null,
          hint: outcome.hint ?? null,
        },
        { status: 400 },
      );
    }

    const body: unknown = JSON.parse(readText(outcome.rows[0]?.body ?? "null"));

    const single = request.headers
      .get("accept")
      ?.includes("application/vnd.pgrst.object+json");

    if (!single || scalar) {
      return Response.json(body);
    }

    const rows = Array.isArray(body) ? body : [];

    if (rows.length !== 1) {
      return Response.json(
        {
          code: "PGRST116",
          message: "JSON object requested, multiple (or no) rows returned",
          details: `The result contains ${rows.length} rows`,
          hint: null,
        },
        { status: 406 },
      );
    }

    return Response.json(rows[0]);
  };

  let previous: Promise<unknown> = Promise.resolve();

  return (address: URL, request: Request): Promise<Response> => {
    const next = previous.then(() => answer(address, request));
    previous = next.catch(() => null);

    return next;
  };
}

type Respond = (address: URL, request: Request) => Promise<Response>;

function memberOverPg(
  caller: PostgrestCaller,
  membership: Pick<AssignmentRow, "role" | "staff_role" | "is_tenant_admin">,
  respond: Respond,
  bearer: string,
) {
  offlineFetch((address, request) => {
    expect(request.headers.get("authorization")).toBe(`Bearer ${bearer}`);

    if (address.pathname === "/auth/v1/user") {
      return Response.json({ id: caller.user });
    }

    if (address.pathname === "/rest/v1/rpc/current_user_assignments") {
      return Response.json([
        {
          id: caller.assignment,
          user_id: caller.user,
          tenant_id: caller.tenant,
          ...membership,
          updated_at: "1",
        } satisfies AssignmentRow,
      ]);
    }

    if (
      address.pathname ===
      "/rest/v1/rpc/current_user_suspended_donor_assignments"
    ) {
      return Response.json([]);
    }

    if (
      membership.role === "staff" &&
      address.pathname === "/rest/v1/profiles" &&
      !request.headers.has("x-asym-tenant")
    ) {
      expect(address.searchParams.get("user_id")).toBe(`eq.${caller.user}`);

      return Response.json({ id: caller.user });
    }

    if (address.pathname === "/rest/v1/profiles") {
      return respond(address, request);
    }

    expect(
      request.headers.get("x-asym-tenant"),
      `${address.pathname} is not scoped`,
    ).toBe(caller.tenant);
    expect(request.headers.get("x-asym-assignment")).toBe(caller.assignment);

    return respond(address, request);
  });
}

export function missionaryOverPg(
  caller: PostgrestCaller,
  respond: Respond,
  bearer: string,
) {
  memberOverPg(
    caller,
    { role: "missionary", staff_role: null, is_tenant_admin: false },
    respond,
    bearer,
  );
}

export type StaffOverPg = PostgrestCaller & {
  staffRole: string;
  isTenantAdmin: boolean;
};

export function staffOverPg(
  caller: StaffOverPg,
  respond: Respond,
  bearer: string,
) {
  memberOverPg(
    caller,
    {
      role: "staff",
      staff_role: caller.staffRole,
      is_tenant_admin: caller.isTenantAdmin,
    },
    respond,
    bearer,
  );
}
