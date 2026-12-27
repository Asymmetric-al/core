import type pg from "pg";

import { readRequiredRow } from "../../../fixtures/pg-results";
import {
  attempt,
  caller,
  eveOrg,
  humanContext,
  unassignedOperator,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";

export const EVE_NAME = "(^|_)eve(_|$)";

const EVE_IDENTIFIER = new RegExp(EVE_NAME, "u");

export type EveCaller = {
  name: string;
  role: "anon" | "authenticated";
  claims: string;
  headers: string;
};

const signedIn = async (
  db: pg.Client,
  name: string,
  who: Caller,
): Promise<EveCaller> => ({
  name,
  role: "authenticated",
  ...(await humanContext(db, who)),
});

export async function eveWorld(db: pg.Client) {
  const tenant = await eveOrg(db, "Tenant users");
  const admin = await caller(db, tenant, "admin");
  const operator = await verifiedOperator(db, tenant);
  const unassigned = await unassignedOperator(db, tenant);

  const member = async (kind: "donor" | "missionary" | "staff") => ({
    ...(await caller(db, tenant, kind)),
    aal: "aal2" as const,
  });

  const signedOut: EveCaller = {
    name: "a signed-out visitor",
    role: "anon",
    claims: JSON.stringify({ role: "anon" }),
    headers: JSON.stringify({ "x-asym-tenant": tenant }),
  };

  const administrator = await signedIn(db, "a tenant administrator, aal2", {
    ...admin,
    aal: "aal2",
  });

  return {
    tenant,
    admin,
    administrator,
    operator,
    admitted: await signedIn(db, "an assigned operator, aal2", operator),
    unassigned: await signedIn(
      db,
      "an operator with no assignment, aal2",
      unassigned,
    ),
    refused: [
      signedOut,
      await signedIn(db, "a donor, aal2", await member("donor")),
      await signedIn(db, "a missionary, aal2", await member("missionary")),
      await signedIn(db, "tenant staff, aal2", await member("staff")),
      await signedIn(db, "a tenant administrator, aal1", {
        ...admin,
        aal: "aal1",
      }),
      administrator,
      await signedIn(db, "an assigned operator with one factor, aal1", {
        ...operator,
        aal: "aal1",
      }),
    ],
  };
}

async function enter(db: pg.Client, who: EveCaller) {
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [who.claims, who.headers],
  );
  await db.query(`SET LOCAL ROLE ${who.role}`);
}

export async function actAs(
  db: pg.Client,
  who: EveCaller,
  sql: string,
  params: unknown[] = [],
): Promise<Answer> {
  await enter(db, who);
  const answer = await attempt(db, sql, params);
  await db.query("RESET ROLE");

  return answer;
}

export async function tryAs(
  db: pg.Client,
  who: EveCaller,
  sql: string,
  params: unknown[] = [],
): Promise<Answer> {
  await db.query("SAVEPOINT eve_try");

  try {
    return await actAs(db, who, sql, params);
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT eve_try");
    await db.query("RELEASE SAVEPOINT eve_try");
  }
}

export async function rowsWritten(db: pg.Client) {
  const written = await db.query<{ name: string; count: string }>(
    `SELECT schemaname || '.' || relname AS name,
            (n_tup_ins + n_tup_upd + n_tup_del)::text AS count
       FROM pg_catalog.pg_stat_xact_all_tables
      WHERE schemaname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')
        AND n_tup_ins + n_tup_upd + n_tup_del > 0
      ORDER BY 1`,
  );

  return Object.fromEntries(
    written.rows.map(({ name, count }) => [name, count]),
  );
}

export type EveCommand = {
  name: string;
  call: string;
  params: (tenant: string) => string[];
};

export async function eveCommands(db: pg.Client): Promise<EveCommand[]> {
  const commands = await db.query<{ name: string; call: string }>(
    `SELECT n.nspname || '.' || p.proname AS name,
            pg_catalog.format('SELECT %I.%I(%s) AS r', n.nspname, p.proname,
              (SELECT pg_catalog.string_agg(
                        CASE WHEN p.proargnames[a.i] = 'p_tenant_id' THEN '$1::uuid'
                             ELSE 'NULL::' || pg_catalog.format_type(a.t, NULL) END,
                        ', ' ORDER BY a.i)
                 FROM pg_catalog.unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(t, i))) AS call
       FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.proname ~ $1
        AND (   (    pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
                 AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
             OR (    pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
                 AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')))
      ORDER BY 1, p.oid`,
    [EVE_NAME],
  );

  return commands.rows.map(({ name, call }) => ({
    name,
    call,
    params: (tenant) => (call.includes("$1") ? [tenant] : []),
  }));
}

type CatalogFunction = {
  name: string;
  schema: string;
  callable: boolean;
  body: string;
};

