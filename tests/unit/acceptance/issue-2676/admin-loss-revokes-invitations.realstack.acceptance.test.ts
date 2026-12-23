import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const GENERIC_ACCEPT_REFUSAL = "Invitation is invalid or no longer available";

const ADMIN_LOSS_REASON =
  "Issuer is no longer an active organization administrator";

const ACCOUNT_REMOVED_REASON = "Issuer account was removed";

const MIGRATION_PATH =
  "supabase/migrations/20270174010000_al2676_revoke_admin_invitations.sql";

const ROLLBACK_PATH =
  "supabase/migrations/rollback_20270174010000_al2676_revoke_admin_invitations.sql";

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
  },
): Promise<RawOutcome> {
  await client.query("savepoint sp_run_as");

  let rows: unknown[];

  try {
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

    await client.query("select set_config('app.current_tenant_id', '', true)");
    await client.query("select set_config('request.headers', $1, true)", [
      JSON.stringify(headers),
    ]);
    await client.query(`set local role ${role}`);
    rows = (await client.query(sql, opts?.params ?? [])).rows;
    await client.query("reset role");
    await client.query("select set_config('app.current_tenant_id', '', true)");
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

function transactionBody(filePath: string): string {
  const sql = readFileSync(filePath, "utf-8").replaceAll("\r\n", "\n");
  const beginMarker = "\nBEGIN;\n";
  const commitMarker = "\nCOMMIT;";
  const start = sql.indexOf(beginMarker);
  const end = sql.lastIndexOf(commitMarker);
  expect(start, `${filePath} must wrap statements in BEGIN;`).toBeGreaterThan(
    -1,
  );
  expect(end, `${filePath} must close with COMMIT;`).toBeGreaterThan(start);

  return sql.slice(start + beginMarker.length, end);
}

function makeIds() {
  const tag = randomUUID().slice(0, 8);

  return {
    tag,
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    tenantNoAdmin: randomUUID(),
    adminA: randomUUID(),
    adminB: randomUUID(),
    staffA: randomUUID(),
    donorA: randomUUID(),
    inviteeX: randomUUID(),
    inviteeY: randomUUID(),
    inviteeZ: randomUUID(),
    inviteeB: randomUUID(),
    operatorUser: randomUUID(),
    mAdminA: randomUUID(),
    mAdminB: randomUUID(),
    mAdminAB: randomUUID(),
    mAdminB2: randomUUID(),
    mStaffA: randomUUID(),
    mDonorA: randomUUID(),
    emailX: `invitee-x-${tag}@example.org`,
    emailY: `invitee-y-${tag}@example.org`,
    emailZ: `invitee-z-${tag}@example.org`,
    emailB: `invitee-b-${tag}@example.org`,
  };
}

function seedFixtureSql(i: ReturnType<typeof makeIds>) {
  return `
    insert into public.tenants (id, name, slug, status) values
      ('${i.tenantA}', 'AL-2676 Org A', 'al2676-org-a-${i.tag}', 'active'),
      ('${i.tenantB}', 'AL-2676 Org B', 'al2676-org-b-${i.tag}', 'active'),
      ('${i.tenantNoAdmin}', 'AL-2676 Org NoAdmin', 'al2676-org-na-${i.tag}', 'active');

    insert into auth.users (id, email, email_confirmed_at) values
      ('${i.adminA}', 'admin-a-${i.tag}@example.org', now()),
      ('${i.adminB}', 'admin-b-${i.tag}@example.org', now()),
      ('${i.staffA}', 'staff-a-${i.tag}@example.org', now()),
      ('${i.donorA}', 'donor-a-${i.tag}@example.org', now()),
      ('${i.inviteeX}', '${i.emailX}', now()),
      ('${i.inviteeY}', '${i.emailY}', now()),
      ('${i.inviteeZ}', '${i.emailZ}', now()),
      ('${i.inviteeB}', '${i.emailB}', now()),
      ('${i.operatorUser}', 'op-${i.tag}@example.org', now());

    insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by) values
      ('${i.mAdminA}', '${i.adminA}', '${i.tenantA}', 'staff', 'development', true, true, '${i.adminB}'),
      ('${i.mAdminB}', '${i.adminB}', '${i.tenantA}', 'staff', 'hr', true, true, '${i.adminB}'),
      ('${i.mAdminAB}', '${i.adminA}', '${i.tenantB}', 'staff', 'development', true, true, '${i.adminB}'),
      ('${i.mAdminB2}', '${i.adminB}', '${i.tenantB}', 'staff', 'hr', true, true, '${i.adminB}'),
      ('${i.mStaffA}', '${i.staffA}', '${i.tenantA}', 'staff', 'finance', false, true, '${i.adminB}'),
      ('${i.mDonorA}', '${i.donorA}', '${i.tenantA}', 'donor', null, false, true, '${i.adminB}');

    insert into authz.platform_operators (user_id, added_by, reason) values
      ('${i.operatorUser}', 'acceptance-fixture', 'AL-2676 operator control');
  `;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2676: losing live administrator status revokes open organization invitations in the same transaction",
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

    async function inviteViaRpc(
      tenantId: string,
      issuerUserId: string,
      issuerAssignmentId: string,
      email: string,
      role: "staff" | "missionary",
      staffRole: string | null,
      isTenantAdmin: boolean,
      reason: string,
    ) {
      const res = await runAs(
        db,
        "authenticated",
        issuerUserId,
        "select public.invite_member($1, $2, $3, $4, $5, $6) as r",
        {
          tenant: tenantId,
          headers: { "x-asym-assignment": issuerAssignmentId },
          params: [tenantId, email, role, staffRole, isTenantAdmin, reason],
        },
      );

      expect(res.code, res.message ?? "").toBeNull();

      const invitation = readRow(readColumn(res.rows[0], "r"));

      return {
        ...invitation,
        invitation_id: readText(invitation.invitation_id),
        selector: readText(invitation.selector),
        verifier: readText(invitation.verifier),
      };
    }

    async function readUpdatedAt(membershipId: string): Promise<string> {
      const res = await db.query<{ updated_at: string }>(
        "select updated_at::text as updated_at from authz.memberships where id = $1",
        [membershipId],
      );

      expect(res.rows).toHaveLength(1);

      return readRequiredRow(res.rows[0]).updated_at;
    }

    async function acceptInvitation(
      userId: string,
      selector: string,
      verifier: string,
    ) {
      return await runAs(
        db,
        "authenticated",
        userId,
        "select public.accept_membership_invitation($1, $2) as r",
        { params: [selector, verifier] },
      );
    }

    it("revokes all open invitations issued by an administrator when revoked via revoke_membership, blocks acceptance and minting, writes structured audit rows, and exposes revocation_reason through the additive reader", () =>
      tx(async (i) => {
        const staffAdminInvite = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailX,
          "staff",
          "finance",
          true,
          "Backdoor admin invite",
        );

        const missionaryInvite = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailY,
          "missionary",
          null,
          false,
          "Missionary onboarding",
        );

        await db.query(
          "insert into public.tenant_email_settings (tenant_id, is_connected, domain_authenticated, resend_api_key_encrypted, default_from_email, default_from_name) values ($1, true, true, 'fixture-key', 'noreply@example.org', 'Org A')",
          [i.tenantA],
        );

        const queuedRes = await runAs(
          db,
          "authenticated",
          i.adminA,
          "select public.create_member_invitation($1, $2, 'staff', 'mobilizer', false, 'Queued invite', $3) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminA },
            params: [i.tenantA, i.emailZ, randomUUID()],
          },
        );

        expect(queuedRes.code, queuedRes.message ?? "").toBeNull();

        const queued = readRow(readColumn(queuedRes.rows[0], "r"));

        expect(queued.outcome).toBe("queued");

        await db.query(
          "update public.workflow_dispatch_requests set status = 'dispatched', dispatch_attempts = 1, dispatched_at = now() where id = $1",
          [queued.dispatch_id],
        );

        const revokeRes = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.revoke_membership($1, $2, $3) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, i.mAdminA, "Departed administrator"],
          },
        );

        expect(revokeRes.code, revokeRes.message ?? "").toBeNull();

        const invitationIds = [
          staffAdminInvite.invitation_id,
          missionaryInvite.invitation_id,
          queued.invitation_id,
        ];

        const rows = await db.query<{
          id: string;
          status: string;
          revoked_at: Date | null;
          revoked_by: string | null;
          revocation_reason: string | null;
        }>(
          `select id, status, revoked_at, revoked_by, revocation_reason
             from public.membership_invitations
            where id = any($1::uuid[])
            order by id`,
          [invitationIds],
        );

        expect(rows.rows).toHaveLength(3);

        for (const row of rows.rows) {
          expect(row.status).toBe("revoked");
          expect(row.revoked_at).not.toBeNull();
          expect(row.revoked_by).toBe(i.adminB);
          expect(row.revocation_reason).toBe(ADMIN_LOSS_REASON);
        }

        const audits = await db.query<{
          user_id: string | null;
          action: string;
          resource_type: string;
          resource_id: string;
          details: unknown;
        }>(
          `select user_id, action, resource_type, resource_id, details
             from public.audit_logs
            where tenant_id = $1
              and action = 'membership_invitation_revoked'
              and resource_id = any($2::text[])
            order by resource_id`,
          [i.tenantA, invitationIds],
        );

        expect(audits.rows).toHaveLength(3);

        for (const audit of audits.rows) {
          expect(audit.user_id).toBe(i.adminB);
          expect(audit.resource_type).toBe("membership_invitation");
          expect(audit.details).toMatchObject({
            reason: ADMIN_LOSS_REASON,
            automatic: true,
            trigger_cause: "membership_revoked",
            issuer_user_id: i.adminA,
            invitation_id: audit.resource_id,
            purpose: "member_invite",
          });
          expect(readColumn(audit.details, "email")).toEqual(
            expect.any(String),
          );
          expect(readColumn(audit.details, "revoked_at")).toEqual(
            expect.any(String),
          );
          expect(audit.details).not.toHaveProperty("selector");
          expect(audit.details).not.toHaveProperty("verifier");
          expect(audit.details).not.toHaveProperty("verifier_digest");
        }

        const acceptX = await acceptInvitation(
          i.inviteeX,
          staffAdminInvite.selector,
          staffAdminInvite.verifier,
        );

        expect(acceptX.code).toBe("42501");
        expect(acceptX.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const acceptY = await acceptInvitation(
          i.inviteeY,
          missionaryInvite.selector,
          missionaryInvite.verifier,
        );

        expect(acceptY.code).toBe("42501");
        expect(acceptY.message).toBe(GENERIC_ACCEPT_REFUSAL);

        const mint = await runAs(
          db,
          "service_role",
          null,
          "select public.mint_member_invitation($1, 1) as r",
          { params: [queued.dispatch_id] },
        );

        expect(mint.code).toBe("42501");

        await inviteViaRpc(
          i.tenantB,
          i.adminB,
          i.mAdminB2,
          i.emailB,
          "missionary",
          null,
          false,
          "Another organization's invitation",
        );

        const listed = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select * from public.tenant_membership_invitations_list($1)",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA],
          },
        );

        expect(listed.code, listed.message ?? "").toBeNull();
        expect(listed.rows).toHaveLength(3);

        for (const item of listed.rows) {
          expect(item.status).toBe("revoked");
          expect(item.revoked_at).not.toBeNull();
          expect(item.revocation_reason).toBe(ADMIN_LOSS_REASON);
          expect(item).not.toHaveProperty("selector");
          expect(item).not.toHaveProperty("verifier_digest");
        }

        for (const [label, role, sub, hdrs] of [
          [
            "non-admin staff",
            "authenticated",
            i.staffA,
            { "x-asym-tenant": i.tenantA, "x-asym-assignment": i.mStaffA },
          ],
          [
            "donor",
            "authenticated",
            i.donorA,
            { "x-asym-tenant": i.tenantA, "x-asym-assignment": i.mDonorA },
          ],
          [
            "other tenant header",
            "authenticated",
            i.adminB,
            { "x-asym-tenant": i.tenantB, "x-asym-assignment": i.mAdminB2 },
          ],
          ["anon", "anon", null, {}],
        ] as const) {
          const refused = await runAs(
            db,
            role,
            sub,
            "select * from public.tenant_membership_invitations_list($1)",
            { headers: hdrs, params: [i.tenantA] },
          );

          expect([label, refused.code]).toEqual([label, "42501"]);
        }

        const legacyList = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select * from public.tenant_membership_invitations($1)",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA],
          },
        );

        expect(legacyList.code, legacyList.message ?? "").toBeNull();
        expect(legacyList.rows).toHaveLength(3);
        expect(Object.keys(readRequiredRow(legacyList.rows[0])).sort()).toEqual(
          [
            "created_at",
            "delivery_mode",
            "email",
            "expires_at",
            "id",
            "is_tenant_admin",
            "mail_delivery",
            "purpose",
            "role",
            "staff_role",
            "status",
            "tenant_id",
          ],
        );
      }));

    it("revokes open invitations when change_membership_role drops is_tenant_admin, keeps them when a sub-role change retains admin or another live admin row exists, and enforces on direct UPDATE/DELETE", () =>
      tx(async (i) => {
        const inviteRetainedSubrole = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailX,
          "staff",
          "finance",
          true,
          "Issued before sub-role move",
        );

        const updatedAt1 = await readUpdatedAt(i.mAdminA);

        const moveKeepAdmin = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.change_membership_role($1, $2, 'staff', 'mobilizer', true, 'Move sub-role keeping admin', $3::timestamptz) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, i.mAdminA, updatedAt1],
          },
        );

        expect(moveKeepAdmin.code, moveKeepAdmin.message ?? "").toBeNull();

        const newAdminRowId = readText(
          readColumn(moveKeepAdmin.rows[0], "r", "membership_id"),
        );

        const stillIssued = await db.query<{ status: string }>(
          "select status from public.membership_invitations where id = $1",
          [inviteRetainedSubrole.invitation_id],
        );

        expect(
          readRequiredRow(stillIssued.rows[0]).status,
          "sub-role change retaining is_tenant_admin must not falsely revoke open invitations",
        ).toBe("issued");

        const secondAdminRowId = randomUUID();
        await db.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by) values ($1, $2, $3, 'staff', 'finance', true, true, $4)",
          [secondAdminRowId, i.adminA, i.tenantA, i.adminB],
        );

        const revokeFirstOfTwo = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.revoke_membership($1, $2, 'Drop first of two admin rows') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, newAdminRowId],
          },
        );

        expect(
          revokeFirstOfTwo.code,
          revokeFirstOfTwo.message ?? "",
        ).toBeNull();
        expect(
          readRequiredRow(
            (
              await db.query<{ status: string }>(
                "select status from public.membership_invitations where id = $1",
                [inviteRetainedSubrole.invitation_id],
              )
            ).rows[0],
          ).status,
          "multi-row admin safety: second live admin row keeps open invitation issued",
        ).toBe("issued");

        const updatedAt2 = await readUpdatedAt(secondAdminRowId);

        const demoteRes = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.change_membership_role($1, $2, 'staff', 'finance', false, 'Remove admin flag', $3::timestamptz) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, secondAdminRowId, updatedAt2],
          },
        );

        expect(demoteRes.code, demoteRes.message ?? "").toBeNull();

        const afterDemote = await db.query<{
          status: string;
          revoked_at: Date | null;
          revoked_by: string | null;
          revocation_reason: string | null;
        }>(
          "select status, revoked_at, revoked_by, revocation_reason from public.membership_invitations where id = $1",
          [inviteRetainedSubrole.invitation_id],
        );

        expect(afterDemote.rows[0]).toMatchObject({
          status: "revoked",
          revoked_by: i.adminB,
          revocation_reason: ADMIN_LOSS_REASON,
        });
        expect(readRequiredRow(afterDemote.rows[0]).revoked_at).not.toBeNull();

        const demoteAudit = await db.query<{
          details: unknown;
        }>(
          "select details from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_revoked' and resource_id = $2",
          [i.tenantA, inviteRetainedSubrole.invitation_id],
        );

        expect(demoteAudit.rows).toHaveLength(1);
        expect(readRequiredRow(demoteAudit.rows[0]).details).toMatchObject({
          reason: ADMIN_LOSS_REASON,
          automatic: true,
          trigger_cause: "admin_role_removed",
          issuer_user_id: i.adminA,
        });

        const acceptDemoted = await acceptInvitation(
          i.inviteeX,
          inviteRetainedSubrole.selector,
          inviteRetainedSubrole.verifier,
        );

        expect(acceptDemoted.code).toBe("42501");

        await db.query(
          "update authz.memberships set is_tenant_admin = true where id = $1",
          [secondAdminRowId],
        );

        const directInvite = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          secondAdminRowId,
          i.emailY,
          "missionary",
          null,
          false,
          "Direct SQL deletion test",
        );

        await db.query("delete from authz.memberships where id = $1", [
          secondAdminRowId,
        ]);

        const afterDirectDelete = await db.query<{
          status: string;
          revocation_reason: string | null;
        }>(
          "select status, revocation_reason from public.membership_invitations where id = $1",
          [directInvite.invitation_id],
        );

        expect(afterDirectDelete.rows[0]).toEqual({
          status: "revoked",
          revocation_reason: ADMIN_LOSS_REASON,
        });
      }));

    it("revokes open invitations and writes one audit row on auth.users deletion regardless of FK trigger execution order", () =>
      tx(async (i) => {
        const inviteOnDelete = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailX,
          "staff",
          "finance",
          true,
          "Issued before account deletion",
        );

        await db.query(
          "with gone as (delete from authz.memberships where user_id = $1) delete from auth.users where id = $1",
          [i.adminA],
        );

        const row = await db.query<{
          status: string;
          invited_by: string | null;
          revoked_at: Date | null;
          revoked_by: string | null;
          revocation_reason: string | null;
        }>(
          "select status, invited_by, revoked_at, revoked_by, revocation_reason from public.membership_invitations where id = $1",
          [inviteOnDelete.invitation_id],
        );

        expect(row.rows[0]).toMatchObject({
          status: "revoked",
          invited_by: null,
          revoked_by: null,
          revocation_reason: ACCOUNT_REMOVED_REASON,
        });
        expect(readRequiredRow(row.rows[0]).revoked_at).not.toBeNull();

        const audits = await db.query<{
          user_id: string | null;
          details: unknown;
        }>(
          "select user_id, details from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_revoked' and resource_id = $2",
          [i.tenantA, inviteOnDelete.invitation_id],
        );

        expect(audits.rows).toHaveLength(1);
        expect(readRequiredRow(audits.rows[0]).user_id).toBeNull();
        expect(readRequiredRow(audits.rows[0]).details).toMatchObject({
          reason: ACCOUNT_REMOVED_REASON,
          automatic: true,
          trigger_cause: "issuer_account_deleted",
          issuer_user_id: i.adminA,
          invitation_id: inviteOnDelete.invitation_id,
          email: i.emailX.toLowerCase(),
          purpose: "member_invite",
        });

        const acceptDeleted = await acceptInvitation(
          i.inviteeX,
          inviteOnDelete.selector,
          inviteOnDelete.verifier,
        );

        expect(acceptDeleted.code).toBe("42501");

        const setNullOrderInvite = await inviteViaRpc(
          i.tenantA,
          i.adminB,
          i.mAdminB,
          i.emailY,
          "missionary",
          null,
          false,
          "Simulated SET NULL before membership delete",
        );

        await db.query(
          "update public.membership_invitations set invited_by = null where id = $1",
          [setNullOrderInvite.invitation_id],
        );
        await db.query("delete from authz.memberships where id = $1", [
          i.mAdminB,
        ]);

        const setNullRow = await db.query<{
          status: string;
          revocation_reason: string | null;
        }>(
          "select status, revocation_reason from public.membership_invitations where id = $1",
          [setNullOrderInvite.invitation_id],
        );

        expect(setNullRow.rows[0]).toEqual({
          status: "revoked",
          revocation_reason: ACCOUNT_REMOVED_REASON,
        });

        const setNullAudits = await db.query<{
          details: unknown;
        }>(
          "select details from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_revoked' and resource_id = $2",
          [i.tenantA, setNullOrderInvite.invitation_id],
        );

        expect(setNullAudits.rows).toHaveLength(1);
        expect(readRequiredRow(setNullAudits.rows[0]).details).toMatchObject({
          reason: ACCOUNT_REMOVED_REASON,
          automatic: true,
          trigger_cause: "issuer_account_deleted",
          issuer_user_id: i.adminB,
          email: i.emailY.toLowerCase(),
        });
      }));

    it("preserves other-tenant invitations, already-accepted invitations, and operator-issued invitations, while persisting manual and operator revocation reasons", () =>
      tx(async (i) => {
        const inviteInA = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailX,
          "staff",
          "finance",
          false,
          "Tenant A open invite",
        );

        const acceptedInA = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailY,
          "missionary",
          null,
          false,
          "Tenant A accepted invite",
        );

        const manualRevokeInA = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailZ,
          "staff",
          "hr",
          false,
          "Tenant A manual revoke target",
        );

        const inviteInB = await inviteViaRpc(
          i.tenantB,
          i.adminA,
          i.mAdminAB,
          i.emailB,
          "staff",
          "finance",
          false,
          "Tenant B open invite",
        );

        const acceptedRes = await acceptInvitation(
          i.inviteeY,
          acceptedInA.selector,
          acceptedInA.verifier,
        );

        expect(acceptedRes.code, acceptedRes.message ?? "").toBeNull();

        const manualRes = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.revoke_membership_invitation($1, $2, $3) as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, manualRevokeInA.invitation_id, "Mistyped role"],
          },
        );

        expect(manualRes.code, manualRes.message ?? "").toBeNull();

        const op1Res = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', $3) as r",
          {
            aal: "aal2",
            params: [i.tenantNoAdmin, i.emailX, "Initial operator invite"],
          },
        );

        expect(op1Res.code, op1Res.message ?? "").toBeNull();

        const op1Id = readText(
          readColumn(op1Res.rows[0], "r", "invitation_id"),
        );

        const op2Res = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'hr', $3) as r",
          {
            aal: "aal2",
            params: [i.tenantNoAdmin, i.emailY, "Replacement operator handoff"],
          },
        );

        expect(op2Res.code, op2Res.message ?? "").toBeNull();

        const op2Id = readText(
          readColumn(op2Res.rows[0], "r", "invitation_id"),
        );

        const mNoAdminLoss = randomUUID();
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
           values ($1, $2, $3, 'staff', 'development', true, true)`,
          [mNoAdminLoss, i.adminA, i.tenantNoAdmin],
        );
        await db.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [mNoAdminLoss],
        );

        const revokeAdminA = await runAs(
          db,
          "authenticated",
          i.adminB,
          "select public.revoke_membership($1, $2, 'Offboarding Admin A from Org A') as r",
          {
            tenant: i.tenantA,
            headers: { "x-asym-assignment": i.mAdminB },
            params: [i.tenantA, i.mAdminA],
          },
        );

        expect(revokeAdminA.code, revokeAdminA.message ?? "").toBeNull();

        const states = await db.query<{
          id: string;
          status: string;
          revocation_reason: string | null;
        }>(
          "select id, status, revocation_reason from public.membership_invitations where id = any($1::uuid[])",
          [
            [
              inviteInA.invitation_id,
              acceptedInA.invitation_id,
              manualRevokeInA.invitation_id,
              inviteInB.invitation_id,
              op1Id,
              op2Id,
            ],
          ],
        );

        const byId = new Map(states.rows.map((row) => [row.id, row]));

        expect(byId.get(inviteInA.invitation_id)).toMatchObject({
          status: "revoked",
          revocation_reason: ADMIN_LOSS_REASON,
        });
        expect(byId.get(acceptedInA.invitation_id)).toMatchObject({
          status: "accepted",
          revocation_reason: null,
        });
        expect(byId.get(manualRevokeInA.invitation_id)).toMatchObject({
          status: "revoked",
          revocation_reason: "Mistyped role",
        });
        expect(byId.get(inviteInB.invitation_id)).toMatchObject({
          status: "issued",
          revocation_reason: null,
        });
        expect(byId.get(op1Id)).toMatchObject({
          status: "revoked",
          revocation_reason: "Replacement operator handoff",
        });
        expect(byId.get(op2Id)).toMatchObject({
          status: "issued",
          revocation_reason: null,
        });

        const acceptInB = await acceptInvitation(
          i.inviteeB,
          inviteInB.selector,
          inviteInB.verifier,
        );

        expect(acceptInB.code, acceptInB.message ?? "").toBeNull();
      }));

    it("supports clean companion rollback, revokes pre-existing orphaned member invitations on reapply, and restores triggers and additive reader", () =>
      tx(async (i) => {
        const rollbackBody = transactionBody(ROLLBACK_PATH);
        const forwardBody = transactionBody(MIGRATION_PATH);

        await db.query(rollbackBody);

        const afterRollback = await db.query<{
          has_column: boolean;
          has_reader: boolean;
          has_trigger_memberships: boolean;
          has_trigger_invitations: boolean;
          field_policy_count: number;
        }>(`
          select
            exists (
              select 1 from pg_attribute
               where attrelid = 'public.membership_invitations'::regclass
                 and attname = 'revocation_reason'
                 and not attisdropped
            ) as has_column,
            to_regprocedure('public.tenant_membership_invitations_list(uuid)') is not null as has_reader,
            exists (
              select 1 from pg_trigger
               where tgrelid = 'authz.memberships'::regclass
                 and tgname = 'authz_memberships_revoke_admin_invitations'
                 and not tgisinternal
            ) as has_trigger_memberships,
            exists (
              select 1 from pg_trigger
               where tgrelid = 'public.membership_invitations'::regclass
                 and tgname = 'membership_invitations_revoke_on_issuer_cleared'
                 and not tgisinternal
            ) as has_trigger_invitations,
            (
              select count(*)::int from public.field_policies
               where record_type = 'membership_invitations'
                 and field_key = 'revocation_reason'
            ) as field_policy_count
        `);

        expect(afterRollback.rows[0]).toEqual({
          has_column: false,
          has_reader: false,
          has_trigger_memberships: false,
          has_trigger_invitations: false,
          field_policy_count: 0,
        });

        const orphanNotAdmin = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailX,
          "staff",
          "finance",
          true,
          "Orphaned before migration",
        );

        const orphanNullIssuer = await inviteViaRpc(
          i.tenantA,
          i.adminA,
          i.mAdminA,
          i.emailY,
          "missionary",
          null,
          false,
          "Orphaned null issuer before migration",
        );

        const liveOpInvite = await runAs(
          db,
          "authenticated",
          i.operatorUser,
          "select public.issue_admin_invitation($1, $2, 'development', 'Live operator invite during reapply') as r",
          {
            aal: "aal2",
            params: [i.tenantNoAdmin, i.emailZ],
          },
        );

        expect(liveOpInvite.code, liveOpInvite.message ?? "").toBeNull();

        const liveOpId = readText(
          readColumn(liveOpInvite.rows[0], "r", "invitation_id"),
        );

        await db.query(
          "update authz.memberships set is_active = false where id = $1",
          [i.mAdminA],
        );
        await db.query(
          "update public.membership_invitations set invited_by = null where id = $1",
          [orphanNullIssuer.invitation_id],
        );

        await db.query(forwardBody);

        const afterReapply = await db.query<{
          id: string;
          status: string;
          revocation_reason: string | null;
        }>(
          "select id, status, revocation_reason from public.membership_invitations where id = any($1::uuid[])",
          [
            [
              orphanNotAdmin.invitation_id,
              orphanNullIssuer.invitation_id,
              liveOpId,
            ],
          ],
        );

        const byId = new Map(afterReapply.rows.map((row) => [row.id, row]));
        expect(byId.get(orphanNotAdmin.invitation_id)).toEqual({
          id: orphanNotAdmin.invitation_id,
          status: "revoked",
          revocation_reason: ADMIN_LOSS_REASON,
        });
        expect(byId.get(orphanNullIssuer.invitation_id)).toEqual({
          id: orphanNullIssuer.invitation_id,
          status: "revoked",
          revocation_reason: ACCOUNT_REMOVED_REASON,
        });
        expect(byId.get(liveOpId)).toEqual({
          id: liveOpId,
          status: "issued",
          revocation_reason: null,
        });

        const orphanAudits = await db.query<{ resource_id: string }>(
          "select resource_id from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_revoked' and resource_id = any($2::text[]) order by resource_id",
          [
            i.tenantA,
            [orphanNotAdmin.invitation_id, orphanNullIssuer.invitation_id],
          ],
        );

        expect(orphanAudits.rows.map((r) => r.resource_id)).toEqual(
          [orphanNotAdmin.invitation_id, orphanNullIssuer.invitation_id].sort(),
        );
      }));

    it("serializes concurrent demotions of two admin memberships so the open invitation is revoked", async () => {
      const i = makeIds();
      const secondAdminRowId = randomUUID();
      const tx1 = new Client({ connectionString: ADMIN_URL });
      const tx2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([tx1.connect(), tx2.connect()]);
      let inviteId = "";

      try {
        await db.query("begin");

        try {
          await db.query(seedFixtureSql(i));
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by) values ($1, $2, $3, 'staff', 'finance', true, true, $4)",
            [secondAdminRowId, i.adminA, i.tenantA, i.adminB],
          );

          const issued = await inviteViaRpc(
            i.tenantA,
            i.adminA,
            i.mAdminA,
            i.emailX,
            "staff",
            "finance",
            false,
            "Concurrent dual-admin demotion race check",
          );

          inviteId = issued.invitation_id;
          await db.query("commit");
        } catch (error) {
          await db.query("rollback").catch(() => {});
          throw error;
        }

        await tx1.query("begin");
        await tx2.query("begin");
        await tx1.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [i.mAdminA],
        );

        let tx2Completed = false;

        const tx2Update = tx2
          .query(
            "update authz.memberships set is_tenant_admin = false where id = $1",
            [secondAdminRowId],
          )
          .then((res) => {
            tx2Completed = true;

            return res;
          });

        await new Promise((resolve) => {
          setTimeout(resolve, 120);
        });
        expect(
          tx2Completed,
          "second concurrent demotion must wait on the issuer/tenant advisory lock until tx1 commits",
        ).toBe(false);

        await tx1.query("commit");
        await tx2Update;
        await tx2.query("commit");

        const invAfter = await db.query<{
          status: string;
          revocation_reason: string | null;
        }>(
          "select status, revocation_reason from public.membership_invitations where id = $1",
          [inviteId],
        );

        expect(invAfter.rows[0]).toEqual({
          status: "revoked",
          revocation_reason: ADMIN_LOSS_REASON,
        });

        const auditRows = await db.query<{ resource_id: string }>(
          "select resource_id from public.audit_logs where tenant_id = $1 and action = 'membership_invitation_revoked' and resource_id = $2",
          [i.tenantA, inviteId],
        );

        expect(auditRows.rows).toHaveLength(1);
      } finally {
        await tx1.query("rollback").catch(() => {});
        await tx2.query("rollback").catch(() => {});
        await Promise.all([
          tx1.end().catch(() => {}),
          tx2.end().catch(() => {}),
        ]);
        await db
          .query(
            "delete from public.audit_logs where tenant_id = any($1::uuid[])",
            [[i.tenantA, i.tenantB, i.tenantNoAdmin]],
          )
          .catch(() => {});
        await db
          .query(
            "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
            [[i.tenantA, i.tenantB, i.tenantNoAdmin]],
          )
          .catch(() => {});
        await db
          .query(
            "delete from authz.memberships where tenant_id = any($1::uuid[])",
            [[i.tenantA, i.tenantB, i.tenantNoAdmin]],
          )
          .catch(() => {});
        await db
          .query("delete from authz.platform_operators where user_id = $1", [
            i.operatorUser,
          ])
          .catch(() => {});
        await db
          .query("delete from public.tenants where id = any($1::uuid[])", [
            [i.tenantA, i.tenantB, i.tenantNoAdmin],
          ])
          .catch(() => {});
        await db
          .query("delete from auth.sessions where user_id = any($1::uuid[])", [
            [
              i.adminA,
              i.adminB,
              i.staffA,
              i.donorA,
              i.inviteeX,
              i.inviteeY,
              i.inviteeZ,
              i.inviteeB,
              i.operatorUser,
            ],
          ])
          .catch(() => {});
        await db
          .query("delete from auth.users where id = any($1::uuid[])", [
            [
              i.adminA,
              i.adminB,
              i.staffA,
              i.donorA,
              i.inviteeX,
              i.inviteeY,
              i.inviteeZ,
              i.inviteeB,
              i.operatorUser,
            ],
          ])
          .catch(() => {});
      }
    });
  },
);
