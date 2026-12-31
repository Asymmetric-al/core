import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import { readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  person,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { seedOrganizations } from "./foreign-id-organizations";
import { tableCatalog } from "./tenant-table-catalog";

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

const unprovenReads = new Map<string, string>();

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
      "public.donor_feed_preferences",
      "authz.memberships",
    ],
    missionary: ["public.missionaries", "authz.memberships"],
    visitor: ["public.profiles"],
    operator: ["public.eve_model_policies", "authz.memberships"],
    "operator-only": ["public.profiles"],
    entered: ["public.workflow_work_claims", "public.parties"],
    "entered-user": ["private.hidden_guide_invitations", "public.staged_gifts"],
    "entered-missionary": [
      "private.check_in_drafts",
      "private.check_in_draft_operations",
    ],
  }),
);

const noDirectRead = new Map([
  ["private.check_in_drafts", "entered-user"],
  ["private.check_in_draft_operations", "entered-user"],
  ["public.account_claim_requests", "donor"],
  ["public.donor_pledges", "missionary"],
  ["public.donors", "donor"],
]);

async function staffCallers(db: Client, own: Organization) {
  const { rows } = await db.query(
    "SELECT unnest(enum_range(NULL::authz.staff_role))::text AS title",
  );

  const titles = z
    .array(z.object({ title: z.string() }))
    .nonempty()
    .parse(rows);

  const employees = [];

  for (const { title } of titles) {
    const member = await staff(db, own.side, "finance");

    await db.query(
      "UPDATE authz.memberships SET staff_role = $1 WHERE id = $2 AND NOT is_tenant_admin",
      [title, member.assignment],
    );
    employees.push({ ...member, kind: `staff-${title}`, title });
  }

  return employees;
}

