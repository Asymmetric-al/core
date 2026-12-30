import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { expect } from "vitest";
import { backendPid, readPgFailure } from "../issue-2678/harness";
import {
  blockedBy,
  giftIntake,
  person,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest2a-harness";
import { A, party } from "../issue-570/harness";
import { blockedOrSettled } from "../shared/postgres";
import { createProviderSession } from "../shared/provider-session";
import { actor } from "./harness";

export async function commit<T>(db: Client, action: () => Promise<T>) {
  await db.query("begin; set local statement_timeout='20s'");

  try {
    const result = await action();
    await db.query("commit");

    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

export function contenders(holder: Client, first: Client, second: Client) {
  return async <H, L, R>(
    hold: () => Promise<H>,
    left: () => Promise<L>,
    right: () => Promise<R>,
  ) => {
    const gate = await backendPid(holder);
    const a = await backendPid(first);
    const b = await backendPid(second);
    await holder.query("begin");
    const calls: Promise<unknown>[] = [];
    let results: unknown[];

    try {
      await hold();
      const one = commit(first, left).catch(readPgFailure);
      calls.push(one);
      expect(await blockedOrSettled(holder, one, a, gate)).toBe(true);
      const two = commit(second, right).catch(readPgFailure);
      calls.push(two);
      expect(await blockedBy(holder, b)).toBe(true);
    } finally {
      await holder.query("rollback");
      results = await Promise.all(calls);
    }

    return results;
  };
}

export async function login(db: Client) {
  const session = await createProviderSession(db, actor, A);

  const membership = await db.query<{ id: string }>(
    "select id from authz.memberships where tenant_id=$1 and user_id=$2 and role='staff'",
    [A, actor],
  );

  await db.query("set local role authenticated");
  await db.query(
    "select set_config('request.jwt.claims',$1,true), set_config('request.headers',$2,true)",
    [
      JSON.stringify({
        sub: actor,
        role: "authenticated",
        session_id: session,
        aal: "aal1",
      }),
      JSON.stringify({
        "x-asym-tenant": A,
        "x-asym-assignment": membership.rows[0]?.id,
      }),
    ],
  );
}

export async function assignmentToRevoke(db: Client) {
  const caller = randomUUID();
  const colleague = randomUUID();
  const target = await party(db, "org");
  const assignee = await party(db, "person");
  const low = `00000000-${randomUUID().slice(9)}`;
  const high = `ffffffff-${randomUUID().slice(9)}`;
  await db.query(
    `insert into auth.users(id,email,email_confirmed_at)
      select id,id::text||'@example.test',now() from unnest($1::uuid[]) id`,
    [[caller, colleague]],
  );
  await db.query(
    `insert into authz.memberships(id,tenant_id,user_id,role,staff_role,is_tenant_admin)
     values ($1,$2,$3,'staff','mobilizer',false),($4,$2,$5,'staff','development',true)`,
    [low, A, colleague, high, caller],
  );
  await db.query(
    "insert into account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'invitation')",
    [A, colleague, assignee],
  );

  return { caller, assignee, target, low, high };
}

export async function orderedPeople(db: Client, tenant = A) {
  const a = await party(db, "person", tenant);
  const b = await party(db, "person", tenant);

  return a < b ? { low: a, high: b } : { low: b, high: a };
}

export async function giftToWorker(db: Client) {
  const { A: side } = await seedTwoTenants(db);
  const { tenant } = side;
  const { low: worker, high: giver } = await orderedPeople(db, tenant);
  const { user, email } = await person(db, side, {});
  const assignment = randomUUID();
  await db.query(
    "insert into public.missionaries(id,tenant_id,party_id,legal_entity_id) values ($1,$2,$3,$4)",
    [assignment, tenant, worker, side.entity],
  );
  await db.query(
    "insert into account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'account_claim')",
    [tenant, user, giver],
  );

  const intake = await giftIntake(db, side, {
    actor: { user, email, confirmed: true },
    lines: [{ missionary: assignment, amount: 10_300 }],
  });

  return { tenant, worker, giver, intake };
}