const withoutComments = (body: string) =>
  body.replaceAll(/\/\*[\s\S]*?\*\//gu, "").replaceAll(/--[^\n]*/gu, "");

const namesEve = (body: string) =>
  (body.match(/\w+/gu) ?? []).some(
    (word) => word !== "eve" && EVE_IDENTIFIER.test(word),
  );

type CatalogView = {
  name: string;
  qualified: string;
  uses: string[];
  open: boolean;
};

async function eveReach(db: pg.Client) {
  const views = (
    await db.query<CatalogView>(
      `SELECT c.relname AS name,
              n.nspname || '.' || c.relname AS qualified,
              ARRAY(
                SELECT coalesce(rn.nspname || '.' || rc.relname, pn.nspname || '.' || p.proname)
                  FROM pg_catalog.pg_rewrite AS w
                  JOIN pg_catalog.pg_depend AS d
                    ON d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass AND d.objid = w.oid
                  LEFT JOIN pg_catalog.pg_class AS rc
                    ON d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND rc.oid = d.refobjid
                  LEFT JOIN pg_catalog.pg_namespace AS rn ON rn.oid = rc.relnamespace
                  LEFT JOIN pg_catalog.pg_proc AS p
                    ON d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND p.oid = d.refobjid
                  LEFT JOIN pg_catalog.pg_namespace AS pn ON pn.oid = p.pronamespace
                 WHERE w.ev_class = c.oid
                   AND coalesce(rc.oid, p.oid) IS NOT NULL
                   AND rc.oid IS DISTINCT FROM c.oid
              ) AS uses,
              EXISTS (
                SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS r(role)
                 WHERE pg_catalog.has_any_column_privilege(r.role, c.oid, 'SELECT, INSERT, UPDATE')
                    OR pg_catalog.has_table_privilege(r.role, c.oid, 'DELETE')
              ) AS open
         FROM pg_catalog.pg_class AS c
         JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('v', 'm')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY 2`,
    )
  ).rows;

  const catalog = (
    await db.query<CatalogFunction>(
      `SELECT p.proname AS name, n.nspname AS schema,
              coalesce(p.prosrc, '') || ' ' || coalesce(pg_catalog.pg_get_function_sqlbody(p.oid), '') AS body,
              (    pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
               AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
           OR (    pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
               AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')) AS callable
         FROM pg_catalog.pg_proc AS p
         JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND p.prorettype <> 'pg_catalog.trigger'::pg_catalog.regtype`,
    )
  ).rows.map((entry) => {
    const body = withoutComments(entry.body);

    return {
      ...entry,
      qualified: `${entry.schema}.${entry.name}`,
      named: EVE_IDENTIFIER.test(entry.name),
      calls: [...body.matchAll(/(\w+)\.(\w+)\s*\(/gu)].map(
        ([, schema, name]) => `${schema}.${name}`,
      ),
      words: new Set(body.match(/\w+/gu)),
      touches: namesEve(body),
    };
  });

  const reached = new Set([
    ...catalog
      .filter(({ named, touches }) => named || touches)
      .map(({ qualified }) => qualified),
    ...views
      .flatMap(({ uses }) => uses)
      .filter((used) => EVE_IDENTIFIER.test(used.replace(/^.*\./u, ""))),
  ]);

  let size = -1;

  while (size !== reached.size) {
    size = reached.size;

    for (const { qualified, uses } of views) {
      if (uses.some((used) => reached.has(used))) {
        reached.add(qualified);
      }
    }

    const readers = views.filter(({ qualified }) => reached.has(qualified));

    for (const { qualified, calls, words } of catalog) {
      if (
        calls.some((called) => reached.has(called)) ||
        readers.some(({ name }) => words.has(name))
      ) {
        reached.add(qualified);
      }
    }
  }

  return {
    functions: catalog.filter(({ qualified }) => reached.has(qualified)),
    views: views.filter(({ qualified }) => reached.has(qualified)),
  };
}

export async function callableEveReach(db: pg.Client) {
  const { functions } = await eveReach(db);

  return functions
    .filter(({ callable }) => callable)
    .map(({ qualified, named }) => ({ name: qualified, named }));
}

export async function viewsOverEve(db: pg.Client) {
  const { views } = await eveReach(db);

  return views
    .filter(({ name }) => !EVE_IDENTIFIER.test(name))
    .map(({ qualified, open }) => ({ name: qualified, open }));
}

export type EveRelation = {
  name: string;
  readable: boolean;
};

export async function eveRelations(db: pg.Client): Promise<EveRelation[]> {
  return (
    await db.query<EveRelation>(
      `SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS name,
              (    pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
               AND pg_catalog.has_any_column_privilege('authenticated', c.oid, 'SELECT')) AS readable
         FROM pg_catalog.pg_class AS c
         JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname ~ $1
        ORDER BY 1`,
      [EVE_NAME],
    )
  ).rows;
}

export async function rowsIn(db: pg.Client, relation: string) {
  return Number(
    readRequiredRow(
      (
        await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM ${relation}`,
        )
      ).rows[0],
    ).count,
  );
}
