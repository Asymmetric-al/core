import { z } from "zod";

import type pg from "pg";

const PROJECT_URL = "https://example.supabase.co";

const answers = z.array(z.object({ answer: z.json() }));
const totals = z.tuple([z.object({ total: z.number() })]);

const commands = z.array(
  z.object({
    parameters: z.record(z.string(), z.string()),
    manyRows: z.boolean(),
  }),
);

const columnTypes = z.array(
  z.object({
    name: z.string(),
    type: z.string(),
  }),
);

const refusal = z.object({
  code: z.string(),
  message: z.string(),
  detail: z.string().nullish(),
  hint: z.string().nullish(),
});

const COMPARISONS = new Map([
  ["eq", "="],
  ["neq", "<>"],
  ["gt", ">"],
  ["gte", ">="],
  ["lt", "<"],
  ["lte", "<="],
]);

function name(text: string) {
  const arrow = /^([a-z_][a-z0-9_]*)(->>?)([A-Za-z_][A-Za-z0-9_]*)$/.exec(text);

  if (arrow?.[1] && arrow[2] && arrow[3]) {
    return `"${arrow[1]}"${arrow[2]}'${arrow[3]}'`;
  }

  const dotted = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)$/.exec(text);

  if (dotted?.[1] && dotted[2]) {
    return `"${dotted[1]}"."${dotted[2]}"`;
  }

  if (!/^[a-z_][a-z0-9_]*$/.test(text)) {
    throw new Error(`This request reader does not know "${text}"`);
  }

  return `"${text}"`;
}

function columnRef(text: string) {
  if (/^[a-z_][a-z0-9_]*$/.test(text)) {
    return `result."${text}"`;
  }

  return name(text);
}

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

function condition(column: string, filter: string): string {
  const [operator = "", ...rest] = filter.split(".");
  const value = rest.join(".");
  const comparison = COMPARISONS.get(operator);

  if (comparison) {
    return `${columnRef(column)} ${comparison} ${literal(value)}`;
  }

  if (operator === "not") {
    return `NOT (${condition(column, value)})`;
  }

  if (operator === "is" && ["null", "true", "false"].includes(value)) {
    return `${columnRef(column)} IS ${value}`;
  }

  if (operator === "in") {
    const listed = value.slice(1, -1).replaceAll('"', "").split(",");

    return `${columnRef(column)} IN (${listed.map(literal).join(", ")})`;
  }

  if (operator === "cs") {
    return `${name(column)} @> ${literal(value)}::jsonb`;
  }

  throw new Error(`This request reader does not know ${column}=${filter}`);
}

function sortTerm(term: string) {
  const [column = "", ...modes] = term.split(".");

  return [
    columnRef(column),
    modes.includes("desc") ? "DESC" : "ASC",
    modes.includes("nullsfirst") ? "NULLS FIRST" : "",
    modes.includes("nullslast") ? "NULLS LAST" : "",
  ].join(" ");
}

async function foreignKeyJoin(
  db: pg.Client,
  sourceTable: string,
  targetTable: string,
) {
  const { rows } = await db.query(
    `SELECT string_agg(format('%I.%I = result.%I', $2::text, theirs.attname, ours.attname), ' AND ') AS answer
       FROM pg_catalog.pg_constraint AS k
      CROSS JOIN LATERAL unnest(k.conkey, k.confkey) AS pair (ours, theirs)
       JOIN pg_catalog.pg_attribute AS ours ON ours.attrelid = k.conrelid AND ours.attnum = pair.ours
       JOIN pg_catalog.pg_attribute AS theirs ON theirs.attrelid = k.confrelid AND theirs.attnum = pair.theirs
      WHERE k.contype = 'f'
        AND k.conrelid = $1::regclass
        AND k.confrelid = ('public.' || $2::text)::regclass`,
    [sourceTable, targetTable],
  );

  const [link] = z.tuple([z.object({ answer: z.string() })]).parse(rows);

  return link.answer;
}

