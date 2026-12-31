import { proveOnlyProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { assert, afterAll, beforeAll, describe, expect, it } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";

const GENERIC_REFUSAL = "Invitation is invalid or no longer available";

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2676 WP3c: invitations, acceptance, directory updated_at, and role-change concurrency through PostgREST (D-18: AL-2676, D-16 ruling on caller_assignment Q3: api() sends empty-string scope headers instead of dropping them)",
  () => {
    const tenantId = randomUUID();
    const adminMembershipId = randomUUID();
    const staffMembershipId = randomUUID();
    const missionaryMembershipId = randomUUID();

    let db: Client | undefined;
    const createdUserIds: string[] = [];

    let adminToken = "";
    let adminUserId = "";
    let staffToken = "";
    let missionaryToken = "";
    let donorInviteeToken = "";
    let donorInviteeEmail = "";
    let donorInviteeId = "";
    let softDeletedToken = "";
    let softDeletedEmail = "";
    let softDeletedId = "";

    async function api(
      path: string,
      key: string,
      bearer: string,
      options?: {
        body?: object;
        method?: string;
        tenant?: string;
        assignment?: string;
      },
    ) {
      const headers = {
        apikey: key,
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        ...(options?.tenant !== undefined && {
          "x-asym-tenant": options.tenant,
        }),
        ...(options?.assignment !== undefined && {
          "x-asym-assignment": options.assignment,
        }),
      };

      return await fetch(`${url}/${path}`, {
        method: options?.method ?? (options?.body ? "POST" : "GET"),
        headers,
        body: options?.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    }

    async function createUserAndSignIn(label: string) {
      assert(anon !== undefined);
      assert(service !== undefined);
      const email = `wp3c-pg-${label}-${randomUUID()}@example.test`;
      const password = `wp3c-${randomUUID()}`;

      const created = await api("auth/v1/admin/users", service, service, {
        body: { email, password, email_confirm: true },
      });

      expect(created.ok, `createUser ${label}: ${created.status}`).toBe(true);
      const id = readText(readColumn(await created.json(), "id"));
      createdUserIds.push(id);

      const login = await api("auth/v1/token?grant_type=password", anon, anon, {
        body: { email, password },
      });

      expect(login.ok, `signIn ${label}: ${login.status}`).toBe(true);

      const token = readText(readColumn(await login.json(), "access_token"));

      return { id, email, token };
    }

    beforeAll(async () => {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname) ||
        !isLoopbackDatabaseUrl(database)
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      const admin = await createUserAndSignIn("admin");
      const staff = await createUserAndSignIn("staff");
      const missionary = await createUserAndSignIn("missionary");
      const donorInvitee = await createUserAndSignIn("donor-invitee");
      const softDeleted = await createUserAndSignIn("soft-deleted");

      adminToken = admin.token;
      adminUserId = admin.id;
      staffToken = staff.token;
      missionaryToken = missionary.token;
      donorInviteeToken = donorInvitee.token;
      donorInviteeEmail = donorInvitee.email;
      donorInviteeId = donorInvitee.id;
      softDeletedToken = softDeleted.token;
      softDeletedEmail = softDeleted.email;
      softDeletedId = softDeleted.id;

      db = new Client({ connectionString: database });
      await db.connect();

      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'WP3c PostgREST Fixture', $2, 'active')",
          [tenantId, `wp3c-pg-${tenantId.slice(0, 8)}`],
        );
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
           values
             ($1, $2, $3, 'staff', 'development', true),
             ($4, $5, $3, 'staff', 'hr', false),
             ($6, $7, $3, 'missionary', null, false),
             (gen_random_uuid(), $8, $3, 'donor', null, false)`,
          [
            adminMembershipId,
            admin.id,
            tenantId,
            staffMembershipId,
            staff.id,
            missionaryMembershipId,
            missionary.id,
            donorInvitee.id,
          ],
        );
        await proveOnlyProviderSession(db, admin.id, tenantId);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    async function cleanUpInvitations() {
      try {
        if (db) {
          await db.query("begin");

          try {
            await db.query(
              "delete from public.membership_invitations where tenant_id = $1",
              [tenantId],
            );
            await db.query(
              "delete from authz.memberships where tenant_id = $1 or user_id = any($2::uuid[])",
              [tenantId, createdUserIds],
            );
            await db.query(
              "delete from public.audit_logs where tenant_id = $1",
              [tenantId],
            );
            await db.query(
              "delete from private.staff_session_proofs where tenant_id=$1",
              [tenantId],
            );
            await db.query("delete from public.tenants where id = $1", [
              tenantId,
            ]);
            await db.query("commit");
          } catch (error) {
            await db.query("rollback");
            throw error;
          } finally {
            await db.end();
          }
        }
      } finally {
        if (service) {
          for (const id of createdUserIds) {
            const res = await api(
              `auth/v1/admin/users/${id}`,
              service,
              service,
              { method: "DELETE" },
            );

            expect(res.ok, `cleanup user ${id}: ${res.status}`).toBe(true);
          }
        }
      }
    }

    afterAll(cleanUpInvitations);

    it("exposes only the anchored service mint and returns a verifier once through PostgREST", async () => {
      assert(anon !== undefined);
      assert(service !== undefined);
      assert(db !== undefined);
      const invitation = randomUUID();
      const dispatch = randomUUID();

      const body = { p_dispatch_id: dispatch, p_attempt: 1 };
      const path = "rest/v1/rpc/mint_member_invitation";

      const call = (
        key: string,
        token: string,
        args: typeof body & { p_tenant_id?: string } = body,
      ) => api(path, key, token, { body: args });

      try {
        await db.query("begin");
        await db.query(
          "insert into public.workflow_dispatch_requests(id,tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key,status,dispatch_attempts,dispatched_at) values($1,$2,'identity','membership/invitation.requested','membership_invitation',$3,$3,'dispatched',1,now())",
          [dispatch, tenantId, invitation],
        );
        await db.query(
          `insert into public.membership_invitations(id,tenant_id,email,role,staff_role,purpose,delivery_mode,selector,verifier_digest_version,invited_by,reason,expires_at,issuance_key,issuance_host,dispatch_id,recipient_digest)
          values($1,$2,'intake@example.org','staff','finance','member_invite','email',replace($1::uuid::text,'-',''),0,$3,'HTTP fixture',now()+interval '1 day',$1,(select host from private.core_surface_hosts where surface='staff'),$4,sha256(convert_to('intake@example.org','UTF8')))`,
          [invitation, tenantId, adminUserId, dispatch],
        );
        await db.query("commit");

        for (const token of [anon, staffToken, adminToken]) {
          expect([401, 403, 404]).toContain((await call(anon, token)).status);
        }

        expect(
          (
            await call(service, service, {
              ...body,
              p_tenant_id: randomUUID(),
            })
          ).status,
        ).toBe(404);
        const stale = await call(service, service, { ...body, p_attempt: 2 });
        expect(readColumn(await stale.json(), "code")).toBe("55000");
        const minted = await call(service, service);
        expect(minted.status).toBe(200);
        const result = readRow(await minted.json());
        expect(result.invitation_id).toBe(invitation);
        expect(result.verifier).toBeTypeOf("string");
        const again = await call(service, service);
        expect(again.status).toBe(200);
        const replay = readRow(await again.json());
        expect(Object.keys(replay).sort()).toEqual([
          "invitation_id",
          "outcome",
          "submission_id",
          "tenant_id",
        ]);
        expect(replay).toEqual({
          tenant_id: tenantId,
          invitation_id: invitation,
          submission_id: dispatch,
          outcome: "already_minted",
        });
      } finally {
        await db.query("rollback");
        await db.query(
          "delete from public.membership_invitations where id=$1",
          [invitation],
        );
        await db.query(
          "delete from public.workflow_dispatch_requests where id=$1",
          [dispatch],
        );
      }
    });

    it("invites, lists without verifier_hash, revokes, refuses non-admin staff, and refuses revoked acceptance", async () => {
      assert(anon !== undefined);

      const staffDenied = await api(
        "rest/v1/rpc/invite_member",
        anon,
        staffToken,
        {
          tenant: tenantId,
          assignment: staffMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_email: donorInviteeEmail,
            p_role: "staff",
            p_staff_role: "finance",
            p_is_tenant_admin: false,
            p_reason: "Unauthorized invite",
          },
        },
      );

      expect(staffDenied.status).toBe(403);
      expect(readColumn(await staffDenied.json(), "code")).toBe("42501");

      const created = await api("rest/v1/rpc/invite_member", anon, adminToken, {
        tenant: tenantId,
        assignment: adminMembershipId,
        body: {
          p_tenant_id: tenantId,
          p_email: donorInviteeEmail,
          p_role: "staff",
          p_staff_role: "finance",
          p_is_tenant_admin: false,
          p_reason: "Invite to be revoked",
        },
      });

      expect(created.status).toBe(200);

      const invite = readRow(await created.json());

      expect(invite.selector).toBeTruthy();
      expect(invite.verifier).toBeTruthy();

      const listRes = await api(
        "rest/v1/rpc/tenant_membership_invitations",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: { p_tenant_id: tenantId },
        },
      );

      expect(listRes.status).toBe(200);
      const entries: unknown = await listRes.json();
      assert(Array.isArray(entries));
      const list = readRows(entries);
      const listed = list.find((row) => row.id === invite.invitation_id);
      expect(listed).toBeDefined();
      expect(listed).not.toHaveProperty("verifier_hash");

      const listDenied = await api(
        "rest/v1/rpc/tenant_membership_invitations",
        anon,
        staffToken,
        {
          tenant: tenantId,
          assignment: staffMembershipId,
          body: { p_tenant_id: tenantId },
        },
      );

      expect(listDenied.status).toBe(403);

      const revoked = await api(
        "rest/v1/rpc/revoke_membership_invitation",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_invitation_id: invite.invitation_id,
            p_reason: "Mistyped role",
          },
        },
      );

      expect(revoked.status).toBe(200);
      expect(readColumn(await revoked.json(), "status")).toBe("revoked");

      const acceptRevoked = await api(
        "rest/v1/rpc/accept_membership_invitation",
        anon,
        donorInviteeToken,
        {
          body: {
            p_selector: invite.selector,
            p_verifier: invite.verifier,
          },
        },
      );

      expect(acceptRevoked.status).toBe(403);
      await expect(acceptRevoked.json()).resolves.toMatchObject({
        code: "42501",
        message: GENERIC_REFUSAL,
      });
    });

    it("refuses invite_member for a second organization unless x-asym-tenant names that organization", async () => {
      assert(anon !== undefined);
      assert(db !== undefined);
      const tenantB = randomUUID();
      const adminBMembershipId = randomUUID();
      const inviteEmail = `cmdorg-pg-${tenantB.slice(0, 8)}@example.test`;

      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'WP3c PostgREST Org B', $2, 'active')",
          [tenantB, `wp3c-pg-b-${tenantB.slice(0, 8)}`],
        );
        await db.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, 'staff', 'development', true, true)",
          [adminBMembershipId, adminUserId, tenantB],
        );
        await proveOnlyProviderSession(db, adminUserId, tenantB);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }

      let cleanupFailure: { error: unknown } | undefined;

      try {
        const body = {
          p_tenant_id: tenantB,
          p_email: inviteEmail,
          p_role: "staff",
          p_staff_role: "finance",
          p_is_tenant_admin: false,
          p_reason: "Cross-tenant scope check",
        };

        const wrongTenantNoAssignment = await api(
          "rest/v1/rpc/invite_member",
          anon,
          adminToken,
          { tenant: tenantId, body },
        );

        expect(wrongTenantNoAssignment.status).toBe(403);
        await expect(wrongTenantNoAssignment.json()).resolves.toMatchObject({
          code: "42501",
          message:
            "tenant_guard: request tenant scope is required and must match command tenant",
        });

        const wrongTenantWithBAssignment = await api(
          "rest/v1/rpc/invite_member",
          anon,
          adminToken,
          { tenant: tenantId, assignment: adminBMembershipId, body },
        );

        expect(wrongTenantWithBAssignment.status).toBe(403);
        await expect(wrongTenantWithBAssignment.json()).resolves.toMatchObject({
          code: "42501",
          message:
            "tenant_guard: request tenant scope is required and must match command tenant",
        });

        const noHeaders = await api(
          "rest/v1/rpc/invite_member",
          anon,
          adminToken,
          { body },
        );

        expect(noHeaders.status).toBe(403);
        await expect(noHeaders.json()).resolves.toMatchObject({
          code: "42501",
          message:
            "tenant_guard: request tenant scope is required and must match command tenant",
        });

        const matchingTenant = await api(
          "rest/v1/rpc/invite_member",
          anon,
          adminToken,
          { tenant: tenantB, body },
        );

        expect(matchingTenant.status).toBe(200);

        const created = readRow(await matchingTenant.json());

        expect(created.invitation_id).toBeTruthy();
        expect(created.selector).toBeTruthy();
        expect(created.verifier).toBeTruthy();
      } finally {
        try {
          await db.query("begin");
          await db.query(
            "delete from public.membership_invitations where tenant_id = $1",
            [tenantB],
          );
          await db.query("delete from authz.memberships where tenant_id = $1", [
            tenantB,
          ]);
          await db.query("delete from public.audit_logs where tenant_id = $1", [
            tenantB,
          ]);
          await db.query(
            "delete from private.staff_session_proofs where tenant_id=$1",
            [tenantB],
          );
          await db.query("delete from public.tenants where id = $1", [tenantB]);
          await db.query("commit");
        } catch (cleanupError) {
          await db.query("rollback").catch(() => {});

          cleanupFailure = { error: cleanupError };
        }
      }

      if (cleanupFailure) {
        throw cleanupFailure.error;
      }
    });

    it("refuses tenant_member_directory, tenant_membership_invitations, and the five CRM table-preference writers for a second organization unless x-asym-tenant names that organization (fetch normalizes spaces-only to empty; raw spaces-only request.headers is proved in the real-stack suite)", async () => {
      assert(anon !== undefined);
      assert(db !== undefined);
      const tenantB = randomUUID();
      const adminBMembershipId = randomUUID();
      const plantedViewId = randomUUID();
      let plantedInvitationId = "";

      const profileRes = await db.query<{ id: string }>(
        "select id from public.profiles where user_id = $1",
        [adminUserId],
      );

      expect(profileRes.rows).toHaveLength(1);
      const adminProfileId = readRequiredRow(profileRes.rows[0]).id;

      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'WP3c CallerOrg B', $2, 'active')",
          [tenantB, `wp3c-callerorg-b-${tenantB.slice(0, 8)}`],
        );
        await db.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, 'staff', 'development', true, true)",
          [adminBMembershipId, adminUserId, tenantB],
        );

        const issued = await db.query<{ invitation_id: string }>(
          `select invitation_id from tenant_guard.issue_membership_invitation(
             $1::uuid, $2::text, 'missionary'::authz.membership_role,
             null, false, 'member_invite', 'email', $3::uuid, 'CallerOrg PostgREST fixture'
           )`,
          [
            tenantB,
            `callerorg-pg-inv-${tenantB.slice(0, 8)}@example.test`,
            adminUserId,
          ],
        );

        plantedInvitationId = readRequiredRow(issued.rows[0]).invitation_id;
        await db.query(
          `insert into public.crm_table_named_views (
             id, tenant_id, profile_id, table_id, name, is_default,
             schema_version, pinned_action_id, settings
           ) values (
             $1, $2, $3, 'crm.giftHistory', 'Planted PostgREST View B', false,
             1, null, '{}'::jsonb
           )`,
          [plantedViewId, tenantB, adminProfileId],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }

      const CRM_MSG =
        "Forbidden: CRM table preferences require a CRM role in this tenant.";

      let createdViewId: string | undefined;

      const checkTenant = (payload: unknown) => {
        expect(payload).toMatchObject({ tenant_id: tenantB });
      };

      const calls: readonly {
        rpc: string;
        message: string;
        verify: (payload: unknown) => void;
        body: (tag: string, deleteViewId?: string) => { p_tenant_id: string };
      }[] = [
        {
          rpc: "tenant_member_directory",
          verify: (payload) => {
            assert(Array.isArray(payload));
            expect(readRows(payload).map((r) => r.membership_id)).toContain(
              adminBMembershipId,
            );
          },
          message:
            "Forbidden: the member directory requires a live staff membership in this tenant.",
          body: () => ({ p_tenant_id: tenantB }),
        },
        {
          rpc: "tenant_membership_invitations",
          verify: (payload) => {
            assert(Array.isArray(payload));
            expect(readRows(payload).map((r) => r.id)).toContain(
              plantedInvitationId,
            );
          },
          message:
            "Forbidden: listing invitations requires people.manage_members in this tenant.",
          body: () => ({ p_tenant_id: tenantB }),
        },
        {
          rpc: "create_crm_table_named_view",
          verify: (payload) => {
            const created = readRow(payload);
            expect(created).toMatchObject({ tenant_id: tenantB });
            expect(created.id).toBeTruthy();
            createdViewId = readText(created.id);
          },
          message: CRM_MSG,
          body: (tag) => ({
            p_tenant_id: tenantB,
            p_table_id: "crm.giftHistory",
            p_name: `PgView-${tag}`,
            p_is_default: false,
            p_schema_version: 1,
            p_pinned_action_id: null,
            p_settings: {},
          }),
        },
        {
          rpc: "update_crm_table_named_view",
          verify: checkTenant,
          message: CRM_MSG,
          body: () => ({
            p_tenant_id: tenantB,
            p_table_id: "crm.giftHistory",
            p_view_id: plantedViewId,
            p_name: "Renamed PostgREST View B",
            p_name_is_set: true,
            p_is_default: true,
            p_is_default_is_set: true,
            p_schema_version: 1,
            p_pinned_action_id: "resend_receipt",
            p_pinned_action_id_is_set: true,
            p_settings: {},
            p_settings_is_set: true,
          }),
        },
        {
          rpc: "save_crm_user_table_preference",
          verify: checkTenant,
          message: CRM_MSG,
          body: () => ({
            p_tenant_id: tenantB,
            p_table_id: "crm.giftHistory",
            p_pinned_action_id: "resend_receipt",
            p_pinned_action_id_is_set: true,
            p_schema_version: 1,
            p_settings_patch: {},
          }),
        },
        {
          rpc: "save_crm_tenant_table_default",
          verify: checkTenant,
          message: CRM_MSG,
          body: () => ({
            p_tenant_id: tenantB,
            p_table_id: "crm.giftHistory",
            p_pinned_action_id: "resend_receipt",
            p_pinned_action_id_is_set: true,
            p_schema_version: 1,
            p_settings_patch: {},
          }),
        },
        {
          rpc: "delete_crm_table_named_view",
          verify: (payload) => {
            expect(payload).toMatchObject({ deleted: true });
          },
          message: CRM_MSG,
          body: (_tag, deleteViewId) => ({
            p_tenant_id: tenantB,
            p_table_id: "crm.giftHistory",
            p_view_id: deleteViewId ?? plantedViewId,
            p_next_default_view_id: null,
          }),
        },
      ];

      let cleanupFailure: { error: unknown } | undefined;

      try {
        const beforeView = readRows(
          (
            await db.query(
              `select id, name, is_default, pinned_action_id, settings, updated_at
               from public.crm_table_named_views where id = $1`,
              [plantedViewId],
            )
          ).rows,
        )[0];

        const refusalVariants: readonly {
          label: string;
          tenant?: string;
          assignment?: string;
        }[] = [
          {
            label: "wrong-tenant-named",
            tenant: tenantId,
            assignment: adminBMembershipId,
          },
          { label: "wrong-tenant-none", tenant: tenantId },
          { label: "no-headers" },
          { label: "blank-tenant", tenant: "" },
          { label: "spaces-normalized-empty-by-fetch", tenant: "   " },
        ];

        for (const call of calls) {
          for (const variant of refusalVariants) {
            const res = await api(`rest/v1/rpc/${call.rpc}`, anon, adminToken, {
              tenant: variant.tenant,
              assignment: variant.assignment,
              body: call.body(`${call.rpc}-${variant.label}`),
            });

            expect(res.status, `${call.rpc} ${variant.label}`).toBe(403);
            await expect(
              res.json(),
              `${call.rpc} ${variant.label}`,
            ).resolves.toMatchObject({
              code: "42501",
              message: call.message,
            });
          }

          const bad = await api(`rest/v1/rpc/${call.rpc}`, anon, adminToken, {
            tenant: "not-a-uuid",
            body: call.body(`${call.rpc}-malformed`),
          });

          expect(bad.status, `${call.rpc} malformed`).toBe(400);
          await expect(
            bad.json(),
            `${call.rpc} malformed`,
          ).resolves.toMatchObject({
            code: "22P02",
            message: "authz: the tenant header is not a UUID",
          });
        }

        const afterRefusalsView = readRows(
          (
            await db.query(
              `select id, name, is_default, pinned_action_id, settings, updated_at
               from public.crm_table_named_views where id = $1`,
              [plantedViewId],
            )
          ).rows,
        )[0];

        expect(afterRefusalsView).toEqual(beforeView);

        const afterRefusalsCounts = readRows(
          (
            await db.query(
              `select
               (select count(*)::int from public.crm_table_named_views where tenant_id = $1 and not is_system) as named_views,
               (select count(*)::int from public.crm_table_named_views where tenant_id = $1 and is_system) as system_views,
               (select count(*)::int from public.crm_table_user_preferences where tenant_id = $1) as user_prefs,
               (select count(*)::int from public.crm_table_tenant_defaults where tenant_id = $1) as tenant_defaults,
               (select count(*)::int from public.crm_table_preference_audit_events where tenant_id = $1) as pref_audit`,
              [tenantB],
            )
          ).rows,
        )[0];

        expect(afterRefusalsCounts).toEqual({
          named_views: 1,
          system_views: 15,
          user_prefs: 0,
          tenant_defaults: 0,
          pref_audit: 0,
        });

        const servedTwins: readonly {
          label: string;
          tenant: string;
          assignment?: string;
        }[] = [
          { label: "tenant-only", tenant: tenantB },
          {
            label: "matching-tenant-and-assignment",
            tenant: tenantB,
            assignment: adminBMembershipId,
          },
        ];

        for (const twin of servedTwins) {
          createdViewId = undefined;

          for (const call of calls) {
            const deleteTarget =
              twin.label === "tenant-only" ? createdViewId : plantedViewId;

            const ok = await api(`rest/v1/rpc/${call.rpc}`, anon, adminToken, {
              tenant: twin.tenant,
              assignment: twin.assignment,
              body: call.body(`${call.rpc}-${twin.label}`, deleteTarget),
            });

            expect(ok.status, `${call.rpc} ${twin.label}`).toBe(200);
            const payload: unknown = await ok.json();

            call.verify(payload);
          }
        }
      } finally {
        try {
          await db.query("begin");
          await db.query(
            "delete from public.crm_table_preference_audit_events where tenant_id = $1",
            [tenantB],
          );
          await db.query(
            "delete from public.crm_table_tenant_defaults where tenant_id = $1",
            [tenantB],
          );
          await db.query(
            "delete from public.crm_table_user_preferences where tenant_id = $1",
            [tenantB],
          );
          await db.query(
            "delete from public.crm_table_named_views where tenant_id = $1",
            [tenantB],
          );
          await db.query(
            "delete from public.membership_invitations where tenant_id = $1",
            [tenantB],
          );
          await db.query("delete from authz.memberships where tenant_id = $1", [
            tenantB,
          ]);
          await db.query("delete from public.audit_logs where tenant_id = $1", [
            tenantB,
          ]);
          await db.query("delete from public.tenants where id = $1", [tenantB]);
          await db.query("commit");
        } catch (cleanupError) {
          await db.query("rollback").catch(() => {});

          cleanupFailure = { error: cleanupError };
        }
      }

      if (cleanupFailure) {
        throw cleanupFailure.error;
      }
    });

    it("refuses soft-deleted GoTrue auth.users on acceptance (F3) and admits existing donor as staff keeping donor row intact (D-80)", async () => {
      assert(anon !== undefined);
      assert(db !== undefined);

      const softInviteRes = await api(
        "rest/v1/rpc/invite_member",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_email: softDeletedEmail,
            p_role: "missionary",
            p_staff_role: null,
            p_is_tenant_admin: false,
            p_reason: "Soft-delete F3 proof",
          },
        },
      );

      expect(softInviteRes.status).toBe(200);

      const softInvite = readRow(await softInviteRes.json());

      await db.query("update auth.users set deleted_at = now() where id = $1", [
        softDeletedId,
      ]);

      const softAccept = await api(
        "rest/v1/rpc/accept_membership_invitation",
        anon,
        softDeletedToken,
        {
          body: {
            p_selector: softInvite.selector,
            p_verifier: softInvite.verifier,
          },
        },
      );

      expect(softAccept.status).toBe(403);
      await expect(softAccept.json()).resolves.toMatchObject({
        code: "42501",
        message: GENERIC_REFUSAL,
      });

      const invRow = await db.query<{ status: string }>(
        "select status from public.membership_invitations where id = $1",
        [softInvite.invitation_id],
      );

      expect(invRow.rows[0]?.status).toBe("issued");

      const donorBefore = await db.query<{ id: string }>(
        "select id from authz.memberships where user_id = $1 and role = 'donor' and is_active and revoked_at is null",
        [donorInviteeId],
      );

      expect(donorBefore.rows.length).toBeGreaterThan(0);

      const staffInviteRes = await api(
        "rest/v1/rpc/invite_member",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_email: donorInviteeEmail,
            p_role: "staff",
            p_staff_role: "mobilizer",
            p_is_tenant_admin: false,
            p_reason: "D-80 donor gains staff membership",
          },
        },
      );

      expect(staffInviteRes.status).toBe(200);

      const staffInvite = readRow(await staffInviteRes.json());

      const accepted = await api(
        "rest/v1/rpc/accept_membership_invitation",
        anon,
        donorInviteeToken,
        {
          body: {
            p_selector: staffInvite.selector,
            p_verifier: staffInvite.verifier,
          },
        },
      );

      expect(accepted.status).toBe(200);
      await expect(accepted.json()).resolves.toMatchObject({
        tenant_id: tenantId,
        user_id: donorInviteeId,
        role: "staff",
        staff_role: "mobilizer",
        is_tenant_admin: false,
      });

      const donorAfter = await db.query<{ id: string }>(
        "select id from authz.memberships where user_id = $1 and role = 'donor' and is_active and revoked_at is null",
        [donorInviteeId],
      );

      expect(donorAfter.rows.map((r) => r.id)).toEqual(
        donorBefore.rows.map((r) => r.id),
      );
    });

    it("opens tenant_member_directory to live staff with updated_at, refuses non-staff, and enforces optimistic concurrency and self-demotion on change_membership_role", async () => {
      assert(anon !== undefined);

      const missionaryDenied = await api(
        "rest/v1/rpc/tenant_member_directory",
        anon,
        missionaryToken,
        {
          tenant: tenantId,
          assignment: missionaryMembershipId,
          body: { p_tenant_id: tenantId },
        },
      );

      expect(missionaryDenied.status).toBe(403);
      expect(readColumn(await missionaryDenied.json(), "code")).toBe("42501");

      const staffDirRes = await api(
        "rest/v1/rpc/tenant_member_directory",
        anon,
        staffToken,
        {
          tenant: tenantId,
          assignment: staffMembershipId,
          body: { p_tenant_id: tenantId },
        },
      );

      expect(staffDirRes.status).toBe(200);

      const entries: unknown = await staffDirRes.json();
      assert(Array.isArray(entries));
      const directory = readRows(entries);

      const staffRow = directory.find(
        (row) => row.membership_id === staffMembershipId,
      );

      const adminRow = directory.find(
        (row) => row.membership_id === adminMembershipId,
      );

      expect(staffRow?.updated_at).toBeTruthy();
      expect(adminRow?.updated_at).toBeTruthy();

      const staleAttempt = await api(
        "rest/v1/rpc/change_membership_role",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_membership_id: staffMembershipId,
            p_role: "staff",
            p_staff_role: "hr",
            p_is_tenant_admin: true,
            p_reason: "Stale timestamp must fail",
            p_expected_updated_at: "2000-01-01T00:00:00.000000Z",
          },
        },
      );

      expect(staleAttempt.status).toBe(500);
      expect(readColumn(await staleAttempt.json(), "code")).toBe("40001");

      const promote = await api(
        "rest/v1/rpc/change_membership_role",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_membership_id: staffMembershipId,
            p_role: "staff",
            p_staff_role: "hr",
            p_is_tenant_admin: true,
            p_reason: "Promote second admin",
            p_expected_updated_at: readColumn(staffRow, "updated_at"),
          },
        },
      );

      expect(promote.status).toBe(200);

      const promotedBody = readRow(await promote.json());

      expect(promotedBody.changed).toBe(true);
      expect(promotedBody.is_tenant_admin).toBe(true);
      expect(readText(promotedBody.updated_at)).not.toBe(
        readColumn(staffRow, "updated_at"),
      );

      const selfDemote = await api(
        "rest/v1/rpc/change_membership_role",
        anon,
        adminToken,
        {
          tenant: tenantId,
          assignment: adminMembershipId,
          body: {
            p_tenant_id: tenantId,
            p_membership_id: adminMembershipId,
            p_role: "staff",
            p_staff_role: "development",
            p_is_tenant_admin: false,
            p_reason: "Step down after promoting successor",
            p_expected_updated_at: readColumn(adminRow, "updated_at"),
          },
        },
      );

      expect(selfDemote.status).toBe(200);
      await expect(selfDemote.json()).resolves.toMatchObject({
        changed: true,
        is_tenant_admin: false,
      });
    });
  },
);
