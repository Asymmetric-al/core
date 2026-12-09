import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CEILING,
  runServiceRoleClientGate,
} from "../../../../scripts/verify/service-role-client-gate.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const RETIRED_ALLOWLIST_FILES = [
  "packages/api/src/follower-requests/index.ts",
  "packages/api/src/follower-requests/request.ts",
  "packages/api/src/missionaries/index.ts",
  "packages/api/src/missionaries/metrics.ts",
  "packages/api/src/missionary-portal/donor.ts",
  "packages/api/src/missionary-portal/donors.ts",
  "packages/api/src/missionary-portal/index.ts",
  "packages/api/src/missionary-portal/route-helpers.ts",
  "packages/api/src/missionary-portal/task.ts",
  "packages/api/src/missionary-portal/tasks.ts",
  "packages/api/src/donor-portal/route-helpers.ts",
  "packages/api/src/donor-portal/index.ts",
  "packages/api/src/donations/index.ts",
  "packages/api/src/posts/index.ts",
  "packages/api/src/posts/post.ts",
  "packages/api/src/posts/reaction-route-handlers.ts",
  "packages/api/src/profile/index.ts",
] as const;

const DROPPED_PROCEDURES = [
  "public.missionary_workspace_donor_write(uuid,uuid,uuid,jsonb)",
  "public.missionary_workspace_post_delete(uuid,uuid,uuid,text,text)",
  "public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)",
  "public.missionary_workspace_follower_requests(uuid,uuid)",
  "public.missionary_workspace_activity_create(uuid,uuid,uuid,text,text,text,timestamptz)",
  "public.missionary_workspace_activities(uuid,uuid,uuid[])",
  "public.missionary_workspace_task_write(uuid,uuid,text,uuid,jsonb)",
  "public.missionary_workspace_tasks(uuid,uuid)",
  "public.missionary_workspace_record_write(uuid,uuid,jsonb)",
  "public.missionary_workspace_record(uuid,uuid)",
  "authz.workspace_place_for_write(uuid,uuid)",
  "authz.workspace_assignment(uuid,uuid)",
  "public.missionary_directory(uuid,uuid,uuid)",
  "public.missionary_own_record(uuid,uuid,uuid)",
  "public.missionary_own_record_write(uuid,uuid,uuid,jsonb)",
] as const;

const readRepoFile = (rel: string) =>
  readFileSync(path.join(ROOT, rel), "utf8");

