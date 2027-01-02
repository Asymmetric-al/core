import { z } from "zod";

import { giveImportRights } from "../issue-2543/import-rights";
import { readRow } from "../issue-2681/postgres-result";
import { createProviderSession } from "../shared/provider-session";
import {
  buildCall,
  idParameters,
  newRowParameters,
  sameRowParameters,
  tenantParameters,
  UNIQUE_VALUES,
} from "./foreign-id-arguments";
import { seedOrganizations } from "./foreign-id-organizations";

import type { Call, Parameter, Routine } from "./foreign-id-arguments";
import type { Organization, TenantTables } from "./foreign-id-organizations";
import type pg from "pg";

export type CallerKind =
  | "staff"
  | "operator"
  | "finance"
  | "donor"
  | "missionary"
  | "anon";

export type Watched = { table: string; column: string | null };

export type Outcome = {
  ok: boolean;
  answer: string;
  returned: string[];
  touched: string[];
  wrote: string[];
};

const parameterRow = z.object({
  name: z.string(),
  type: z.string(),
  optional: z.boolean(),
});

const routineRow = z.object({
  schema: z.string(),
  name: z.string(),
  signature: z.string(),
  operatorCommand: z.boolean(),
  capability: z.string().nullable(),
  parameters: z.array(parameterRow),
});

const catalogRow = routineRow.extend({
  authenticated: z.boolean(),
  anon: z.boolean(),
  serviceOnly: z.boolean(),
});

const digests = z.object({ digests: z.array(z.string()) });
const counters = z.object({ counters: z.array(z.string()) });
const counterTotal = z.object({ total: z.string() });
const texts = z.object({ text: z.string().nullable() });

export type SweptRoutine = z.infer<typeof routineRow>;

export async function executableCatalog(db: pg.Client) {
  const { rows } = await db.query(
    `SELECT n.nspname AS schema, p.proname AS name,
            n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' AS signature,
            EXISTS (SELECT FROM pg_catalog.pg_proc AS command
                     WHERE command.pronamespace = 'tenant_guard'::regnamespace
                       AND command.proname = p.proname
                       AND command.prosrc LIKE '%begin_eve_operator_command%') AS "operatorCommand",
            (SELECT substring(command.prosrc FROM 'begin_human_command\\(\\w+, *.([a-z_.]+)')
               FROM pg_catalog.pg_proc AS command
              WHERE command.pronamespace = 'tenant_guard'::regnamespace
                AND command.proname = p.proname
              ORDER BY 1 LIMIT 1) AS capability,
            (pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
              AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS authenticated,
            (pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
              AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')) AS anon,
            (pg_catalog.has_schema_privilege('service_role', n.oid, 'USAGE')
              AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
              AND p.prorettype <> 'trigger'::regtype
              AND NOT (pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
                AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
              AND NOT (pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
                AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))) AS "serviceOnly",
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'name', p.proargnames[i],
                        'type', pg_catalog.format_type(p.proargtypes[i - 1], NULL),
                        'optional', i > p.pronargs - p.pronargdefaults) ORDER BY i)
                        FROM generate_series(1, p.pronargs) AS i), '[]') AS parameters
       FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prokind = 'f'
        AND (
          (pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
            AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
          OR (pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
            AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))
          OR (pg_catalog.has_schema_privilege('service_role', n.oid, 'USAGE')
            AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
            AND p.prorettype <> 'trigger'::regtype)
        )
      ORDER BY n.nspname COLLATE "C", p.proname COLLATE "C", p.oid`,
  );

  const parsed = z.array(catalogRow).parse(rows);

  const toSwept = ({
    schema,
    name,
    signature,
    operatorCommand,
    capability,
    parameters,
  }: z.infer<typeof catalogRow>): SweptRoutine => ({
    schema,
    name,
    signature,
    operatorCommand,
    capability,
    parameters,
  });

  return {
    signedIn: parsed.filter((row) => row.authenticated).map(toSwept),
    anonymous: parsed.filter((row) => row.anon).map(toSwept),
    serviceOnly: parsed
      .filter((row) => row.serviceOnly)
      .map(({ schema, name, signature, parameters }) => ({
        schema,
        name,
        signature,
        parameters,
      })),
  };
}

