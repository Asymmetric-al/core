import { z } from "zod";

import {
  effectivePredicates,
  stripParens,
  TENANT_CONDITION,
  tenantBound,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";

import type { Client } from "pg";

const outside = new Map([
  [
    "public.currency_metadata anon",
    "Currency codes and minor units are global.",
  ],
  [
    "public.currency_metadata authenticated",
    "Signed-in users share the same currency reference.",
  ],
  [
    "private.check_in_draft_period tenant_guard",
    "The guard reads one global retention period with no writer or draft data.",
  ],
  [
    "private.file_kinds tenant_guard",
    "The guard reads the global list of supported file kinds.",
  ],
  [
    "private.ended_payment_policy tenant_guard",
    "The guard reads the common rules for ended payments.",
  ],
  [
    "private.import_review_source tenant_guard",
    "The view reads the staged rows and edits with the guard's own rights, so their row policies apply.",
  ],
  [
    "private.import_mapped_edits tenant_guard",
    "The view reads the edits with the guard's own rights, so their row policies apply.",
  ],
  [
    "private.mail_receiving_sources tenant_guard",
    "The guard reads which mail servers of Resend the release has tested. It names no organization.",
  ],
  [
    "private.field_records_purposes tenant_guard",
    "The guard reads the global list of Field Accounts record kinds and their required capabilities.",
  ],
  [
    "private.field_records_schedules tenant_guard",
    "The guard reads common retention schedules supplied by migrations. Each tenant's choices stay in field_records_choices.",
  ],
]);

const exceptions = new Map([
  [
    "authz.memberships authz memberships select own",
    {
      reason: "A person can list their own assignments across organizations.",
      role: "authenticated",
      using: "(user_id = auth.uid())",
    },
  ],
  [
    "authz.memberships tenant_guard_own_assignments",
    {
      reason:
        "The guard can resolve the signed-in person's assignments before entry.",
      role: "tenant_guard",
      using: "(user_id = ( SELECT tenant_guard.caller_id() AS caller_id))",
    },
  ],
  [
    "public.profiles profiles select own authenticated",
    {
      reason: "The profile belongs to the login across organizations.",
      role: "authenticated",
      using: "(user_id = ( SELECT auth.uid() AS uid))",
    },
  ],
  [
    "public.field_policies field_policies_read",
    {
      reason:
        "An organization can also read global defaults with a null tenant.",
      role: "authenticated",
      using:
        "(((tenant_id IS NULL) OR (tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id))) AND (( SELECT authz.current_tenant_id() AS current_tenant_id) IS NOT NULL))",
    },
  ],
]);

const policy = z.object({
  name: z.string(),
  cmd: z.string(),
  roles: z.array(z.string()),
  readers: z.array(z.string()),
  using: z.string().nullable(),
  check: z.string().nullable(),
});

const relation = z.object({
  name: z.string(),
  swept: z.boolean(),
  enabled: z.boolean(),
  grants: z.array(z.object({ role: z.string(), privilege: z.string() })),
  policies: z.array(policy),
});

function bound(expression: string) {
  return (
    stripParens(expression) === "false" ||
    tenantBound(
      expression
        .replaceAll(
          "tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id)",
          TENANT_CONDITION,
        )
        .replaceAll(
          "tenant_id = tenant_guard.current_tenant_id()",
          TENANT_CONDITION,
        ),
    ) === true
  );
}

export async function tableCatalog(db: Client, only?: string) {
  const { rows } = await db.query(
    `
    WITH readers AS (
      SELECT rolname, oid FROM pg_roles WHERE rolname IN ('anon','authenticated','tenant_guard')
    ), rights AS (
      SELECT privilege_type AS privilege FROM aclexplode(acldefault('r', current_user::regrole::oid))
    ), relations AS (
      SELECT c.oid, c.relnamespace, c.relrowsecurity AS enabled, n.nspname, c.relname,
        format('%I.%I', n.nspname, c.relname) AS name,
        c.relkind IN ('r','p') AND NOT c.relispartition
          AND n.nspname IN ('public','private','authz','platform')
          AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid
                       AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS swept
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    )
    SELECT t.name, t.swept, t.enabled, coalesce(g.grants, '[]') AS grants,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'name', p.policyname, 'cmd', p.cmd, 'using', p.qual, 'check', p.with_check, 'roles', p.roles,
        'readers', ARRAY(SELECT r.rolname FROM readers r WHERE 'public' = ANY(p.roles)
          OR EXISTS (SELECT FROM pg_roles g WHERE g.rolname = ANY(p.roles) AND pg_has_role(r.oid, g.oid, 'USAGE')))))
        FROM pg_policies p WHERE p.schemaname = t.nspname AND p.tablename = t.relname
          AND p.permissive = 'PERMISSIVE' AND p.roles <> ARRAY['service_role']::name[]), '[]') AS policies
    FROM relations t
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('role', r.rolname, 'privilege', privilege)) AS grants
      FROM readers r CROSS JOIN rights
      WHERE (NOT t.swept OR privilege IN ('SELECT', 'TRUNCATE'))
        AND ((t.swept AND privilege = 'TRUNCATE') OR has_schema_privilege(r.oid, t.relnamespace, 'USAGE'))
        AND CASE WHEN privilege IN ('SELECT','INSERT','UPDATE','REFERENCES')
          THEN has_any_column_privilege(r.oid, t.oid, privilege)
          ELSE has_table_privilege(r.oid, t.oid, privilege) END
    ) g
    WHERE (t.swept AND ($1::text IS NULL OR t.name = $1))
      OR (NOT t.swept AND g.grants IS NOT NULL) ORDER BY t.name`,
    [only ?? null],
  );

  const tables = [];
  const problems: string[] = [];
  const unused = new Set([...outside.keys(), ...exceptions.keys()]);

  for (const { name, swept, enabled, grants, policies } of z
    .array(relation)
    .parse(rows)) {
    if (!swept) {
      for (const { role, privilege } of grants) {
        if (privilege !== "SELECT" || !unused.delete(`${name} ${role}`)) {
          problems.push(
            `${name} ${role} ${privilege} outside the sweep. Remove the grant, cover the table or record a reviewed exception with its reason in tenant-table-catalog.ts.`,
          );
        }
      }

      continue;
    }

    const granted: string[] = [];

    for (const { role, privilege } of grants) {
      if (privilege === "TRUNCATE") {
        problems.push(
          `${name} ${role} TRUNCATE bypasses row security. Revoke the grant.`,
        );
      } else if (privilege === "SELECT") {
        granted.push(role);
      }
    }

    const readers = new Set<string>();

    for (const p of policies) {
      if (
        ["ALL", "SELECT"].includes(p.cmd) &&
        stripParens(p.using ?? "true") !== "false"
      ) {
        for (const role of p.readers) {
          readers.add(role);
        }
      }

      if (
        z
          .array(z.string())
          .nonempty()
          .parse(effectivePredicates(p))
          .every(bound)
      ) {
        continue;
      }

      const key = `${name} ${p.name}`;
      const reviewed = exceptions.get(key);

      if (
        reviewed &&
        p.cmd === "SELECT" &&
        p.roles.length === 1 &&
        p.roles[0] === reviewed.role &&
        p.using === reviewed.using
      ) {
        unused.delete(key);
      } else {
        problems.push(
          `${key} requires a tenant condition. Add it to every applicable USING and WITH CHECK or record a reviewed exception with a reason in tenant-table-catalog.ts.`,
        );
      }
    }

    const roles = new Set(policies.flatMap((p) => p.readers));

    tables.push({ name, granted, readers, roles, enabled });
  }

  return { tables, problems, unused };
}