describe("AL-2677 WP4b Wave 2A static contract: retired allowlist, deleted route-helpers, WP5 unblockers, social_links manifest", () => {
  it("retires all 18 Wave 2A allowlist entries and 22 sites with zero gate failures and deletes both route-helpers", () => {
    expect(
      existsSync(
        path.join(ROOT, "packages/api/src/missionary-portal/route-helpers.ts"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(ROOT, "packages/api/src/donor-portal/route-helpers.ts"),
      ),
    ).toBe(false);

    const allowlist = JSON.parse(
      readRepoFile("docs/security/service-role-client-allowlist.json"),
    ) as { entries: Array<{ file: string; kind: string; count: number }> };
    const remainingFiles = new Set(
      allowlist.entries.map((entry) => entry.file),
    );
    for (const file of RETIRED_ALLOWLIST_FILES) {
      expect(remainingFiles.has(file), `${file} still in allowlist`).toBe(
        false,
      );
      expect(
        [...CEILING.keys()].filter((key) => key.startsWith(`${file} `)),
        `${file} still in ceiling`,
      ).toEqual([]);
    }

    const gate = runServiceRoleClientGate({ root: ROOT });
    expect(gate.failures).toEqual([]);
    expect(gate.ok).toBe(true);
  });

  it("removes profile_id and profiles.tenant_id reads from Wave 2A modules and cleanup-demo-users", () => {
    expect(readRepoFile("packages/api/src/missionaries/index.ts")).not.toMatch(
      /profile_id/,
    );
    expect(
      readRepoFile("packages/api/src/missionaries/metrics.ts"),
    ).not.toMatch(/\.eq\("profile_id"|select\([^)]*profile_id/);
    expect(
      readRepoFile("packages/api/src/missionary-portal/service.ts"),
    ).not.toMatch(/\bprofile_id\b/);
    expect(
      readRepoFile("packages/api/src/donor-portal/service.ts"),
    ).not.toMatch(/\bprofile_id\b/);
    expect(readRepoFile("packages/api/src/donations/select.ts")).not.toMatch(
      /profiles!profile_id/,
    );
    const cleanup = readRepoFile("packages/api/src/auth/cleanup-demo-users.ts");
    expect(cleanup).not.toMatch(/\.eq\("profile_id"/);
    expect(cleanup).not.toMatch(
      /\.from\("profiles"\)\s*\.select\("tenant_id"\)/,
    );
  });

  it("aligns missionaries.social_links in manifest.json: contact category, ve- on mission_control and missionary, denied on donor/public/export", () => {
    const manifest = JSON.parse(
      readRepoFile("docs/security/field-policies/manifest.json"),
    ) as {
      record_types: Record<
        string,
        Record<
          string,
          {
            category: string;
            mission_control: string;
            donor: string;
            missionary: string;
            public: string;
            export: string;
          }
        >
      >;
    };
    const entry = manifest.record_types.missionaries?.social_links;
    expect(entry).toMatchObject({
      category: "contact",
      mission_control: "ve-",
      missionary: "ve-",
      donor: "---",
      public: "---",
      export: "---",
    });
  });

  it("exposes portal projection helper stripping manifest-forbidden and unclassified fields including person_id while keeping anonymous donors redacted", async () => {
    const mod = await import("../../../../packages/api/src/projection/portal");
    expect(typeof mod.projectPortalRow).toBe("function");

    const donorPolicies = {
      surface: "donor" as const,
      recordType: "donors",
      get(fieldKey: string) {
        if (fieldKey === "name" || fieldKey === "email") {
          return Object.freeze({
            recordType: "donors",
            fieldKey,
            surface: "donor" as const,
            tenantId: null,
            visible: true,
            editable: true,
            exportable: false,
            sensitivityCategory: "contact" as const,
          });
        }
        if (fieldKey === "stripe_customer_id") {
          return Object.freeze({
            recordType: "donors",
            fieldKey,
            surface: "donor" as const,
            tenantId: null,
            visible: false,
            editable: false,
            exportable: false,
            sensitivityCategory: "financial" as const,
          });
        }
        if (fieldKey === "giving_preferences") {
          return Object.freeze({
            recordType: "donors",
            fieldKey,
            surface: "donor" as const,
            tenantId: null,
            visible: false,
            editable: false,
            exportable: false,
            sensitivityCategory: "security" as const,
          });
        }
        return undefined;
      },
    };

    const assignment = {
      assignmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      tenantId: "11111111-1111-4111-8111-111111111111",
      membershipRole: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
      revision: "rev-1",
    };

    const projected = mod.projectPortalRow({
      surface: "donor",
      recordType: "donors",
      purpose: "donor.portal.read",
      policies: donorPolicies,
      assignment,
      readableFields: [
        "name",
        "email",
        "stripe_customer_id",
        "giving_preferences",
        "person_id",
        "unclassified_col",
      ],
      row: {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        tenant_id: assignment.tenantId,
        name: "Drew Donor",
        email: "drew@example.test",
        stripe_customer_id: "cus_secret_123",
        giving_preferences: { defaultAnonymousToRecipient: true },
        person_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        unclassified_col: "must-not-leak",
      },
    });
    expect(projected).toEqual({
      name: "Drew Donor",
      email: "drew@example.test",
    });
    expect("stripe_customer_id" in projected).toBe(false);
    expect("giving_preferences" in projected).toBe(false);
    expect("person_id" in projected).toBe(false);
    expect("unclassified_col" in projected).toBe(false);

    const missionaryPolicies = {
      surface: "missionary" as const,
      recordType: "donors",
      get(fieldKey: string) {
        if (fieldKey === "name" || fieldKey === "email") {
          return Object.freeze({
            recordType: "donors",
            fieldKey,
            surface: "missionary" as const,
            tenantId: null,
            visible: true,
            editable: true,
            exportable: false,
            sensitivityCategory: "contact" as const,
          });
        }
        if (fieldKey === "total_given") {
          return Object.freeze({
            recordType: "donors",
            fieldKey,
            surface: "missionary" as const,
            tenantId: null,
            visible: true,
            editable: false,
            exportable: false,
            sensitivityCategory: "financial" as const,
          });
        }
        return undefined;
      },
    };
    const anonymousProjected = mod.projectPortalRow({
      surface: "missionary",
      recordType: "donors",
      purpose: "missionary.partners.read",
      policies: missionaryPolicies,
      assignment: {
        ...assignment,
        membershipRole: "missionary",
      },
      readableFields: ["name", "email", "total_given", "person_id"],
      anonymous: true,
      identityFields: ["name", "email"],
      row: {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        tenant_id: assignment.tenantId,
        name: "Hidden Giver",
        email: "hidden@example.test",
        total_given: 5000,
        person_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      },
    });
    expect(anonymousProjected).toEqual({ total_given: 5000 });
    expect("name" in anonymousProjected).toBe(false);
    expect("email" in anonymousProjected).toBe(false);
    expect("person_id" in anonymousProjected).toBe(false);
  });
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b Wave 2A real-stack SQL isolation, suspension, concurrency, and retired RPCs",
  () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const s1 = new pg.Client({ connectionString: ADMIN_URL });
    const s2 = new pg.Client({ connectionString: ADMIN_URL });

    const ids = {
      tenantA: randomUUID(),
      tenantB: randomUUID(),
      tenantS: randomUUID(),
      entityA: randomUUID(),
      entityB: randomUUID(),
      entityS: randomUUID(),
      userMissA: randomUUID(),
      userMissB: randomUUID(),
      userMissS: randomUUID(),
      userDonorA: randomUUID(),
      userDonorB: randomUUID(),
      userDonorS: randomUUID(),
      userAnonDonorA: randomUUID(),
      memMissA: randomUUID(),
      memMissB: randomUUID(),
      memMissS: randomUUID(),
      memDonorA: randomUUID(),
      memDonorB: randomUUID(),
      memDonorS: randomUUID(),
      partyMissA: randomUUID(),
      partyMissB: randomUUID(),
      partyMissS: randomUUID(),
      partyDonorA: randomUUID(),
      partyDonorB: randomUUID(),
      partyDonorS: randomUUID(),
      partyAnonA: randomUUID(),
      workerA: randomUUID(),
      workerB: randomUUID(),
      workerS: randomUUID(),
      donorA: randomUUID(),
      donorB: randomUUID(),
      donorS: randomUUID(),
      donorAnonA: randomUUID(),
      fundA: randomUUID(),
      pledgeA: randomUUID(),
      donationA: randomUUID(),
      taskA: randomUUID(),
      requestA: randomUUID(),
      postA: randomUUID(),
      postB: randomUUID(),
      postS: randomUUID(),
      activityA: randomUUID(),
    };

    const allTenants = [ids.tenantA, ids.tenantB, ids.tenantS];
    const allUsers = [
      ids.userMissA,
      ids.userMissB,
      ids.userMissS,
      ids.userDonorA,
      ids.userDonorB,
      ids.userDonorS,
      ids.userAnonDonorA,
    ];

    async function asCaller<T extends pg.QueryResultRow = pg.QueryResultRow>(
      client: pg.Client,
      ctx: { userId: string; tenantId: string; assignmentId: string },
      sql: string,
      params: unknown[] = [],
    ): Promise<
      | { ok: true; rows: T[] }
      | { ok: false; code?: string; hint?: string; message: string }
    > {
      await client.query("BEGIN");
      try {
        const sessionId = await fixtureSessionId(
          client,
          "authenticated",
          ctx.userId,
        );
        await client.query("SET LOCAL ROLE authenticated");
        await client.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            ctx.userId,
            JSON.stringify({
              sub: ctx.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": ctx.tenantId,
              "x-asym-assignment": ctx.assignmentId,
            }),
          ],
        );
        const res = await client.query<T>(sql, params);
        await client.query("COMMIT");
        return { ok: true, rows: res.rows };
      } catch (err) {
        await client.query("ROLLBACK");
        const e = err as { code?: string; hint?: string; message?: string };
        return {
          ok: false,
          code: e.code,
          hint: e.hint,
          message: e.message ?? String(err),
        };
      }
    }

    beforeAll(async () => {
      await Promise.all([admin.connect(), s1.connect(), s2.connect()]);
      await admin.query("BEGIN");
      try {
        await admin.query(
          `INSERT INTO public.tenants (id, name, slug, status)
           VALUES ($1::uuid, 'Wave2A A', 'w2a-a-' || $1::text, 'active'),
                  ($2::uuid, 'Wave2A B', 'w2a-b-' || $2::text, 'active'),
                  ($3::uuid, 'Wave2A S', 'w2a-s-' || $3::text, 'suspended')`,
          [ids.tenantA, ids.tenantB, ids.tenantS],
        );
        await admin.query(
          `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           VALUES ($1, $4, 'LE A', 'US', 'usd', 'LE A'),
                  ($2, $5, 'LE B', 'US', 'usd', 'LE B'),
                  ($3, $6, 'LE S', 'US', 'usd', 'LE S')`,
          [
            ids.entityA,
            ids.entityB,
            ids.entityS,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
          ],
        );
        await admin.query(
          "INSERT INTO auth.users (id, email) SELECT u, u::text || '@w2a.test' FROM unnest($1::uuid[]) AS u",
          [allUsers],
        );
        await admin.query(
          `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
           SELECT u, u, u::text || '@w2a.test', 'First', 'Last', 'First Last', 'First Last'
             FROM unnest($1::uuid[]) AS u
           ON CONFLICT (id) DO UPDATE
             SET user_id = EXCLUDED.user_id,
                 first_name = EXCLUDED.first_name,
                 last_name = EXCLUDED.last_name`,
          [allUsers],
        );
        await admin.query(
          `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
           VALUES ($1, $7, $13, 'missionary', true),
                  ($2, $8, $14, 'missionary', true),
                  ($3, $9, $15, 'missionary', true),
                  ($4, $10, $13, 'donor', true),
                  ($5, $11, $14, 'donor', true),
                  ($6, $12, $15, 'donor', true)`,
          [
            ids.memMissA,
            ids.memMissB,
            ids.memMissS,
            ids.memDonorA,
            ids.memDonorB,
            ids.memDonorS,
            ids.userMissA,
            ids.userMissB,
            ids.userMissS,
            ids.userDonorA,
            ids.userDonorB,
            ids.userDonorS,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
          ],
        );
        await admin.query(
          `INSERT INTO public.parties (id, tenant_id, display_name)
           VALUES ($1, $8, 'Worker A'),
                  ($2, $9, 'Worker B'),
                  ($3, $10, 'Worker S'),
                  ($4, $8, 'Donor A'),
                  ($5, $9, 'Donor B'),
                  ($6, $10, 'Donor S'),
                  ($7, $8, 'Anon Donor A')`,
          [
            ids.partyMissA,
            ids.partyMissB,
            ids.partyMissS,
            ids.partyDonorA,
            ids.partyDonorB,
            ids.partyDonorS,
            ids.partyAnonA,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
          ],
        );
        await admin.query(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           VALUES ($1, $4, $11, 'profile_backfill'),
                  ($2, $5, $12, 'profile_backfill'),
                  ($3, $6, $13, 'profile_backfill'),
                  ($1, $7, $14, 'profile_backfill'),
                  ($2, $8, $15, 'profile_backfill'),
                  ($3, $9, $16, 'profile_backfill'),
                  ($1, $10, $17, 'profile_backfill')`,
          [
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
            ids.userMissA,
            ids.userMissB,
            ids.userMissS,
            ids.userDonorA,
            ids.userDonorB,
            ids.userDonorS,
            ids.userAnonDonorA,
            ids.partyMissA,
            ids.partyMissB,
            ids.partyMissS,
            ids.partyDonorA,
            ids.partyDonorB,
            ids.partyDonorS,
            ids.partyAnonA,
          ],
        );
        await admin.query(
          `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, bio, location, health_status, social_links)
           VALUES ($1, $4, $7, $10, $13, 'Bio A', 'City A', 'needs_attention', '{"website":"https://a.example"}'::jsonb),
                  ($2, $5, $8, $11, $14, 'Bio B', 'City B', 'healthy', '{}'::jsonb),
                  ($3, $6, $9, $12, $15, 'Bio S', 'City S', 'healthy', '{}'::jsonb)`,
          [
            ids.workerA,
            ids.workerB,
            ids.workerS,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
            ids.userMissA,
            ids.userMissB,
            ids.userMissS,
            ids.partyMissA,
            ids.partyMissB,
            ids.partyMissS,
            ids.entityA,
            ids.entityB,
            ids.entityS,
          ],
        );
        await admin.query(
          `INSERT INTO public.donors (id, tenant_id, profile_id, party_id, ministry_assignment_id, name, email, stripe_customer_id, giving_preferences)
           VALUES ($1, $5, $8, $12, $16, 'Named Donor A', 'named-a@w2a.test', 'cus_secret_a', '{"defaultAnonymousToRecipient": false}'::jsonb),
                  ($2, $6, $9, $13, $17, 'Named Donor B', 'named-b@w2a.test', 'cus_secret_b', '{"defaultAnonymousToRecipient": false}'::jsonb),
                  ($3, $7, $10, $14, $18, 'Named Donor S', 'named-s@w2a.test', 'cus_secret_s', '{"defaultAnonymousToRecipient": false}'::jsonb),
                  ($4, $5, $11, $15, $16, 'Hidden Donor A', 'hidden-a@w2a.test', 'cus_secret_h', '{"defaultAnonymousToRecipient": true}'::jsonb)`,
          [
            ids.donorA,
            ids.donorB,
            ids.donorS,
            ids.donorAnonA,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
            ids.userDonorA,
            ids.userDonorB,
            ids.userDonorS,
            ids.userAnonDonorA,
            ids.partyDonorA,
            ids.partyDonorB,
            ids.partyDonorS,
            ids.partyAnonA,
            ids.workerA,
            ids.workerB,
            ids.workerS,
          ],
        );
        await admin.query(
          `INSERT INTO public.funds (id, tenant_id, name, missionary_id, legal_entity_id)
           VALUES ($1, $2, 'Fund A', $3, $4)`,
          [ids.fundA, ids.tenantA, ids.workerA, ids.entityA],
        );
        await admin.query(
          `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, missionary_id, fund_id, amount, frequency, status, currency, stripe_subscription_id)
           VALUES ($1, $2, $3, $4, $5, 5000, 'monthly', 'active', 'usd', 'sub_secret_a')`,
          [ids.pledgeA, ids.tenantA, ids.donorA, ids.workerA, ids.fundA],
        );
        await admin.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, stripe_payment_intent_id)
           VALUES ($1, $2, $3, $4, $5, 2500, 'usd', 'completed', 'pi_secret_a')`,
          [ids.donationA, ids.tenantA, ids.donorA, ids.workerA, ids.fundA],
        );
        await admin.query(
          `INSERT INTO public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, donor_id, title, task_type, status, priority)
           VALUES ($1, $2, $3, $4, $5, 'Call Named A', 'call', 'pending', 'medium')`,
          [ids.taskA, ids.tenantA, ids.userMissA, ids.workerA, ids.donorA],
        );
        await admin.query(
          `INSERT INTO public.follower_requests (id, tenant_id, donor_id, missionary_id, ministry_assignment_id, status, access_level)
           VALUES ($1, $2, $3, $4, $5, 'pending', 'view')`,
          [ids.requestA, ids.tenantA, ids.donorA, ids.userMissA, ids.workerA],
        );
        await admin.query(
          `INSERT INTO public.donor_activities (id, tenant_id, donor_id, type, title, description, date)
           VALUES ($1, $2, $3, 'note', 'Initial Note', 'Hello', now())`,
          [ids.activityA, ids.tenantA, ids.donorA],
        );
        await admin.query(
          `INSERT INTO public.posts (id, tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content, status, visibility, review_state)
           VALUES ($1, $4, $7, $10, $7, 'Update A', 'Body A', 'published', 'public', 'approved'),
                  ($2, $5, $8, $11, $8, 'Update B', 'Body B', 'published', 'public', 'approved'),
                  ($3, $6, $9, $12, $9, 'Update S', 'Body S', 'published', 'public', 'approved')`,
          [
            ids.postA,
            ids.postB,
            ids.postS,
            ids.tenantA,
            ids.tenantB,
            ids.tenantS,
            ids.userMissA,
            ids.userMissB,
            ids.userMissS,
            ids.workerA,
            ids.workerB,
            ids.workerS,
          ],
        );
        await admin.query("COMMIT");
      } catch (err) {
        await admin.query("ROLLBACK");
        throw err;
      }
    });

    afterAll(async () => {
      try {
        await admin.query("BEGIN");
        await admin.query(
          "DELETE FROM public.post_likes WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.posts WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.follower_requests WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.missionary_tasks WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.donor_activities WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.donations WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.donor_pledges WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.funds WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.donors WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.missionaries WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.account_links WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.parties WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.legal_entities WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
          [allUsers],
        );
        await admin.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
          allUsers,
        ]);
        await admin.query("COMMIT");
      } catch {
        await admin.query("ROLLBACK").catch(() => undefined);
      } finally {
        await Promise.all([admin.end(), s1.end(), s2.end()]);
      }
    });

    it("drops all 15 retired missionary_workspace_* / workspace_* / missionary_directory / missionary_own_record* RPCs so calling them fails with 42883", async () => {
      for (const sig of DROPPED_PROCEDURES) {
        const res = await admin.query<{ found: string | null }>(
          "SELECT to_regprocedure($1)::text AS found",
          [sig],
        );
        expect(res.rows[0]?.found, `${sig} must be dropped`).toBeNull();
      }
      await expect(
        admin.query(
          "SELECT * FROM public.missionary_workspace_record($1, $2)",
          [ids.tenantA, ids.memMissA],
        ),
      ).rejects.toMatchObject({ code: "42883" });
      await expect(
        admin.query("SELECT * FROM public.missionary_directory($1, $2, $3)", [
          ids.tenantA,
          ids.userMissA,
          ids.memMissA,
        ]),
      ).rejects.toMatchObject({ code: "42883" });
    });

    it("updates public.field_policies for missionaries.social_links: contact + missionary visible/editable, donor/public/export denied", async () => {
      const res = await admin.query<{
        surface: string;
        visible: boolean;
        editable: boolean;
        exportable: boolean;
        sensitivity_category: string;
      }>(
        `SELECT surface, visible, editable, exportable, sensitivity_category
           FROM public.field_policies
          WHERE tenant_id IS NULL
            AND record_type = 'missionaries'
            AND field_key = 'social_links'
          ORDER BY surface`,
      );
      const bySurface = Object.fromEntries(res.rows.map((r) => [r.surface, r]));
      expect(bySurface.missionary).toMatchObject({
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "contact",
      });
      expect(bySurface.mission_control).toMatchObject({
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "contact",
      });
      for (const denied of ["donor", "public", "export"]) {
        expect(bySurface[denied]).toMatchObject({
          visible: false,
          editable: false,
          exportable: false,
        });
      }
    });

    it("enforces two-tenant isolation and suspended-tenant refusal across Wave 2A missionary, donor, social, and profile caller-token RPCs", async () => {
      const missA = {
        userId: ids.userMissA,
        tenantId: ids.tenantA,
        assignmentId: ids.memMissA,
      };
      const missB = {
        userId: ids.userMissB,
        tenantId: ids.tenantB,
        assignmentId: ids.memMissB,
      };
      const missS = {
        userId: ids.userMissS,
        tenantId: ids.tenantS,
        assignmentId: ids.memMissS,
      };
      const donorA = {
        userId: ids.userDonorA,
        tenantId: ids.tenantA,
        assignmentId: ids.memDonorA,
      };
      const donorB = {
        userId: ids.userDonorB,
        tenantId: ids.tenantB,
        assignmentId: ids.memDonorB,
      };
      const donorS = {
        userId: ids.userDonorS,
        tenantId: ids.tenantS,
        assignmentId: ids.memDonorS,
      };

      const ownRecA = await asCaller(
        admin,
        missA,
        "SELECT * FROM public.missionary_own_workspace_record()",
      );
      expect(ownRecA.ok).toBe(true);
      if (ownRecA.ok) {
        expect(ownRecA.rows).toHaveLength(1);
        expect(ownRecA.rows[0]?.id).toBe(ids.workerA);
        expect("health_status" in ownRecA.rows[0]!).toBe(false);
        expect("profile_id" in ownRecA.rows[0]!).toBe(false);
      }

      const ownRecS = await asCaller(
        admin,
        missS,
        "SELECT * FROM public.missionary_own_workspace_record()",
      );
      expect(ownRecS).toMatchObject({ ok: false, code: "42501" });

      const crossWritePartner = await asCaller(
        admin,
        missB,
        "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
        [ids.tenantB, ids.donorA, JSON.stringify({ name: "Cross Tenant" })],
      );
      expect(crossWritePartner).toEqual({ ok: true, rows: [{ id: null }] });

      const crossWriteWrongTenantArg = await asCaller(
        admin,
        missB,
        "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
        [ids.tenantA, ids.donorA, JSON.stringify({ name: "Cross Tenant" })],
      );
      expect(crossWriteWrongTenantArg).toMatchObject({
        ok: false,
        code: "42501",
      });

      const suspendedTaskWrite = await asCaller(
        admin,
        missS,
        "SELECT * FROM public.write_missionary_task($1, 'create', NULL, $2::jsonb)",
        [ids.tenantS, JSON.stringify({ title: "Blocked" })],
      );
      expect(suspendedTaskWrite).toMatchObject({ ok: false, code: "42501" });

      const donorGiftB = await asCaller(
        admin,
        donorB,
        "SELECT * FROM public.donor_own_gift_page('', 20)",
      );
      expect(donorGiftB).toEqual({ ok: true, rows: [] });

      const donorGiftA = await asCaller(
        admin,
        donorA,
        "SELECT * FROM public.donor_own_gift_page('', 20)",
      );
      expect(donorGiftA.ok).toBe(true);
      if (donorGiftA.ok) {
        expect(donorGiftA.rows.length).toBeGreaterThan(0);
        const rawDonation = donorGiftA.rows[0]?.donation as Record<
          string,
          unknown
        >;
        expect("stripe_payment_intent_id" in rawDonation).toBe(false);
        expect("stripe_charge_id" in rawDonation).toBe(false);
      }

      const donorGiftS = await asCaller(
        admin,
        donorS,
        "SELECT * FROM public.donor_own_gift_page('', 20)",
      );
      expect(donorGiftS).toMatchObject({ ok: false, code: "42501" });

      const donorFeedS = await asCaller(
        admin,
        donorS,
        "SELECT * FROM public.donor_own_feed_context()",
      );
      expect(donorFeedS).toMatchObject({ ok: false, code: "42501" });

      const reactCross = await asCaller(
        admin,
        donorB,
        "SELECT public.react_to_ministry_update($1, $2, 'like') AS res",
        [ids.tenantB, ids.postA],
      );
      expect(reactCross).toMatchObject({ ok: false, code: "P0002" });

      const reactSuspended = await asCaller(
        admin,
        donorS,
        "SELECT public.react_to_ministry_update($1, $2, 'like') AS res",
        [ids.tenantS, ids.postS],
      );
      expect(reactSuspended).toMatchObject({ ok: false, code: "42501" });

      const donorUpdateSuspended = await asCaller(
        admin,
        donorS,
        "SELECT public.update_donor_portal_profile($1, $2::jsonb, $3::jsonb)",
        [
          ids.tenantS,
          JSON.stringify({ first_name: "Blocked" }),
          JSON.stringify({ location: "Blocked" }),
        ],
      );
      expect(donorUpdateSuspended).toMatchObject({ ok: false, code: "42501" });

      const profileSuspended = await asCaller(
        admin,
        missS,
        "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
        [
          ids.tenantS,
          JSON.stringify({ phone: "+15550001111" }),
          JSON.stringify({ location: "Blocked" }),
        ],
      );
      expect(profileSuspended).toMatchObject({ ok: false, code: "42501" });
    });

    it("refuses concurrent writes under lock when membership is revoked in session 1 (missionary and donor) and keeps update_own_profile atomic", async () => {
      const tempMissUser = randomUUID();
      const tempMissParty = randomUUID();
      const tempMissWorker = randomUUID();
      const tempMissMem = randomUUID();
      const tempDonorUser = randomUUID();
      const tempDonorParty = randomUUID();
      const tempDonorRow = randomUUID();
      const tempDonorMem = randomUUID();

      await admin.query("BEGIN");
      await admin.query(
        "INSERT INTO auth.users (id, email) VALUES ($1::uuid, $1::text || '@race.test'), ($2::uuid, $2::text || '@race.test')",
        [tempMissUser, tempDonorUser],
      );
      await admin.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, phone)
         VALUES ($1::uuid, $1::uuid, $1::text || '@race.test', 'Race', 'Miss', '000'),
                ($2::uuid, $2::uuid, $2::text || '@race.test', 'Race', 'Donor', '000')
         ON CONFLICT (id) DO UPDATE SET phone = '000'`,
        [tempMissUser, tempDonorUser],
      );
      await admin.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
         VALUES ($1, $3, $5, 'missionary', true),
                ($2, $4, $5, 'donor', true)`,
        [tempMissMem, tempDonorMem, tempMissUser, tempDonorUser, ids.tenantA],
      );
      await admin.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         VALUES ($1, $3, 'Race Miss'), ($2, $3, 'Race Donor')`,
        [tempMissParty, tempDonorParty, ids.tenantA],
      );
      await admin.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $4, 'profile_backfill'), ($1, $3, $5, 'profile_backfill')`,
        [
          ids.tenantA,
          tempMissUser,
          tempDonorUser,
          tempMissParty,
          tempDonorParty,
        ],
      );
      await admin.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, location)
         VALUES ($1, $2, $3, $4, $5, 'Start')`,
        [tempMissWorker, ids.tenantA, tempMissUser, tempMissParty, ids.entityA],
      );
      await admin.query(
        `INSERT INTO public.donors (id, tenant_id, profile_id, party_id, name, location)
         VALUES ($1, $2, $3, $4, 'Race Donor', 'Start')`,
        [tempDonorRow, ids.tenantA, tempDonorUser, tempDonorParty],
      );
      await admin.query("COMMIT");

      try {
        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [tempMissMem],
        );

        const missRacePromise = asCaller(
          s2,
          {
            userId: tempMissUser,
            tenantId: ids.tenantA,
            assignmentId: tempMissMem,
          },
          "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({ phone: "+15559990000" }),
            JSON.stringify({ location: "Raced" }),
          ],
        );

        await new Promise((r) => setTimeout(r, 150));
        await s1.query("COMMIT");

        const missRaceResult = await missRacePromise;
        expect(missRaceResult).toMatchObject({ ok: false, code: "42501" });

        const missProfileAfter = await admin.query<{ phone: string }>(
          "SELECT phone FROM public.profiles WHERE id = $1",
          [tempMissUser],
        );
        expect(missProfileAfter.rows[0]?.phone).toBe("000");

        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [tempDonorMem],
        );

        const donorRacePromise = asCaller(
          s2,
          {
            userId: tempDonorUser,
            tenantId: ids.tenantA,
            assignmentId: tempDonorMem,
          },
          "SELECT public.update_donor_portal_profile($1, $2::jsonb, $3::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({ first_name: "Raced" }),
            JSON.stringify({ location: "Raced" }),
          ],
        );

        await new Promise((r) => setTimeout(r, 150));
        await s1.query("COMMIT");

        const donorRaceResult = await donorRacePromise;
        expect(donorRaceResult).toMatchObject({ ok: false, code: "42501" });

        const donorRowAfter = await admin.query<{ location: string }>(
          "SELECT location FROM public.donors WHERE id = $1",
          [tempDonorRow],
        );
        expect(donorRowAfter.rows[0]?.location).toBe("Start");

        const donorProfileAttemptMissionaryWrite = await asCaller(
          admin,
          {
            userId: ids.userDonorA,
            tenantId: ids.tenantA,
            assignmentId: ids.memDonorA,
          },
          "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({ first_name: "ShouldRollBack" }),
            JSON.stringify({ location: "ForbiddenMissionaryField" }),
          ],
        );
        expect(donorProfileAttemptMissionaryWrite).toMatchObject({
          ok: false,
          code: "42501",
        });
        const donorProfileUnchanged = await admin.query<{ first_name: string }>(
          "SELECT first_name FROM public.profiles WHERE id = $1",
          [ids.userDonorA],
        );
        expect(donorProfileUnchanged.rows[0]?.first_name).toBe("First");
      } finally {
        await admin.query("BEGIN");
        await admin.query("DELETE FROM public.donors WHERE id = $1", [
          tempDonorRow,
        ]);
        await admin.query("DELETE FROM public.missionaries WHERE id = $1", [
          tempMissWorker,
        ]);
        await admin.query(
          "DELETE FROM public.account_links WHERE user_id = ANY($1::uuid[])",
          [[tempMissUser, tempDonorUser]],
        );
        await admin.query(
          "DELETE FROM public.parties WHERE id = ANY($1::uuid[])",
          [[tempMissParty, tempDonorParty]],
        );
        await admin.query(
          "DELETE FROM authz.memberships WHERE id = ANY($1::uuid[])",
          [[tempMissMem, tempDonorMem]],
        );
        await admin.query(
          "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
          [[tempMissUser, tempDonorUser]],
        );
        await admin.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
          [tempMissUser, tempDonorUser],
        ]);
        await admin.query("COMMIT");
      }
    });
  },
);
