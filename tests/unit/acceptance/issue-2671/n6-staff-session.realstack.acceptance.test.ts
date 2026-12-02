import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";

import { requireFreshProof } from "../../../../packages/api/src/identity/require-fresh-proof";
import type { RequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job database",
  () => expect(ADMIN_URL).not.toBe(""),
);

async function signOutDuringCheck(
  actor: pg.Client,
  other: pg.Client,
  session: string,
  check: () => ReturnType<typeof requireFreshProof>,
) {
  const { rows } = await actor.query<{ pid: number }>(
    "select pg_backend_pid() as pid",
  );
  await other.query("begin");
  await other.query("delete from auth.sessions where id=$1", [session]);
  const checking = check();
  try {
    await expect
      .poll(async () => {
        const locks = await other.query<{ waiting: boolean }>(
          "select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting",
          [rows[0]!.pid],
        );
        return locks.rows[0]!.waiting;
      })
      .toBe(true);
  } finally {
    await other.query("commit");
  }
  return checking;
}

describe.skipIf(!ADMIN_URL)(
  "staff session ledger on a migrated local database",
  () => {
    it("enforces session and proof deadlines, binding and SQL grants", () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      const result = spawnPsql({
        databaseUrl: ADMIN_URL,
        args: [
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          "-f",
          "tests/integration/supabase/staff-session-verification.sql",
        ],
      });
      expect(result.status, result.stderr?.toString()).toBe(0);
    });

    it.each([
      "revoke membership",
      "expire session",
      "concurrent provider sign-out",
    ])(
      "refuses the HTTP guard when a second connection commits %s",
      async (change) => {
        expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
        const actor = new pg.Client({ connectionString: ADMIN_URL }),
          other = new pg.Client({ connectionString: ADMIN_URL });
        const user = randomUUID(),
          tenant = randomUUID(),
          session = randomUUID();
        await actor.connect();
        try {
          await other.connect();
          await other.query("begin");
          await other.query(
            "insert into public.tenants(id,name,slug) values ($1,'Session fixture',$2)",
            [tenant, "n6-" + tenant],
          );
          await other.query("insert into auth.users(id) values ($1)", [user]);
          await other.query(
            "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_active) values($1,$2,'staff','finance',true)",
            [user, tenant],
          );
          await other.query(
            "insert into auth.sessions(id,user_id,created_at) values($1,$2,now())",
            [session, user],
          );
          await other.query(
            "select public.record_staff_proof($1,$2,$3,'password')",
            [user, session, tenant],
          );
          await other.query("commit");
          await actor.query("set role authenticated");
          await actor.query(
            "select set_config('request.jwt.claims',$1,false)",
            [JSON.stringify({ sub: user, session_id: session })],
          );
          const client = {
            rpc: async (fn: string, args: { p_tenant_id: string }) => {
              expect(fn).toBe("check_staff_session");
              const result = await actor.query(
                "select public.check_staff_session($1) as data",
                [args.p_tenant_id],
              );
              return { data: result.rows[0].data, error: null };
            },
          } as unknown as RequestSessionClient;
          const auth = {
            userId: user,
            tenantId: tenant,
          } as AuthenticatedContext;
          const request = new Request(
            "http://admin.localhost/api/admin/action",
          );
          expect(await requireFreshProof(request, auth, client)).toBeNull();
          const written = await other.query(
            "select count(*)::int as n from public.audit_logs where tenant_id=$1",
            [tenant],
          );
          expect(written.rows[0].n).toBeGreaterThan(0);
          if (change === "revoke membership")
            await other.query(
              "update authz.memberships set is_active=false where tenant_id=$1 and user_id=$2",
              [tenant, user],
            );
          else if (change === "expire session")
            await other.query(
              "update private.staff_sessions set ended_at=clock_timestamp() where session_id=$1",
              [session],
            );
          const check = () => requireFreshProof(request, auth, client);
          const refusal =
            change === "concurrent provider sign-out"
              ? await signOutDuringCheck(actor, other, session, check)
              : await check();
          expect(refusal?.status).toBe(
            change === "revoke membership" ? 403 : 401,
          );
          expect(refusal?.headers.get("cache-control")).toContain("no-store");
          const count = await other.query(
            "select count(*)::int as n from public.audit_logs where tenant_id=$1",
            [tenant],
          );
          expect(count.rows[0].n).toBe(0);
        } finally {
          await actor.end();
          try {
            await other.query("rollback");
            await other.query(
              "delete from private.staff_sessions where session_id=$1",
              [session],
            );
            await other.query("delete from auth.sessions where id=$1", [
              session,
            ]);
            await other.query("delete from auth.users where id=$1", [user]);
            await other.query("delete from public.tenants where id=$1", [
              tenant,
            ]);
          } finally {
            await other.end();
          }
        }
      },
    );
  },
);
