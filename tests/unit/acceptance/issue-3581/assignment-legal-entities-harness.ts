import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { z } from "zod";

import {
  asCaller,
  enterAs,
  role,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";

export const SET_SCOPE =
  "SELECT public.set_assignment_legal_entity(p_tenant_id => $1, p_membership_id => $2, p_scope => $3, p_legal_entity_id => $4, p_is_granted => $5, p_reason => $6) AS r";

export type ScopeChange = {
  tenant?: string;
  membership: string;
  scope?: "legal_entity" | "all_legal_entities" | null;
  entity?: string | null;
  granted?: boolean | null;
  reason?: string | null;
};

export function scopeArguments(who: Staff, change: ScopeChange) {
  return [
    change.tenant ?? who.tenant,
    change.membership,
    change.scope === undefined ? "legal_entity" : change.scope,
    change.entity ?? null,
    change.granted === undefined ? true : change.granted,
    change.reason === undefined ? "Year-end cover" : change.reason,
  ];
}

export async function setScope(db: Client, who: Staff, change: ScopeChange) {
  return await asCaller(db, who, SET_SCOPE, scopeArguments(who, change));
}

export async function changed(db: Client, who: Staff, change: ScopeChange) {
  const answer = await setScope(db, who, change);

  if (!answer.ok) {
    throw new Error(`refused: ${answer.code} ${answer.message}`);
  }

  return readRow(readRow(answer.rows[0]).r);
}

export async function grantsOf(db: Client, assignment: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT scope, legal_entity_id, granted_by, withdrawn_at IS NULL AS live, withdrawn_by
           FROM authz.assignment_legal_entity_grants
          WHERE assignment_id = $1
          ORDER BY scope, legal_entity_id`,
        [assignment],
      )
    ).rows,
  );
}

export async function entitiesInWorker(
  db: Client,
  tenant: string,
  assignment: string,
) {
  await enterAs(db, "tenant_guard", tenant);

  const row = readRow(
    (
      await db.query(
        "SELECT authz.assignment_legal_entities($1::uuid)::text[] AS ids",
        [assignment],
      )
    ).rows[0],
  );

  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );

  return z.array(z.guid()).parse(row.ids).sort();
}

export async function scopeAudits(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE 'assignment_legal_entity%'
          ORDER BY created_at, id`,
        [tenant],
      )
    ).rows,
  );
}

export async function login(db: Client) {
  await role(db, null);
  const user = randomUUID();
  const email = uniqueEmail("invited");
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, email],
  );

  return { user, email };
}

export async function acceptAs(
  db: Client,
  admin: Staff,
  person: { user: string; email: string },
) {
  const invited = await asCaller(
    db,
    admin,
    "SELECT public.invite_member($1, $2, 'staff', 'finance', false, 'Joins the finance team') AS r",
    [admin.tenant, person.email],
  );

  if (!invited.ok) {
    throw new Error(`invite refused: ${invited.code} ${invited.message}`);
  }

  const invitation = readRow(readRow(invited.rows[0]).r);

  const accepted = await asCaller(
    db,
    { user: person.user, tenant: admin.tenant, assignment: "" },
    "SELECT public.accept_membership_invitation($1, $2) AS r",
    [readText(invitation.selector), readText(invitation.verifier)],
    null,
  );

  if (!accepted.ok) {
    throw new Error(`accept refused: ${accepted.code} ${accepted.message}`);
  }

  return readText(readRow(readRow(accepted.rows[0]).r).membership_id);
}

export async function changeStaffRole(
  db: Client,
  admin: Staff,
  assignment: string,
  staffRole: string,
) {
  await role(db, null);

  const token = readText(
    readRow(
      (
        await db.query(
          "SELECT updated_at::text AS t FROM authz.memberships WHERE id = $1",
          [assignment],
        )
      ).rows[0],
    ).t,
  );

  const answer = await asCaller(
    db,
    admin,
    "SELECT public.change_membership_role($1, $2, 'staff', $3, false, 'Moves team', $4::timestamptz) AS r",
    [admin.tenant, assignment, staffRole, token],
  );

  if (!answer.ok) {
    throw new Error(`role change refused: ${answer.code} ${answer.message}`);
  }

  return readText(readRow(readRow(answer.rows[0]).r).membership_id);
}

export async function endAssignment(
  db: Client,
  admin: Staff,
  assignment: string,
) {
  const answer = await asCaller(
    db,
    admin,
    "SELECT public.revoke_membership($1, $2, 'Leaves the team') AS r",
    [admin.tenant, assignment],
  );

  if (!answer.ok) {
    throw new Error(`revoke refused: ${answer.code} ${answer.message}`);
  }
}

export async function lastRoleChange(db: Client, tenant: string) {
  await role(db, null);

  return readRow(
    readRow(
      (
        await db.query(
          `SELECT details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'membership_role_changed'
            ORDER BY created_at DESC, id DESC LIMIT 1`,
          [tenant],
        )
      ).rows[0],
    ).details,
  );
}

export async function staffRow(
  db: Client,
  tenant: string,
  user: string,
  state: { active: boolean; staffRole?: string },
) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, revoked_at)
         VALUES ($1, $2, 'staff', $4, $3::boolean, CASE WHEN $3::boolean THEN NULL ELSE now() END)
         RETURNING id`,
        [user, tenant, state.active, state.staffRole ?? "finance"],
      )
    ).rows[0],
  );
}