export async function executableBy(
  db: pg.Client,
  role: "authenticated" | "anon",
) {
  const catalog = await executableCatalog(db);

  return role === "authenticated" ? catalog.signedIn : catalog.anonymous;
}

const rowsOf = ({ table, column }: Watched, organization: Organization) =>
  `FROM ${table} AS x WHERE ${column === null ? "true" : `x.${column} = '${organization.side.tenant}'`}`;

async function valuesOf(
  db: pg.Client,
  tables: TenantTables,
  organization: Organization,
) {
  const { rows } = await db.query(
    [...tables.keys()]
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
      .flatMap(({ text }) => text?.match(UNIQUE_VALUES) ?? []),
  );
}

export async function openSweep(db: pg.Client) {
  const { tables, organizations } = await seedOrganizations(db);

  for (const { staff, side } of Object.values(organizations)) {
    await giveImportRights(db, staff.user, side.tenant);
  }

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

  const held = {
    north: await valuesOf(db, tables, organizations.north),
    south: await valuesOf(db, tables, organizations.south),
  };

  const onlyIn = (own: Set<string>, other: Set<string>) =>
    [...own].filter((value) => !other.has(value));

  const { rows: oids } = await db.query(
    "SELECT name::regclass::oid::text AS text FROM unnest($1::text[]) WITH ORDINALITY AS list (name, place) ORDER BY place",
    [watched.map(({ table }) => table)],
  );

  const { rows: financeOnly } = await db.query(
    `SELECT unnest(authz.assignment_capabilities($1)) AS text
     EXCEPT SELECT unnest(authz.assignment_capabilities($2))`,
    [
      organizations.north.finance.assignment,
      organizations.north.staff.assignment,
    ],
  );

  return {
    db,
    organizations,
    financeOnly: new Set(
      z
        .array(texts)
        .parse(financeOnly)
        .map(({ text }) => text),
    ),
    watched,
    watchedOids: z
      .array(texts)
      .parse(oids)
      .map(({ text }) => text),
    seeded: new Set([...held.north, ...held.south]),
    values: new Map([
      [organizations.north, onlyIn(held.north, held.south)],
      [organizations.south, onlyIn(held.south, held.north)],
    ]),
    baseFingerprints: new Map<Organization, Map<string, string>>(),
    watchedTempReady: false,
  };
}

export type Sweep = Awaited<ReturnType<typeof openSweep>>;

export async function ensureWatchedTempTable(sweep: Sweep) {
  if (sweep.watchedTempReady) {
    return;
  }

  await sweep.db.query(
    `CREATE TEMP TABLE IF NOT EXISTS _sweep_watched (
       place integer PRIMARY KEY,
       oid oid NOT NULL
     ) ON COMMIT DROP`,
  );
  await sweep.db.query("TRUNCATE TABLE pg_temp._sweep_watched");
  await sweep.db.query(
    `INSERT INTO pg_temp._sweep_watched (place, oid)
     SELECT place::integer, watched
       FROM unnest($1::oid[]) WITH ORDINALITY AS list (watched, place)`,
    [sweep.watchedOids],
  );
  await sweep.db.query(
    `DO $$
     DECLARE
       v_schema text;
     BEGIN
       SELECT nspname INTO v_schema FROM pg_catalog.pg_namespace WHERE oid = pg_catalog.pg_my_temp_schema();
       IF v_schema IS NOT NULL THEN
         EXECUTE format('GRANT USAGE ON SCHEMA %I TO PUBLIC', v_schema);
         EXECUTE format('GRANT SELECT ON TABLE %I._sweep_watched TO PUBLIC', v_schema);
       END IF;
     END $$`,
  );
  sweep.watchedTempReady = true;
}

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

const nextTo = (value: string) =>
  `${value.slice(0, -1)}${(Number.parseInt(value.slice(-1), 16) ^ 1).toString(16)}`;

