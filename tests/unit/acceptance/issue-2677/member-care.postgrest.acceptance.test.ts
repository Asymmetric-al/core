import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { getAdminClient } from "@asym/database/supabase/admin";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { rpcArgs } from "@asym/database/types";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import {
  aroundEach,
  beforeEach,
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Database, JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";

import { GET as getCrmRelationships } from "../../../../packages/api/src/admin/crm/relationships";
import { POST as postActivity } from "../../../../packages/api/src/admin/member-care/activity";
import { PATCH as patchAttention } from "../../../../packages/api/src/admin/member-care/attention";
import { GET as getDashboard } from "../../../../packages/api/src/admin/member-care/dashboard";
import { GET as getDirectory } from "../../../../packages/api/src/admin/member-care/directory";
import { GET as getDetail } from "../../../../packages/api/src/admin/member-care/directory-detail";
import { POST as postGoals } from "../../../../packages/api/src/admin/member-care/goals";
import { POST as postPrivateNotes } from "../../../../packages/api/src/admin/member-care/private-notes";
import { POST as postRequirements } from "../../../../packages/api/src/admin/member-care/requirements";
import { POST as postThread } from "../../../../packages/api/src/admin/member-care/thread";
import { GET as getMissionaries } from "../../../../packages/api/src/missionaries";
import {
  GET as getProfile,
  PATCH as patchProfile,
} from "../../../../packages/api/src/profile";
import { readMemberCareDashboardSnapshot } from "../../../../packages/api/src/reads/member-care";
import { createRequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";

function responseRows(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array in the JSON response");
  }

  return readRows(value);
}

vi.hoisted(() => {
  const key = process.env.MEMBER_CARE_IT_ANON_KEY;

  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.MEMBER_CARE_IT_SUPABASE_URL,
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY,
  );
});

const adminGuard = { allowAdminClient: false, adminClientCalls: 0 };

function requireAdminAccess() {
  if (!adminGuard.allowAdminClient) {
    adminGuard.adminClientCalls += 1;
    throw new Error("Member Care handler used the service key");
  }

  const key = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY;
  assert.isDefined(url);
  assert.isDefined(key);
}

aroundEach(async (run) => {
  const request = new NextRequest("http://localhost/api/admin/member-care");

  const previewProps = {
    previewModeId: "offline",
    previewModeEncryptionKey: "offline",
    previewModeSigningKey: "offline",
  };

  const incrementalCache = new IncrementalCache({
    dev: false,
    requestHeaders: {},
    previewProps,
    prerenderManifest: {
      version: 4,
      routes: {},
      dynamicRoutes: {},
      notFoundRoutes: [],
      // oxlint-disable-next-line typescript/no-deprecated -- AL-2728: Next 16.5 still requires preview in the prerender manifest passed to IncrementalCache.
      preview: previewProps,
    },
  });

  await withRequestStore(request, () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);

    return workAsyncStorage.run({ ...work, incrementalCache }, () =>
      runWithOperationResources(
        {
          createAuditLogger,
          getAdminClient: () => {
            requireAdminAccess();

            return getAdminClient();
          },
        },
        run,
      ),
    );
  });
});

