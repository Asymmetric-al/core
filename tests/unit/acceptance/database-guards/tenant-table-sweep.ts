import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import { readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  person,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { seedOrganizations } from "./foreign-id-organizations";

import type { Organization } from "./foreign-id-organizations";
import type { Client } from "pg";

const ownPerson = new Map([
  [
    "authz.memberships",
    "A person can list their own assignments in every organization.",
  ],
  [
    "public.profiles",
    "A person's one profile follows their login across organizations.",
  ],
]);

const positive = new Map(
  Object.entries({
    staff: [
      "public.donors",
      "public.profiles",
      "authz.memberships",
      "public.missionaries",
      "public.account_claim_requests",
    ],
    donor: [
      "public.account_links",
      "public.donors",
      "public.donor_feed_preferences",
      "authz.memberships",
    ],
    missionary: ["public.missionaries", "authz.memberships"],
    visitor: ["public.profiles"],
    entered: ["public.workflow_work_claims", "public.parties"],
  }),
);

async function callersFor(
  db: Client,
  direction: string,
  own: Organization,
  other: Organization,
) {
  const tenant = own.side.tenant;
  const foreign = other.side.tenant;
  const visitor = await person(db, own.side, {});
  const callers = [];

  for (const kind of ["staff", "donor", "missionary", "visitor"] as const) {
    const { user, assignment } =
      kind === "visitor"
        ? { user: visitor.user, assignment: randomUUID() }
        : own[kind];

    if (kind === "visitor") {
      await db.query(
        "UPDATE public.profiles SET tenant_id = $2 WHERE user_id = $1",
        [user, tenant],
      );
    }

    await db.query(
      "UPDATE auth.users SET raw_app_meta_data = jsonb_build_object('tenant_id', $2::uuid) WHERE id = $1",
      [user, tenant],
    );

    const context = outcomeOf(
      await asCaller(
        db,
        { user, tenant, assignment },
        `SELECT jsonb_build_object(
        'claims', current_setting('request.jwt.claims'),
        'headers', current_setting('request.headers'),
        'subject', auth.uid(),
        'tenant', authz.current_tenant_id(),
        'membership', EXISTS (SELECT FROM public.current_user_memberships($1)),
        'other', EXISTS (SELECT FROM public.current_user_memberships($2)),
        'staff', authz.has_staff_membership($1, NULL),
        'otherStaff', authz.has_staff_membership($2, NULL)
      ) AS r`,
        [tenant, foreign],
      ),
    );

    if (
      context.subject !== user ||
      context.tenant !== (kind === "visitor" ? null : tenant) ||
      context.membership !== (kind !== "visitor") ||
      context.staff !== (kind === "staff") ||
      context.other !== false ||
      context.otherStaff !== false
    ) {
      throw new Error(`${direction} ${kind} has the wrong membership context`);
    }

    const { rows } = await db.query(
      `SELECT jsonb_strip_nulls(jsonb_build_object(
         'user', p.user_id, 'profile', p.id, 'assignment', m.id, 'party', l.party_id,
         'donor', d.id, 'worker', w.id)) AS ids
       FROM public.profiles p
       LEFT JOIN authz.memberships m ON m.user_id = p.user_id AND m.tenant_id = p.tenant_id AND m.id = $3
       LEFT JOIN public.account_links l ON l.user_id = p.user_id AND l.tenant_id = p.tenant_id
       LEFT JOIN public.donors d ON d.party_id = l.party_id AND d.tenant_id = p.tenant_id
       LEFT JOIN public.missionaries w ON w.party_id = l.party_id AND w.tenant_id = p.tenant_id
       WHERE p.user_id = $1 AND p.tenant_id = $2
         AND ($4 <> 'visitor' OR NOT EXISTS (SELECT FROM authz.memberships WHERE user_id = $1))`,
      [user, tenant, assignment, kind],
    );

    const { ids } = z
      .object({ ids: z.record(z.string(), z.string()) })
      .parse(rows[0]);

    if (
      ids.user !== user ||
      !ids.profile ||
      (kind !== "visitor" && ids.assignment !== assignment) ||
      (kind === "donor" && !(ids.party && ids.donor)) ||
      (kind === "missionary" && !(ids.party && ids.worker))
    ) {
      throw new Error(`${direction} ${kind} has no linked row`);
    }

    callers.push({
      direction,
      tenant,
      foreign,
      kind,
      user,
      ids,
      sub: user,
      claims: readText(context.claims),
      headers: readText(context.headers),
      dbRole: "authenticated",
    });
  }

  for (const kind of ["anon", "entered", "unentered"]) {
    const dbRole = kind === "anon" ? "anon" : "tenant_guard";

    callers.push({
      direction,
      tenant,
      foreign,
      kind,
      dbRole,
      user: null,
      sub: "",
      ids: {},
      claims: kind === "anon" ? JSON.stringify({ role: "anon" }) : "",
      headers:
        kind === "anon" ? JSON.stringify({ "x-asym-tenant": tenant }) : "",
    });
  }

  return callers;
}

export async function requireDisposable(db: Client) {
  const { rows } = await db.query("SELECT platform.environment_kind() AS kind");
  z.object({ kind: z.literal("disposable") }).parse(rows[0]);
}

export async function prepareTableSweep(db: Client) {
  await requireDisposable(db);
  await db.query(
    readFileSync(new URL("tenant-table-sweep.sql", import.meta.url), "utf-8"),
  );

  const {
    organizations: { north, south },
  } = await seedOrganizations(db);

  const missing = [...north.unfilled, ...south.unfilled];

  if (missing.length) {
    throw new Error(missing.join("\n"));
  }

  await role(db, null);
  const tenants = [north.side.tenant, south.side.tenant];

  const callers = [
    ...(await callersFor(db, "north", north, south)),
    ...(await callersFor(db, "south", south, north)),
  ];

  await db.query(
    "INSERT INTO private.crm_donor_giving_pending (tenant_id) SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING",
    [tenants],
  );

  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `INSERT INTO public.donor_feed_preferences (tenant_id, donor_id)
     SELECT d.tenant_id, d.id FROM public.donors d
     JOIN public.account_links l ON l.tenant_id = d.tenant_id AND l.party_id = d.party_id
     WHERE l.user_id = ANY($1) ON CONFLICT DO NOTHING`,
    [[north.donor.user, south.donor.user]],
  );

  return { tenants, callers };
}