export function ghostOf(organization: Organization): Organization {
  const { marker, side, rows, staff, operator, finance, donor, missionary } =
    organization;

  const ghostMarker = `${marker.slice(0, -1)}x`;

  const ghostText = (text: string) =>
    text
      .replaceAll(/[0-9a-f]{12,}/g, nextTo)
      .replaceAll(marker, ghostMarker)
      .replaceAll(marker.toLowerCase(), ghostMarker.toLowerCase());

  const ghostPerson = ({ user, assignment }: Organization["staff"]) => ({
    user: ghostText(user),
    assignment: ghostText(assignment),
  });

  return {
    ...organization,
    marker: ghostMarker,
    side: { ...side, tenant: ghostText(side.tenant) },
    staff: ghostPerson(staff),
    operator: ghostPerson(operator),
    finance: ghostPerson(finance),
    donor: ghostPerson(donor),
    missionary: ghostPerson(missionary),
    rows: new Map(
      [...rows].map(([name, row]) => [
        name,
        readRow(JSON.parse(ghostText(JSON.stringify(row)))),
      ]),
    ),
  };
}

export const uniqueValuesOf = ({ rows }: Organization) =>
  JSON.stringify([...rows.values()]).match(UNIQUE_VALUES) ?? [];

export async function readCounterTotal({ db }: Sweep) {
  const { rows } = await db.query({
    name: "sweep_counter_total",
    text: `SELECT COALESCE(SUM(
              pg_stat_get_xact_tuples_inserted(oid)
              + pg_stat_get_xact_tuples_updated(oid)
              + pg_stat_get_xact_tuples_deleted(oid)
            ), 0)::text AS total
       FROM pg_temp._sweep_watched`,
  });

  return counterTotal.parse(rows[0]).total;
}

export async function readCounters({ db }: Sweep) {
  const { rows } = await db.query({
    name: "sweep_counters",
    text: `SELECT array_agg((pg_stat_get_xact_tuples_inserted(oid)
                     + pg_stat_get_xact_tuples_updated(oid)
                     + pg_stat_get_xact_tuples_deleted(oid))::text ORDER BY place) AS counters
       FROM pg_temp._sweep_watched`,
  });

  return counters.parse(rows[0]).counters;
}

type Caller = {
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
    kind === "donor" || kind === "missionary" ? undefined : own.side.tenant,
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
      text: `answered ${rows.length} ${z
        .array(texts)
        .parse(rows)
        .map(({ text }) => text ?? "nothing")
        .join("\n")}`,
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
      text: ["refused", code, message, detail, hint].filter(Boolean).join(" "),
    };
  }
}

