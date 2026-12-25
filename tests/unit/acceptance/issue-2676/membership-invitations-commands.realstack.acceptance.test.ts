import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { expectSecondDonorRefused } from "../shared/donor-party";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readBoolean,
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const GENERIC_ACCEPT_REFUSAL = "Invitation is invalid or no longer available";

type RawOutcome = {
  code: string | null;
  message: string | null;
  rows: ReturnType<typeof readRows>;
};

async function runAs(
  client: Client,
  role: string,
  sub: string | null,
  sql: string,
  opts?: {
    aal?: string;
    tenant?: string;
    headers?: Record<string, string>;
    params?: unknown[];
    lockTimeoutMs?: number;
  },
): Promise<RawOutcome> {
  await client.query("savepoint sp_run_as");

  let rows: unknown[];

  try {
    if (opts?.lockTimeoutMs !== undefined) {
      await client.query(
        `set local lock_timeout = '${Math.floor(opts.lockTimeoutMs)}ms'`,
      );
    }

    const sessionId = await fixtureSessionId(
      client,
      role,
      sub,
      opts?.headers?.["x-asym-tenant"] ?? opts?.tenant,
    );

    const claims = {
      session_id: sessionId,
      role: role === "tenant_guard" ? "authenticated" : role,
      sub: sub || undefined,
      aal: opts?.aal || undefined,
    };

    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(claims),
    ]);
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [
      sub ?? "",
    ]);

    const headers = {
      ...(opts?.tenant && { "x-asym-tenant": opts.tenant }),
      ...opts?.headers,
    };

    await client.query("select set_config('request.headers', $1, true)", [
      JSON.stringify(headers),
    ]);
    await client.query(`set local role ${role}`);
    rows = (await client.query(sql, opts?.params ?? [])).rows;
    await client.query("reset role");
    await client.query("release savepoint sp_run_as");
  } catch (error) {
    const err = isRecord(error) ? error : undefined;
    await client.query("rollback to savepoint sp_run_as");
    await client.query("release savepoint sp_run_as");

    return {
      code: readText(err?.code ?? "UNKNOWN"),
      message: readText(err?.message ?? String(error)),
      rows: [],
    };
  }

  return {
    code: null,
    message: null,
    rows: readRows(rows),
  };
}

async function runCommittedAs(
  client: Client,
  role: string,
  sub: string | null,
  sql: string,
  opts?: {
    aal?: string;
    tenant?: string;
    headers?: Record<string, string>;
    params?: unknown[];
    lockTimeoutMs?: number;
  },
): Promise<RawOutcome> {
  await client.query("begin");

  let rows: unknown[];

  try {
    if (opts?.lockTimeoutMs !== undefined) {
      await client.query(
        `set local lock_timeout = '${Math.floor(opts.lockTimeoutMs)}ms'`,
      );
    }

    const sessionId = await fixtureSessionId(
      client,
      role,
      sub,
      opts?.headers?.["x-asym-tenant"] ?? opts?.tenant,
    );

    const claims = {
      session_id: sessionId,
      role,
      sub: sub || undefined,
      aal: opts?.aal || undefined,
    };

    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(claims),
    ]);
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [
      sub ?? "",
    ]);

    const headers = {
      ...(opts?.tenant && { "x-asym-tenant": opts.tenant }),
      ...opts?.headers,
    };

    await client.query("select set_config('request.headers', $1, true)", [
      JSON.stringify(headers),
    ]);
    await client.query(`set local role ${role}`);
    rows = (await client.query(sql, opts?.params ?? [])).rows;
    await client.query("reset role");
    await client.query("commit");
  } catch (error) {
    const err = isRecord(error) ? error : undefined;
    await client.query("rollback");

    return {
      code: readText(err?.code ?? "UNKNOWN"),
      message: readText(err?.message ?? String(error)),
      rows: [],
    };
  }

  return {
    code: null,
    message: null,
    rows: readRows(rows),
  };
}

function makeIds() {
  return {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    tenantNoAdmin: randomUUID(),
    adminA: randomUUID(),
    adminA2: randomUUID(),
    staffA: randomUUID(),
    donorA: randomUUID(),
    missionaryA: randomUUID(),
    inviteeStaff: randomUUID(),
    inviteeMissionary: randomUUID(),
    inviteeUnconfirmed: randomUUID(),
    inviteeRevoked: randomUUID(),
    otherUser: randomUUID(),
    operatorUser: randomUUID(),
    nonOperatorUser: randomUUID(),
    mAdminA: randomUUID(),
    mAdminA2: randomUUID(),
    mStaffA: randomUUID(),
    mDonorA: randomUUID(),
    mMissionaryA: randomUUID(),
    mRevokedStaff: randomUUID(),
  };
}

function seedFixtureSql(i: ReturnType<typeof makeIds>) {
  return `
    insert into public.tenants (id, name, slug, status) values
      ('${i.tenantA}', 'WP3c Org A', 'wp3c-org-a-${i.tenantA.slice(0, 8)}', 'active'),
      ('${i.tenantB}', 'WP3c Org B', 'wp3c-org-b-${i.tenantB.slice(0, 8)}', 'active'),
      ('${i.tenantNoAdmin}', 'WP3c Org NoAdmin', 'wp3c-org-na-${i.tenantNoAdmin.slice(0, 8)}', 'active');

    insert into auth.users (id, email, email_confirmed_at) values
      ('${i.adminA}', 'admin-a-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.adminA2}', 'admin-a2-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.staffA}', 'staff-a-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.donorA}', 'donor-a-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.missionaryA}', 'miss-a-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.inviteeStaff}', 'invitee-staff-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.inviteeMissionary}', 'invitee-miss-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.inviteeUnconfirmed}', 'unconfirmed-${i.tenantA.slice(0, 8)}@example.org', null),
      ('${i.inviteeRevoked}', 'revoked-staff-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.otherUser}', 'other-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.operatorUser}', 'op-${i.tenantA.slice(0, 8)}@example.org', now()),
      ('${i.nonOperatorUser}', 'nonop-${i.tenantA.slice(0, 8)}@example.org', now());

    update public.profiles set role = 'super_admin', tenant_id = '${i.tenantA}' where user_id = '${i.adminA}';
    update public.profiles set role = 'staff', tenant_id = '${i.tenantA}' where user_id = '${i.staffA}';

    insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by) values
      ('${i.mAdminA}', '${i.adminA}', '${i.tenantA}', 'staff', 'development', true, true, '${i.adminA}'),
      ('${i.mAdminA2}', '${i.adminA2}', '${i.tenantA}', 'staff', 'hr', true, true, '${i.adminA}'),
      ('${i.mStaffA}', '${i.staffA}', '${i.tenantA}', 'staff', 'finance', false, true, '${i.adminA}'),
      ('${i.mDonorA}', '${i.donorA}', '${i.tenantA}', 'donor', null, false, true, '${i.adminA}'),
      ('${i.mMissionaryA}', '${i.missionaryA}', '${i.tenantA}', 'missionary', null, false, true, '${i.adminA}'),
      ('${i.mRevokedStaff}', '${i.inviteeRevoked}', '${i.tenantA}', 'staff', 'finance', false, false, '${i.adminA}');

    insert into public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details) values
      ('${i.tenantA}', '${i.adminA}', 'membership_revoked', 'membership', '${i.mRevokedStaff}', '{"reason":"prior leave"}'::jsonb);

    insert into authz.platform_operators (user_id, added_by, reason) values
      ('${i.operatorUser}', 'test-runner', 'WP3c acceptance operator');
  `;
}

async function cleanupCommittedFixture(
  client: Client,
  i: ReturnType<typeof makeIds>,
) {
  const tenants = [i.tenantA, i.tenantB, i.tenantNoAdmin];

  const users = [
    i.adminA,
    i.adminA2,
    i.staffA,
    i.donorA,
    i.missionaryA,
    i.inviteeStaff,
    i.inviteeMissionary,
    i.inviteeUnconfirmed,
    i.inviteeRevoked,
    i.otherUser,
    i.operatorUser,
    i.nonOperatorUser,
  ];

  await client.query(
    "delete from public.tenant_email_settings where tenant_id=any($1::uuid[])",
    [tenants],
  );
  await client.query(
    "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
    [tenants],
  );
  await client.query(
    "delete from public.workflow_dispatch_requests where tenant_id=any($1::uuid[])",
    [tenants],
  );
  await client.query(
    "delete from public.audit_logs where tenant_id = any($1::uuid[])",
    [tenants],
  );
  await client.query(
    "delete from public.crm_notes where tenant_id = any($1::uuid[])",
    [tenants],
  );
  await client.query(
    "delete from authz.memberships where tenant_id = any($1::uuid[]) or user_id = any($2::uuid[])",
    [tenants, users],
  );
  await client.query(
    "delete from authz.platform_operators where user_id = any($1::uuid[])",
    [users],
  );
  await client.query(
    "delete from public.profiles where user_id = any($1::uuid[])",
    [users],
  );
  await client.query("delete from auth.users where id = any($1::uuid[])", [
    users,
  ]);
  await client.query("delete from public.tenants where id = any($1::uuid[])", [
    tenants,
  ]);
}