export type TableSweep = Awaited<ReturnType<typeof prepareTableSweep>>;

const result = z.object({
  direction: z.string(),
  profile: z.string(),
  kind: z.string(),
  variant: z.string(),
  own: z.number(),
  personal: z.number(),
  errors: z.array(z.string()),
});

export async function checkTableIsolation(
  db: Client,
  sweep: TableSweep,
  only?: string,
) {
  const { rows } = await db.query(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE c.relkind IN ('r','p') AND n.nspname IN ('public','private','authz','platform')
      ORDER BY 1`,
  );

  const tables = z.array(z.object({ name: z.string() })).parse(rows);
  const problems: string[] = [];
  const closed: string[] = [];
  const unusedExceptions = new Set(ownPerson.keys());
  let named = 0;

  const required = sweep.callers.flatMap(({ direction, kind }) =>
    ["catalog", "wide"].map((profile) => `${direction} ${profile} ${kind}`),
  );

  if (!only) {
    for (const expected of new Set([...positive.values()].flat())) {
      if (!tables.some(({ name }) => name === expected)) {
        problems.push(`${expected} missing positive control`);
      }
    }
  }

  for (const { name } of tables) {
    if (only && name !== only) {
      continue;
    }

    await db.query("SAVEPOINT tenant_table");

    try {
      const answer = await db.query(
        "SELECT * FROM pg_temp.check_tenant_table($1, $2, $3)",
        [name, JSON.stringify(sweep.callers), ownPerson.has(name)],
      );

      const cells = z.array(result).parse(answer.rows);
      const regular = cells.filter(({ variant }) => !variant);

      named += cells.length - regular.length;

      const reached = new Set(
        regular.map(
          ({ direction, profile, kind }) => `${direction} ${profile} ${kind}`,
        ),
      );

      for (const expected of required) {
        if (!reached.has(expected)) {
          problems.push(`${name} missing ${expected}`);
        }
      }

      if (
        !regular.some(({ profile, own }) => profile === "catalog" && own > 0)
      ) {
        closed.push(name);
      }

      for (const {
        direction,
        profile,
        kind,
        variant,
        own,
        personal,
        errors,
      } of cells) {
        const label = `${name} ${direction} ${profile} ${kind}`;

        if (!variant && positive.get(kind)?.includes(name) && !own) {
          problems.push(`${label} cannot see own row`);
        }

        if (
          name === "public.account_claim_requests" &&
          kind === "donor" &&
          own
        ) {
          problems.push(`${label} can read a claim directly`);
        }

        if (personal > 0) {
          unusedExceptions.delete(name);
        }

        for (const error of errors) {
          problems.push(`${label} ${error} ${variant}`.trim());
        }
      }
    } catch (error) {
      throw new Error(`Could not check ${name}`, { cause: error });
    } finally {
      await db.query("ROLLBACK TO tenant_table; RELEASE tenant_table");
    }
  }

  return {
    tables: tables.length,
    problems,
    closed,
    named,
    unusedExceptions: [...unusedExceptions],
  };
}
