import { z } from "zod";

import { createProviderSession } from "../shared/provider-session";
import {
  buildCall,
  idParameters,
  tenantParameters,
  UUIDS,
} from "./foreign-id-arguments";
import { seedOrganizations } from "./foreign-id-organizations";

import type { Call, Parameter, Routine } from "./foreign-id-arguments";
import type { Organization } from "./foreign-id-organizations";
import type pg from "pg";

export type CallerKind = "staff" | "operator" | "donor" | "missionary" | "anon";

type Watched = { table: string; column: string | null };

type Outcome = {
  routine: Routine;
  returned: string[];
  repeated: boolean;
  wrote: string[];
  ok: boolean;
  problem: string;
};

const routineRow = z.object({
  schema: z.string(),
  name: z.string(),
  signature: z.string(),
  operatorCommand: z.boolean(),
  parameters: z.array(
    z.object({ name: z.string(), type: z.string(), optional: z.boolean() }),
  ),
});

const digests = z.object({ digests: z.array(z.string()) });
const counters = z.object({ counters: z.array(z.string()) });
const texts = z.object({ text: z.string().nullable() });

export type SweptRoutine = z.infer<typeof routineRow>;

export async function executableBy(
  db: pg.Client,
  role: "authenticated" | "anon",
) {
  const { rows } = await db.query(
    `SELECT n.nspname AS schema, p.proname AS name,
            n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS signature,
            EXISTS (SELECT FROM pg_catalog.pg_proc AS command
                     WHERE command.pronamespace = 'tenant_guard'::regnamespace
                       AND command.proname = p.proname
                       AND command.prosrc LIKE '%begin_eve_operator_command%') AS "operatorCommand",
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'name', p.proargnames[i],
                        'type', pg_catalog.format_type(p.proargtypes[i - 1], NULL),
                        'optional', i > p.pronargs - p.pronargdefaults) ORDER BY i)
                        FROM generate_series(1, p.pronargs) AS i), '[]') AS parameters
       FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      WHERE pg_catalog.has_schema_privilege($1, n.oid, 'USAGE')
        AND pg_catalog.has_function_privilege($1, p.oid, 'EXECUTE')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prokind = 'f'
      ORDER BY n.nspname COLLATE "C", p.proname COLLATE "C", p.oid`,
    [role],
  );

  return z.array(routineRow).parse(rows);
}

export async function openSweep(db: pg.Client) {
  const { tables, organizations } = await seedOrganizations(db);

  const { rows: untenanted } = await db.query(
    `SELECT n.nspname || '.' || c.relname AS text
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND NOT c.relispartition
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_attribute AS t
                         WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
      ORDER BY 1`,
  );

  const watched: Watched[] = [
    ...[...tables.keys()].map((table) => ({ table, column: "tenant_id" })),
    ...z
      .array(texts)
      .parse(untenanted)
      .map(({ text }) => ({
        table: text ?? "",
        column: text === "public.tenants" ? "id" : null,
      })),
  ];

  return { db, tables, organizations, watched };
}

export type Sweep = Awaited<ReturnType<typeof openSweep>>;

const rowsOf = ({ table, column }: Watched, organization: Organization) =>
  `FROM ${table} AS x WHERE ${column === null ? "true" : `x.${column} = '${organization.side.tenant}'`}`;

export async function fingerprint(
  { db }: Sweep,
  watched: Watched[],
  organization: Organization,
) {
  const { rows } = await db.query(
    `SELECT ARRAY[${watched
      .map(
        (entry) =>
          `(SELECT COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text COLLATE "C")), '') ${rowsOf(entry, organization)})`,
      )
      .join(", ")}] AS digests`,
  );

  return new Map(
    digests
      .parse(rows[0])
      .digests.map((digest, index) => [watched[index]?.table ?? "", digest]),
  );
}

async function rowIds(sweep: Sweep, organization: Organization) {
  const { rows } = await sweep.db.query(
    [...sweep.tables.keys()]
      .map(
        (table) =>
          `SELECT x::text AS text ${rowsOf({ table, column: "tenant_id" }, organization)}`,
      )
      .join(" UNION ALL "),
  );

  return new Set(
    z
      .array(texts)
      .parse(rows)
      .flatMap(({ text }) => text?.match(UUIDS) ?? []),
  );
}

export async function onlyIn(
  sweep: Sweep,
  organization: Organization,
  other: Organization,
) {
  const shared = await rowIds(sweep, other);

  return [...(await rowIds(sweep, organization))].filter(
    (id) => !shared.has(id),
  );
}

async function readCounters({ db, watched }: Sweep) {
  const { rows } = await db.query(
    `SELECT array_agg((pg_stat_get_xact_tuples_inserted(name::regclass)
                     + pg_stat_get_xact_tuples_updated(name::regclass)
                     + pg_stat_get_xact_tuples_deleted(name::regclass))::text ORDER BY place) AS counters
       FROM unnest($1::text[]) WITH ORDINALITY AS watched (name, place)`,
    [watched.map(({ table }) => table)],
  );

  return counters.parse(rows[0]).counters;
}

export type Caller = {
  kind: CallerKind;
  own: Organization;
  claimed: Organization;
};