async function selected(
  db: pg.Client,
  source: string,
  column: string,
  joins: string[],
) {
  const trimmed = column.trim();

  if (trimmed === "*") {
    return "result.*";
  }

  const inner = /^([a-z_][a-z0-9_]*)!inner\(([\w,\s]+)\)$/.exec(trimmed);

  if (inner?.[1] && inner[2]) {
    const target = inner[1];
    const cols = inner[2].split(",").map((entry) => entry.trim());
    const on = await foreignKeyJoin(db, source, target);
    joins.push(`JOIN public.${name(target)} AS ${name(target)} ON ${on}`);

    return `jsonb_build_object(${cols.map((col) => `${literal(col)}, ${name(target)}.${name(col)}`).join(", ")}) AS ${name(target)}`;
  }

  const [, alias, table, constraint, columns] =
    /^(\w+):(\w+)!(\w+)\(([\w,]+)\)$/.exec(trimmed) ?? [];

  if (!alias || !table || !constraint || !columns) {
    return `result.${name(trimmed)}`;
  }

  const { rows } = await db.query(
    `SELECT string_agg(format('parent.%I = result.%I', theirs.attname, ours.attname), ' AND ') AS answer
       FROM pg_catalog.pg_constraint AS k
      CROSS JOIN LATERAL unnest(k.conkey, k.confkey) AS pair (ours, theirs)
       JOIN pg_catalog.pg_attribute AS ours ON ours.attrelid = k.conrelid AND ours.attnum = pair.ours
       JOIN pg_catalog.pg_attribute AS theirs ON theirs.attrelid = k.confrelid AND theirs.attnum = pair.theirs
      WHERE k.conname = $1 AND k.confrelid = ('public.' || $2)::regclass`,
    [constraint, table],
  );

  const [link] = z.tuple([z.object({ answer: z.string() })]).parse(rows);

  return `(SELECT to_jsonb(embedded)
             FROM (SELECT ${columns.split(",").map(name).join(", ")}
                     FROM public.${name(table)} AS parent
                    WHERE ${link.answer}) AS embedded) AS ${name(alias)}`;
}

async function readFrom(
  db: pg.Client,
  source: string,
  parameters: URLSearchParams,
) {
  const conditions = ["true"];
  const joins: string[] = [];
  let columns = "result.*";
  let order = "";
  let page = "";
  let offset = 0;

  for (const [key, value] of parameters) {
    if (key === "select") {
      const wanted: string[] = [];

      for (const column of value.match(/[^,(]+(?:\([^)]*\))?/g) ?? []) {
        wanted.push(await selected(db, source, column, joins));
      }

      columns = wanted.join(", ");
    } else if (key === "order") {
      order = `ORDER BY ${value.split(",").map(sortTerm).join(", ")}`;
    } else if (key === "limit" || key === "offset") {
      const numeric = Number(value);

      if (key === "offset") {
        offset = numeric;
      }

      page += ` ${key} ${numeric}`;
    } else if (key === "or") {
      const either = value
        .slice(1, -1)
        .split(",")
        .map((term) => {
          const [column = "", ...filter] = term.split(".");

          return condition(column, filter.join("."));
        });

      conditions.push(`(${either.join(" OR ")})`);
    } else if (key !== "on_conflict" && key !== "columns") {
      conditions.push(condition(key, value));
    }
  }

  const fromClause = [`${source} AS result`, ...joins].join(" ");
  const where = conditions.join(" AND ");

  return {
    offset,
    columns,
    where,
    query: `SELECT to_jsonb(answer) AS answer
              FROM (SELECT ${columns} FROM ${fromClause}
                     WHERE ${where} ${order} ${page}) AS answer`,
    countQuery: `SELECT pg_catalog.count(*)::int AS total
                   FROM ${fromClause}
                  WHERE ${where}`,
  };
}

async function tableColumns(db: pg.Client, table: string) {
  const { rows } = await db.query(
    `SELECT a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type
       FROM pg_catalog.pg_attribute AS a
      WHERE a.attrelid = ('public.' || $1)::regclass
        AND a.attnum > 0
        AND NOT a.attisdropped`,
    [table],
  );

  return new Map(
    columnTypes.parse(rows).map((entry) => [entry.name, entry.type]),
  );
}

async function commandSource(db: pg.Client, command: string, body: string) {
  const given = z.record(z.string(), z.json()).parse(JSON.parse(body));

  const { rows } = await db.query(
    `SELECT COALESCE((SELECT jsonb_object_agg(p.proargnames[i], pg_catalog.format_type(p.proargtypes[i - 1], NULL))
                        FROM generate_series(1, p.pronargs) AS i), '{}') AS parameters,
            p.proretset AS "manyRows"
       FROM pg_catalog.pg_proc AS p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1
        AND COALESCE(p.proargnames[1:p.pronargs], '{}') @> $2::text[]
        AND COALESCE(p.proargnames[1:p.pronargs - p.pronargdefaults], '{}') <@ $2::text[]`,
    [command, Object.keys(given)],
  );

  const [found, ...others] = commands.parse(rows);

  if (!found || others.length > 0) {
    throw new Error(`No single command public.${command} takes ${body}`);
  }

  const sent = Object.keys(given);

  const record = sent
    .map((parameter) => `${name(parameter)} ${found.parameters[parameter]}`)
    .join(", ");

  const passed = sent
    .map((parameter) => `${name(parameter)} => given.${name(parameter)}`)
    .join(", ");

  return {
    manyRows: found.manyRows,
    source: `${sent.length > 0 ? `json_to_record(${literal(body)}) AS given (${record}), LATERAL ` : ""}public.${name(command)}(${passed})`,
  };
}

