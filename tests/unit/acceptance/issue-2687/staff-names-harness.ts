import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type pg from "pg";

import { asRole, migrationBody } from "../issue-2674/harness";
import type { Caller } from "../issue-2674/harness";
import {
  LEVELS,
  ORGS,
  STAFF_ROLES,
  sweepFixtureSql,
  sweepIds,
  workerNames,
} from "../issue-2678/worker-name-sweep.fixture";
import type {
  Level,
  Org,
  StaffRole,
} from "../issue-2678/worker-name-sweep.fixture";

const DIRECTORY = "supabase/migrations";
const SUFFIX = "_al2687_staff_names.sql";

export function staffNamesSql(rollback: boolean) {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(SUFFIX) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${SUFFIX}`);
  }

  return `${migrationBody(`${DIRECTORY}/${name}`)}\nset local search_path to default;`;
}

export const q = (value: string) => `'${value.replaceAll("'", "''")}'`;

export const uuids = (values: string[]) =>
  `array[${values.map(q).join(",")}]::uuid[]`;

export const shownName = (org: Org, level: Level) => {
  const names = workerNames(org, level);

  return names.masked ? names.publicName : names.loginDisplay;
};

export function agentSql(org: Org, ids: ReturnType<typeof sweepIds>) {
  const { tenant, entity, workers } = ids[org];

  return LEVELS.flatMap((level) => {
    const { membership } = workers[level];
    const agent = randomUUID();

    return [
      `insert into authz.service_accounts (id, tenant_id, owner_membership_id, display_name)
         values (${q(agent)}, ${q(tenant)}, ${q(membership)}, 'Agent ${level}')`,
      `insert into authz.agent_connections (tenant_id, service_account_id, credential_epoch, legal_entity_id, capabilities,
           issued_for_host, host_generation, client_id, client_name, allowed_by_assignment_id, expires_at)
         select ${q(tenant)}, ${q(agent)}, 0, ${q(entity)}, (authz.agent_capabilities())[1:1],
                'give.example.test', 1, 'https://program.example.test/client.json', 'Program', ${q(membership)}, now() + interval '30 days'`,
    ];
  });
}

export async function seedStaffNames(db: pg.Client) {
  const ids = sweepIds();
  const self: Record<string, string> = {};

  await db.query(sweepFixtureSql(ids));

  for (const org of ORGS) {
    for (const sql of agentSql(org, ids)) {
      await db.query(sql);
    }

    const { donorUser, staff, workers } = ids[org];

    for (const user of [
      donorUser,
      ...STAFF_ROLES.map((role) => staff[role].user),
      ...LEVELS.map((level) => workers[level].user),
    ]) {
      self[user] = user;
    }

    await db.query(
      `update public.profiles set avatar_url = 'https://photos.example.test/' || id || '.png' where id = any($1::uuid[])`,
      [LEVELS.map((level) => workers[level].user)],
    );
  }

  const run = asRole(db, self);

  const signedIn = (org: Org, user: string, membership: string): Caller => ({
    sub: user,
    headers: {
      "x-asym-tenant": ids[org].tenant,
      "x-asym-assignment": membership,
    },
  });

  const ask = async (caller: Caller, sql: string) =>
    await run("authenticated", caller, sql);

  return {
    ids,
    ask,
    staff: (org: Org, role: StaffRole) =>
      signedIn(org, ids[org].staff[role].user, ids[org].staff[role].membership),
    worker: (org: Org, level: Level) =>
      signedIn(
        org,
        ids[org].workers[level].user,
        ids[org].workers[level].membership,
      ),
    donor: (org: Org) =>
      signedIn(org, ids[org].donorUser, ids[org].donorMembership),
    users: (org: Org) => LEVELS.map((level) => ids[org].workers[level].user),
  };
}

export type StaffNames = Awaited<ReturnType<typeof seedStaffNames>>;
