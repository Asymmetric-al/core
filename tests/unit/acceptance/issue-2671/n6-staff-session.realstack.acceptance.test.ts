import { z } from "zod";
import {
  callerTransport,
  postgrestResult,
} from "../issue-2678/worker-record.postgrest-fixture";
import {
  readBoolean,
  readInteger,
  readRow,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { describe, expect, it, test } from "vitest";

import { POST as changeRole } from "../../../../packages/api/src/admin/members/role";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job database",
  () => expect(ADMIN_URL).not.toBe(""),
);

async function signOutDuringCheck(
  actor: Client,
  other: Client,
  session: string,
  check: () => ReturnType<typeof changeRole>,
) {
  const { rows } = await actor.query("select pg_backend_pid() as pid");

  await other.query("begin");
  await other.query("delete from auth.sessions where id=$1", [session]);
  const checking = check();

  try {
    await expect
      .poll(async () => {
        const locks = await other.query(
          "select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting",
          [readInteger(readRow(rows[0]).pid)],
        );

        return readBoolean(readRow(locks.rows[0]).waiting);
      })
      .toBe(true);
  } finally {
    await other.query("commit");
  }

  return await checking;
}

describe.skipIf(!ADMIN_URL)(
  "staff session ledger on a migrated local database",
  () => {
    it("enforces session and proof deadlines, binding and SQL grants", () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

      const result = spawnPsql({
        databaseUrl: ADMIN_URL,
        cwd: undefined,
        input: undefined,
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

        const actor = new Client({ connectionString: ADMIN_URL });
        const other = new Client({ connectionString: ADMIN_URL });

        const user = randomUUID();
        const tenant = randomUUID();
        const session = randomUUID();
        const membership = randomUUID();
        const targetUser = randomUUID();
        const target = randomUUID();

        await actor.connect();

        try {
          await other.connect();
          await other.query("begin");
          await other.query(
            "insert into public.tenants(id,name,slug) values ($1,'Session fixture',$2)",
            [tenant, `n6-${tenant}`],
          );
          await other.query("insert into auth.users(id) values ($1),($2)", [
            user,
            targetUser,
          ]);
          await other.query(
            "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active,is_tenant_admin) values($3,$1,$2,'staff','finance',true,true),($4,$5,$2,'staff','development',true,false)",
            [user, tenant, membership, target, targetUser],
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
          await actor.query("select set_config('request.headers',$1,false)", [
            JSON.stringify({
              "x-asym-tenant": tenant,
              "x-asym-assignment": membership,
            }),
          ]);

          const row = await other.query(
            "select updated_at::text as revision from authz.memberships where id=$1",
            [target],
          );

          callerTransport(
            { userId: user, tenantId: tenant, assignmentId: membership },
            "staff",
            async (address, request) => {
              expect(request.method).toBe("POST");
              const name = address.pathname.replace("/rest/v1/rpc/", "");

              const args = z
                .object({
                  p_tenant_id: z.literal(tenant),
                  p_membership_id: z.string().optional(),
                  p_role: z.string().optional(),
                  p_staff_role: z.string().nullable().optional(),
                  p_is_tenant_admin: z.boolean().optional(),
                  p_reason: z.string().optional(),
                  p_expected_updated_at: z.string().optional(),
                })
                .parse(await request.json());

              let query;

              if (name === "check_staff_session") {
                query = await actor.query(
                  "select public.check_staff_session($1) as data",
                  [args.p_tenant_id],
                );
              } else if (name === "change_membership_role") {
                query = await actor.query(
                  "select public.change_membership_role($1,$2,$3,$4,$5,$6,$7) as data",
                  [
                    args.p_tenant_id,
                    args.p_membership_id,
                    args.p_role,
                    args.p_staff_role,
                    args.p_is_tenant_admin,
                    args.p_reason,
                    args.p_expected_updated_at,
                  ],
                );
              }

              if (!query) {
                throw new Error("Unexpected role command");
              }

              return postgrestResult({
                data: readRow(query.rows[0]).data,
                error: null,
              });
            },
            "fixture",
            "finance",
          );

          const check = () =>
            changeRole(
              new NextRequest("http://admin.localhost/api/admin/members/role", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: "Bearer fixture",
                  "x-asym-role-class": "staff",
                },
                body: JSON.stringify({
                  membershipId: target,
                  role: "staff",
                  staffRole: "hr",
                  isTenantAdmin: false,
                  reason: "Fixture",
                  expectedUpdatedAt: readRow(row.rows[0]).revision,
                }),
              }),
            );

          await actor.query("begin");

          try {
            expect((await check()).status).toBe(200);
            await actor.query("reset role");

            const written = await actor.query(
              "select count(*)::int as n from public.audit_logs where tenant_id=$1",
              [tenant],
            );

            expect(readRow(written.rows[0]).n).toBeGreaterThan(0);

            const changed = await actor.query(
              "select staff_role from authz.memberships where user_id=$1 and tenant_id=$2 and is_active and revoked_at is null",
              [targetUser, tenant],
            );

            expect(readRow(changed.rows[0]).staff_role).toBe("hr");
          } finally {
            await actor.query("rollback");
          }

          if (change === "revoke membership") {
            await other.query(
              "update authz.memberships set is_active=false where tenant_id=$1 and user_id=$2",
              [tenant, user],
            );
          } else if (change === "expire session") {
            await other.query(
              "update private.staff_sessions set ended_at=clock_timestamp() where session_id=$1",
              [session],
            );
          }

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

          expect(readRow(count.rows[0]).n).toBe(0);

          const unchanged = await other.query(
            "select staff_role from authz.memberships where user_id=$1 and tenant_id=$2 and is_active and revoked_at is null",
            [targetUser, tenant],
          );

          expect(readRow(unchanged.rows[0]).staff_role).toBe("development");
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
            await other.query(
              "delete from authz.memberships where tenant_id=$1",
              [tenant],
            );
            await other.query("delete from auth.users where id in ($1,$2)", [
              user,
              targetUser,
            ]);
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