beforeEach(() => {
  const key = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY;
  const send = globalThis.fetch;
  const failures: unknown[] = [];

  const guarded: typeof fetch = async (input, init) => {
    try {
      const req = new Request(input, init);

      if (!url || new URL(req.url).origin !== new URL(url).origin) {
        throw new Error("Unexpected Member Care origin");
      }

      if (
        req.headers.get("apikey") === key ||
        req.headers.get("authorization") === `Bearer ${key}`
      ) {
        requireAdminAccess();
      }

      return await send(req);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  vi.stubGlobal("fetch", guarded);

  return () => {
    vi.unstubAllGlobals();

    if (failures.length) {
      throw new AggregateError(failures, "Member Care requests failed");
    }
  };
});

const url = process.env.MEMBER_CARE_IT_SUPABASE_URL;
const tenantA = "00000000-0000-0000-0000-000000000001";
const tenantB = "00000000-0000-0000-0000-000000000002";

type SignedInActor<Assignment extends string = string> = {
  userId: string;
  email: string;
  token: string;
  assignments: Record<Assignment, string>;
};

describe.skipIf(!url && process.env.MEMBER_CARE_IT_REQUIRED !== "1")(
  "AL-2677 WP4b part 1: Member Care caller-token handlers, privacy, and R11 projections (PostgREST) (D-18, AL-2678: each fixture missionary names its own Party, the two with a profile are linked to their logins as the migration's backfill links them, and the links and Parties are removed before the logins)",
  () => {
    const runTag = randomUUID().slice(0, 8);
    const createdUserIds: string[] = [];
    const createdMissionaryIds: string[] = [];
    const createdDonorIds: string[] = [];
    const createdPledgeIds: string[] = [];
    const createdActivityIds: string[] = [];
    const createdGoalIds: string[] = [];
    const createdRequirementIds: string[] = [];
    const createdNoteIds: string[] = [];

    const mA1 = randomUUID();
    const mA2 = randomUUID();
    const mANoProfile = randomUUID();
    const mB1 = randomUUID();
    const donorA1 = randomUUID();
    const pledgeA1 = randomUUID();
    const actPastoralA1 = randomUUID();
    const actThreadA1 = randomUUID();
    const actCrisisA1 = randomUUID();
    const actB1 = randomUUID();
    const goalA1 = randomUUID();
    const goalB1 = randomUUID();
    const reqA1 = randomUUID();
    const reqB1 = randomUUID();
    const noteB1 = randomUUID();

    let db: Client;
    let entityA: string;
    let entityB: string;
    let anonKey: string;
    let serviceRoleKey: string;

    let careA: SignedInActor<"A" | "B">;
    let careA2: SignedInActor<"A">;
    let dualRole: SignedInActor<"care" | "finance">;
    let backfillAdmin: SignedInActor<"A">;
    let superAdminProfile: SignedInActor<"A">;
    let missionaryActor: SignedInActor<"A">;
    let peerMissionaryActor: SignedInActor<"A">;

    function scopedRequest(
      path: string,
      actor: SignedInActor,
      opts: {
        tenantId?: string;
        assignmentId?: string;
        roleClass?: "staff" | "missionary" | "donor";
        method?: string;
        body?: BodyInit | null;
        contentType?: string | null;
      } = {},
    ) {
      const contentType =
        opts.contentType === undefined && opts.body !== undefined
          ? "application/json"
          : opts.contentType;

      const headers = {
        authorization: `Bearer ${actor.token}`,
        "x-asym-role-class":
          opts.roleClass ??
          (path.startsWith("/api/admin/") ? "staff" : "missionary"),
        "sec-fetch-site": "same-origin",

        ...(opts.tenantId && { "x-asym-tenant": opts.tenantId }),
        ...(opts.assignmentId && { "x-asym-assignment": opts.assignmentId }),
        ...(contentType !== null &&
          contentType !== undefined && { "content-type": contentType }),
      };

      return new NextRequest(new URL(path, url), {
        method: opts.method ?? "GET",
        headers,
        body: opts.body,
      });
    }

    async function createAuthUser(
      label: string,
      opts: { firstName: string; lastName: string },
    ) {
      const email = `wp4b1-${label}-${runTag}@example.test`;
      const password = `Wp4b1-${runTag}-Pass!`;

      const res = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            first_name: opts.firstName,
            last_name: opts.lastName,
          },
        }),
      });

      expect(res.status, await res.clone().text()).toBe(200);
      const id = readRowId(await res.json());
      createdUserIds.push(id);
      await db.query("delete from authz.memberships where user_id = $1", [id]);

      return { userId: id, email, password };
    }

    async function signInUser(email: string, password: string) {
      assert.isDefined(url);

      const client = createClient<Database>(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
      });

      if (!data.session || error !== null) {
        throw new Error(`Sign-in failed for ${email}: ${error?.message}`);
      }

      return data.session.access_token;
    }

    async function scopedAuditCounts(since: string) {
      const resourceIds = [
        ...createdMissionaryIds,
        ...createdActivityIds,
        ...createdNoteIds,
        ...createdGoalIds,
        ...createdRequirementIds,
      ];

      const sentinelPattern = `%${runTag}%`;

      const [audit, crm] = await Promise.all([
        db.query<{ c: string }>(
          `select count(*)::text as c
             from public.audit_logs
            where (created_at is null or created_at >= $4::timestamptz)
              and (
                user_id = any($1::uuid[])
                or resource_id = any($2::text[])
                or details::text like $3::text
              )`,
          [createdUserIds, resourceIds, sentinelPattern, since],
        ),
        db.query<{ c: string }>(
          `select count(*)::text as c
             from public.crm_command_logs
            where created_at >= $4::timestamptz
              and (
                actor_user_id = any($1::uuid[])
                or resource_id = any($2::text[])
                or command_payload::text like $3::text
                or result_summary::text like $3::text
              )`,
          [createdUserIds, resourceIds, sentinelPattern, since],
        ),
      ]);

      return {
        audit: Number(readRequiredRow(audit.rows[0]).c),
        crm: Number(readRequiredRow(crm.rows[0]).c),
      };
    }

    async function prepareMemberCare() {
      const database = process.env.MEMBER_CARE_IT_ADMIN_DATABASE_URL;
      anonKey = process.env.MEMBER_CARE_IT_ANON_KEY ?? "";
      serviceRoleKey = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY ?? "";

      const isLocal = (value?: string) =>
        Boolean(
          value && ["127.0.0.1", "localhost"].includes(new URL(value).hostname),
        );

      if (!isLocal(url) || !isLocal(database) || !anonKey || !serviceRoleKey) {
        throw new Error(
          "Member Care PostgREST suite requires local Supabase URL, database URL, anon key, and service role key",
        );
      }

      db = new Client({ connectionString: database });
      await db.connect();

      const entities = await db.query<{ id: string; tenant_id: string }>(
        "select id, tenant_id from public.legal_entities where tenant_id = any($1::uuid[]) order by tenant_id",
        [[tenantA, tenantB]],
      );

      expect(entities.rows.map((r) => r.tenant_id)).toEqual([tenantA, tenantB]);
      entityA = readRequiredRow(entities.rows[0]).id;
      entityB = readRequiredRow(entities.rows[1]).id;

      const uCareA = await createAuthUser("carea", {
        firstName: "Care",
        lastName: "Alpha",
      });

      const careAInA = randomUUID();
      const careAInB = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $3, $4, 'staff', 'member_care', false),
                ($2, $3, $5, 'staff', 'member_care', false)`,
        [careAInA, careAInB, uCareA.userId, tenantA, tenantB],
      );
      careA = {
        userId: uCareA.userId,
        email: uCareA.email,
        token: await signInUser(uCareA.email, uCareA.password),
        assignments: { A: careAInA, B: careAInB },
      };

      const uCareA2 = await createAuthUser("carea2", {
        firstName: "Care",
        lastName: "Second",
      });

      const careA2InA = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, $3, 'staff', 'member_care', false)`,
        [careA2InA, uCareA2.userId, tenantA],
      );
      careA2 = {
        userId: uCareA2.userId,
        email: uCareA2.email,
        token: await signInUser(uCareA2.email, uCareA2.password),
        assignments: { A: careA2InA },
      };

      const uDual = await createAuthUser("dual", {
        firstName: "Dual",
        lastName: "Role",
      });

      const dualCareId = randomUUID();
      const dualFinId = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $3, $4, 'staff', 'member_care', false),
                ($2, $3, $4, 'staff', 'finance', false)`,
        [dualCareId, dualFinId, uDual.userId, tenantA],
      );
      dualRole = {
        userId: uDual.userId,
        email: uDual.email,
        token: await signInUser(uDual.email, uDual.password),
        assignments: { care: dualCareId, finance: dualFinId },
      };

      const uBackfill = await createAuthUser("backfill-admin", {
        firstName: "Backfill",
        lastName: "Admin",
      });

      await db.query(
        "update public.profiles set role = 'admin', tenant_id = $2 where user_id = $1",
        [uBackfill.userId, tenantA],
      );

      const backfilled = await db.query<{
        id: string;
        staff_role: string;
        is_tenant_admin: boolean;
      }>(
        `with profile_class as (
           select
             p.user_id,
             t.id as tenant_id,
             case p.role
               when 'donor' then 'donor'
               when 'missionary' then 'missionary'
               else 'staff'
             end::authz.membership_role as role,
             p.role in ('admin', 'super_admin') as is_tenant_admin
           from public.profiles as p
           join auth.users as login on login.id = p.user_id
           join public.tenants as t on t.id = coalesce(
             p.tenant_id,
             case when p.role = 'super_admin' then '00000000-0000-0000-0000-000000000001'::uuid end
           )
           where p.user_id = $1
             and p.role in ('donor', 'missionary', 'staff', 'admin', 'super_admin')
             and (pg_catalog.to_jsonb(login) ->> 'deleted_at') is null
         )
         insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
         select
           pc.user_id,
           pc.tenant_id,
           pc.role,
           case when pc.role = 'staff' then 'development'::authz.staff_role end,
           pc.is_tenant_admin
         from profile_class as pc
         returning id, staff_role::text, is_tenant_admin`,
        [uBackfill.userId],
      );

      const membershipId: unknown = expect.any(String);

      expect(backfilled.rows).toEqual([
        {
          id: membershipId,
          staff_role: "development",
          is_tenant_admin: true,
        },
      ]);
      backfillAdmin = {
        userId: uBackfill.userId,
        email: uBackfill.email,
        token: await signInUser(uBackfill.email, uBackfill.password),
        assignments: { A: readRequiredRow(backfilled.rows[0]).id },
      };

      const uSuper = await createAuthUser("super-legacy", {
        firstName: "Legacy",
        lastName: "Super",
      });

      await db.query(
        "update public.profiles set role = 'super_admin', tenant_id = $2 where user_id = $1",
        [uSuper.userId, tenantA],
      );
      const superMembershipId = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, $3, 'staff', 'development', true)`,
        [superMembershipId, uSuper.userId, tenantA],
      );
      superAdminProfile = {
        userId: uSuper.userId,
        email: uSuper.email,
        token: await signInUser(uSuper.email, uSuper.password),
        assignments: { A: superMembershipId },
      };

      const uMis = await createAuthUser("mis-a", {
        firstName: "Mina",
        lastName: "Field",
      });

      const misAssignmentId = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role)
         values ($1, $2, $3, 'missionary')`,
        [misAssignmentId, uMis.userId, tenantA],
      );
      missionaryActor = {
        userId: uMis.userId,
        email: uMis.email,
        token: await signInUser(uMis.email, uMis.password),
        assignments: { A: misAssignmentId },
      };

      const uPeer = await createAuthUser("mis-peer", {
        firstName: "Peer",
        lastName: "Worker",
      });

      const peerAssignmentId = randomUUID();
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role)
         values ($1, $2, $3, 'missionary')`,
        [peerAssignmentId, uPeer.userId, tenantA],
      );
      peerMissionaryActor = {
        userId: uPeer.userId,
        email: uPeer.email,
        token: await signInUser(uPeer.email, uPeer.password),
        assignments: { A: peerAssignmentId },
      };

      const uMisProfileId = readRequiredRow(
        (
          await db.query<{ id: string }>(
            "select id from public.profiles where user_id = $1",
            [uMis.userId],
          )
        ).rows[0],
      ).id;

      const uPeerProfileId = readRequiredRow(
        (
          await db.query<{ id: string }>(
            "select id from public.profiles where user_id = $1",
            [uPeer.userId],
          )
        ).rows[0],
      ).id;

      await db.query(
        `insert into public.parties (id, tenant_id, display_name) values
         ($1, $5, 'Care Mina'), ($2, $5, 'Care Peer'), ($3, $5, 'Care Unlinked'), ($4, $6, 'Care Tenant B')`,
        [mA1, mA2, mANoProfile, mB1, tenantA, tenantB],
      );
      await db.query(
        `insert into public.missionaries (
           id, tenant_id, profile_id, legal_entity_id,
           location, timezone, health_status, last_check_in, manual_attention,
           region, mission_field, health_signals, birth_date, phone, bio, tagline, cover_url, social_links,
           funding_goal, current_funding, created_at, party_id
         ) values
         ($1, $5, $7, $9, 'Chiang Mai', 'Asia/Bangkok', 'at_risk', '2026-11-10T10:00:00Z', true,
          'SE Asia', 'Initial Field', '{"emotional":40,"spiritual":55,"physical":60,"financial":70}'::jsonb,
          '1991-05-10', '+6611111111', 'Own bio text', 'Serving north', 'https://example.test/cover.webp',
          '{"facebook":"https://fb.me/mina","instagram":"https://ig.me/mina","twitter":"https://x.com/mina","youtube":"https://yt.be/mina","website":"https://mina.example.test","secret_key":"never-leak"}'::jsonb,
          5000, 3200, '2039-01-03T00:00:00Z', $1),
         ($2, $5, $8, $9, 'Bangkok', 'Asia/Bangkok', 'crisis', '2026-11-11T10:00:00Z', true,
          'SE Asia', 'Peer Field', '{"emotional":25,"spiritual":50,"physical":45,"financial":35}'::jsonb,
          '1992-06-15', '+6622222222', 'Peer bio', 'Peer tagline', 'https://example.test/peer.webp',
          '{"facebook":"https://fb.me/peer","secret_peer":"never-leak"}'::jsonb,
          4000, 2100, '2039-01-02T00:00:00Z', $2),
         ($3, $5, null, $9, 'Unlinked Place', 'UTC', 'needs_attention', null, false,
          'Africa', 'No Profile Role', '{}'::jsonb, null, null, null, null, null, null,
          null, null, '2039-01-01T00:00:00Z', $3),
         ($4, $6, null, $10, 'Tenant B City', 'UTC', 'crisis', '2026-11-12T10:00:00Z', true,
          'Europe', 'Tenant B Field', '{"emotional":10}'::jsonb, null, null, null, null, null, null,
          null, null, '2039-01-04T00:00:00Z', $4)`,
        [
          mA1,
          mA2,
          mANoProfile,
          mB1,
          tenantA,
          tenantB,
          uMisProfileId,
          uPeerProfileId,
          entityA,
          entityB,
        ],
      );
      createdMissionaryIds.push(mA1, mA2, mANoProfile, mB1);
      await db.query(
        `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values
         ($1, $2, $3, 'profile_backfill'), ($1, $4, $5, 'profile_backfill')`,
        [tenantA, uMis.userId, mA1, uPeer.userId, mA2],
      );

      await db.query(
        `insert into public.donors (id, tenant_id, party_id, name, email)
         values ($1, $2, public.donor_party_for_insert($2, null, $3, $4), $3, $4)`,
        [
          donorA1,
          tenantA,
          `Care Rel Donor ${runTag}`,
          `donor-${runTag}@example.test`,
        ],
      );
      createdDonorIds.push(donorA1);

      await db.query(
        `insert into public.donor_pledges (id, tenant_id, donor_id, amount, status)
         values ($1, $2, $3, 150, 'active')`,
        [pledgeA1, tenantA, donorA1],
      );
      createdPledgeIds.push(pledgeA1);

      await db.query(
        `insert into public.member_care_activities (
           id, tenant_id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at
         ) values
         ($1, $5, $7, $9, 'Care Alpha', 'check_in', 'Check-in', 'Non-sensitive check-in', '2026-11-15T10:00:00Z'),
         ($2, $5, $7, $9, 'Care Alpha', 'pastoral_note', 'Care thread update', 'Thread post not contact', '2026-11-18T10:00:00Z'),
         ($3, $5, $7, $9, 'Care Alpha', 'crisis_intervention', 'Crisis Intervention', 'Sensitive crisis debrief', '2026-11-17T10:00:00Z'),
         ($4, $6, $8, $9, 'Care Alpha', 'video_call', 'Video Call', 'Tenant B call', '2026-11-16T10:00:00Z')`,
        [
          actPastoralA1,
          actThreadA1,
          actCrisisA1,
          actB1,
          tenantA,
          tenantB,
          mA1,
          mB1,
          careA.userId,
        ],
      );
      createdActivityIds.push(actPastoralA1, actThreadA1, actCrisisA1, actB1);

      await db.query(
        `insert into public.member_care_goals (id, tenant_id, missionary_id, title, status, updated_by)
         values ($1, $3, $5, 'Goal A Seed', 'active', $7),
                ($2, $4, $6, 'Goal B Seed', 'active', $7)`,
        [goalA1, goalB1, tenantA, tenantB, mA1, mB1, careA.userId],
      );
      createdGoalIds.push(goalA1, goalB1);

      await db.query(
        `insert into public.member_care_requirements (id, tenant_id, missionary_id, activity_type, interval_days, notes, updated_by)
         values ($1, $3, $5, 'check_in', 30, 'Req A Seed', $7),
                ($2, $4, $6, 'check_in', 30, 'Req B Seed', $7)`,
        [reqA1, reqB1, tenantA, tenantB, mA1, mB1, careA.userId],
      );
      createdRequirementIds.push(reqA1, reqB1);

      await db.query(
        `insert into public.member_care_private_notes (id, tenant_id, missionary_id, author_user_id, author_name_snapshot, content)
         values ($1, $2, $3, $4, 'Care Alpha', 'Tenant B private note')`,
        [noteB1, tenantB, mB1, careA.userId],
      );
      createdNoteIds.push(noteB1);
    }

    beforeAll(prepareMemberCare);

    afterAll(async () => {
      vi.unstubAllEnvs();

      if (db !== undefined) {
        try {
          await db.query(
            "update public.tenants set status = 'active' where id = any($1::uuid[])",
            [[tenantA, tenantB]],
          );
          await db.query(
            "delete from public.member_care_private_notes where missionary_id = any($1::uuid[]) or id = any($2::uuid[])",
            [createdMissionaryIds, createdNoteIds],
          );
          await db.query(
            "delete from public.member_care_activities where missionary_id = any($1::uuid[]) or id = any($2::uuid[])",
            [createdMissionaryIds, createdActivityIds],
          );
          await db.query(
            "delete from public.member_care_goals where missionary_id = any($1::uuid[]) or id = any($2::uuid[])",
            [createdMissionaryIds, createdGoalIds],
          );
          await db.query(
            "delete from public.member_care_requirements where missionary_id = any($1::uuid[]) or id = any($2::uuid[])",
            [createdMissionaryIds, createdRequirementIds],
          );
          await db.query(
            "delete from public.donor_pledges where id = any($1::uuid[])",
            [createdPledgeIds],
          );
          await db.query(
            "delete from public.account_links where party_id = any($1::uuid[])",
            [createdMissionaryIds],
          );

          const donorParties = await db.query<{ party_id: string }>(
            "select party_id from public.donors where id = any($1::uuid[]) and party_id is not null",
            [createdDonorIds],
          );

          await db.query(
            "delete from public.donors where id = any($1::uuid[])",
            [createdDonorIds],
          );
          await db.query(
            "delete from public.ministry_profile_revisions where ministry_assignment_id = any($1::uuid[])",
            [createdMissionaryIds],
          );
          await db.query(
            "delete from public.missionaries where id = any($1::uuid[])",
            [createdMissionaryIds],
          );
          await db.query(
            "delete from public.parties where id = any($1::uuid[])",
            [
              [
                ...createdMissionaryIds,
                ...donorParties.rows.map((row) => row.party_id),
              ],
            ],
          );
          await db.query(
            "delete from authz.memberships where user_id = any($1::uuid[])",
            [createdUserIds],
          );
        } finally {
          await db.end();
        }
      }

      for (const userId of createdUserIds) {
        await fetch(`${url}/auth/v1/admin/users/${userId}`, {
          method: "DELETE",
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }).catch(() => undefined);
      }
    });

    it("serves all 9 Member Care handlers on caller token with zero service-key use, zero cache directive, exact item-6 contracts, and zero audit or log leaks (D-18, AL-2678 WP5 rest part B: a worker with no profile is named by its Party's display name, no longer Name not set)", async () => {
      const readsSource = readFileSync(
        "packages/api/src/reads/member-care.ts",
        "utf-8",
      );

      expect(readsSource).not.toContain('"use cache"');
      expect(readsSource).not.toContain("'use cache'");

      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;
      const work = workAsyncStorage.getStore();
      assert.isDefined(work);
      work.pendingRevalidatedTags ??= [];
      const revalidateTag = vi.spyOn(work.pendingRevalidatedTags, "push");

      const dashRes = await getDashboard(
        scopedRequest("/api/admin/member-care/dashboard", careA, {
          tenantId: tenantA,
          assignmentId: careA.assignments.A,
        }),
      );

      expect(dashRes.status).toBe(200);

      const dash = readRow(await dashRes.json());
      const staff = responseRows(dash.personnel);
      const lastContacts = readRow(dash.lastContacts);

      const idsInDash = staff.map(readRowId);
      expect(idsInDash).toContain(mA1);
      expect(idsInDash).toContain(mA2);
      expect(idsInDash).toContain(mANoProfile);
      expect(idsInDash).not.toContain(mB1);
      expect(idsInDash.indexOf(mA1)).toBeLessThan(idsInDash.indexOf(mA2));
      expect(idsInDash.indexOf(mA2)).toBeLessThan(
        idsInDash.indexOf(mANoProfile),
      );
      expect(staff.find((p) => p.id === mANoProfile)).toMatchObject({
        nameMissing: false,
        name: "Care Unlinked",
      });
      const checkIn: unknown = expect.stringContaining("2026-11-15");

      expect(lastContacts[mA1]).toMatchObject({
        "Check-in": checkIn,
      });
      expect(lastContacts[mA1]).not.toHaveProperty("Pastoral Note");
      expect(lastContacts[mANoProfile]).toEqual({});

      const dirRes = await getDirectory(
        scopedRequest("/api/admin/member-care/directory", careA, {
          tenantId: tenantA,
          assignmentId: careA.assignments.A,
        }),
      );

      expect(dirRes.status).toBe(200);
      expect(Number(dirRes.headers.get("X-Total-Count"))).toBe(
        dash.personnelTotal,
      );
      expect(dirRes.headers.get("X-Directory-Limit")).toBe("250");
      const dirList = responseRows(await dirRes.json());
      expect(dirList.map((p) => p.id)).toContain(mANoProfile);
      expect(dirList.map((p) => p.id)).not.toContain(mB1);

      const detailOk = await getDetail(
        scopedRequest(`/api/admin/member-care/directory/${mA1}`, careA, {
          tenantId: tenantA,
          assignmentId: careA.assignments.A,
        }),
        { params: Promise.resolve({ id: mA1 }) },
      );

      expect(detailOk.status).toBe(200);
      expect(readColumn(await detailOk.json(), "personnel", "id")).toBe(mA1);

      for (const badId of [randomUUID(), mB1, "does-not-exist-w04"]) {
        const detailMiss = await getDetail(
          scopedRequest(`/api/admin/member-care/directory/${badId}`, careA, {
            tenantId: tenantA,
            assignmentId: careA.assignments.A,
          }),
          { params: Promise.resolve({ id: badId }) },
        );

        expect(detailMiss.status).toBe(404);
        const requestId: unknown = expect.any(String);

        await expect(detailMiss.json()).resolves.toEqual({
          error: "Not found",
          requestId,
        });
      }

      const auditMarker = readRequiredRow(
        (await db.query<{ ts: string }>("select now()::text as ts")).rows[0],
      ).ts;

      await expect(scopedAuditCounts(auditMarker)).resolves.toEqual({
        audit: 0,
        crm: 0,
      });

      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockReturnValue(undefined);

      try {
        const sentinelThread = `SENTINEL_THREAD_${runTag}`;
        const sentinelNote = `SENTINEL_NOTE_${runTag}`;
        const sentinelGoal = `SENTINEL_GOAL_${runTag}`;
        const sentinelActivity = `SENTINEL_ACTIVITY_${runTag}`;
        const sentinelReq = `SENTINEL_REQ_${runTag}`;

        const allSentinels = [
          sentinelThread,
          sentinelNote,
          sentinelGoal,
          sentinelActivity,
          sentinelReq,
        ];

        const writeSpecs: {
          name: string;
          path: string;
          method: "POST" | "PATCH";
          handler: (req: NextRequest) => Promise<Response>;
          okStatus: number;
          malformedStatus: number;
          missingError: string;
          validBody: (personnelId: string) => JsonObject;
          invalidBody: JsonObject;
        }[] = [
          {
            name: "thread",
            path: "/api/admin/member-care/thread",
            method: "POST",
            handler: postThread,
            okStatus: 201,
            malformedStatus: 400,
            missingError: "Failed to create thread post.",
            validBody: (personnelId) => ({
              personnelId,
              content: sentinelThread,
            }),
            invalidBody: { personnelId: mA1, content: "" },
          },
          {
            name: "private-notes",
            path: "/api/admin/member-care/private-notes",
            method: "POST",
            handler: postPrivateNotes,
            okStatus: 201,
            malformedStatus: 422,
            missingError: "Internal error",
            validBody: (personnelId) => ({
              personnelId,
              content: sentinelNote,
            }),
            invalidBody: { personnelId: mA1, content: "" },
          },
          {
            name: "goals",
            path: "/api/admin/member-care/goals",
            method: "POST",
            handler: postGoals,
            okStatus: 200,
            malformedStatus: 400,
            missingError: "Failed to upsert care goal.",
            validBody: (personnelId) => ({
              personnelId,
              title: sentinelGoal,
              status: "active",
            }),
            invalidBody: { personnelId: mA1, title: "" },
          },
          {
            name: "activity",
            path: "/api/admin/member-care/activity",
            method: "POST",
            handler: postActivity,
            okStatus: 201,
            malformedStatus: 400,
            missingError: "Failed to log care activity.",
            validBody: (personnelId) => ({
              personnelId,
              type: "Check-in",
              content: sentinelActivity,
            }),
            invalidBody: { personnelId: mA1, type: "invalid", content: "x" },
          },
          {
            name: "requirements",
            path: "/api/admin/member-care/requirements",
            method: "POST",
            handler: postRequirements,
            okStatus: 200,
            malformedStatus: 400,
            missingError: "Failed to upsert care requirement.",
            validBody: (personnelId) => ({
              personnelId,
              activityType: "Video Call",
              intervalDays: 14,
              notes: sentinelReq,
            }),
            invalidBody: {
              personnelId: mA1,
              activityType: "Video Call",
              intervalDays: 0,
            },
          },
          {
            name: "attention",
            path: "/api/admin/member-care/attention",
            method: "PATCH",
            handler: patchAttention,
            okStatus: 200,
            malformedStatus: 400,
            missingError: "Failed to set manual attention flag.",
            validBody: (personnelId) => ({
              personnelId,
              manualAttention: false,
            }),
            invalidBody: { personnelId: mA1, manualAttention: "yes" },
          },
        ];

        for (const spec of writeSpecs) {
          const okRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              body: JSON.stringify(spec.validBody(mA1)),
            }),
          );

          expect(okRes.status, `${spec.name} ok`).toBe(spec.okStatus);
          const okJson = readRow(await okRes.json());
          expect(okJson.id, `${spec.name} id`).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          );

          const nonJsonRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              contentType: "text/plain",
              body: "plain text body",
            }),
          );

          expect(nonJsonRes.status, `${spec.name} 415`).toBe(415);
          const nonJsonRequestId: unknown = expect.any(String);
          const nonJsonError: unknown = expect.any(String);

          await expect(nonJsonRes.json()).resolves.toMatchObject({
            error: nonJsonError,
            requestId: nonJsonRequestId,
          });

          const malformedRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              body: "{bad-json",
            }),
          );

          expect(malformedRes.status, `${spec.name} malformed`).toBe(
            spec.malformedStatus,
          );
          const malformedRequestId: unknown = expect.any(String);
          const malformedError: unknown = expect.any(String);

          await expect(malformedRes.json()).resolves.toMatchObject({
            error: malformedError,
            requestId: malformedRequestId,
          });

          const invalidRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              body: JSON.stringify(spec.invalidBody),
            }),
          );

          expect(invalidRes.status, `${spec.name} 422`).toBe(422);
          const details: unknown = expect.any(Object);

          const invalidRequestId: unknown = expect.any(String);

          await expect(invalidRes.json()).resolves.toMatchObject({
            error: "Invalid request payload.",
            details,
            requestId: invalidRequestId,
          });

          const missingRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              body: JSON.stringify(spec.validBody(randomUUID())),
            }),
          );

          expect(missingRes.status, `${spec.name} missing 404`).toBe(404);
          const missingBody: unknown = await missingRes.json();
          const missingRequestId: unknown = expect.any(String);

          expect(missingBody).toEqual({
            error: "Not found",
            requestId: missingRequestId,
          });

          const foreignRes = await spec.handler(
            scopedRequest(spec.path, careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
              method: spec.method,
              body: JSON.stringify(spec.validBody(mB1)),
            }),
          );

          expect(foreignRes.status, `${spec.name} foreign 404`).toBe(404);
          const foreignRequestId: unknown = expect.any(String);

          await expect(foreignRes.json()).resolves.toEqual({
            error: "Not found",
            requestId: foreignRequestId,
          });
        }

        const foreignGoalRes = await postGoals(
          scopedRequest("/api/admin/member-care/goals", careA, {
            tenantId: tenantA,
            assignmentId: careA.assignments.A,
            method: "POST",
            body: JSON.stringify({
              id: goalB1,
              personnelId: mA1,
              title: "Foreign goal",
              status: "active",
            }),
          }),
        );

        expect(foreignGoalRes.status).toBe(404);
        const foreignGoalRequestId: unknown = expect.any(String);

        await expect(foreignGoalRes.json()).resolves.toEqual({
          error: "Not found",
          requestId: foreignGoalRequestId,
        });

        const foreignReqRes = await postRequirements(
          scopedRequest("/api/admin/member-care/requirements", careA, {
            tenantId: tenantA,
            assignmentId: careA.assignments.A,
            method: "POST",
            body: JSON.stringify({
              id: reqB1,
              personnelId: mA1,
              activityType: "Check-in",
              intervalDays: 10,
            }),
          }),
        );

        expect(foreignReqRes.status).toBe(404);
        const foreignReqRequestId: unknown = expect.any(String);

        await expect(foreignReqRes.json()).resolves.toEqual({
          error: "Not found",
          requestId: foreignReqRequestId,
        });

        expect(consoleErrorSpy).not.toHaveBeenCalled();
        const serializedCalls = JSON.stringify(consoleErrorSpy.mock.calls);

        for (const sentinel of allSentinels) {
          expect(serializedCalls).not.toContain(sentinel);
        }
      } finally {
        consoleErrorSpy.mockRestore();
      }

      await expect(scopedAuditCounts(auditMarker)).resolves.toEqual({
        audit: 0,
        crm: 0,
      });
      expect(revalidateTag).not.toHaveBeenCalled();
      expect(work.pendingRevalidatedTags).toEqual([]);
      expect(adminGuard.adminClientCalls).toBe(0);

      const tenantBAttention = readRequiredRow(
        (
          await db.query<{ manual_attention: boolean }>(
            "select manual_attention from public.missionaries where id = $1",
            [mB1],
          )
        ).rows[0],
      ).manual_attention;

      expect(tenantBAttention).toBe(true);
    });

    it("reads the care dashboard for the same person as care and then as finance in one process, each from its own session (D-18, ADR 0012)", async () => {
      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;

      const sessionFor = (assignmentId: string) =>
        createRequestSessionClient(
          scopedRequest("/", dualRole, { tenantId: tenantA, assignmentId }),
          { tenantId: tenantA, assignmentId },
        );

      const asCare = await readMemberCareDashboardSnapshot(
        await sessionFor(dualRole.assignments.care),
        tenantA,
      );

      expect(asCare.personnel.map((person) => person.id)).toContain(mA1);
      expect(asCare.lastContacts[mA1]).toHaveProperty("Check-in");

      const asFinance = await readMemberCareDashboardSnapshot(
        await sessionFor(dualRole.assignments.finance),
        tenantA,
      );

      expect(asFinance.personnelTotal).toBe(0);
      expect(asFinance.personnel).toEqual([]);
      expect(asFinance.activities).toEqual([]);
      expect(asFinance.goals).toEqual([]);
      expect(asFinance.requirements).toEqual([]);
      expect(
        Object.values(asFinance.lastContacts).filter(
          (contacts) => Object.keys(contacts).length > 0,
        ),
      ).toEqual([]);

      const careRes = await getDashboard(
        scopedRequest("/api/admin/member-care/dashboard", dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.care,
        }),
      );

      expect(careRes.status).toBe(200);

      const financeRes = await getDashboard(
        scopedRequest("/api/admin/member-care/dashboard", dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.finance,
        }),
      );

      expect(financeRes.status).toBe(403);
      expect(adminGuard.adminClientCalls).toBe(0);
    });

    it("enforces cross-tenant isolation across all 9 handlers, direct tables, and RPCs", async () => {
      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;

      const mismatchDash = await getDashboard(
        scopedRequest("/api/admin/member-care/dashboard", careA, {
          tenantId: tenantB,
          assignmentId: careA.assignments.A,
        }),
      );

      expect([401, 403]).toContain(mismatchDash.status);

      const mismatchWrite = await postThread(
        scopedRequest("/api/admin/member-care/thread", careA, {
          tenantId: tenantB,
          assignmentId: careA.assignments.A,
          method: "POST",
          body: JSON.stringify({ personnelId: mB1, content: "Cross tenant" }),
        }),
      );

      expect([401, 403]).toContain(mismatchWrite.status);

      const dashBRes = await getDashboard(
        scopedRequest("/api/admin/member-care/dashboard", careA, {
          tenantId: tenantB,
          assignmentId: careA.assignments.B,
        }),
      );

      expect(dashBRes.status).toBe(200);

      const personnelB = responseRows(
        readColumn(await dashBRes.json(), "personnel"),
      );

      expect(personnelB.map(readRowId)).toContain(mB1);
      expect(personnelB.map(readRowId)).not.toContain(mA1);

      const scopedA = await createRequestSessionClient(
        scopedRequest("/", careA, {
          tenantId: tenantA,
          assignmentId: careA.assignments.A,
        }),
        { tenantId: tenantA, assignmentId: careA.assignments.A },
      );

      for (const [table, ownId, otherId] of [
        ["member_care_activities", actPastoralA1, actB1],
        ["member_care_goals", goalA1, goalB1],
        ["member_care_requirements", reqA1, reqB1],
      ] as const) {
        const res = await scopedA
          .from(table)
          .select("id")
          .in("id", [ownId, otherId]);

        expect(res.error, table).toBeNull();
        expect(res.data, table).toEqual([{ id: ownId }]);
      }

      const unauthRpc = await scopedA.rpc(
        "member_care_directory_rows",
        rpcArgs("member_care_directory_rows", {
          p_tenant_id: tenantB,
          p_personnel_id: null,
          p_limit: 250,
        }),
      );

      expect(unauthRpc.error).toBeNull();
      expect(unauthRpc.data).toEqual([]);

      assert.isDefined(url);

      const noScopeClient = createClient<Database>(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${careA.token}` } },
      });

      const noScopeRead = await noScopeClient.rpc(
        "member_care_directory_rows",
        rpcArgs("member_care_directory_rows", {
          p_tenant_id: tenantA,
          p_personnel_id: null,
          p_limit: 250,
        }),
      );

      expect(noScopeRead.error).toBeNull();
      expect(noScopeRead.data).toEqual([]);

      const noScopeWrite = await noScopeClient.rpc("create_care_thread_post", {
        p_personnel_id: mA1,
        p_content: "no scope",
      });

      expect(noScopeWrite.error?.code).toBe("42501");

      expect(adminGuard.adminClientCalls).toBe(0);
    });

    it("refuses finance, backfilled development admin, legacy super_admin, and revoked care-note author with live finance JWT", async () => {
      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;

      const noteCreateRes = await postPrivateNotes(
        scopedRequest("/api/admin/member-care/private-notes", dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.care,
          method: "POST",
          body: JSON.stringify({
            personnelId: mA1,
            content: `REVOKABLE_NOTE_${runTag}`,
          }),
        }),
      );

      expect(noteCreateRes.status).toBe(201);

      const createdNoteId = readRowId(await noteCreateRes.json());

      createdNoteIds.push(createdNoteId);

      const dualCareDetail = await getDetail(
        scopedRequest(`/api/admin/member-care/directory/${mA1}`, dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.care,
        }),
        { params: Promise.resolve({ id: mA1 }) },
      );

      expect(dualCareDetail.status).toBe(200);

      const dualNotes = responseRows(
        readColumn(await dualCareDetail.json(), "privateNotes"),
      );

      expect(dualNotes.map((n) => n.id)).toContain(createdNoteId);

      const secondCareDetail = await getDetail(
        scopedRequest(`/api/admin/member-care/directory/${mA1}`, careA2, {
          tenantId: tenantA,
          assignmentId: careA2.assignments.A,
        }),
        { params: Promise.resolve({ id: mA1 }) },
      );

      expect(secondCareDetail.status).toBe(200);
      expect(
        responseRows(
          readColumn(await secondCareDetail.json(), "privateNotes"),
        ).map((n) => n.id),
      ).not.toContain(createdNoteId);

      const careA2Client = await createRequestSessionClient(
        scopedRequest("/", careA2, {
          tenantId: tenantA,
          assignmentId: careA2.assignments.A,
        }),
        { tenantId: tenantA, assignmentId: careA2.assignments.A },
      );

      const careA2DirectNotes = await careA2Client
        .from("member_care_private_notes")
        .select("id")
        .eq("id", createdNoteId);

      expect(careA2DirectNotes.error).toBeNull();
      expect(careA2DirectNotes.data).toEqual([]);

      const deniedCallers: {
        label: string;
        actor: SignedInActor;
        assignmentId: string;
      }[] = [
        {
          label: "dualRole-finance",
          actor: dualRole,
          assignmentId: dualRole.assignments.finance,
        },
        {
          label: "backfill-dev-admin",
          actor: backfillAdmin,
          assignmentId: backfillAdmin.assignments.A,
        },
        {
          label: "legacy-super-admin",
          actor: superAdminProfile,
          assignmentId: superAdminProfile.assignments.A,
        },
      ];

      for (const caller of deniedCallers) {
        const dashRes = await getDashboard(
          scopedRequest("/api/admin/member-care/dashboard", caller.actor, {
            tenantId: tenantA,
            assignmentId: caller.assignmentId,
          }),
        );

        expect(dashRes.status, `${caller.label} dash`).toBe(403);

        const dirRes = await getDirectory(
          scopedRequest("/api/admin/member-care/directory", caller.actor, {
            tenantId: tenantA,
            assignmentId: caller.assignmentId,
          }),
        );

        expect(dirRes.status, `${caller.label} dir`).toBe(403);

        const detailRes = await getDetail(
          scopedRequest(
            `/api/admin/member-care/directory/${mA1}`,
            caller.actor,
            {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
            },
          ),
          { params: Promise.resolve({ id: mA1 }) },
        );

        expect(detailRes.status, `${caller.label} detail`).toBe(403);

        const writeCalls = [
          postThread(
            scopedRequest("/api/admin/member-care/thread", caller.actor, {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
              method: "POST",
              body: JSON.stringify({ personnelId: mA1, content: "blocked" }),
            }),
          ),
          postPrivateNotes(
            scopedRequest(
              "/api/admin/member-care/private-notes",
              caller.actor,
              {
                tenantId: tenantA,
                assignmentId: caller.assignmentId,
                method: "POST",
                body: JSON.stringify({ personnelId: mA1, content: "blocked" }),
              },
            ),
          ),
          postGoals(
            scopedRequest("/api/admin/member-care/goals", caller.actor, {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
              method: "POST",
              body: JSON.stringify({
                personnelId: mA1,
                title: "blocked",
                status: "active",
              }),
            }),
          ),
          postActivity(
            scopedRequest("/api/admin/member-care/activity", caller.actor, {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
              method: "POST",
              body: JSON.stringify({
                personnelId: mA1,
                type: "Check-in",
                content: "blocked",
              }),
            }),
          ),
          postRequirements(
            scopedRequest("/api/admin/member-care/requirements", caller.actor, {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
              method: "POST",
              body: JSON.stringify({
                personnelId: mA1,
                activityType: "Check-in",
                intervalDays: 30,
              }),
            }),
          ),
          patchAttention(
            scopedRequest("/api/admin/member-care/attention", caller.actor, {
              tenantId: tenantA,
              assignmentId: caller.assignmentId,
              method: "PATCH",
              body: JSON.stringify({
                personnelId: mA1,
                manualAttention: false,
              }),
            }),
          ),
        ];

        for (const res of await Promise.all(writeCalls)) {
          expect(res.status, `${caller.label} write`).toBe(403);
        }

        const direct = await createRequestSessionClient(
          scopedRequest("/", caller.actor, {
            tenantId: tenantA,
            assignmentId: caller.assignmentId,
          }),
          { tenantId: tenantA, assignmentId: caller.assignmentId },
        );

        for (const table of [
          "member_care_activities",
          "member_care_goals",
          "member_care_requirements",
          "member_care_private_notes",
        ] as const) {
          const tableRes = await direct.from(table).select("id");
          expect(tableRes.error, `${caller.label} ${table}`).toBeNull();
          expect(tableRes.data, `${caller.label} ${table}`).toEqual([]);
        }

        const dirRpc = await direct.rpc(
          "member_care_directory_rows",
          rpcArgs("member_care_directory_rows", {
            p_tenant_id: tenantA,
            p_personnel_id: null,
            p_limit: 250,
          }),
        );

        expect(dirRpc.error).toBeNull();
        expect(dirRpc.data).toEqual([]);

        const careCol = await direct
          .from("missionaries")
          .select("health_status")
          .limit(1);

        expect(careCol.error?.code, `${caller.label} health_status`).toBe(
          "42501",
        );

        const rpcRefusal = await direct.rpc("create_care_thread_post", {
          p_personnel_id: mA1,
          p_content: "blocked",
        });

        expect(rpcRefusal.error?.code, `${caller.label} rpc`).toBe("42501");
      }

      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [dualRole.assignments.care],
      );

      const afterRevokeFinanceDetail = await getDetail(
        scopedRequest(`/api/admin/member-care/directory/${mA1}`, dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.finance,
        }),
        { params: Promise.resolve({ id: mA1 }) },
      );

      expect(afterRevokeFinanceDetail.status).toBe(403);

      const afterRevokeDirectFinance = await createRequestSessionClient(
        scopedRequest("/", dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.finance,
        }),
        { tenantId: tenantA, assignmentId: dualRole.assignments.finance },
      );

      const afterRevokeNotes = await afterRevokeDirectFinance
        .from("member_care_private_notes")
        .select("id")
        .eq("id", createdNoteId);

      expect(afterRevokeNotes.error).toBeNull();
      expect(afterRevokeNotes.data).toEqual([]);

      const afterRevokeStaleCareClient = await createRequestSessionClient(
        scopedRequest("/", dualRole, {
          tenantId: tenantA,
          assignmentId: dualRole.assignments.care,
        }),
        { tenantId: tenantA, assignmentId: dualRole.assignments.care },
      );

      const afterRevokeStaleNotes = await afterRevokeStaleCareClient
        .from("member_care_private_notes")
        .select("id")
        .eq("id", createdNoteId);

      expect(afterRevokeStaleNotes.error).toBeNull();
      expect(afterRevokeStaleNotes.data).toEqual([]);

      expect(adminGuard.adminClientCalls).toBe(0);
    });

    it("refuses all 9 handlers, direct reads, and care RPCs when the tenant is suspended or closed", async () => {
      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;

      for (const status of ["suspended", "closed"] as const) {
        try {
          await db.query(
            "update public.tenants set status = $2 where id = $1",
            [tenantA, status],
          );

          const handlerResponses = await Promise.all([
            getDashboard(
              scopedRequest("/api/admin/member-care/dashboard", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
              }),
            ),
            getDirectory(
              scopedRequest("/api/admin/member-care/directory", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
              }),
            ),
            getDetail(
              scopedRequest(`/api/admin/member-care/directory/${mA1}`, careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
              }),
              { params: Promise.resolve({ id: mA1 }) },
            ),
            postThread(
              scopedRequest("/api/admin/member-care/thread", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "POST",
                body: JSON.stringify({ personnelId: mA1, content: status }),
              }),
            ),
            postPrivateNotes(
              scopedRequest("/api/admin/member-care/private-notes", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "POST",
                body: JSON.stringify({ personnelId: mA1, content: status }),
              }),
            ),
            postGoals(
              scopedRequest("/api/admin/member-care/goals", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "POST",
                body: JSON.stringify({
                  personnelId: mA1,
                  title: status,
                  status: "active",
                }),
              }),
            ),
            postActivity(
              scopedRequest("/api/admin/member-care/activity", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "POST",
                body: JSON.stringify({
                  personnelId: mA1,
                  type: "Check-in",
                  content: status,
                }),
              }),
            ),
            postRequirements(
              scopedRequest("/api/admin/member-care/requirements", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "POST",
                body: JSON.stringify({
                  personnelId: mA1,
                  activityType: "Check-in",
                  intervalDays: 30,
                }),
              }),
            ),
            patchAttention(
              scopedRequest("/api/admin/member-care/attention", careA, {
                tenantId: tenantA,
                assignmentId: careA.assignments.A,
                method: "PATCH",
                body: JSON.stringify({
                  personnelId: mA1,
                  manualAttention: true,
                }),
              }),
            ),
          ]);

          for (const res of handlerResponses) {
            expect([401, 403], `${status} handler`).toContain(res.status);
          }

          const direct = await createRequestSessionClient(
            scopedRequest("/", careA, {
              tenantId: tenantA,
              assignmentId: careA.assignments.A,
            }),
            { tenantId: tenantA, assignmentId: careA.assignments.A },
          );

          for (const table of [
            "member_care_activities",
            "member_care_goals",
            "member_care_requirements",
            "member_care_private_notes",
          ] as const) {
            const res = await direct.from(table).select("id");
            expect(res.error, `${status} ${table}`).toBeNull();
            expect(res.data, `${status} ${table}`).toEqual([]);
          }

          const dirRpc = await direct.rpc(
            "member_care_directory_rows",
            rpcArgs("member_care_directory_rows", {
              p_tenant_id: tenantA,
              p_personnel_id: null,
              p_limit: 250,
            }),
          );

          expect(dirRpc.error).toBeNull();
          expect(dirRpc.data).toEqual([]);

          const writeRpcs = [
            direct.rpc("create_care_thread_post", {
              p_personnel_id: mA1,
              p_content: status,
            }),
            direct.rpc("create_care_private_note", {
              p_personnel_id: mA1,
              p_content: status,
            }),
            direct.rpc("upsert_care_goal", {
              p_personnel_id: mA1,
              p_title: status,
              p_status: "active",
            }),
            direct.rpc("log_care_activity", {
              p_personnel_id: mA1,
              p_type: "check_in",
              p_content: status,
            }),
            direct.rpc("upsert_care_requirement", {
              p_personnel_id: mA1,
              p_activity_type: "check_in",
              p_interval_days: 30,
            }),
            direct.rpc("set_manual_attention_flag", {
              p_personnel_id: mA1,
              p_manual_attention: true,
            }),
          ];

          for (const res of await Promise.all(writeRpcs)) {
            expect(res.error?.code, `${status} rpc`).toBe("42501");
          }
        } finally {
          await db.query(
            "update public.tenants set status = 'active' where id = $1",
            [tenantA],
          );
        }
      }

      expect(adminGuard.adminClientCalls).toBe(0);
    });

    it("hides care activities and care-derived counts from non-care staff in GET /api/admin/crm/relationships while preserving member_care filtering (W4b-R3)", async () => {
      adminGuard.allowAdminClient = false;
      adminGuard.adminClientCalls = 0;

      const nonCareRes = await getCrmRelationships(
        scopedRequest("/api/admin/crm/relationships", backfillAdmin, {
          tenantId: tenantA,
          assignmentId: backfillAdmin.assignments.A,
        }),
      );

      expect(nonCareRes.status).toBe(200);

      const nonCare = readRow(await nonCareRes.json());
      const report = readRow(nonCare.report);

      expect(report.excludedCareActivityCount).toBe(0);
      expect(report.recentActivityCount).toBe(0);
      expect(readColumn(report, "domainCounts", "activity")).toBe(0);
      expect(
        readColumn(report, "domainCounts", "pledges"),
      ).toBeGreaterThanOrEqual(1);
      expect(
        responseRows(nonCare.rows).some((row) => row.domain === "activity"),
      ).toBe(false);

      const careRes = await getCrmRelationships(
        scopedRequest("/api/admin/crm/relationships", careA, {
          tenantId: tenantA,
          assignmentId: careA.assignments.A,
        }),
      );

      expect(careRes.status).toBe(200);

      const careReport = readRow(readColumn(await careRes.json(), "report"));

      expect(careReport.excludedCareActivityCount).toBeGreaterThanOrEqual(1);
      expect(
        readColumn(careReport, "domainCounts", "activity"),
      ).toBeGreaterThanOrEqual(1);
      expect(adminGuard.adminClientCalls).toBe(0);
    });

    it("excludes all care fields and extra keys on GET /api/missionaries, GET /api/profile, and PATCH /api/profile through real PostgREST (W4b-R11)", async () => {
      adminGuard.allowAdminClient = true;

      try {
        const dirRes = await getMissionaries(
          scopedRequest(
            "/api/missionaries?limit=50&offset=0",
            missionaryActor,
            {
              tenantId: tenantA,
              assignmentId: missionaryActor.assignments.A,
            },
          ),
        );

        expect(dirRes.status).toBe(200);

        const missionaries = responseRows(
          readColumn(await dirRes.json(), "missionaries"),
        );

        expect(missionaries.length).toBeGreaterThanOrEqual(2);
        const ownEntry = missionaries.find((m) => m.id === mA1);
        const peerEntry = missionaries.find((m) => m.id === mA2);
        expect(ownEntry).toBeDefined();
        expect(peerEntry).toBeDefined();

        for (const entry of [
          readRequiredRow(ownEntry),
          readRequiredRow(peerEntry),
        ]) {
          expect(Object.keys(entry).sort()).toEqual(["id", "profile"]);
          expect(Object.keys(readRow(entry.profile)).sort()).toEqual(["id"]);
        }

        const getRes = await getProfile(
          scopedRequest("/api/profile", missionaryActor, {
            tenantId: tenantA,
            assignmentId: missionaryActor.assignments.A,
          }),
        );

        expect(getRes.status).toBe(200);

        const getProfileBody = readRow(
          readColumn(await getRes.json(), "profile"),
        );

        expect(Object.keys(getProfileBody).sort()).toEqual([
          "avatar_url",
          "display_name",
          "email",
          "first_name",
          "last_name",
          "missionary",
          "public_revision",
        ]);
        const gotMis = readRow(getProfileBody.missionary);
        expect(Object.keys(gotMis).sort()).toEqual([
          "bio",
          "cover_url",
          "id",
          "location",
          "phone",
          "social_links",
          "tagline",
        ]);
        expect(Object.keys(readRow(gotMis.social_links)).sort()).toEqual([
          "facebook",
          "instagram",
          "twitter",
          "website",
          "youtube",
        ]);
        expect(gotMis.social_links).not.toHaveProperty("secret_key");

        const updatedField = `Updated Field ${runTag}`;

        const patchRes = await patchProfile(
          scopedRequest("/api/profile", missionaryActor, {
            tenantId: tenantA,
            assignmentId: missionaryActor.assignments.A,
            method: "PATCH",
            body: JSON.stringify({
              bio: `Updated Bio ${runTag}`,
              missionField: updatedField,
            }),
          }),
        );

        expect(patchRes.status).toBe(200);

        const patchProfileBody = readRow(
          readColumn(await patchRes.json(), "profile"),
        );

        expect(Object.keys(patchProfileBody).sort()).toEqual([
          "avatar_url",
          "display_name",
          "email",
          "first_name",
          "last_name",
          "missionary",
          "public_revision",
        ]);

        const patchedMis = readRow(patchProfileBody.missionary);

        expect(Object.keys(patchedMis).sort()).toEqual([
          "bio",
          "cover_url",
          "id",
          "location",
          "phone",
          "social_links",
          "tagline",
        ]);
        expect(patchedMis.bio).toBe(`Updated Bio ${runTag}`);
        expect(patchedMis).not.toHaveProperty("mission_field");
        expect(patchedMis).not.toHaveProperty("health_status");
        expect(patchedMis).not.toHaveProperty("last_check_in");
        expect(patchedMis).not.toHaveProperty("manual_attention");
        expect(patchedMis).not.toHaveProperty("health_signals");

        const storedField = readRequiredRow(
          (
            await db.query<{ mission_field: string }>(
              "select mission_field from public.missionaries where id = $1",
              [mA1],
            )
          ).rows[0],
        ).mission_field;

        expect(storedField).toBe(updatedField);

        const peerGetRes = await getProfile(
          scopedRequest("/api/profile", peerMissionaryActor, {
            tenantId: tenantA,
            assignmentId: peerMissionaryActor.assignments.A,
          }),
        );

        expect(peerGetRes.status).toBe(200);

        const peerMis = readRow(
          readColumn(await peerGetRes.json(), "profile", "missionary"),
        );

        expect(Object.keys(peerMis).sort()).toEqual([
          "bio",
          "cover_url",
          "id",
          "location",
          "phone",
          "social_links",
          "tagline",
        ]);
        expect(peerMis.social_links).not.toHaveProperty("secret_peer");
      } finally {
        adminGuard.allowAdminClient = false;
      }
    });

    it("all nine apps/admin Member Care route files are thin re-exports of @asym/api/admin/member-care/*", () => {
      const expected: [string, string][] = [
        [
          "apps/admin/app/api/admin/member-care/dashboard/route.ts",
          'export { GET } from "@asym/api/admin/member-care/dashboard";',
        ],
        [
          "apps/admin/app/api/admin/member-care/directory/route.ts",
          'export { GET } from "@asym/api/admin/member-care/directory";',
        ],
        [
          "apps/admin/app/api/admin/member-care/directory/[id]/route.ts",
          'export { GET } from "@asym/api/admin/member-care/directory-detail";',
        ],
        [
          "apps/admin/app/api/admin/member-care/thread/route.ts",
          'export { POST } from "@asym/api/admin/member-care/thread";',
        ],
        [
          "apps/admin/app/api/admin/member-care/private-notes/route.ts",
          'export { POST } from "@asym/api/admin/member-care/private-notes";',
        ],
        [
          "apps/admin/app/api/admin/member-care/goals/route.ts",
          'export { POST } from "@asym/api/admin/member-care/goals";',
        ],
        [
          "apps/admin/app/api/admin/member-care/activity/route.ts",
          'export { POST } from "@asym/api/admin/member-care/activity";',
        ],
        [
          "apps/admin/app/api/admin/member-care/requirements/route.ts",
          'export { POST } from "@asym/api/admin/member-care/requirements";',
        ],
        [
          "apps/admin/app/api/admin/member-care/attention/route.ts",
          'export { PATCH } from "@asym/api/admin/member-care/attention";',
        ],
      ];

      for (const [filePath, exportLine] of expected) {
        expect(readFileSync(filePath, "utf-8").trim()).toBe(exportLine);
      }
    });
  },
);