export async function claimsOf(
  db: pg.Client,
  kind: Exclude<CallerKind, "anon">,
  own: Organization,
) {
  const { user } = own[kind];

  const session = await createProviderSession(
    db,
    user,
    kind === "staff" || kind === "operator" ? own.side.tenant : undefined,
  );

  return JSON.stringify({
    session_id: session,
    sub: user,
    role: "authenticated",
    aal: kind === "operator" ? "aal2" : "aal1",
  });
}

async function become({ db }: Sweep, { kind, own, claimed }: Caller) {
  if (kind === "anon") {
    await db.query(
      `SELECT set_config('request.jwt.claims', '{"role":"anon"}', true),
              set_config('request.jwt.claim.sub', '', true),
              set_config('request.headers', $1, true),
              set_config('app.current_tenant_id', '', true)`,
      [JSON.stringify({ "x-asym-tenant": claimed.side.tenant })],
    );
    await db.query("SET LOCAL ROLE anon");

    return;
  }

  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [
      await claimsOf(db, kind, own),
      JSON.stringify({
        "x-asym-tenant": claimed.side.tenant,
        "x-asym-assignment": own[kind].assignment,
      }),
    ],
  );
  await db.query("SET LOCAL ROLE authenticated");
}

async function answerOf(db: pg.Client, routine: Routine, call: Call) {
  try {
    const { rows } = await db.query(
      `SELECT to_jsonb(answer)::text AS text
         FROM ${routine.schema}."${routine.name}"(${call.arguments}) AS answer`,
      call.values,
    );

    return {
      ok: true,
      problem: "",
      text: z
        .array(texts)
        .parse(rows)
        .map(({ text }) => text ?? "")
        .join("\n"),
    };
  } catch (error) {
    const { code, message, detail, hint } = z
      .object({
        code: z.string().optional(),
        message: z.string(),
        detail: z.string().optional(),
        hint: z.string().optional(),
      })
      .parse(error);

    return {
      ok: false,
      problem: `${code ?? ""} ${message}`,
      text: [message, detail, hint].join("\n"),
    };
  }
}

export type Watching = { organization: Organization; ids: string[] };

export function marksIn(
  answer: string,
  { organization, ids }: Watching,
  passed: Set<string>,
) {
  const marks = [
    organization.marker.toLowerCase(),
    String(organization.cents),
    (organization.cents / 100).toFixed(2),
    ...ids.filter((id) => !passed.has(id)),
  ];

  let text = answer.toLowerCase();

  for (const value of passed) {
    text = value === "" ? text : text.replaceAll(value, "");
  }

  return marks.filter((mark) => text.includes(mark));
}

export async function withCaller(
  sweep: Sweep,
  caller: Caller,
  watching: Watching,
  sweepCalls: (
    run: (
      routine: Routine,
      organizationOf: (parameter: Parameter) => Organization,
    ) => Promise<Outcome>,
  ) => Promise<void>,
) {
  const { db, watched } = sweep;
  const { organization, ids } = watching;
  await db.query("SAVEPOINT caller");

  try {
    await db.query("SET LOCAL statement_timeout = '10s'");
    await db.query("SET LOCAL track_counts = on");
    await become(sweep, { ...caller });
    await db.query("RESET ROLE");
    const before = await fingerprint(sweep, watched, organization);
    let seen = await readCounters(sweep);

    await db.query(
      caller.kind === "anon"
        ? "SET LOCAL ROLE anon"
        : "SET LOCAL ROLE authenticated",
    );

    await sweepCalls(async (routine, organizationOf) => {
      const call = buildCall(routine, caller.own, organizationOf);

      const passed = new Set(
        [...call.passed, caller.claimed.side.tenant].map((value) =>
          value.toLowerCase(),
        ),
      );

      await db.query("SAVEPOINT call");
      const answer = await answerOf(db, routine, call);
      const wrote: string[] = [];

      if (answer.ok) {
        await db.query("RESET ROLE");
        const now = await readCounters(sweep);

        const touched = watched.filter(
          (_, index) => now[index] !== seen[index],
        );

        seen = now;

        if (touched.length > 0) {
          for (const [table, digest] of await fingerprint(
            sweep,
            touched,
            organization,
          )) {
            if (before.get(table) !== digest) {
              wrote.push(table);
            }
          }
        }
      }

      await db.query("ROLLBACK TO SAVEPOINT call");

      return {
        routine,
        ok: answer.ok,
        problem: answer.problem,
        repeated: ids.some(
          (id) => passed.has(id) && answer.text.toLowerCase().includes(id),
        ),
        returned: marksIn(answer.text, watching, passed),
        wrote,
      };
    });
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT caller");
  }
}

export function foreignCalls(
  routine: Routine,
  own: Organization,
  foreign: Organization,
): [string, (parameter: Parameter) => Organization][] {
  const ids = idParameters(routine);
  const tenants = new Set(tenantParameters(routine).map(({ name }) => name));

  const calls: [string, (parameter: Parameter) => Organization][] = [
    [
      "every ID foreign",
      (parameter) => (tenants.has(parameter.name) ? own : foreign),
    ],
  ];

  if (tenants.size > 0) {
    calls.push(["the organization and every ID foreign", () => foreign]);
  }

  if (ids.length > 1) {
    for (const { name } of ids) {
      calls.push([
        `only ${name} foreign`,
        (parameter) => (parameter.name === name ? foreign : own),
      ]);
    }
  }

  return calls;
}