async function callersFor(
  db: Client,
  direction: string,
  own: Organization,
  other: Organization,
) {
  const tenant = own.side.tenant;
  const foreign = other.side.tenant;
  const visitor = await person(db, own.side, {});
  const operatorOnly = await person(db, own.side, {});

  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'table sweep', 'operator without an assignment')",
    [operatorOnly.user],
  );

  const callers = [];

  const people = [
    ...(["staff", "donor", "missionary", "operator"] as const).map((kind) => ({
      ...own[kind],
      kind,
      title: null,
    })),
    {
      user: visitor.user,
      assignment: randomUUID(),
      kind: "visitor",
      title: null,
    },
    {
      user: operatorOnly.user,
      assignment: randomUUID(),
      kind: "operator-only",
      title: null,
    },
    ...(await staffCallers(db, own)),
  ];

  for (const { user, assignment, kind, title } of people) {
    const member = kind !== "visitor" && kind !== "operator-only";
    const admin = kind === "staff" || kind === "operator";
    const operator = kind === "operator" || kind === "operator-only";

    if (!member || title) {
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
        'admin', coalesce(authz.assignment_is_tenant_admin(), false),
        'title', CASE WHEN $3::authz.staff_role IS NULL THEN true
                  ELSE authz.assignment_is('staff', ARRAY[$3::authz.staff_role]) END,
        'otherStaff', authz.has_staff_membership($2, NULL)
      ) AS r`,
        [tenant, foreign, title],
      ),
    );

    if (
      context.subject !== user ||
      context.tenant !== (member ? tenant : null) ||
      context.membership !== member ||
      context.staff !== (admin || title !== null) ||
      context.admin !== admin ||
      context.title !== true ||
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
         AND ($4::boolean OR NOT EXISTS (SELECT FROM authz.memberships WHERE user_id = $1))`,
      [user, tenant, assignment, member],
    );

    const { ids } = z
      .object({ ids: z.record(z.string(), z.string()) })
      .parse(rows[0]);

    if (
      ids.user !== user ||
      !ids.profile ||
      (member && ids.assignment !== assignment) ||
      (kind === "donor" && !(ids.party && ids.donor)) ||
      (kind === "missionary" && !(ids.party && ids.worker))
    ) {
      throw new Error(`${direction} ${kind} has no linked row`);
    }

    const claims = z
      .record(z.string(), z.string())
      .parse(JSON.parse(readText(context.claims)));

    const actor = {
      direction,
      tenant,
      foreign,
      kind,
      user,
      ids: title ? {} : ids,
      sub: user,
      claims: JSON.stringify({ ...claims, aal: operator ? "aal2" : "aal1" }),
      headers: readText(context.headers),
      dbRole: "authenticated",
      member,
    };

    callers.push(actor);

    if (kind === "missionary") {
      callers.push({
        ...actor,
        kind: "entered-missionary",
        dbRole: "tenant_guard",
      });
    }

    if (
      kind === "staff" ||
      kind === "donor" ||
      kind === "missionary" ||
      kind === "visitor"
    ) {
      const metadata = { tenant_id: foreign };

      callers.push({
        ...actor,
        kind: `${kind}-mismatch`,
        member: false,
        headers: JSON.stringify({
          "x-asym-tenant": foreign,
          "x-asym-assignment":
            other[kind === "visitor" ? "staff" : kind].assignment,
        }),
        claims: JSON.stringify({
          ...claims,
          aal: "aal1",
          app_metadata: metadata,
          user_metadata: metadata,
        }),
      });
    }
  }

  const gift = randomUUID();

  await db.query("SELECT pg_temp.seed_read_controls($1, $2, $3, $4, $5, $6)", [
    tenant,
    own.staff.user,
    own.rows.get("public.donations")?.id,
    gift,
    own.rows.get("public.posts")?.id,
    own.operator.user,
  ]);

  callers.push({
    direction,
    tenant,
    foreign,
    kind: "entered-user",
    dbRole: "tenant_guard",
    user: own.staff.user,
    sub: own.staff.user,
    ids: {},
    member: true,
    gift,
    headers: "",
    claims: JSON.stringify({ sub: own.staff.user, role: "authenticated" }),
  });

  for (const kind of ["anon", "entered", "unentered"]) {
    const dbRole = kind === "anon" ? "anon" : "tenant_guard";
    const headerTenant = kind === "unentered" ? foreign : tenant;

    callers.push({
      direction,
      tenant,
      foreign,
      kind,
      dbRole,
      member: kind === "entered",
      user: null,
      sub: "",
      ids: {},
      claims: kind === "anon" ? JSON.stringify({ role: "anon" }) : "",
      headers:
        kind === "entered"
          ? ""
          : JSON.stringify({ "x-asym-tenant": headerTenant }),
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
    throw new Error(
      `${missing.join("\n")}\nSupply values in foreign-id-organizations.ts. See docs/security/tenant-guard.md#the-tenant-table-sweep.`,
    );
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
  const { tables, problems, unused } = await tableCatalog(db, only);
  const closed: string[] = [];

  const unusedExceptions = new Set([
    ...ownPerson.keys(),
    ...unprovenReads.keys(),
  ]);

  let named = 0;

  const always = new Set([
    "anon",
    "visitor",
    "staff",
    "donor",
    "missionary",
    "entered",
    "unentered",
  ]);

  if (!only) {
    for (const expected of new Set([...positive.values()].flat())) {
      if (!tables.some(({ name }) => name === expected)) {
        problems.push(`${expected} missing positive control`);
      }
    }
  }

  const byKind = new Map(
    sweep.callers.map(({ kind, dbRole }) => [kind, dbRole]),
  );

  for (const { name, granted, readers, roles, enabled } of tables) {
    await db.query("SAVEPOINT tenant_table");

    try {
      const callers = sweep.callers.filter(({ kind, dbRole }) =>
        kind === "entered-missionary"
          ? positive.get(kind)?.includes(name)
          : always.has(kind) || !enabled || roles.has(dbRole),
      );

      const required = callers.flatMap(({ direction, kind }) =>
        ["catalog", "wide"].map((profile) => `${direction} ${profile} ${kind}`),
      );

      const answer = await db.query(
        "SELECT * FROM pg_temp.check_tenant_table($1, $2, $3)",
        [name, JSON.stringify(callers), ownPerson.has(name)],
      );

      const cells = z.array(result).parse(answer.rows);
      const regular = cells.filter(({ variant }) => !variant);

      for (const reader of readers) {
        for (const profile of ["catalog", "wide"]) {
          if (profile === "catalog" && !granted.includes(reader)) {
            continue;
          }

          for (const side of ["north", "south"]) {
            if (
              !regular.some(
                (cell) =>
                  cell.direction === side &&
                  cell.profile === profile &&
                  byKind.get(cell.kind) === reader &&
                  cell.own > 0,
              )
            ) {
              const key = `${name} ${profile} ${reader}`;

              if (unprovenReads.get(key)) {
                unusedExceptions.delete(key);
                continue;
              }

              problems.push(
                `${name} ${side} ${profile} ${reader} has no visible own row. Supply an authorized fixture in foreign-id-organizations.ts or tenant-table-sweep.ts.`,
              );
            }
          }
        }
      }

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

        if (
          !variant &&
          (positive.get(kind)?.includes(name) ||
            (kind.startsWith("staff-") &&
              kind !== "staff-mismatch" &&
              name === "authz.memberships")) &&
          !own
        ) {
          problems.push(`${label} cannot see own row`);
        }

        if (noDirectRead.get(name) === kind && own) {
          problems.push(`${label} can read its own row directly`);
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
    unusedExceptions: [...unusedExceptions, ...unused],
  };
}