const TIMES =
  /\d{4}-\d\d-\d\d[t ]\d\d:\d\d:\d\d(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?/g;

const FRESH_TOKENS = /("(?:selector|verifier)": ")[^"]+|(asym-verify=)[\w-]+/g;

function comparable(answer: string, passed: string[], seeded: Set<string>) {
  let text = answer.toLowerCase().replaceAll(TIMES, "<time>");

  for (const value of passed) {
    text = text.replaceAll(value, "<arg>");
  }

  return text
    .replaceAll(FRESH_TOKENS, "$1$2<token>")
    .replaceAll(UNIQUE_VALUES, (value) =>
      seeded.has(value) ? value : "<new>",
    );
}

const wherePassed = (value: string) =>
  /^\d+$/.test(value)
    ? new RegExp(`(?<![\\w-])${value}(?![\\w-])`, "g")
    : value;

export function marksIn(
  answer: string,
  passed: string[],
  { marker, cents, year }: Organization,
  values: string[],
) {
  let text = answer.toLowerCase();

  for (const value of passed) {
    text = text.replaceAll(wherePassed(value), "");
  }

  const thousands = Math.trunc(cents / 1000);

  const figures = new RegExp(
    `(?<![\\w.-])(?:${thousands}\\d(?:\\d\\d|\\.\\d\\d)(?![\\w-])|${year}(?!\\w))`,
    "g",
  );

  return [
    ...[marker.toLowerCase(), ...values].filter((mark) => text.includes(mark)),
    ...(text.match(figures) ?? []),
  ];
}

type Run = (
  routine: Routine,
  organizationOf: (parameter: Parameter) => Organization,
) => Promise<Outcome>;

export async function withCaller(
  sweep: Sweep,
  caller: Caller,
  organization: Organization,
  sweepCalls: (run: Run) => Promise<void>,
) {
  const { db, watched, seeded } = sweep;
  const values = sweep.values.get(organization) ?? [];
  await ensureWatchedTempTable(sweep);

  let base = sweep.baseFingerprints.get(organization);

  if (!base) {
    base = await fingerprint(sweep, watched, organization);
    sweep.baseFingerprints.set(organization, base);
  }

  await db.query("SAVEPOINT caller");

  try {
    await db.query("SET LOCAL statement_timeout = '10s'");
    await db.query("SET LOCAL track_counts = on");
    await db.query("SET LOCAL jit = off");

    const beforeBecome = await readCounters(sweep);
    await become(sweep, caller);
    await db.query("RESET ROLE");

    const afterBecome = await readCounters(sweep);

    const becameChanged = watched.filter(
      (_, index) => afterBecome[index] !== beforeBecome[index],
    );

    const before = new Map(base);

    if (becameChanged.length > 0) {
      for (const [table, digest] of await fingerprint(
        sweep,
        becameChanged,
        organization,
      )) {
        before.set(table, digest);
      }
    }

    let seen = afterBecome;
    let seenTotal = await readCounterTotal(sweep);

    await db.query(
      caller.kind === "anon"
        ? "SET LOCAL ROLE anon"
        : "SET LOCAL ROLE authenticated",
    );
    await db.query("SAVEPOINT call");

    await sweepCalls(async (routine, organizationOf) => {
      const call = buildCall(routine, caller.own, organizationOf);

      const passed = [
        ...new Set(
          [...call.passed, caller.claimed.side.tenant].map((value) =>
            value.toLowerCase(),
          ),
        ),
      ]
        .filter((value) => value !== "")
        .sort((left, right) => right.length - left.length);

      const { ok, text } = await answerOf(db, routine, call);
      const touched: string[] = [];
      const wrote: string[] = [];

      if (ok) {
        const total = await readCounterTotal(sweep);

        if (total !== seenTotal) {
          const now = await readCounters(sweep);

          const changed = watched.filter(
            (_, index) => now[index] !== seen[index],
          );

          seen = now;
          seenTotal = total;

          if (changed.length > 0) {
            await db.query("RESET ROLE");
            touched.push(...changed.map(({ table }) => table));

            for (const [table, digest] of await fingerprint(
              sweep,
              changed,
              organization,
            )) {
              if (before.get(table) !== digest) {
                wrote.push(table);
              }
            }
          }
        }
      }

      await db.query("ROLLBACK TO SAVEPOINT call");

      if (!ok) {
        const afterTotal = await readCounterTotal(sweep);

        if (afterTotal !== seenTotal) {
          seen = await readCounters(sweep);
          seenTotal = afterTotal;
        }
      }

      return {
        ok,
        answer: comparable(text, passed, seeded),
        returned: marksIn(text, passed, organization, values),
        touched,
        wrote,
      };
    });
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT caller");
  }
}

export type ForeignCall = {
  label: string;
  isForeign: (parameter: Parameter) => boolean;
};

const namesOf = (parameters: Parameter[]) =>
  new Set(parameters.map(({ name }) => name));

export function foreignCalls(routine: Routine): ForeignCall[] {
  const ids = idParameters(routine);
  const tenants = namesOf(tenantParameters(routine));
  const newRows = namesOf(newRowParameters(routine));

  const only = (parameters: Parameter[]): ForeignCall => {
    const names = namesOf(parameters);

    return {
      label: `only ${[...names].join(" and ")} foreign`,
      isForeign: ({ name }) => names.has(name),
    };
  };

  return [
    {
      label: "every ID foreign",
      isForeign: ({ name }) => !tenants.has(name),
    },
    ...(newRows.size > 0 && newRows.size < ids.length
      ? [
          {
            label: "every ID of an existing row foreign",
            isForeign: ({ name }: Parameter) =>
              !tenants.has(name) && !newRows.has(name),
          },
        ]
      : []),
    ...(tenants.size > 0
      ? [
          {
            label: "the organization and every ID foreign",
            isForeign: () => true,
          },
        ]
      : []),
    ...(ids.length > 1 ? ids.map((id) => only([id])) : []),
    ...sameRowParameters(routine)
      .filter((parameters) => parameters.length < ids.length)
      .map(only),
  ];
}