function flipVerifierChar(verifier: string): string {
  const first = verifier.startsWith("A") ? "B" : "A";

  return first + verifier.slice(1);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2676 WP3c part 1: invite, revoke, operator admin invite, and accept commands (real stack) (D-18: AL-2676: human commands require x-asym-tenant)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(
      fn: (i: ReturnType<typeof makeIds>) => Promise<void>,
    ): Promise<void> {
      const i = makeIds();
      await db.query("begin");

      try {
        await db.query(seedFixtureSql(i));
        await fn(i);
      } finally {
        await db.query("rollback");
      }
    }

    const queueSql =
      "select tenant_guard.prepare_member_invitation($1,$2,'staff','finance',false,'Join finance',$3,$4) r";

    const mintSql = "select public.mint_member_invitation($1,$2) r";

    type World = ReturnType<typeof makeIds>;

    const address = (i: World) =>
      `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;

    async function sender(i: World, name: string | null = "Finance") {
      await db.query(
        "insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email,default_from_name) values($1,true,true,'fixture','staff@example.org',$2)",
        [i.tenantA, name],
      );
    }

    const prepare = (
      i: World,
      key: string,
      mode = "email",
      user = i.adminA,
      assignment = i.mAdminA,
      target = i.tenantA,
    ) =>
      runAs(db, "tenant_guard", user, queueSql, {
        tenant: i.tenantA,
        headers: { "x-asym-assignment": assignment },
        params: [target, address(i), key, mode],
      });

    async function opened(i: World, key: string, mode = "email") {
      const result = await prepare(i, key, mode);
      expect(result.code, result.message ?? "").toBeNull();

      return readRow(readColumn(result.rows[0], "r"));
    }

    const worker = (sql: string, params: unknown[]) =>
      runAs(db, "service_role", null, sql, { params });

    it("rechecks the entered tenant before reading sender readiness or handoff consent", () =>
      tx(async (i) => {
        await sender(i);
        await db.query("set local role tenant_guard");
        await db.query("savepoint other_scope");
        await db.query("select tenant_guard.enter($1)", [i.tenantB]);

        const decisions = () =>
          db.query(
            "select private.member_invitation_sender_ready($1) as ready, private.member_invitation_handoff_allowed($1,$2) as allowed",
            [i.tenantA, address(i)],
          );

        expect((await decisions()).rows).toEqual([
          { ready: false, allowed: false },
        ]);
        await db.query("rollback to savepoint other_scope");
        await db.query("select tenant_guard.enter($1)", [i.tenantA]);
        expect((await decisions()).rows).toEqual([
          { ready: true, allowed: true },
        ]);
      }));

    it("refuses a second donor on the invitee's Party and honors the original donor's contact preference at handoff", () =>
      tx(async (i) => {
        const party = randomUUID();
        await db.query(
          "insert into public.parties(id,tenant_id,display_name) values($1,$2,'Invited person')",
          [party, i.tenantA],
        );
        await db.query(
          "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values($1,$2,$3,'account_claim')",
          [i.tenantA, i.inviteeStaff, party],
        );
        await db.query(
          "insert into public.donors(tenant_id,party_id,name,do_not_contact) values($1,$2,'First',true)",
          [i.tenantA, party],
        );
        await expectSecondDonorRefused(db, i.tenantA, party);
        const refused = await prepare(i, randomUUID(), "member_handoff");
        expect(refused.code).toBe("55000");
        await db.query(
          "update public.donors set do_not_contact=false where tenant_id=$1 and party_id=$2",
          [i.tenantA, party],
        );
        expect((await opened(i, randomUUID(), "member_handoff")).outcome).toBe(
          "handoff",
        );
      }));

    it("reads only the issuer of the dispatch's own invitation and tenant before minting", () =>
      tx(async (i) => {
        await sender(i);
        const first = await opened(i, randomUUID());

        const other = await prepare(
          i,
          randomUUID(),
          "email",
          i.adminA2,
          i.mAdminA2,
        );

        expect(other.code, other.message ?? "").toBeNull();
        const second = readRow(readColumn(other.rows[0], "r"));
        const sql = "select public.read_member_invitation_dispatch($1,$2,$3) r";

        const read = async (
          tenant: string,
          dispatch: string,
          invitation: string,
        ) => {
          const result = await worker(sql, [tenant, dispatch, invitation]);
          expect(result.code, result.message ?? "").toBeNull();

          return readColumn(result.rows[0], "r");
        };

        await expect(
          read(
            i.tenantA,
            readText(first.dispatch_id),
            readText(first.invitation_id),
          ),
        ).resolves.toMatchObject({
          inviter_user_id: i.adminA,
          host_remapped: false,
        });
        await expect(
          read(
            i.tenantA,
            readText(second.dispatch_id),
            readText(second.invitation_id),
          ),
        ).resolves.toMatchObject({
          inviter_user_id: i.adminA2,
          host_remapped: false,
        });
        await expect(
          read(
            i.tenantB,
            readText(first.dispatch_id),
            readText(first.invitation_id),
          ),
        ).resolves.toBeNull();
        await expect(
          read(
            i.tenantA,
            readText(first.dispatch_id),
            readText(second.invitation_id),
          ),
        ).resolves.toBeNull();
        expect(
          (
            await db.query(
              "select minted_at from public.membership_invitations where id = any($1::uuid[])",
              [[first.invitation_id, second.invitation_id]],
            )
          ).rows,
        ).toEqual([{ minted_at: null }, { minted_at: null }]);

        for (const role of ["authenticated", "anon"]) {
          expect(
            (
              await runAs(db, role, null, sql, {
                params: [i.tenantA, first.dispatch_id, first.invitation_id],
              })
            ).code,
          ).toBe("42501");
        }
      }));

    it("identifies an outstanding invitation after a suspended tenant refuses minting", () =>
      tx(async (i) => {
        await sender(i);
        const queued = await opened(i, randomUUID());

        const dispatched = await worker(
          "select public.record_workflow_dispatch_outcome($1,true,'{}',null,null,null) r",
          [queued.dispatch_id],
        );

        expect(dispatched.rows[0]?.r).toMatchObject({ outcome: "recorded" });
        await db.query(
          "update public.tenants set status='suspended' where id=$1",
          [i.tenantA],
        );

        const read = async () => {
          const result = await worker(
            "select public.read_member_invitation_dispatch($1,$2,$3) r",
            [i.tenantA, queued.dispatch_id, queued.invitation_id],
          );

          expect(result.code).toBeNull();

          return readRow(readColumn(result.rows[0], "r"));
        };

        expect((await worker(mintSql, [queued.dispatch_id, 1])).code).toBe(
          "42501",
        );
        const work = await read();
        expect(work.live_unminted).toBe(true);
        expect(work.host_remapped).toBe(false);

        for (const mutation of [
          "update public.membership_invitations set status='revoked', revoked_at=now() where id=$1",
          "update public.membership_invitations set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' where id=$1",
          "update public.membership_invitations set email='another@example.org' where id=$1",
          "update public.tenants set status='closed' where id=(select tenant_id from public.membership_invitations where id=$1)",
        ]) {
          await db.query("savepoint inactive");
          expect(
            (await db.query(mutation, [queued.invitation_id])).rowCount,
          ).toBe(1);
          expect((await read()).live_unminted).toBe(false);
          await db.query("rollback to savepoint inactive");
        }

        await db.query(
          "update public.tenants set status='active' where id=$1",
          [i.tenantA],
        );
        expect((await read()).live_unminted).toBe(true);
        expect(
          (await worker(mintSql, [queued.dispatch_id, 1])).code,
        ).toBeNull();
        expect((await read()).live_unminted).toBe(false);
      }));

    it("distinguishes a live unminted Core host remap from revoked, expired, suspended, or already-minted invitations", () =>
      tx(async (i) => {
        await sender(i);
        const queued = await opened(i, randomUUID());

        const readSql =
          "select public.read_member_invitation_dispatch($1,$2,$3) r";

        const read = async () => {
          const res = await worker(readSql, [
            i.tenantA,
            queued.dispatch_id,
            queued.invitation_id,
          ]);

          expect(res.code, res.message ?? "").toBeNull();

          return readRow(readColumn(res.rows[0], "r"));
        };

        const claim = await worker(
          "select public.claim_workflow_dispatch_request($1,300) r",
          [queued.dispatch_id],
        );

        expect(claim.rows[0]?.r).toMatchObject({ claimed: true, attempt: 1 });
        await expect(read()).resolves.toMatchObject({ host_remapped: false });

        await db.query("savepoint unminted_remapped");
        expect(
          (
            await db.query(
              "update private.core_surface_hosts set host='remapped.example' where surface='staff'",
            )
          ).rowCount,
        ).toBe(1);
        expect((await worker(mintSql, [queued.dispatch_id, 1])).code).toBe(
          "42501",
        );
        await expect(read()).resolves.toMatchObject({ host_remapped: true });

        for (const mutation of [
          "update public.membership_invitations set status='revoked', revoked_at=now() where id=$1",
          "update public.membership_invitations set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' where id=$1",
          "update public.tenants set status='suspended' where id=(select tenant_id from public.membership_invitations where id=$1)",
        ]) {
          await db.query("savepoint inactive_under_remap");
          expect(
            (await db.query(mutation, [queued.invitation_id])).rowCount,
          ).toBe(1);
          await expect(read()).resolves.toMatchObject({ host_remapped: false });
          await db.query("rollback to savepoint inactive_under_remap");
        }

        await db.query("rollback to savepoint unminted_remapped");

        const minted = await worker(mintSql, [queued.dispatch_id, 1]);
        expect(minted.code, minted.message ?? "").toBeNull();
        expect(
          (
            await db.query(
              "update private.core_surface_hosts set host='remapped-after-mint.example' where surface='staff'",
            )
          ).rowCount,
        ).toBe(1);
        expect((await worker(mintSql, [queued.dispatch_id, 1])).code).toBe(
          "42501",
        );
        await expect(read()).resolves.toMatchObject({ host_remapped: false });
      }));

    it("reports only this invitation dispatch's mail outcome in workflow summaries", () =>
      tx(async (i) => {
        await sender(i);
        const queued = await opened(i, randomUUID());
        const dispatchId = readText(queued.dispatch_id);

        const summary = async () => {
          const answer = await runAs(
            db,
            "authenticated",
            i.adminA,
            "select state, last_error_code from public.admin_workflow_run_summaries() where dispatch_request_id=$1",
            {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": i.mAdminA },
              params: [dispatchId],
            },
          );

          return readRequiredRow(answer.rows[0]);
        };

        await db.query(
          "update public.workflow_dispatch_requests set status='dispatched' where id=$1",
          [dispatchId],
        );

        const log = (id: string, status: string) =>
          db.query(
            `insert into public.email_send_logs
               (tenant_id,idempotency_key,correlation_id,status,purpose,source_kind,source_id,recipient_kind,recipient_id,consent,request_digest)
             values ($1,$2,$3,$4,'auth_invitation','auth_request',$5,'typed',$6,'{}',repeat('a',64))`,
            [
              i.tenantA,
              `auth/${i.tenantA}/${id}/auth_invitation`,
              randomUUID(),
              status,
              queued.invitation_id,
              i.adminA,
            ],
          );

        await log(randomUUID(), "sent");
        await expect(summary()).resolves.toMatchObject({ state: "processing" });

        for (const code of [
          "invitation_sender_unready",
          "invitation_reissue_required",
        ]) {
          await db.query(
            "update public.workflow_dispatch_requests set last_error_code=$2 where id=$1",
            [dispatchId, code],
          );
          await expect(summary()).resolves.toEqual({
            state: "failed",
            last_error_code: code,
          });
        }

        await log(dispatchId, "unknown");
        await expect(summary()).resolves.toMatchObject({ state: "processing" });
        await db.query(
          "update public.email_send_logs set status='sent' where tenant_id=$1 and idempotency_key=$2",
          [i.tenantA, `auth/${i.tenantA}/${dispatchId}/auth_invitation`],
        );
        await expect(summary()).resolves.toEqual({
          state: "completed",
          last_error_code: null,
        });
        await db.query(
          "update public.workflow_dispatch_requests set last_error_code=null where id=$1",
          [dispatchId],
        );
        await db.query(
          "update public.email_send_logs set status='bounced' where tenant_id=$1 and idempotency_key=$2",
          [i.tenantA, `auth/${i.tenantA}/${dispatchId}/auth_invitation`],
        );
        await expect(summary()).resolves.toMatchObject({ state: "failed" });
      }));

    it("FR-146: marks the run of an invitation that was revoked or had expired before its email was made, and of no other (red on develop: it said processing for good, with nothing to tell it apart)", () =>
      tx(async (i) => {
        await sender(i);
        const queued = await opened(i, randomUUID());
        const dispatchId = readText(queued.dispatch_id);
        const invitationId = readText(queued.invitation_id);

        const summary = async () => {
          const answer = await runAs(
            db,
            "authenticated",
            i.adminA,
            "select state, last_error_code from public.admin_workflow_run_summaries() where dispatch_request_id=$1",
            {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": i.mAdminA },
              params: [dispatchId],
            },
          );

          return readRequiredRow(answer.rows[0]);
        };

        const revoke =
          "update public.membership_invitations set status='revoked', revoked_at=now() where id=$1";

        const expire =
          "update public.membership_invitations set created_at=now()-interval '9 days', expires_at=now()-interval '1 second' where id=$1";

        const change = async (sql: string, id: string) => {
          expect((await db.query(sql, [id])).rowCount, sql).toBe(1);
        };

        const running = { state: "processing", last_error_code: null };

        const closed = {
          state: "processing",
          last_error_code: "invitation_closed_before_email",
        };

        await db.query("savepoint queued");
        await change(revoke, invitationId);
        await expect(
          summary(),
          "a request that was not handed over yet keeps its own state",
        ).resolves.toEqual({ state: "dispatching", last_error_code: null });
        await db.query("rollback to savepoint queued");

        await change(
          "update public.workflow_dispatch_requests set status='dispatched', dispatched_at=now() where id=$1",
          dispatchId,
        );
        await expect(summary()).resolves.toEqual(running);

        for (const close of [revoke, expire]) {
          await db.query("savepoint open_invitation");
          await change(close, invitationId);
          await expect(summary(), close).resolves.toEqual(closed);
          await change(
            "update public.workflow_dispatch_requests set last_error_code='invitation_sender_unready' where id=$1",
            dispatchId,
          );
          await expect(
            summary(),
            "a failure the worker recorded stays the answer",
          ).resolves.toEqual({
            state: "failed",
            last_error_code: "invitation_sender_unready",
          });
          await db.query("rollback to savepoint open_invitation");
        }

        await change(
          "update public.membership_invitations set minted_at=now(), verifier_digest_version=1, verifier_digest=decode(repeat('ab',32),'hex') where id=$1",
          invitationId,
        );
        await change(revoke, invitationId);
        await expect(
          summary(),
          "an invitation whose link was made may still be on its way",
        ).resolves.toEqual(running);
      }));

    it("lists only bounded delivery outcomes from the matching tenant, invitation and dispatch", () =>
      tx(async (i) => {
        await sender(i);
        const queued = await opened(i, randomUUID());

        const list = () =>
          runAs(
            db,
            "authenticated",
            i.adminA,
            "select id,mail_delivery from public.tenant_membership_invitations($1)",
            {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": i.mAdminA },
              params: [i.tenantA],
            },
          );

        expect((await list()).rows).toEqual([
          { id: queued.invitation_id, mail_delivery: "waiting" },
        ]);
        expect(
          (
            await db.query(
              "update public.workflow_dispatch_requests set status='dispatched', last_error_code='invitation_sender_unready' where id=$1",
              [queued.dispatch_id],
            )
          ).rowCount,
        ).toBe(1);
        expect((await list()).rows).toEqual([
          { id: queued.invitation_id, mail_delivery: "sender_unready" },
        ]);
        expect(
          (
            await db.query(
              "update public.workflow_dispatch_requests set last_error_code='invitation_reissue_required' where id=$1",
              [queued.dispatch_id],
            )
          ).rowCount,
        ).toBe(1);
        expect((await list()).rows).toEqual([
          { id: queued.invitation_id, mail_delivery: "not_sent" },
        ]);
        expect(
          (
            await db.query(
              "update public.workflow_dispatch_requests set last_error_code='invitation_sender_name_missing' where id=$1",
              [queued.dispatch_id],
            )
          ).rowCount,
        ).toBe(1);
        expect((await list()).rows[0]?.mail_delivery).not.toBe(
          "sender_name_missing",
        );

        const logKey = `auth/${i.tenantA}/${readText(queued.dispatch_id)}/auth_invitation`;
        expect(
          (
            await db.query(
              "insert into public.email_send_logs(tenant_id,idempotency_key,correlation_id,status,error_code,purpose,source_kind,source_id,recipient_kind,recipient_id,consent,request_digest) values ($1,$2,$3,'bounced','email.suppressed','auth_invitation','auth_request',$4,'typed',$5,'{}',repeat('a',64))",
              [i.tenantA, logKey, randomUUID(), queued.invitation_id, i.adminA],
            )
          ).rowCount,
        ).toBe(1);
        expect((await list()).rows).toEqual([
          { id: queued.invitation_id, mail_delivery: "suppressed" },
        ]);
        expect(
          (
            await db.query(
              "update public.email_send_logs set error_code='email.bounced' where tenant_id=$1 and idempotency_key=$2",
              [i.tenantA, logKey],
            )
          ).rowCount,
        ).toBe(1);
        expect((await list()).rows).toEqual([
          { id: queued.invitation_id, mail_delivery: "bounced" },
        ]);

        const other = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select * from public.tenant_membership_invitations($1)",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantB],
          },
        );

        expect(other.code).toBe("42501");
      }));

    it("activates only the caller lane, selects delivery from stored readiness and gives the issuer one private handoff", () =>
      tx(async (i) => {
        const call = (
          key: string,
          user = i.adminA,
          assignment = i.mAdminA,
          tenant = i.tenantA,
        ) =>
          runAs(
            db,
            "authenticated",
            user,
            "select public.create_member_invitation($1,$2,'staff','finance',false,'Finance invite',$3) r",
            {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": assignment },
              params: [tenant, address(i), key],
            },
          );

        expect((await call(randomUUID(), i.staffA, i.mStaffA)).code).toBe(
          "42501",
        );
        expect(
          (await call(randomUUID(), i.adminA, i.mAdminA, i.tenantB)).code,
        ).toBe("42501");

        const key = randomUUID();
        const first = await call(key);

        expect(first.code).toBeNull();
        const hand = readRow(readColumn(first.rows[0], "r"));
        expect(hand.outcome).toBe("handoff");
        expect(hand.verifier).toBeTypeOf("string");
        await sender(i);
        const repeated = await call(key);
        expect(repeated.code).toBeNull();
        expect(
          Object.keys(readRow(readColumn(repeated.rows[0], "r"))),
        ).not.toContain("verifier");
        expect(readText(readColumn(repeated.rows[0], "r", "outcome"))).toBe(
          "already_issued",
        );
        const queued = await call(randomUUID());
        expect(queued.code).toBeNull();
        expect(readText(readColumn(queued.rows[0], "r", "outcome"))).toBe(
          "queued",
        );
        expect(
          Object.keys(readRow(readColumn(queued.rows[0], "r"))),
        ).not.toContain("verifier");
        expect(
          (
            await db.query(
              "select count(*)::int n from public.workflow_dispatch_requests where tenant_id=$1",
              [i.tenantA],
            )
          ).rows,
        ).toEqual([{ n: 1 }]);
      }));

    it("keeps the producer dormant and atomically creates one unredeemable invitation and dispatch for a proved administrator", () =>
      tx(async (i) => {
        const key = randomUUID();
        expect(
          (
            await runAs(db, "authenticated", i.adminA, queueSql, {
              tenant: i.tenantA,
              params: [i.tenantA, address(i), key, "email"],
            })
          ).code,
        ).toBe("42501");
        await sender(i);
        expect((await prepare(i, key, "email", i.staffA, i.mStaffA)).code).toBe(
          "42501",
        );
        expect(
          (await prepare(i, key, "email", i.adminA, i.mAdminA, i.tenantB)).code,
        ).toBe("42501");
        const first = await opened(i, key);
        expect(first).toMatchObject({
          outcome: "queued",
          tenant_id: i.tenantA,
        });
        expect(Object.hasOwn(first, "verifier")).toBe(false);
        const duplicate = await opened(i, key);
        expect(Object.keys(duplicate).sort()).toEqual([
          "dispatch_id",
          "invitation_id",
          "outcome",
          "tenant_id",
        ]);
        expect(duplicate.dispatch_id).toBe(first.dispatch_id);
        expect(duplicate.invitation_id).toBe(first.invitation_id);

        const result = await db.query(
          "select i.verifier_digest is null as pending,i.verifier_digest_version as version,r.context,r.subject_id,r.tenant_id,i.id::text as id from public.membership_invitations i join public.workflow_dispatch_requests r on r.id=i.dispatch_id where i.issuance_key=$1",
          [key],
        );

        expect(result.rows).toEqual([
          {
            pending: true,
            version: 0,
            context: {},
            subject_id: first.invitation_id,
            tenant_id: i.tenantA,
            id: first.invitation_id,
          },
        ]);
        await db.query("savepoint inject_failure");
        await db.query(
          "alter table public.audit_logs add constraint fixture_refuse_invitation check (action <> 'membership_invitation_issued') not valid",
        );
        const other = randomUUID();

        const constraintMessage: unknown = expect.stringContaining(
          'relation "audit_logs" violates check constraint "fixture_refuse_invitation"',
        );

        await expect(prepare(i, other)).resolves.toMatchObject({
          code: "23514",
          message: constraintMessage,
        });
        expect(
          (
            await db.query(
              "select 1 from public.membership_invitations where issuance_key=$1",
              [other],
            )
          ).rowCount,
        ).toBe(0);
        expect(
          (
            await db.query(
              "select id from public.workflow_dispatch_requests where tenant_id=$1 and workflow_name='membership/invitation.requested'",
              [i.tenantA],
            )
          ).rows,
        ).toEqual([{ id: first.dispatch_id }]);
        await db.query("rollback to savepoint inject_failure");
      }));

    it("fences the mint to its live attempt and original recipient, freezes the Core host, and never remints on replay", () =>
      tx(async (i) => {
        await sender(i);
        const invite = await opened(i, randomUUID());
        const args = [invite.dispatch_id, 1];
        expect((await worker(mintSql, args)).code).toBe("55000");

        const claim = await worker(
          "select public.claim_workflow_dispatch_request($1,300) r",
          [invite.dispatch_id],
        );

        expect(claim.rows[0]?.r).toMatchObject({ claimed: true, attempt: 1 });
        expect((await worker(mintSql, [invite.dispatch_id, 2])).code).toBe(
          "55000",
        );

        for (const mutation of [
          "update public.membership_invitations set email='another@example.org' where id=$1",
          "update public.membership_invitations set status='revoked',revoked_at=now() where id=$1",
          "update public.membership_invitations set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where id=$1",
          "update private.core_surface_hosts set host='changed.example' where surface='staff' and $1::uuid is not null",
          "update public.tenants set status='suspended' where id=(select tenant_id from public.membership_invitations where id=$1)",
        ]) {
          await db.query("savepoint changed");
          expect(
            (await db.query(mutation, [invite.invitation_id])).rowCount,
          ).toBe(1);
          expect((await worker(mintSql, args)).code).toBe("42501");
          await db.query("rollback to savepoint changed");
        }

        const minted = await worker(mintSql, args);
        expect(minted.code, minted.message ?? "").toBeNull();
        const answer = readRow(readColumn(minted.rows[0], "r"));
        expect(answer.outcome).toBe("minted");
        expect(answer.submission_id).toBe(invite.dispatch_id);
        expect(answer.email).toBe(address(i));
        expect(
          (
            await db.query(
              "select verifier_digest=sha256(convert_to('asym-membership-invitation:v1:'||selector||':'||$2,'UTF8')) ok from public.membership_invitations where id=$1",
              [invite.invitation_id, answer.verifier],
            )
          ).rows,
        ).toEqual([{ ok: true }]);
        await db.query("savepoint remapped");
        expect(
          (
            await db.query(
              "update private.core_surface_hosts set host='remapped.example' where surface='staff'",
            )
          ).rowCount,
        ).toBe(1);
        const refusedReplay = await worker(mintSql, args);
        expect(refusedReplay.code).toBe("42501");
        expect(refusedReplay.rows).toHaveLength(0);
        await db.query("rollback to savepoint remapped");
        const replay = await worker(mintSql, args);
        expect(replay.rows[0]?.r).toMatchObject({
          outcome: "already_minted",
          submission_id: invite.dispatch_id,
        });
        expect(replay.rows[0]?.r).not.toHaveProperty("verifier");

        const leaked = await db.query(
          "select position($2 in concat((select jsonb_agg(to_jsonb(r)) from public.workflow_dispatch_requests r where tenant_id=$1),(select jsonb_agg(to_jsonb(a)) from public.audit_logs a where tenant_id=$1),(select jsonb_agg(to_jsonb(m)) from public.email_send_logs m where tenant_id=$1),(select jsonb_agg(to_jsonb(i)) from public.membership_invitations i where tenant_id=$1))) > 0 as leaked",
          [i.tenantA, answer.verifier],
        );

        expect(leaked.rows).toEqual([{ leaked: false }]);
      }));

    it.each([null, " "])(
      "queues email and refuses handoff for a ready sender with display name %j",
      (name) =>
        tx(async (i) => {
          await sender(i, name);
          await db.query("savepoint email_check");
          expect((await opened(i, randomUUID())).outcome).toBe("queued");
          await db.query("rollback to savepoint email_check");
          expect((await prepare(i, randomUUID(), "member_handoff")).code).toBe(
            "55000",
          );
        }),
    );

    it.each([
      ["revoked", "pending", false],
      ["revoked", "submitting", false],
      ["expired", "pending", false],
      ["revoked", "failed", true],
      ["expired", "not_sent", true],
    ] as const)(
      "checks handoff for a %s email invitation with a %s send log",
      (state, logStatus, allowed) =>
        tx(async (i) => {
          await sender(i);
          const prior = await opened(i, randomUUID());
          expect(
            (
              await db.query(
                "update public.tenant_email_settings set is_connected=false where tenant_id=$1",
                [i.tenantA],
              )
            ).rowCount,
          ).toBe(1);

          const change =
            state === "revoked"
              ? "update public.membership_invitations set status='revoked',revoked_at=now() where id=$1"
              : "update public.membership_invitations set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where id=$1";

          expect((await db.query(change, [prior.invitation_id])).rowCount).toBe(
            1,
          );
          expect(
            (
              await db.query(
                "insert into public.email_send_logs(tenant_id,idempotency_key,correlation_id,status,purpose,source_kind,source_id,recipient_kind,recipient_id,consent,request_digest) values ($1,$2,$2,$3,'auth_invitation','auth_request',$4,'typed',$5,'{}',repeat('a',64))",
                [
                  i.tenantA,
                  randomUUID(),
                  logStatus,
                  prior.invitation_id,
                  i.adminA,
                ],
              )
            ).rowCount,
          ).toBe(1);

          const decision = await db.query(
            "select private.member_invitation_handoff_allowed($1,$2) as allowed",
            [i.tenantA, address(i)],
          );

          expect(decision.rows).toEqual([{ allowed }]);
          const result = await prepare(i, randomUUID(), "member_handoff");

          const expected = allowed
            ? { code: null, result: { outcome: "handoff" } }
            : { code: "55000" };

          expect({
            code: result.code,
            result: result.rows[0]?.r,
          }).toMatchObject(expected);
        }),
    );

    it.each(["email", "member_handoff"] as const)(
      "requires one addressable bare mailbox before preparing %s",
      (mode) =>
        tx(async (i) => {
          if (mode === "email") {
            await sender(i);
          }

          const prepareAddress = (email: string) =>
            runAs(db, "tenant_guard", i.adminA, queueSql, {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": i.mAdminA },
              params: [i.tenantA, email, randomUUID(), mode],
            });

          for (const email of [
            "person@bad_domain.example",
            "Finance <person@example.org>",
          ]) {
            expect((await prepareAddress(email)).code).toBe("22023");
          }

          const valid = await prepareAddress("person@example.org");
          expect(valid.code).toBeNull();
          expect(valid.rows[0]?.r).toMatchObject({
            outcome: mode === "email" ? "queued" : "handoff",
          });
        }),
    );

    it("hands over once only on a known unready sender; an issued email or a hard suppression never becomes a handoff", () =>
      tx(async (i) => {
        const key = randomUUID();
        const hand = await opened(i, key, "member_handoff");
        expect(hand.outcome).toBe("handoff");
        expect(hand.verifier).toBeTypeOf("string");
        expect(
          Object.hasOwn(await opened(i, key, "member_handoff"), "verifier"),
        ).toBe(false);
        expect(
          (
            await db.query(
              "select count(*)::int as n from public.workflow_dispatch_requests where tenant_id=$1",
              [i.tenantA],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        await sender(i);
        expect((await prepare(i, randomUUID(), "member_handoff")).code).toBe(
          "55000",
        );

        for (const change of [
          "is_connected=false",
          "domain_authenticated=false",
          "resend_api_key_encrypted=null",
          "default_from_email=null",
        ]) {
          await db.query("savepoint sender_change");
          expect(
            (
              await db.query(
                `update public.tenant_email_settings set ${
                  change
                } where tenant_id=$1`,
                [i.tenantA],
              )
            ).rowCount,
          ).toBe(1);
          expect(
            (await opened(i, randomUUID(), "member_handoff")).outcome,
          ).toBe("handoff");
          await db.query("rollback to savepoint sender_change");
        }

        await db.query("savepoint settings_outage");
        await db.query(
          "revoke execute on function private.member_invitation_sender_ready(uuid) from tenant_guard",
        );
        const outageKey = randomUUID();
        expect((await prepare(i, outageKey, "member_handoff")).code).toBe(
          "42501",
        );
        expect(
          (
            await db.query(
              "select id from public.membership_invitations where issuance_key=$1",
              [outageKey],
            )
          ).rowCount,
        ).toBe(0);
        await db.query("rollback to savepoint settings_outage");
        const priorMail = await opened(i, randomUUID());
        await db.query(
          "update public.tenant_email_settings set is_connected=false where tenant_id=$1",
          [i.tenantA],
        );
        expect((await prepare(i, randomUUID(), "member_handoff")).code).toBe(
          "55000",
        );
        await db.query("savepoint prior_submission");
        await db.query(
          "update public.membership_invitations set status='revoked',revoked_at=now() where id=$1",
          [priorMail.invitation_id],
        );
        await db.query(
          "insert into public.email_send_logs(tenant_id,idempotency_key,correlation_id,status,purpose,source_kind,source_id,recipient_kind,recipient_id,consent,request_digest) values ($1,$2,$2,'unknown','auth_invitation','auth_request',$3,'typed',$4,'{}',repeat('a',64))",
          [i.tenantA, randomUUID(), priorMail.invitation_id, i.adminA],
        );
        expect((await prepare(i, randomUUID(), "member_handoff")).code).toBe(
          "55000",
        );
        await db.query("rollback to savepoint prior_submission");
        await db.query(
          "insert into public.email_suppressions(tenant_id,email,suppression_type) values ($1,$2,'bounce')",
          [i.tenantA, address(i)],
        );
        await db.query(
          "delete from public.membership_invitations where tenant_id=$1 and delivery_mode='email'",
          [i.tenantA],
        );
        expect((await prepare(i, randomUUID(), "member_handoff")).code).toBe(
          "55000",
        );
      }));

    it("serializes simultaneous consumers without crossing organizations that share a Core host", async () => {
      const i = makeIds();
      const s2 = new Client({ connectionString: ADMIN_URL });
      await s2.connect();

      try {
        await db.query("begin");
        await db.query(seedFixtureSql(i));
        await sender(i);
        const first = await opened(i, randomUUID());
        const other = { ...i, tenantA: i.tenantB, mAdminA: randomUUID() };
        await db.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','finance',true,true)",
          [other.mAdminA, other.adminA, other.tenantA],
        );
        await sender(other);
        await db.query("select set_config('app.current_tenant_id','',true)");
        const second = await opened(other, randomUUID());

        const hosts = await db.query(
          "select count(*)::int as invitations, count(distinct issuance_host)::int as hosts from public.membership_invitations where id=any($1::uuid[])",
          [[first.invitation_id, second.invitation_id]],
        );

        expect(hosts.rows).toEqual([{ invitations: 2, hosts: 1 }]);

        const foreign = await worker(
          "select tenant_guard.mint_member_invitation($1,$2,1) r",
          [i.tenantB, first.dispatch_id],
        );

        expect(foreign.code).toBe("42501");
        await db.query("select set_config('app.current_tenant_id','',true)");

        const claim = await worker(
          "select public.claim_workflow_dispatch_request($1,300) r",
          [first.dispatch_id],
        );

        expect(claim.rows[0]?.r).toMatchObject({ claimed: true });
        await db.query("commit");

        const {
          rows: [secondSession],
        } = await s2.query<{ pid: number }>("select pg_backend_pid() pid");

        await db.query("begin");
        const opts = { params: [first.dispatch_id, 1] };
        const firstMint = await runAs(db, "service_role", null, mintSql, opts);
        expect(firstMint.code).toBeNull();

        const secondMint = runCommittedAs(
          s2,
          "service_role",
          null,
          mintSql,
          opts,
        );

        try {
          await vi.waitFor(
            async () => {
              const { rows } = await db.query<{ blocked: boolean }>(
                "select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked",
                [readRequiredRow(secondSession).pid],
              );

              expect(rows[0]?.blocked).toBe(true);
            },
            { timeout: 5000, interval: 25 },
          );
          await db.query("commit");
        } catch (error) {
          await db.query("rollback");
          await secondMint;
          throw error;
        }

        const secondResult = await secondMint;
        expect(secondResult.code).toBeNull();

        const values = [firstMint, secondResult].map((r) =>
          readRow(readColumn(r.rows[0], "r")),
        );

        expect(values.map((r) => readText(r.outcome)).sort()).toEqual([
          "already_minted",
          "minted",
        ]);

        const minted = readRequiredRow(
          values.find((r) => r.outcome === "minted"),
        );

        const replay = readRequiredRow(
          values.find((r) => r.outcome === "already_minted"),
        );

        expect(minted.verifier).toBeTypeOf("string");
        expect(Object.hasOwn(replay, "verifier")).toBe(false);
        expect(values.every((r) => r.submission_id === first.dispatch_id)).toBe(
          true,
        );
        expect(
          (
            await db.query(
              "select 1 from public.membership_invitations where tenant_id=$1 and minted_at is not null",
              [i.tenantB],
            )
          ).rowCount,
        ).toBe(0);
      } finally {
        await db.query("rollback");
        await s2.end();
        await cleanupCommittedFixture(db, i);
      }
    });

    it("a handoff admits only its verified invitee and remains bound to the mapped Core surface until acceptance", () =>
      tx(async (i) => {
        const hand = await opened(i, randomUUID(), "member_handoff");

        const accept = (user: string) =>
          runAs(
            db,
            "authenticated",
            user,
            "select public.accept_membership_invitation($1,$2) r",
            { params: [hand.selector, hand.verifier] },
          );

        expect((await accept(i.otherUser)).code).toBe("42501");
        await db.query("savepoint original_host");
        expect(
          (
            await db.query(
              "update private.core_surface_hosts set host='moved.example' where surface='staff'",
            )
          ).rowCount,
        ).toBe(1);
        await expect(accept(i.inviteeStaff)).resolves.toMatchObject({
          code: "42501",
          message: "Invitation is invalid or no longer available",
        });
        await db.query("rollback to savepoint original_host");
        expect((await accept(i.inviteeStaff)).rows[0]?.r).toMatchObject({
          tenant_id: i.tenantA,
          user_id: i.inviteeStaff,
        });
      }));

    it("item 2: invite_member issues staff and missionary invitations, audits without secrets, writes no mail dispatch, and refuses unauthorized or invalid calls", () =>
      tx(async (i) => {
        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;
        const missEmail = `invitee-miss-${i.tenantA.slice(0, 8)}@example.org`;

        const staffRes = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, $3, $4, $5, $6) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [
              i.tenantA,
              `  ${staffEmail.toUpperCase()}  `,
              "staff",
              "finance",
              false,
              "  Joining finance team  ",
            ],
          },
        );

        expect(staffRes.code, staffRes.message ?? "").toBeNull();
        const staffOut = readRow(readColumn(staffRes.rows[0], "r"));
        expect(staffOut).toMatchObject({
          tenant_id: i.tenantA,
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: false,
        });
        expect(String(staffOut.selector)).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(String(staffOut.verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);

        const missRes = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, $3, $4, $5, $6) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [
              i.tenantA,
              missEmail,
              "missionary",
              null,
              false,
              "Field placement",
            ],
          },
        );

        expect(missRes.code, missRes.message ?? "").toBeNull();
        expect(readColumn(missRes.rows[0], "r")).toMatchObject({
          tenant_id: i.tenantA,
          role: "missionary",
          staff_role: null,
          is_tenant_admin: false,
        });

        const audits = await db.query(
          "select action, resource_type, resource_id, details::text as details_text from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_issued' order by created_at",
          [i.tenantA],
        );

        expect(audits.rows).toHaveLength(2);

        for (const row of audits.rows) {
          const text = readText(readColumn(row, "details_text"));
          expect(text).not.toContain(String(staffOut.verifier));
          expect(text).not.toContain(String(staffOut.selector));
        }

        const dispatches = await db.query(
          "select count(*)::int as c from public.workflow_dispatch_requests where tenant_id = $1",
          [i.tenantA],
        );

        expect(readInteger(readColumn(dispatches.rows[0], "c"))).toBe(0);

        for (const [role, sub, header] of [
          ["authenticated", i.staffA, { "x-asym-assignment": i.mStaffA }],
          ["authenticated", i.donorA, { "x-asym-assignment": i.mDonorA }],
          [
            "authenticated",
            i.missionaryA,
            { "x-asym-assignment": i.mMissionaryA },
          ],
          ["authenticated", i.otherUser, {}],
          ["authenticated", null, {}],
          ["anon", null, {}],
          ["service_role", i.adminA, {}],
        ] as const) {
          const denied = await runAs(
            db,
            role,
            sub,
            "select public.invite_member($1, $2, 'staff', 'finance', false, 'Reason')",
            {
              tenant: i.tenantA,
              headers: header,
              params: [i.tenantA, staffEmail],
            },
          );

          expect(denied.code, `${role}:${sub}`).toBe("42501");
        }

        for (const badParams of [
          [i.tenantA, staffEmail, "staff", "finance", false, "   \t\n  "],
          [i.tenantA, "not-an-email", "staff", "finance", false, "Reason"],
          [i.tenantA, staffEmail, "donor", null, false, "Reason"],
          [i.tenantA, staffEmail, "staff", null, false, "Reason"],
          [i.tenantA, staffEmail, "staff", "bogus", false, "Reason"],
          [i.tenantA, staffEmail, "missionary", "finance", false, "Reason"],
          [i.tenantA, staffEmail, "missionary", null, true, "Reason"],
        ]) {
          const bad = await runAs(
            db,
            "authenticated",
            i.adminA,
            "select public.invite_member($1, $2, $3, $4, $5, $6)",
            {
              tenant: String(badParams[0]),
              headers: { "x-asym-assignment": i.mAdminA },
              params: badParams,
            },
          );

          expect(bad.code, JSON.stringify(badParams)).toBe("22023");
        }

        for (const status of ["suspended", "closed"] as const) {
          await db.query(
            "update public.tenants set status = $2 where id = $1",
            [i.tenantA, status],
          );

          const inactive = await runAs(
            db,
            "authenticated",
            i.adminA,
            "select public.invite_member($1, $2, 'staff', 'finance', false, 'Reason')",
            {
              tenant: i.tenantA,
              headers: { "x-asym-assignment": i.mAdminA },
              params: [i.tenantA, staffEmail],
            },
          );

          expect(inactive.code, status).toBe("42501");
        }
      }));

    it("item 2 & R6: revoke_membership_invitation revokes pending invitations, audits, refuses non-admins/blank-reason/non-issued, and blocks acceptance with generic refusal", () =>
      tx(async (i) => {
        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;

        const inv = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'finance', false, 'Initial invite') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, staffEmail],
          },
        );

        expect(inv.code, inv.message ?? "").toBeNull();
        const issued = readRow(readColumn(inv.rows[0], "r"));

        const denied = await runAs(
          db,
          "authenticated",
          i.staffA,
          "select public.revoke_membership_invitation($1, $2, 'Not allowed')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mStaffA },
            params: [i.tenantA, issued.invitation_id],
          },
        );

        expect(denied.code).toBe("42501");

        const blankReason = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.revoke_membership_invitation($1, $2, ' \n\t ')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, issued.invitation_id],
          },
        );

        expect(blankReason.code).toBe("22023");

        const missing = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.revoke_membership_invitation($1, $2, 'Missing')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, randomUUID()],
          },
        );

        expect(missing.code).toBe("P0002");

        const revoked = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.revoke_membership_invitation($1, $2, '  Wrong email address  ') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, issued.invitation_id],
          },
        );

        expect(revoked.code, revoked.message ?? "").toBeNull();
        expect(readColumn(revoked.rows[0], "r")).toMatchObject({
          invitation_id: issued.invitation_id,
          tenant_id: i.tenantA,
          status: "revoked",
        });

        const secondRevoke = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.revoke_membership_invitation($1, $2, 'Already revoked')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, issued.invitation_id],
          },
        );

        expect(secondRevoke.code).toBe("55000");

        const acceptRevoked = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [issued.selector, issued.verifier] },
        );

        expect(acceptRevoked.code).toBe("42501");
        expect(acceptRevoked.message).toBe(GENERIC_ACCEPT_REFUSAL);
      }));

    it("item 3, R2 & R6: platform.issue_admin_invitation enforces operator + aal2, active tenant, zero live admins, single live operator invite, and recovery after expiry", () =>
      tx(async (i) => {
        const targetEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;

        const aal1 = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Bootstrap')",
          { aal: "aal1", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(aal1.code).toBe("42501");

        const nonOpAal2 = await runAs(
          db,
          "authenticated",
          i.nonOperatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Bootstrap')",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(nonOpAal2.code).toBe("42501");

        const hasAdmin = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Has admin')",
          { aal: "aal2", params: [i.tenantA, targetEmail] },
        );

        expect(hasAdmin.code).toBe("42501");

        const unknownTenant = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Unknown')",
          { aal: "aal2", params: [randomUUID(), targetEmail] },
        );

        expect(unknownTenant.code).toBe("P0002");

        for (const status of ["suspended", "closed"] as const) {
          await db.query(
            "update public.tenants set status = $2 where id = $1",
            [i.tenantNoAdmin, status],
          );

          const inactive = await runAs(
            db,
            "authenticated",
            i.operatorUser,
            "select public.issue_admin_invitation($1, $2, 'development', 'Inactive')",
            { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
          );

          expect(inactive.code, status).toBe("55000");
          expect(inactive.message).not.toBe(GENERIC_ACCEPT_REFUSAL);
        }

        await db.query(
          "update public.tenants set status = 'active' where id = $1",
          [i.tenantNoAdmin],
        );

        const blankReason = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, null, '   ')",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(blankReason.code).toBe("22023");

        const first = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, null, 'Initial admin handoff') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(first.code, first.message ?? "").toBeNull();
        const firstOut = readRow(readColumn(first.rows[0], "r"));
        expect(firstOut).toMatchObject({
          tenant_id: i.tenantNoAdmin,
          staff_role: "development",
        });

        await db.query(
          "update public.membership_invitations set created_at = now() - interval '2 days', expires_at = now() - interval '1 day' where id = $1",
          [firstOut.invitation_id],
        );

        const second = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'hr', 'Reissue after expiry') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(second.code, second.message ?? "").toBeNull();
        const secondOut = readRow(readColumn(second.rows[0], "r"));
        expect(secondOut.staff_role).toBe("hr");

        const priorRow = await db.query(
          "select status, revoked_by from public.membership_invitations where id = $1",
          [firstOut.invitation_id],
        );

        expect(priorRow.rows[0]).toEqual({
          status: "revoked",
          revoked_by: i.operatorUser,
        });

        const third = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'finance', 'Replace live link') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(third.code, third.message ?? "").toBeNull();
        const thirdOut = readRow(readColumn(third.rows[0], "r"));

        const oldAttempt = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2)",
          { params: [secondOut.selector, secondOut.verifier] },
        );

        expect(oldAttempt.code).toBe("42501");
        expect(oldAttempt.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const newAccept = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [thirdOut.selector, thirdOut.verifier] },
        );

        expect(newAccept.code, newAccept.message ?? "").toBeNull();
        expect(readColumn(newAccept.rows[0], "r")).toMatchObject({
          tenant_id: i.tenantNoAdmin,
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: true,
        });

        const afterAdmin = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'finance', 'Should fail now')",
          { aal: "aal2", params: [i.tenantNoAdmin, targetEmail] },
        );

        expect(afterAdmin.code).toBe("42501");

        const dispatches = await db.query(
          "select count(*)::int as c from public.workflow_dispatch_requests where tenant_id = $1",
          [i.tenantNoAdmin],
        );

        expect(readInteger(readColumn(dispatches.rows[0], "c"))).toBe(0);
      }));

    it("item 4, F3, R2, D-80 & D-82: accept_membership_invitation enforces single-use (a replay by the login that accepted is answered as the first and writes nothing: N4 1b, issue 2835 item 3), expiry, email verification, inactive tenant preservation, row revival, cross-class preservation, and restricted crm_notes isolation", () =>
      tx(async (i) => {
        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;
        const unconfirmedEmail = `unconfirmed-${i.tenantA.slice(0, 8)}@example.org`;
        const revokedEmail = `revoked-staff-${i.tenantA.slice(0, 8)}@example.org`;
        const donorEmail = `donor-a-${i.tenantA.slice(0, 8)}@example.org`;

        const issued = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'mobilizer', false, 'New mobilizer') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, staffEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        for (const [sub, sel, ver, label] of [
          [i.inviteeStaff, "a".repeat(32), issued.verifier, "bad selector"],
          [
            i.inviteeStaff,
            issued.selector,
            flipVerifierChar(readText(issued.verifier)),
            "bad verifier",
          ],
          [i.otherUser, issued.selector, issued.verifier, "wrong email"],
          [null, issued.selector, issued.verifier, "no session"],
        ] as const) {
          const r = await runAs(
            db,
            "authenticated",
            sub,
            "select public.accept_membership_invitation($1, $2)",
            { params: [sel, ver] },
          );

          expect([label, r.code, r.message]).toEqual([
            label,
            "42501",
            GENERIC_ACCEPT_REFUSAL,
          ]);
        }

        const unconfInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'hr', false, 'Unconfirmed email') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, unconfirmedEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        const unconfAccept = await runAs(
          db,
          "authenticated",
          i.inviteeUnconfirmed,
          "select public.accept_membership_invitation($1, $2)",
          { params: [unconfInv.selector, unconfInv.verifier] },
        );

        expect(unconfAccept.code).toBe("42501");
        expect(unconfAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        for (const status of ["suspended", "closed"] as const) {
          await db.query(
            "update public.tenants set status = $2 where id = $1",
            [i.tenantA, status],
          );

          const refused = await runAs(
            db,
            "authenticated",
            i.inviteeStaff,
            "select public.accept_membership_invitation($1, $2)",
            { params: [issued.selector, issued.verifier] },
          );

          expect(refused.code, status).toBe("55000");
          expect(refused.message).not.toBe(GENERIC_ACCEPT_REFUSAL);

          const stillIssued = await db.query(
            "select status from public.membership_invitations where id = $1",
            [issued.invitation_id],
          );

          expect(readColumn(stillIssued.rows[0], "status")).toBe("issued");
        }

        await db.query(
          "update public.tenants set status = 'active' where id = $1",
          [i.tenantA],
        );

        const ok = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [issued.selector, issued.verifier] },
        );

        expect(ok.code, ok.message ?? "").toBeNull();
        expect(readColumn(ok.rows[0], "r")).toMatchObject({
          invitation_id: issued.invitation_id,
          tenant_id: i.tenantA,
          role: "staff",
          staff_role: "mobilizer",
          is_tenant_admin: false,
          revived: false,
        });

        const replay = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [issued.selector, issued.verifier] },
        );

        expect(replay.code, replay.message ?? "").toBeNull();
        expect(readColumn(replay.rows[0], "r")).toEqual(
          readColumn(ok.rows[0], "r"),
        );

        const dupInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'mobilizer', true, 'Duplicate same sub-role') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, staffEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        const dupAccept = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2)",
          { params: [dupInv.selector, dupInv.verifier] },
        );

        expect(dupAccept.code).toBe("23505");

        const mobRow = await db.query(
          "select is_tenant_admin from authz.memberships where user_id = $1 and tenant_id = $2 and role = 'staff' and staff_role = 'mobilizer'",
          [i.inviteeStaff, i.tenantA],
        );

        expect(readColumn(mobRow.rows[0], "is_tenant_admin")).toBe(false);

        const expInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'missionary', null, false, 'Will expire') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, staffEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        await db.query(
          "update public.membership_invitations set created_at = now() - interval '2 days', expires_at = now() - interval '1 day' where id = $1",
          [expInv.invitation_id],
        );

        const expAccept = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2)",
          { params: [expInv.selector, expInv.verifier] },
        );

        expect(expAccept.code).toBe("42501");
        expect(expAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const reviveInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA2,
                "select public.invite_member($1, $2, 'staff', 'finance', true, 'Returning finance staff') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA2 },
                  params: [i.tenantA, revokedEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        const revived = await runAs(
          db,
          "authenticated",
          i.inviteeRevoked,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [reviveInv.selector, reviveInv.verifier] },
        );

        expect(revived.code, revived.message ?? "").toBeNull();
        expect(readColumn(revived.rows[0], "r")).toMatchObject({
          membership_id: i.mRevokedStaff,
          revived: true,
          is_tenant_admin: true,
        });

        const revivedRow = await db.query(
          "select id, is_active, revoked_at, granted_by, is_tenant_admin from authz.memberships where id = $1",
          [i.mRevokedStaff],
        );

        expect(revivedRow.rows[0]).toEqual({
          id: i.mRevokedStaff,
          is_active: true,
          revoked_at: null,
          granted_by: i.adminA2,
          is_tenant_admin: true,
        });

        const priorAuditStillThere = await db.query(
          "select count(*)::int as c from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'membership_revoked'",
          [i.tenantA, i.mRevokedStaff],
        );

        expect(readInteger(readColumn(priorAuditStillThere.rows[0], "c"))).toBe(
          1,
        );

        const donorToStaffInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'member_care', false, 'Donor joining staff') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, donorEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        const donorAccepted = await runAs(
          db,
          "authenticated",
          i.donorA,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [donorToStaffInv.selector, donorToStaffInv.verifier] },
        );

        expect(donorAccepted.code, donorAccepted.message ?? "").toBeNull();

        const donorRows = await db.query(
          "select role::text, staff_role::text, is_active, revoked_at from authz.memberships where user_id = $1 and tenant_id = $2 order by role::text",
          [i.donorA, i.tenantA],
        );

        expect(donorRows.rows).toEqual([
          {
            role: "donor",
            staff_role: null,
            is_active: true,
            revoked_at: null,
          },
          {
            role: "staff",
            staff_role: "member_care",
            is_active: true,
            revoked_at: null,
          },
        ]);

        const hasDeletedAt = await db.query(
          "select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'deleted_at'",
        );

        if (hasDeletedAt.rows.length === 0) {
          return;
        }

        const delInv = readRow(
          readColumn(
            (
              await runAs(
                db,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'hr', false, 'Soft-deleted test') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [
                    i.tenantA,
                    `other-${i.tenantA.slice(0, 8)}@example.org`,
                  ],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        await db.query(
          "update auth.users set deleted_at = now() where id = $1",
          [i.otherUser],
        );

        const delAccept = await runAs(
          db,
          "authenticated",
          i.otherUser,
          "select public.accept_membership_invitation($1, $2)",
          { params: [delInv.selector, delInv.verifier] },
        );

        expect(delAccept.code).toBe("42501");
        expect(delAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);
      }));

    it("D-82: an admin in tenant A with profiles.role=super_admin invited as unflagged staff in tenant B reads zero restricted crm_notes in tenant B", () =>
      tx(async (i) => {
        const adminAEmail = `admin-a-${i.tenantA.slice(0, 8)}@example.org`;
        const mAdminB = randomUUID();
        await db.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by) values ($1, $2, $3, 'staff', 'development', true, true, $2)",
          [mAdminB, i.adminA2, i.tenantB],
        );
        await db.query(
          "insert into public.crm_notes (tenant_id, title, body, visibility, author_name) values ($1, 'Standard B', 'Open note', 'standard', 'Admin B'), ($1, 'Restricted B', 'Secret note', 'restricted', 'Admin B')",
          [i.tenantB],
        );

        const crossTenantRes = await runAs(
          db,
          "authenticated",
          i.adminA2,
          "select public.invite_member($1, $2, 'staff', 'development', false, 'Cross-tenant unflagged staff') as r",
          {
            tenant: i.tenantB,
            headers: { "x-asym-assignment": mAdminB },
            params: [i.tenantB, adminAEmail],
          },
        );

        expect(crossTenantRes.code, crossTenantRes.message ?? "").toBeNull();

        const crossTenantInv = readRow(readColumn(crossTenantRes.rows[0], "r"));

        const crossAccepted = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [crossTenantInv.selector, crossTenantInv.verifier] },
        );

        expect(crossAccepted.code, crossAccepted.message ?? "").toBeNull();

        const crossMembershipId = String(
          readRow(readColumn(crossAccepted.rows[0], "r")).membership_id,
        );

        const notesInB = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select title, visibility from public.crm_notes order by title",
          {
            headers: {
              "x-asym-tenant": i.tenantB,
              "x-asym-assignment": crossMembershipId,
            },
          },
        );

        expect(notesInB.code, notesInB.message ?? "").toBeNull();
        expect(notesInB.rows).toEqual([
          { title: "Standard B", visibility: "standard" },
        ]);
      }));

    it("F1: accepting an admin-flagged member_invite revokes any live operator_admin_invite in the same transaction", () =>
      tx(async (i) => {
        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;
        const otherEmail = `other-${i.tenantA.slice(0, 8)}@example.org`;

        const opRes = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Initial operator invite') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, otherEmail] },
        );

        expect(opRes.code, opRes.message ?? "").toBeNull();
        const opInv = readRow(readColumn(opRes.rows[0], "r"));

        const memberAdminInv = await db.query(
          `select invitation_id, selector, verifier
             from tenant_guard.issue_membership_invitation(
               $1, $2, 'staff'::authz.membership_role, 'hr'::authz.staff_role, true,
               'member_invite', 'email', $3, 'Coexisting admin member invite', interval '7 days'
             )`,
          [i.tenantNoAdmin, staffEmail, i.adminA],
        );

        const mInv = readRow(memberAdminInv.rows[0]);

        const accepted = await runAs(
          db,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [mInv.selector, mInv.verifier] },
        );

        expect(accepted.code, accepted.message ?? "").toBeNull();

        const opAfter = await db.query(
          "select status, revoked_by from public.membership_invitations where id = $1",
          [opInv.invitation_id],
        );

        expect(opAfter.rows[0]).toEqual({
          status: "revoked",
          revoked_by: i.inviteeStaff,
        });

        const revokedAudit = await db.query(
          "select count(*)::int as c from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'membership_invitation_revoked'",
          [i.tenantNoAdmin, opInv.invitation_id],
        );

        expect(readInteger(readColumn(revokedAudit.rows[0], "c"))).toBe(1);
      }));

    it("F2: wrong-email, bad-verifier, and unconfirmed-email accept calls return generic refusal immediately without touching any locked tenant/membership/invitation row or setting tenant context", async () => {
      const i = makeIds();
      const c1 = new Client({ connectionString: ADMIN_URL });
      const c2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([c1.connect(), c2.connect()]);

      try {
        await c1.query("begin");
        await c1.query(seedFixtureSql(i));
        await c1.query("commit");

        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;

        const invRes = await runCommittedAs(
          c1,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'finance', false, 'F2 lock test') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, staffEmail],
          },
        );

        expect(invRes.code, invRes.message ?? "").toBeNull();
        const issued = readRow(readColumn(invRes.rows[0], "r"));

        await c2.query("begin");
        await c2.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantA],
        );
        await c2.query(
          "select 1 from authz.memberships where tenant_id = $1 for update",
          [i.tenantA],
        );
        await c2.query(
          "select 1 from public.membership_invitations where id = $1 for update",
          [issued.invitation_id],
        );

        await c1.query("begin");

        const wrongEmail = await runAs(
          c1,
          "authenticated",
          i.otherUser,
          "select public.accept_membership_invitation($1, $2)",
          {
            params: [issued.selector, issued.verifier],
            lockTimeoutMs: 250,
          },
        );

        const tenantCtxAfterWrongEmail = readColumn(
          (
            await c1.query(
              "select coalesce(current_setting('app.current_tenant_id', true), '') as v",
            )
          ).rows[0],
          "v",
        );

        await c1.query("rollback");

        expect(wrongEmail.code).toBe("42501");
        expect(wrongEmail.message).toBe(GENERIC_ACCEPT_REFUSAL);
        expect(tenantCtxAfterWrongEmail).toBe("");

        const rightEmailWhileLocked = await runCommittedAs(
          c1,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2)",
          {
            params: [issued.selector, issued.verifier],
            lockTimeoutMs: 250,
          },
        );

        expect(rightEmailWhileLocked.code).toBe("55P03");

        await c2.query("rollback");

        const invAfter = await c1.query(
          "select status from public.membership_invitations where id = $1",
          [issued.invitation_id],
        );

        expect(readColumn(invAfter.rows[0], "status")).toBe("issued");

        const auditAfter = await c1.query(
          "select count(*)::int as c from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_accepted'",
          [i.tenantA],
        );

        expect(readInteger(readColumn(auditAfter.rows[0], "c"))).toBe(0);

        const redeemed = await runCommittedAs(
          c1,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [issued.selector, issued.verifier] },
        );

        expect(redeemed.code, redeemed.message ?? "").toBeNull();
      } finally {
        await c2.query("rollback").catch(() => undefined);
        await cleanupCommittedFixture(c1, i).catch(() => undefined);
        await Promise.all([c1.end(), c2.end()]);
      }
    });

    it("F4: post-lock capability and operator re-checks refuse invite_member, revoke_membership_invitation, and issue_admin_invitation when authority is removed while waiting on locks", async () => {
      const i = makeIds();
      const c1 = new Client({ connectionString: ADMIN_URL });
      const c2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([c1.connect(), c2.connect()]);

      try {
        await c1.query("begin");
        await c1.query(seedFixtureSql(i));
        await c1.query("commit");

        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;

        const pendingRes = await runCommittedAs(
          c1,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'finance', false, 'For F4 revoke race') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, staffEmail],
          },
        );

        const pendingId = String(
          readRow(readColumn(pendingRes.rows[0], "r")).invitation_id,
        );

        await c1.query("begin");
        await c1.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantA],
        );
        await c1.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [i.mAdminA2],
        );

        const inviteWaiting = runCommittedAs(
          c2,
          "authenticated",
          i.adminA2,
          "select public.invite_member($1, $2, 'staff', 'hr', false, 'Race invite')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA2 },
            params: [i.tenantA, staffEmail],
          },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await c1.query("commit");
        const inviteRaceOut = await inviteWaiting;
        expect(inviteRaceOut.code).toBe("42501");

        await c1.query(
          "update authz.memberships set is_tenant_admin = true where id = $1",
          [i.mAdminA2],
        );
        await c1.query("begin");
        await c1.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantA],
        );
        await c1.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [i.mAdminA2],
        );

        const revokeWaiting = runCommittedAs(
          c2,
          "authenticated",
          i.adminA2,
          "select public.revoke_membership_invitation($1, $2, 'Race revoke')",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA2 },
            params: [i.tenantA, pendingId],
          },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await c1.query("commit");
        const revokeRaceOut = await revokeWaiting;
        expect(revokeRaceOut.code).toBe("42501");

        await c1.query("begin");
        await c1.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantNoAdmin],
        );
        await c1.query(
          "delete from authz.platform_operators where user_id = $1",
          [i.operatorUser],
        );

        const opWaiting = runCommittedAs(
          c2,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Race operator')",
          {
            aal: "aal2",
            params: [i.tenantNoAdmin, staffEmail],
          },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await c1.query("commit");
        const opRaceOut = await opWaiting;
        expect(opRaceOut.code).toBe("42501");
      } finally {
        await c1.query("rollback").catch(() => undefined);
        await cleanupCommittedFixture(c1, i).catch(() => undefined);
        await Promise.all([c1.end(), c2.end()]);
      }
    });

    it("F1 & R6: concurrent double-accept, concurrent revoke-vs-accept, and concurrent issue_admin_invitation-vs-accept serialize cleanly with zero invariant violations (AL-2671 N4 1b fix round R5: the same login's two overlapping acceptances both get the first answer; base: one was refused 42501)", async () => {
      const i = makeIds();
      const barrier = new Client({ connectionString: ADMIN_URL });
      const c1 = new Client({ connectionString: ADMIN_URL });
      const c2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([barrier.connect(), c1.connect(), c2.connect()]);

      try {
        await barrier.query("begin");
        await barrier.query(seedFixtureSql(i));
        await barrier.query("commit");

        const staffEmail = `invitee-staff-${i.tenantA.slice(0, 8)}@example.org`;
        const missEmail = `invitee-miss-${i.tenantA.slice(0, 8)}@example.org`;

        const dblInv = readRow(
          readColumn(
            (
              await runCommittedAs(
                c1,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'staff', 'finance', false, 'Double accept race') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, staffEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        await barrier.query("begin");
        await barrier.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantA],
        );

        const a1 = runCommittedAs(
          c1,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [dblInv.selector, dblInv.verifier] },
        );

        const a2 = runCommittedAs(
          c2,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [dblInv.selector, dblInv.verifier] },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await barrier.query("rollback");
        const [r1, r2] = await Promise.all([a1, a2]);
        expect(r1.code, r1.message ?? "").toBeNull();
        expect(r2.code, r2.message ?? "").toBeNull();
        expect(readColumn(r2.rows[0], "r")).toEqual(
          readColumn(r1.rows[0], "r"),
        );

        const revInv = readRow(
          readColumn(
            (
              await runCommittedAs(
                c1,
                "authenticated",
                i.adminA,
                "select public.invite_member($1, $2, 'missionary', null, false, 'Revoke vs accept') as r",
                {
                  tenant: i.tenantA,
                  headers: { "x-asym-assignment": i.mAdminA },
                  params: [i.tenantA, missEmail],
                },
              )
            ).rows[0],
            "r",
          ),
        );

        await barrier.query("begin");
        await barrier.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantA],
        );

        const pRevoke = runCommittedAs(
          c1,
          "authenticated",
          i.adminA,
          "select public.revoke_membership_invitation($1, $2, 'Racing revoke') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, revInv.invitation_id],
          },
        );

        const pAccept = runCommittedAs(
          c2,
          "authenticated",
          i.inviteeMissionary,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [revInv.selector, revInv.verifier] },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await barrier.query("rollback");
        const [revOut, accOut] = await Promise.all([pRevoke, pAccept]);
        expect(
          [revOut.code === null, accOut.code === null].filter(Boolean),
        ).toHaveLength(1);

        const opInv = readRow(
          readColumn(
            (
              await runCommittedAs(
                c1,
                "authenticated",
                i.operatorUser,
                "select public.issue_admin_invitation($1, $2, 'development', 'First admin race') as r",
                { aal: "aal2", params: [i.tenantNoAdmin, staffEmail] },
              )
            ).rows[0],
            "r",
          ),
        );

        await barrier.query("begin");
        await barrier.query(
          "select 1 from public.tenants where id = $1 for update",
          [i.tenantNoAdmin],
        );

        const pAcceptAdmin = runCommittedAs(
          c1,
          "authenticated",
          i.inviteeStaff,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [opInv.selector, opInv.verifier] },
        );

        const pReissue = runCommittedAs(
          c2,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'hr', 'Racing reissue') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, missEmail] },
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        await barrier.query("rollback");
        await Promise.all([pAcceptAdmin, pReissue]);

        const invariantCheck = await c1.query(
          `select
             exists (
               select 1 from authz.memberships m
                where m.tenant_id = $1 and m.is_active and m.revoked_at is null and m.is_tenant_admin
             ) as has_admin,
             exists (
               select 1 from public.membership_invitations mi
                where mi.tenant_id = $1 and mi.purpose = 'operator_admin_invite' and mi.status = 'issued'
             ) as has_live_op_invite`,
          [i.tenantNoAdmin],
        );

        const row = readRow(invariantCheck.rows[0]);

        expect(
          readBoolean(readColumn(row, "has_admin")) &&
            readBoolean(readColumn(row, "has_live_op_invite")),
        ).toBe(false);
      } finally {
        await barrier.query("rollback").catch(() => undefined);
        await cleanupCommittedFixture(c1, i).catch(() => undefined);
        await Promise.all([barrier.end(), c1.end(), c2.end()]);
      }
    });

    it("R14: refuses issuer self-acceptance for both member and operator invitations with generic 42501", () =>
      tx(async (i) => {
        const tag = i.tenantA.slice(0, 8);
        const adminEmail = `admin-a-${tag}@example.org`;
        const opEmail = `op-${tag}@example.org`;
        const secondOpEmail = `nonop-${tag}@example.org`;

        const selfMemberRes = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'member_care', false, 'Admin invites self') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, adminEmail],
          },
        );

        expect(selfMemberRes.code, selfMemberRes.message ?? "").toBeNull();

        const selfMemberInv = readRow(readColumn(selfMemberRes.rows[0], "r"));

        const selfMemberAccept = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [selfMemberInv.selector, selfMemberInv.verifier] },
        );

        expect(selfMemberAccept.code).toBe("42501");
        expect(selfMemberAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const selfCareCount = await db.query<{ c: number }>(
          "select count(*)::int as c from authz.memberships where tenant_id = $1 and user_id = $2 and staff_role = 'member_care'",
          [i.tenantA, i.adminA],
        );

        expect(readRequiredRow(selfCareCount.rows[0]).c).toBe(0);

        const selfMemberStatus = await db.query<{ status: string }>(
          "select status from public.membership_invitations where id = $1",
          [selfMemberInv.invitation_id],
        );

        expect(readRequiredRow(selfMemberStatus.rows[0]).status).toBe("issued");

        const selfOpRes = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Operator invites self') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, opEmail] },
        );

        expect(selfOpRes.code, selfOpRes.message ?? "").toBeNull();
        const selfOpInv = readRow(readColumn(selfOpRes.rows[0], "r"));

        const selfOpAccept = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [selfOpInv.selector, selfOpInv.verifier] },
        );

        expect(selfOpAccept.code).toBe("42501");
        expect(selfOpAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const opNoAdminRows = await db.query<{ c: number }>(
          "select count(*)::int as c from authz.memberships where tenant_id = $1 and user_id = $2",
          [i.tenantNoAdmin, i.operatorUser],
        );

        expect(readRequiredRow(opNoAdminRows.rows[0]).c).toBe(0);

        const selfOpStatus = await db.query<{ status: string }>(
          "select status from public.membership_invitations where id = $1",
          [selfOpInv.invitation_id],
        );

        expect(readRequiredRow(selfOpStatus.rows[0]).status).toBe("issued");

        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'test-runner', 'Temporary operator for R14')",
          [i.nonOperatorUser],
        );

        const exOpSelfRes = await runAs(
          db,
          "authenticated",
          i.nonOperatorUser,
          "select public.issue_admin_invitation($1, $2, 'hr', 'Temporary operator invites self') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, secondOpEmail] },
        );

        expect(exOpSelfRes.code, exOpSelfRes.message ?? "").toBeNull();
        const exOpSelfInv = readRow(readColumn(exOpSelfRes.rows[0], "r"));

        await db.query(
          "delete from authz.platform_operators where user_id = $1",
          [i.nonOperatorUser],
        );

        const exOpSelfAccept = await runAs(
          db,
          "authenticated",
          i.nonOperatorUser,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [exOpSelfInv.selector, exOpSelfInv.verifier] },
        );

        expect(exOpSelfAccept.code).toBe("42501");
        expect(exOpSelfAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const exOpRows = await db.query<{ c: number }>(
          "select count(*)::int as c from authz.memberships where tenant_id = $1 and user_id = $2",
          [i.tenantNoAdmin, i.nonOperatorUser],
        );

        expect(readRequiredRow(exOpRows.rows[0]).c).toBe(0);
      }));

    it("R15: refuses platform-operator callers in accept_membership_invitation with generic 42501 independently of issuer", () =>
      tx(async (i) => {
        const tag = i.tenantA.slice(0, 8);
        const opEmail = `op-${tag}@example.org`;
        const secondOpEmail = `nonop-${tag}@example.org`;

        const opByAdminRes = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'finance', false, 'Admin invites operator') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, opEmail],
          },
        );

        expect(opByAdminRes.code, opByAdminRes.message ?? "").toBeNull();
        const opByAdminInv = readRow(readColumn(opByAdminRes.rows[0], "r"));

        const opByAdminAccept = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [opByAdminInv.selector, opByAdminInv.verifier] },
        );

        expect(opByAdminAccept.code).toBe("42501");
        expect(opByAdminAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const opTenantARows = await db.query<{ c: number }>(
          "select count(*)::int as c from authz.memberships where tenant_id = $1 and user_id = $2",
          [i.tenantA, i.operatorUser],
        );

        expect(readRequiredRow(opTenantARows.rows[0]).c).toBe(0);

        const opByAdminStatus = await db.query<{ status: string }>(
          "select status from public.membership_invitations where id = $1",
          [opByAdminInv.invitation_id],
        );

        expect(readRequiredRow(opByAdminStatus.rows[0]).status).toBe("issued");

        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'test-runner', 'Second operator for R15')",
          [i.nonOperatorUser],
        );

        const opToOpRes = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'finance', 'Operator invites other operator') as r",
          { aal: "aal2", params: [i.tenantNoAdmin, secondOpEmail] },
        );

        expect(opToOpRes.code, opToOpRes.message ?? "").toBeNull();
        const opToOpInv = readRow(readColumn(opToOpRes.rows[0], "r"));

        const opToOpAccept = await runAs(
          db,
          "authenticated",
          i.nonOperatorUser,
          "select public.accept_membership_invitation($1, $2) as r",
          { params: [opToOpInv.selector, opToOpInv.verifier] },
        );

        expect(opToOpAccept.code).toBe("42501");
        expect(opToOpAccept.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const secondOpRows = await db.query<{ c: number }>(
          "select count(*)::int as c from authz.memberships where tenant_id = $1 and user_id = $2",
          [i.tenantNoAdmin, i.nonOperatorUser],
        );

        expect(readRequiredRow(secondOpRows.rows[0]).c).toBe(0);
      }));

    it("R17: revoke_membership against invite_member (both orders) never deadlocks (40P01) and tenant-referencing inserts are not blocked while tenant locks are held", async () => {
      const i = makeIds();
      const observer = new Client({ connectionString: ADMIN_URL });
      const c1 = new Client({ connectionString: ADMIN_URL });
      const c2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([observer.connect(), c1.connect(), c2.connect()]);

      const waitForLock = async (pid: number) => {
        for (let attempt = 0; attempt < 150; attempt += 1) {
          const res = await observer.query<{ wait_event_type: string | null }>(
            "select wait_event_type from pg_stat_activity where pid = $1",
            [pid],
          );

          if (res.rows[0]?.wait_event_type === "Lock") {
            return;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        }

        throw new Error("Timed out waiting for concurrent session lock wait");
      };

      try {
        await observer.query("begin");
        await observer.query(seedFixtureSql(i));
        await observer.query("commit");

        const tag = i.tenantA.slice(0, 8);

        const c2Pid = readRequiredRow(
          (await c2.query<{ pid: number }>("select pg_backend_pid() as pid"))
            .rows[0],
        ).pid;

        await c1.query("begin");
        await c1.query("select private.hold_agent_work($1)", [i.tenantA]);
        await c1.query(
          `select 1 from authz.memberships
            where tenant_id = $1
              and ((is_tenant_admin and is_active) or id = $2 or id = $3)
            order by id
              for update`,
          [i.tenantA, i.mAdminA2, i.mStaffA],
        );

        const order1Invite = runCommittedAs(
          c2,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'finance', false, 'R17 order 1') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, `r17-o1-${tag}@example.org`],
          },
        );

        await waitForLock(c2Pid);

        const order1Revoke = await runAs(
          c1,
          "authenticated",
          i.adminA2,
          "select public.revoke_membership($1, $2, 'R17 revoke vs invite order 1') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA2 },
            params: [i.tenantA, i.mStaffA],
          },
        );

        await c1.query("commit");
        const order1InviteOut = await order1Invite;
        expect(order1Revoke.code, order1Revoke.message ?? "").toBeNull();
        expect(order1InviteOut.code, order1InviteOut.message ?? "").toBeNull();

        await c1.query("begin");

        const order2Invite = await runAs(
          c1,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'staff', 'hr', false, 'R17 order 2') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, `r17-o2-${tag}@example.org`],
          },
        );

        expect(order2Invite.code, order2Invite.message ?? "").toBeNull();

        const order2Revoke = runCommittedAs(
          c2,
          "authenticated",
          i.adminA2,
          "select public.revoke_membership($1, $2, 'R17 revoke vs invite order 2') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA2 },
            params: [i.tenantA, i.mMissionaryA],
          },
        );

        await waitForLock(c2Pid);
        await c1.query("commit");
        const order2RevokeOut = await order2Revoke;
        expect(order2RevokeOut.code, order2RevokeOut.message ?? "").toBeNull();

        await c1.query("begin");

        const lockInvite = await runAs(
          c1,
          "authenticated",
          i.adminA,
          "select public.invite_member($1, $2, 'missionary', null, false, 'R17 fk probe invite') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, `r17-fk1-${tag}@example.org`],
          },
        );

        expect(lockInvite.code, lockInvite.message ?? "").toBeNull();
        await c2.query("begin");
        await c2.query("set local lock_timeout = '1000ms'");
        await c2.query(
          "insert into public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details) values ($1::uuid, $2::uuid, 'r17_fk_probe', 'tenant', $3::text, '{}'::jsonb)",
          [i.tenantA, i.adminA2, i.tenantA],
        );
        await c2.query("commit");
        await c1.query("commit");

        await c1.query("begin");

        const lockOp = await runAs(
          c1,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'R17 fk probe operator') as r",
          {
            aal: "aal2",
            params: [i.tenantNoAdmin, `r17-fk2-${tag}@example.org`],
          },
        );

        expect(lockOp.code, lockOp.message ?? "").toBeNull();
        await c2.query("begin");
        await c2.query("set local lock_timeout = '1000ms'");
        await c2.query(
          "insert into public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details) values ($1::uuid, $2::uuid, 'r17_fk_probe_op', 'tenant', $3::text, '{}'::jsonb)",
          [i.tenantNoAdmin, i.operatorUser, i.tenantNoAdmin],
        );
        await c2.query("commit");
        await c1.query("commit");
      } finally {
        await c1.query("rollback").catch(() => undefined);
        await c2.query("rollback").catch(() => undefined);
        await cleanupCommittedFixture(observer, i).catch(() => undefined);
        await Promise.all([observer.end(), c1.end(), c2.end()]);
      }
    });

    it("catalog: ownership, SECURITY DEFINER/INVOKER, search_path, EXECUTE grants, and no auth reference in tenant_guard", () =>
      tx(async (i) => {
        const res = await db.query(
          `select p.oid::regprocedure::text as fn,
                  p.proowner::regrole::text as owner,
                  p.prosecdef as definer,
                  p.proconfig as config,
                  array(
                    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
                     order by 1
                  ) as grantees
             from pg_proc p
            where p.oid in (
              to_regprocedure('tenant_guard.invite_member(uuid,text,text,text,boolean,text)'),
              to_regprocedure('tenant_guard.revoke_membership_invitation(uuid,uuid,text)'),
              to_regprocedure('tenant_guard.accept_membership_invitation(text,text)'),
              to_regprocedure('platform.issue_admin_invitation(uuid,text,text,text)'),
              to_regprocedure('public.invite_member(uuid,text,text,text,boolean,text)'),
              to_regprocedure('public.revoke_membership_invitation(uuid,uuid,text)'),
              to_regprocedure('public.accept_membership_invitation(text,text)'),
              to_regprocedure('public.issue_admin_invitation(uuid,text,text,text)'),
              to_regprocedure('private.lock_tenant(uuid)'),
              to_regprocedure('private.resolve_invitation_for_caller(text,text,uuid)')
            )
            order by 1`,
        );

        expect(res.rows).toHaveLength(10);

        const byFn = Object.fromEntries(
          res.rows.map((r) => [String(readColumn(r, "fn")), r]),
        );

        expect(
          byFn["tenant_guard.invite_member(uuid,text,text,text,boolean,text)"],
        ).toMatchObject({
          owner: "tenant_guard",
          definer: true,
          config: ['search_path=""'],
          grantees: ["authenticated"],
        });
        expect(
          byFn["tenant_guard.revoke_membership_invitation(uuid,uuid,text)"],
        ).toMatchObject({
          owner: "tenant_guard",
          definer: true,
          config: ['search_path=""'],
          grantees: ["authenticated"],
        });
        expect(
          byFn["tenant_guard.accept_membership_invitation(text,text)"],
        ).toMatchObject({
          owner: "tenant_guard",
          definer: true,
          config: ['search_path=""'],
          grantees: ["authenticated"],
        });
        expect(
          byFn["platform.issue_admin_invitation(uuid,text,text,text)"],
        ).toMatchObject({
          owner: "postgres",
          definer: true,
          config: ['search_path=""'],
          grantees: ["authenticated"],
        });
        expect(byFn["private.lock_tenant(uuid)"]).toMatchObject({
          owner: "postgres",
          definer: true,
          config: ['search_path=""'],
          grantees: ["tenant_guard"],
        });
        expect(
          byFn["private.resolve_invitation_for_caller(text,text,uuid)"],
        ).toMatchObject({
          owner: "postgres",
          definer: true,
          config: ['search_path=""'],
          grantees: ["tenant_guard"],
        });

        for (const pubFn of [
          "invite_member(uuid,text,text,text,boolean,text)",
          "revoke_membership_invitation(uuid,uuid,text)",
          "accept_membership_invitation(text,text)",
          "issue_admin_invitation(uuid,text,text,text)",
        ]) {
          expect(byFn[pubFn], pubFn).toMatchObject({
            owner: "postgres",
            definer: false,
            config: ['search_path=""'],
            grantees: ["authenticated"],
          });
        }

        const direct = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select private.lock_tenant($1)",
          { params: [i.tenantA] },
        );

        expect(direct.code).toBe("42501");

        const resolveSrc = await db.query(
          "select prosrc from pg_proc where oid = to_regprocedure('private.resolve_invitation_for_caller(text,text,uuid)')",
        );

        expect(String(readColumn(resolveSrc.rows[0], "prosrc"))).toContain(
          "to_jsonb(u) ->> 'deleted_at'",
        );
        expect(String(readColumn(resolveSrc.rows[0], "prosrc"))).not.toMatch(
          /\bu\.deleted_at\b/,
        );
      }));
  },
);
