import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type pg from "pg";

import { readColumn } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import type { Level, Org } from "../issue-2678/worker-name-sweep.fixture";
import {
  answer,
  answered,
  authServerColumns,
} from "../issue-2683/identity-harness";
import { asCaller, role } from "../issue-2681/wp8a-rest1-harness";
import { seedStaffNames } from "./staff-names-harness";
import type { StaffNames } from "./staff-names-harness";

type Eraser = Parameters<typeof asCaller>[1];

const DIRECTORY = "supabase/migrations";

const SUFFIX = "_al2687_erased_staff_names.sql";

export async function runErasedStaffNames(db: pg.Client, rollback: boolean) {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(SUFFIX) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${SUFFIX}`);
  }

  await db.query(migrationBody(`${DIRECTORY}/${name}`));
  await db.query("reset search_path");
}

export async function openErasure(db: pg.Client) {
  await authServerColumns(db);
  await db.query(
    "grant execute on function public.erase_person(uuid,uuid,uuid,text), tenant_guard.erase_person(uuid,uuid,uuid,text) to authenticated",
  );
}

export async function erasureWorld(db: pg.Client) {
  await openErasure(db);

  return await seedStaffNames(db);
}

export const adminOf = (f: StaffNames, org: Org): Eraser => ({
  user: f.ids[org].staff.admin.user,
  assignment: f.ids[org].staff.admin.membership,
  tenant: f.ids[org].tenant,
});

export async function erasePerson(db: pg.Client, admin: Eraser, party: string) {
  const outcome = answer.parse(
    answered(
      await asCaller(
        db,
        admin,
        "select public.erase_person($1, $2, $3, 'They asked us to') as r",
        [admin.tenant, party, randomUUID()],
      ),
    ),
  );

  if (outcome.outcome !== "erased") {
    throw new Error(`Expected an erasure, not ${String(outcome.outcome)}`);
  }

  return outcome;
}

export async function alsoStaffInB(db: pg.Client, f: StaffNames, level: Level) {
  const { user } = f.ids.A.workers[level];
  await role(db, null);
  await db.query(
    "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, 'staff', 'finance', true)",
    [user, f.ids.B.tenant],
  );

  return user;
}

export async function withheldIn(db: pg.Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    "select user_id from private.withheld_logins where tenant_id = $1 order by user_id",
    [tenant],
  );

  return rows.map((row) => readColumn(row, "user_id"));
}

export async function accountingName(
  db: pg.Client,
  tenant: string,
  user: string,
) {
  await role(db, null);
  await db.query("select set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");

  const { rows } = await db.query(
    "select private.accounting_staff_name($1, $2) as name",
    [tenant, user],
  );

  await role(db, null);
  await db.query("select set_config('app.current_tenant_id', '', true)");

  return readColumn(rows[0], "name");
}