function formatReadResponse(
  found: unknown[],
  request: Request,
  manyRows: boolean,
  offset: number,
  total: number | null,
) {
  if (!manyRows) {
    return Response.json(found[0] ?? null);
  }

  if (!request.headers.get("accept")?.includes("pgrst.object")) {
    const headers =
      total === null
        ? undefined
        : {
            "content-range":
              found.length > 0
                ? `${offset}-${offset + found.length - 1}/${total}`
                : `*/${total}`,
          };

    return Response.json(found, headers ? { headers } : undefined);
  }

  return found.length === 1
    ? Response.json(found[0])
    : Response.json(
        {
          code: "PGRST116",
          details: `The result contains ${found.length} rows`,
          message: `${found.length} rows`,
        },
        { status: 406 },
      );
}

export function databaseRequests(
  db: pg.Client,
  options: { role?: "caller" | "service_role" } = {},
) {
  const mode = options.role ?? "caller";
  let caller = { user: "", claims: "" };
  let turn: Promise<unknown> = Promise.resolve();
  const unexpected: string[] = [];
  const seen: string[] = [];

  async function enterRequestRole(request: Request) {
    if (mode === "service_role") {
      await db.query(
        `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
                set_config('request.jwt.claim.role', 'service_role', true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $1, true),
                set_config('app.current_tenant_id', '', true)`,
        [JSON.stringify(Object.fromEntries(request.headers))],
      );
      await db.query("SET LOCAL ROLE service_role");

      return;
    }

    await db.query(
      `SELECT set_config('request.jwt.claims', $1, true),
              set_config('request.jwt.claim.sub', '', true),
              set_config('request.headers', $2, true),
              set_config('app.current_tenant_id', '', true)`,
      [caller.claims, JSON.stringify(Object.fromEntries(request.headers))],
    );
    await db.query("SET LOCAL ROLE authenticated");
  }

  async function mutateTable(
    request: Request,
    url: URL,
    table: string,
  ): Promise<Response> {
    const prefer = request.headers.get("prefer") ?? "";

    const wantsReturn =
      prefer.includes("return=representation") ||
      url.searchParams.has("select");

    const wantsCount = prefer.includes("count=");

    const { where } = await readFrom(
      db,
      `public.${name(table)}`,
      url.searchParams,
    );

    const cols = await tableColumns(db, table);
    const rawBody = request.method === "DELETE" ? "" : await request.text();

    await db.query("SAVEPOINT request");

    try {
      await enterRequestRole(request);
      let rows: unknown[] = [];

      if (request.method === "POST") {
        const parsed = z
          .union([
            z.record(z.string(), z.json()),
            z.array(z.record(z.string(), z.json())),
          ])
          .parse(JSON.parse(rawBody));

        const items = Array.isArray(parsed) ? parsed : [parsed];
        const keys = [...new Set(items.flatMap((entry) => Object.keys(entry)))];

        const typed = keys.map((key) => {
          const type = cols.get(key);

          if (!type) {
            throw new Error(`Unknown column ${table}.${key}`);
          }

          return `${name(key)} ${type}`;
        });

        const colList = keys.map(name).join(", ");
        const onConflict = url.searchParams.get("on_conflict");
        let conflictClause = "";

        if (onConflict) {
          const conflictCols = onConflict
            .split(",")
            .map((entry) => name(entry.trim()))
            .join(", ");

          conflictClause = prefer.includes("resolution=ignore-duplicates")
            ? ` ON CONFLICT (${conflictCols}) DO NOTHING`
            : ` ON CONFLICT (${conflictCols}) DO UPDATE SET ${keys.map((key) => `${name(key)} = EXCLUDED.${name(key)}`).join(", ")}`;
        }

        const result = await db.query(
          `INSERT INTO public.${name(table)} (${colList})
           SELECT ${colList}
             FROM jsonb_to_recordset($1::jsonb) AS v(${typed.join(", ")})
           ${conflictClause}
           RETURNING to_jsonb(public.${name(table)}.*) AS answer`,
          [JSON.stringify(items)],
        );

        rows = result.rows;
      } else if (request.method === "PATCH") {
        const patch = z.record(z.string(), z.json()).parse(JSON.parse(rawBody));
        const keys = Object.keys(patch);

        const typed = keys.map((key) => {
          const type = cols.get(key);

          if (!type) {
            throw new Error(`Unknown column ${table}.${key}`);
          }

          return `${name(key)} ${type}`;
        });

        const assignments = keys
          .map((key) => `${name(key)} = v.${name(key)}`)
          .join(", ");

        const result = await db.query(
          `UPDATE public.${name(table)} AS result
              SET ${assignments}
             FROM jsonb_to_record($1::jsonb) AS v(${typed.join(", ")})
            WHERE ${where}
            RETURNING to_jsonb(result.*) AS answer`,
          [JSON.stringify(patch)],
        );

        rows = result.rows;
      } else if (request.method === "DELETE") {
        const result = await db.query(
          `DELETE FROM public.${name(table)} AS result
            WHERE ${where}
            RETURNING to_jsonb(result.*) AS answer`,
        );

        rows = result.rows;
      }

      await db.query("RESET ROLE");
      const found = answers.parse(rows).map((row) => row.answer);

      if (!wantsReturn) {
        const headers = wantsCount
          ? {
              "content-range":
                found.length > 0
                  ? `0-${found.length - 1}/${found.length}`
                  : "*/0",
            }
          : undefined;

        return new Response(null, { status: 204, headers });
      }

      return formatReadResponse(
        found,
        request,
        true,
        0,
        wantsCount ? found.length : null,
      );
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT request");

      return Response.json(refusal.parse(error), { status: 400 });
    }
  }

  async function answerFromDatabase(request: Request, url: URL) {
    seen.push(`${request.method} ${url.pathname}`);
    const command = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
    const table = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)?.[1];

    const expectedAuth =
      mode === "service_role" ? "Bearer service-role" : "Bearer caller";

    if (request.headers.get("authorization") !== expectedAuth) {
      throw new Error(
        mode === "service_role"
          ? "The request does not act as the service role"
          : "The request does not act as its caller",
      );
    }

    if (
      command === undefined &&
      table !== undefined &&
      mode === "service_role" &&
      (request.method === "POST" ||
        request.method === "PATCH" ||
        request.method === "DELETE")
    ) {
      return await mutateTable(request, url, table);
    }

    if (
      command === undefined &&
      (!table || (request.method !== "GET" && request.method !== "HEAD"))
    ) {
      throw new Error("The request is neither a command nor a read");
    }

    const { source, manyRows } =
      command === undefined
        ? { source: `public.${name(table ?? "")}`, manyRows: true }
        : await commandSource(db, command, await request.text());

    const { query, countQuery, offset } = await readFrom(
      db,
      source,
      url.searchParams,
    );

    const wantsCount =
      request.method === "HEAD" ||
      (request.headers.get("prefer")?.includes("count=") ?? false);

    await db.query("SAVEPOINT request");

    try {
      await enterRequestRole(request);

      const total = wantsCount
        ? totals.parse((await db.query(countQuery)).rows)[0].total
        : null;

      if (request.method === "HEAD") {
        await db.query("RESET ROLE");

        return new Response(null, {
          headers: { "content-range": `*/${total ?? 0}` },
        });
      }

      const { rows } = await db.query(query);
      await db.query("RESET ROLE");

      const found = answers.parse(rows).map((row) => {
        const scalar = z
          .strictObject({ result: z.json() })
          .safeParse(row.answer);

        return scalar.success ? scalar.data.result : row.answer;
      });

      return formatReadResponse(found, request, manyRows, offset, total);
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT request");

      return Response.json(refusal.parse(error), { status: 400 });
    }
  }

  async function answer(request: Request) {
    const url = new URL(request.url);

    if (mode === "caller" && url.href === `${PROJECT_URL}/auth/v1/user`) {
      return Response.json({ id: caller.user });
    }

    try {
      if (url.origin !== PROJECT_URL) {
        throw new Error("The request leaves the project");
      }

      return await answerFromDatabase(request, url);
    } catch (error) {
      unexpected.push(`${request.method} ${url.pathname}: ${String(error)}`);
      throw error;
    }
  }

  const answerInTurn: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const next = turn.then(() => answer(request));
    turn = Promise.allSettled([next]);

    return await next;
  };

  return {
    unexpected,
    seen,
    fetch: answerInTurn,
    settled: () => turn,
    actAs(next: { user: string; claims: string }) {
      caller = next;
    },
  };
}
