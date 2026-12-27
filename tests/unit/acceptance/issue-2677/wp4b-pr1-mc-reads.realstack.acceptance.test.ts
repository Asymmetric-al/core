import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  AUTHENTICATED_DEFINERS,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const STAFF_SUB_ROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

function errorCode(error: unknown) {
  return isRecord(error) ? readText(error.code ?? "?") : "?";
}

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

const jsonFile = (p: string) => readRow(JSON.parse(readFileSync(p, "utf-8")));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires TENANT_GUARD_IT_ADMIN_DATABASE_URL in the migrate job",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b PR 1: Mission Control reads, member care join, CRM notes (#2768) and #2864 item 1 (real stack)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const users: string[] = [];

    const staffByRole = new Map<
      string,
      { userId: string; assignmentId: string }
    >();

    function staffActor(role: (typeof STAFF_SUB_ROLES)[number]) {
      const actor = staffByRole.get(role);
      assert.isDefined(actor);

      return actor;
    }

    let adminUserA = { userId: "", assignmentId: "" };
    let secondStaffA = { userId: "", assignmentId: "" };
    let donorA = { userId: "", assignmentId: "" };
    let missionaryUserA = { userId: "", assignmentId: "" };

    let dualRoleA = {
      userId: "",
      staffAssignmentId: "",
      donorAssignmentId: "",
    };

    let ambiguousA = { userId: "" };
    let revokedA = { userId: "", assignmentId: "" };
    let staffB = { userId: "", assignmentId: "" };

    let labeledWorkerA = "";
    let linkOnlyWorkerA = "";
    let nullLabelWorkerA = "";
    let unlinkedWorkerA = "";
    let restrictedWorkerA = "";
    let workerB = "";

    let publishablePostA = "";
    let restrictedPostA = "";
    let postB = "";
    let photoAssetA = "";

    let attentionItemA = "";
    let attentionItemB = "";

    async function createUser(
      label: string,
      profile?: {
        full_name?: string | null;
        display_name?: string | null;
        first_name?: string | null;
        last_name?: string | null;
      },
    ) {
      const userId = randomUUID();
      users.push(userId);
      await admin.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [userId, `wp4b-pr1-${label}-${userId}@example.test`],
      );
      await admin.query(
        "insert into public.profiles (id, user_id, full_name, display_name, first_name, last_name) values ($1, $1, $2, $3, $4, $5) on conflict (id) do update set full_name = excluded.full_name, display_name = excluded.display_name, first_name = excluded.first_name, last_name = excluded.last_name",
        [
          userId,
          profile?.full_name ?? null,
          profile?.display_name ?? null,
          profile?.first_name ?? null,
          profile?.last_name ?? null,
        ],
      );
      await admin.query("delete from authz.memberships where user_id = $1", [
        userId,
      ]);

      return userId;
    }

    async function addMembership(params: {
      userId: string;
      tenantId: string;
      role: "staff" | "donor" | "missionary";
      staffRole?: (typeof STAFF_SUB_ROLES)[number] | null;
      isTenantAdmin?: boolean;
      isActive?: boolean;
      revokedAt?: string | null;
    }) {
      const { rows } = await admin.query(
        `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, revoked_at)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning id`,
        [
          params.userId,
          params.tenantId,
          params.role,
          params.staffRole ?? null,
          params.isTenantAdmin ?? false,
          params.isActive ?? true,
          params.revokedAt ?? null,
        ],
      );

      return readRowId(rows[0]);
    }

    async function asCaller<T>(
      opts: {
        role?: "authenticated" | "anon" | "service_role";
        userId?: string | null;
        tenantHeader?: string | null;
        assignmentHeader?: string | null;
      },
      fn: (c: Client) => Promise<T>,
    ): Promise<{ ok: true; value: T } | { ok: false; code: string }> {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();

      try {
        await c.query("begin");
        const dbRole = opts.role ?? "authenticated";

        const sessionId = await fixtureSessionId(
          c,
          dbRole,
          opts.userId ?? null,
        );

        await c.query(`set local role ${dbRole}`);
        const headers: Record<string, string> = {};

        if (opts.tenantHeader !== null && opts.tenantHeader !== undefined) {
          headers["x-asym-tenant"] = opts.tenantHeader;
        }

        if (
          opts.assignmentHeader !== null &&
          opts.assignmentHeader !== undefined
        ) {
          headers["x-asym-assignment"] = opts.assignmentHeader;
        }

        const claims = opts.userId
          ? JSON.stringify({
              session_id: sessionId,
              sub: opts.userId,
              role: dbRole,
            })
          : "";

        await c.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
          [claims, JSON.stringify(headers)],
        );
        const value = await fn(c);
        await c.query("rollback");

        return { ok: true, value };
      } catch (error) {
        await c.query("rollback").catch(() => undefined);

        return { ok: false, code: errorCode(error) };
      } finally {
        await c.end();
      }
    }

    async function runCatalogWithPlanted(sql: string) {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();

      try {
        await c.query("begin");
        await c.query(sql);

        const res: unknown = await queryTenantRlsCatalog(c, {
          rowMode: "array",
        });

        const {
          rows: [[value]],
        } = z.object({ rows: z.tuple([z.tuple([z.unknown()])]) }).parse(res);

        const snap: unknown = isText(value) ? JSON.parse(value) : value;

        await c.query("rollback");

        const catalog = evaluateTenantRlsCatalog(
          snap,
          jsonFile(TENANT_RLS_EXCEPTIONS_PATH),
          jsonFile(ANON_DEFINER_ALLOWLIST_PATH),
          jsonFile(TENANT_POLICY_EXCEPTIONS_PATH),
          undefined,
          undefined,
          undefined,
          undefined,
          jsonFile(SESSION_CLAIM_REVIEW_PATH),
          AUTHENTICATED_DEFINERS,
        );

        return { ...catalog, failures: readRows(catalog.failures) };
      } finally {
        await c.query("rollback").catch(() => undefined);
        await c.end();
      }
    }

    beforeAll(async () => {
      await admin.connect();
      await admin.query(
        "insert into public.tenants (id, name, slug, status) values ($1::uuid, 'Org Alpha Shell', 'org-alpha-' || $1::text, 'active'), ($2::uuid, 'Org Beta Secret', 'org-beta-' || $2::text, 'active')",
        [tenantA, tenantB],
      );
      await admin.query(
        "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'LE A', 'US', 'usd', 'LE A'), ($2, $2, 'LE B', 'US', 'usd', 'LE B')",
        [tenantA, tenantB],
      );

      for (const subRole of STAFF_SUB_ROLES) {
        const userId = await createUser(`a-${subRole}`, {
          full_name: `Alpha ${subRole}`,
          display_name: `Alpha ${subRole}`,
        });

        const assignmentId = await addMembership({
          userId,
          tenantId: tenantA,
          role: "staff",
          staffRole: subRole,
        });

        staffByRole.set(subRole, { userId, assignmentId });
      }

      const adminUid = await createUser("a-admin", {
        full_name: "Alpha Admin",
        display_name: "Alpha Admin",
      });

      adminUserA = {
        userId: adminUid,
        assignmentId: await addMembership({
          userId: adminUid,
          tenantId: tenantA,
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: true,
        }),
      };

      const secondUid = await createUser("a-second", {
        full_name: "Alpha Second",
        display_name: "Alpha Second",
      });

      secondStaffA = {
        userId: secondUid,
        assignmentId: await addMembership({
          userId: secondUid,
          tenantId: tenantA,
          role: "staff",
          staffRole: "development",
        }),
      };

      const donorUid = await createUser("a-donor");
      donorA = {
        userId: donorUid,
        assignmentId: await addMembership({
          userId: donorUid,
          tenantId: tenantA,
          role: "donor",
        }),
      };

      const misUid = await createUser("a-missionary");
      missionaryUserA = {
        userId: misUid,
        assignmentId: await addMembership({
          userId: misUid,
          tenantId: tenantA,
          role: "missionary",
        }),
      };

      const dualUid = await createUser("a-dual");
      dualRoleA = {
        userId: dualUid,
        staffAssignmentId: await addMembership({
          userId: dualUid,
          tenantId: tenantA,
          role: "staff",
          staffRole: "finance",
        }),
        donorAssignmentId: await addMembership({
          userId: dualUid,
          tenantId: tenantA,
          role: "donor",
        }),
      };

      const ambUid = await createUser("a-ambiguous");
      await addMembership({
        userId: ambUid,
        tenantId: tenantA,
        role: "staff",
        staffRole: "finance",
      });
      await addMembership({
        userId: ambUid,
        tenantId: tenantA,
        role: "staff",
        staffRole: "hr",
      });
      ambiguousA = { userId: ambUid };

      const revUid = await createUser("a-revoked");
      revokedA = {
        userId: revUid,
        assignmentId: await addMembership({
          userId: revUid,
          tenantId: tenantA,
          role: "staff",
          staffRole: "finance",
          isActive: false,
          revokedAt: new Date().toISOString(),
        }),
      };

      const bUid = await createUser("b-staff", {
        full_name: "Beta Staff",
        display_name: "Beta Staff",
      });

      staffB = {
        userId: bUid,
        assignmentId: await addMembership({
          userId: bUid,
          tenantId: tenantB,
          role: "staff",
          staffRole: "finance",
        }),
      };

      const labeledUid = await createUser("w-labeled", {
        full_name: "Grace Labeled Full",
        display_name: "Grace Labeled",
        first_name: "Grace",
        last_name: "Labeled",
      });

      const labeledParty = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Party Grace') returning id",
            [tenantA],
          )
        ).rows[0],
      );

      await admin.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
        [tenantA, labeledUid, labeledParty],
      );
      labeledWorkerA = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field, created_at) values ($1, $2, $3, $1, 'Nairobi', 'East Africa', '2026-01-05T00:00:00Z') returning id",
            [tenantA, labeledParty, labeledUid],
          )
        ).rows[0],
      );

      const linkOnlyUid = await createUser("w-link-only", {
        full_name: "Link Only Full",
        display_name: "Link Only",
        first_name: "Link",
        last_name: "Only",
      });

      const linkOnlyParty = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Party Link Only') returning id",
            [tenantA],
          )
        ).rows[0],
      );

      await admin.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
        [tenantA, linkOnlyUid, linkOnlyParty],
      );
      linkOnlyWorkerA = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field, created_at) values ($1, $2, null, $1, 'Accra', 'West Africa', '2026-01-04T00:00:00Z') returning id",
            [tenantA, linkOnlyParty],
          )
        ).rows[0],
      );

      const nullLabelUid = await createUser("w-null-label", {
        full_name: null,
        display_name: null,
      });

      const nullLabelParty = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Party Blank') returning id",
            [tenantA],
          )
        ).rows[0],
      );

      await admin.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
        [tenantA, nullLabelUid, nullLabelParty],
      );
      nullLabelWorkerA = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field, created_at) values ($1, $2, null, $1, 'Lima', 'Andes', '2026-01-03T00:00:00Z') returning id",
            [tenantA, nullLabelParty],
          )
        ).rows[0],
      );

      const unlinkedParty = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Party Unlinked Heron') returning id",
            [tenantA],
          )
        ).rows[0],
      );

      unlinkedWorkerA = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field, created_at) values ($1, $2, null, $1, 'Bangkok', 'Southeast Asia', '2026-01-02T00:00:00Z') returning id",
            [tenantA, unlinkedParty],
          )
        ).rows[0],
      );

      const restrictedUid = await createUser("w-restricted", {
        full_name: "Legal Secret Cedar",
        display_name: "Legal Secret Cedar",
      });

      const restrictedParty = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name, security_level, public_alias) values ($1, 'Legal Secret Cedar', 'restricted', 'Alias Cedar') returning id",
            [tenantA],
          )
        ).rows[0],
      );

      await admin.query(
        "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, 'Legal Secret Cedar')",
        [restrictedParty, tenantA],
      );
      await admin.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
        [tenantA, restrictedUid, restrictedParty],
      );
      restrictedWorkerA = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field, created_at) values ($1, $2, $3, $1, 'Undisclosed', 'Central Asia', '2026-01-01T00:00:00Z') returning id",
            [tenantA, restrictedParty, restrictedUid],
          )
        ).rows[0],
      );

      const partyB = readRowId(
        (
          await admin.query(
            "insert into public.parties (tenant_id, display_name) values ($1, 'Beta Worker') returning id",
            [tenantB],
          )
        ).rows[0],
      );

      workerB = readRowId(
        (
          await admin.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id, location, mission_field) values ($1, $2, null, $1, 'Berlin', 'Europe') returning id",
            [tenantB, partyB],
          )
        ).rows[0],
      );

      photoAssetA = readRowId(
        (
          await admin.query(
            `insert into public.media_assets (tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height)
           values ($1, 'ready', 1024, 'image/png', 'image/png', repeat('a', 64), 'test/a.png', 1024, 120, 120)
           returning id`,
            [tenantA],
          )
        ).rows[0],
      );

      await admin.query(
        `insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, review_state, display_name, photo_asset_id)
         values ($1, $2, $3, 'approved', 'Grace Approved', $4)`,
        [tenantA, labeledWorkerA, labeledUid, photoAssetA],
      );

      publishablePostA = readRowId(
        (
          await admin.query(
            `insert into public.posts (tenant_id, ministry_assignment_id, content, status, review_state)
           values ($1, $2, 'Alpha update', 'published', 'approved')
           returning id`,
            [tenantA, labeledWorkerA],
          )
        ).rows[0],
      );

      restrictedPostA = readRowId(
        (
          await admin.query(
            `insert into public.posts (tenant_id, ministry_assignment_id, content, status, review_state)
           values ($1, $2, 'Restricted update', 'published', 'approved')
           returning id`,
            [tenantA, restrictedWorkerA],
          )
        ).rows[0],
      );

      postB = readRowId(
        (
          await admin.query(
            `insert into public.posts (tenant_id, ministry_assignment_id, content, status, review_state)
           values ($1, $2, 'Beta update', 'published', 'approved')
           returning id`,
            [tenantB, workerB],
          )
        ).rows[0],
      );

      attentionItemA = readRowId(
        (
          await admin.query(
            `insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary)
           values ($1, 'wp4b-pr1-attn-a', 'payment_mismatch', 'Alpha attention item')
           returning id`,
            [tenantA],
          )
        ).rows[0],
      );

      attentionItemB = readRowId(
        (
          await admin.query(
            `insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary)
           values ($1, 'wp4b-pr1-attn-b', 'payment_mismatch', 'Beta attention item')
           returning id`,
            [tenantB],
          )
        ).rows[0],
      );
    });

    afterAll(async () => {
      try {
        await admin.query(
          "update public.tenants set status = 'active' where id in ($1, $2)",
          [tenantA, tenantB],
        );

        for (const table of [
          "crm_command_logs",
          "crm_notes",
          "mission_control_attention_items",
          "posts",
          "ministry_profile_revisions",
          "media_assets",
          "account_links",
          "missionaries",
        ]) {
          await admin.query(
            `delete from public.${table} where tenant_id in ($1, $2)`,
            [tenantA, tenantB],
          );
        }

        await admin.query(
          "delete from private.party_restricted where tenant_id in ($1, $2)",
          [tenantA, tenantB],
        );

        for (const table of ["parties", "legal_entities"]) {
          await admin.query(
            `delete from public.${table} where tenant_id in ($1, $2)`,
            [tenantA, tenantB],
          );
        }

        await admin.query(
          "delete from authz.memberships where tenant_id in ($1, $2) or user_id = any($3::uuid[])",
          [tenantA, tenantB, users],
        );
        await admin.query("delete from public.tenants where id in ($1, $2)", [
          tenantA,
          tenantB,
        ]);
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
      } finally {
        await admin.end();
      }
    });

    it("public.current_tenant_shell() has locked grants, returns (id, name, slug) to admin and all 5 staff sub-roles, and 0 rows to refused callers", async () => {
      const meta = await admin.query(`
        select pg_get_userbyid(p.proowner) as owner,
               p.prosecdef as definer,
               p.proconfig as config,
               coalesce(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end) filter (where a.privilege_type = 'EXECUTE'), '{}') as grantees
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          left join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a on true
         where n.nspname = 'public' and p.proname = 'current_tenant_shell'
         group by p.oid
      `);

      expect(meta.rows).toHaveLength(1);
      expect(readColumn(meta.rows[0], "owner")).toBe("postgres");
      expect(readColumn(meta.rows[0], "definer")).toBe(true);
      expect(readColumn(meta.rows[0], "config")).toContain('search_path=""');
      expect(readColumn(meta.rows[0], "grantees")).toEqual([
        "authenticated",
        "postgres",
      ]);

      const directGrant = await admin.query(
        "select has_table_privilege('authenticated', 'public.tenants', 'SELECT') as can_select",
      );

      expect(readColumn(directGrant.rows[0], "can_select")).toBe(false);

      for (const actor of [adminUserA, ...STAFF_SUB_ROLES.map(staffActor)]) {
        const res = await asCaller(
          {
            userId: actor.userId,
            tenantHeader: tenantA,
            assignmentHeader: actor.assignmentId,
          },
          async (c) => ({
            rows: (await c.query("select * from public.current_tenant_shell()"))
              .rows,
            count: Number(
              readColumn(
                (
                  await c.query(
                    "select count(*)::int as n from public.current_tenant_shell()",
                  )
                ).rows[0],
                "n",
              ),
            ),
          }),
        );

        expect(res).toEqual({
          ok: true,
          value: {
            rows: [
              {
                id: tenantA,
                name: "Org Alpha Shell",
                slug: `org-alpha-${tenantA}`,
              },
            ],
            count: 1,
          },
        });
      }

      const refusedCases = [
        {
          userId: staffB.userId,
          tenantHeader: tenantA,
          assignmentHeader: staffB.assignmentId,
        },
        {
          userId: adminUserA.userId,
          tenantHeader: tenantB,
          assignmentHeader: adminUserA.assignmentId,
        },
        {
          userId: donorA.userId,
          tenantHeader: tenantA,
          assignmentHeader: donorA.assignmentId,
        },
        {
          userId: missionaryUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: missionaryUserA.assignmentId,
        },
        {
          userId: dualRoleA.userId,
          tenantHeader: tenantA,
          assignmentHeader: dualRoleA.donorAssignmentId,
        },
        {
          userId: adminUserA.userId,
          tenantHeader: ZERO_UUID,
          assignmentHeader: adminUserA.assignmentId,
        },
        {
          userId: adminUserA.userId,
          tenantHeader: null,
          assignmentHeader: null,
        },
        {
          userId: ambiguousA.userId,
          tenantHeader: tenantA,
          assignmentHeader: null,
        },
        {
          userId: revokedA.userId,
          tenantHeader: tenantA,
          assignmentHeader: revokedA.assignmentId,
        },
      ];

      for (const c of refusedCases) {
        const res = await asCaller(c, async (db) => ({
          rows: (await db.query("select * from public.current_tenant_shell()"))
            .rows,
          count: Number(
            readColumn(
              (
                await db.query(
                  "select count(*)::int as n from public.current_tenant_shell()",
                )
              ).rows[0],
              "n",
            ),
          ),
        }));

        expect(res).toEqual({ ok: true, value: { rows: [], count: 0 } });
      }

      for (const dbRole of ["anon", "service_role"] as const) {
        const denied = await asCaller({ role: dbRole }, (db) =>
          db.query("select * from public.current_tenant_shell()"),
        );

        expect(denied).toEqual({ ok: false, code: "42501" });
      }
    });

    it("public.admin_missionary_directory_rows returns exact 7 non-care columns without profile_id join, names linked, null-label and unlinked workers from the Party and a restricted worker by the alias, and isolates tenants", async () => {
      const def = await admin.query(`
        select pg_get_functiondef(p.oid) as def,
               pg_get_userbyid(p.proowner) as owner,
               p.prosecdef as definer,
               p.proconfig as config,
               coalesce(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end) filter (where a.privilege_type = 'EXECUTE'), '{}') as grantees
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          left join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a on true
         where n.nspname = 'public' and p.proname = 'admin_missionary_directory_rows'
         group by p.oid
      `);

      expect(def.rows).toHaveLength(1);
      expect(readColumn(def.rows[0], "owner")).toBe("postgres");
      expect(readColumn(def.rows[0], "definer")).toBe(true);
      expect(readColumn(def.rows[0], "config")).toContain('search_path=""');
      expect(readColumn(def.rows[0], "grantees")).toEqual([
        "authenticated",
        "postgres",
      ]);
      expect(String(readColumn(def.rows[0], "def"))).not.toMatch(
        /\bprofile_id\b/i,
      );

      for (const actor of [adminUserA, ...STAFF_SUB_ROLES.map(staffActor)]) {
        const res = await asCaller(
          {
            userId: actor.userId,
            tenantHeader: tenantA,
            assignmentHeader: actor.assignmentId,
          },
          (db) =>
            db.query("select * from public.admin_missionary_directory_rows()"),
        );

        expect(res.ok).toBe(true);

        if (!res.ok) {
          continue;
        }

        expect(res.value.fields.map((f) => f.name)).toEqual([
          "id",
          "tenant_id",
          "location",
          "mission_field",
          "full_name",
          "display_name",
          "has_profile",
        ]);
        expect(res.value.rows).toEqual([
          {
            id: labeledWorkerA,
            tenant_id: tenantA,
            location: "Nairobi",
            mission_field: "East Africa",
            full_name: "Party Grace",
            display_name: "Party Grace",
            has_profile: true,
          },
          {
            id: linkOnlyWorkerA,
            tenant_id: tenantA,
            location: "Accra",
            mission_field: "West Africa",
            full_name: "Party Link Only",
            display_name: "Party Link Only",
            has_profile: true,
          },
          {
            id: nullLabelWorkerA,
            tenant_id: tenantA,
            location: "Lima",
            mission_field: "Andes",
            full_name: "Party Blank",
            display_name: "Party Blank",
            has_profile: true,
          },
          {
            id: unlinkedWorkerA,
            tenant_id: tenantA,
            location: "Bangkok",
            mission_field: "Southeast Asia",
            full_name: "Party Unlinked Heron",
            display_name: "Party Unlinked Heron",
            has_profile: false,
          },
          {
            id: restrictedWorkerA,
            tenant_id: tenantA,
            location: "Undisclosed",
            mission_field: "Central Asia",
            full_name: null,
            display_name: "Alias Cedar",
            has_profile: true,
          },
        ]);
      }

      const paged = await asCaller(
        {
          userId: adminUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: adminUserA.assignmentId,
        },
        (db) =>
          db.query(
            "select id from public.admin_missionary_directory_rows(2, 1)",
          ),
      );

      assert.isTrue(paged.ok);
      expect(paged.value.rows.map(readRowId)).toEqual([
        linkOnlyWorkerA,
        nullLabelWorkerA,
      ]);

      for (const refused of [
        {
          userId: donorA.userId,
          tenantHeader: tenantA,
          assignmentHeader: donorA.assignmentId,
        },
        {
          userId: missionaryUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: missionaryUserA.assignmentId,
        },
        {
          userId: dualRoleA.userId,
          tenantHeader: tenantA,
          assignmentHeader: dualRoleA.donorAssignmentId,
        },
        {
          userId: staffB.userId,
          tenantHeader: tenantA,
          assignmentHeader: staffB.assignmentId,
        },
        {
          userId: adminUserA.userId,
          tenantHeader: null,
          assignmentHeader: null,
        },
      ]) {
        const res = await asCaller(refused, (db) =>
          db.query("select * from public.admin_missionary_directory_rows()"),
        );

        assert.isTrue(res.ok);
        expect(res.value.rows).toEqual([]);
      }

      for (const dbRole of ["anon", "service_role"] as const) {
        await expect(
          asCaller({ role: dbRole }, (db) =>
            db.query("select * from public.admin_missionary_directory_rows()"),
          ),
        ).resolves.toEqual({ ok: false, code: "42501" });
      }
    });

    it("public.staff_post_authors returns approved photo and alias for restricted workers without reading profiles and isolates tenants", async () => {
      const def = await admin.query(`
        select pg_get_functiondef(p.oid) as def,
               pg_get_userbyid(p.proowner) as owner,
               p.prosecdef as definer,
               p.proconfig as config,
               coalesce(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end) filter (where a.privilege_type = 'EXECUTE'), '{}') as grantees
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          left join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a on true
         where n.nspname = 'public' and p.proname = 'staff_post_authors'
         group by p.oid
      `);

      expect(def.rows).toHaveLength(1);
      expect(readColumn(def.rows[0], "owner")).toBe("postgres");
      expect(readColumn(def.rows[0], "definer")).toBe(true);
      expect(readColumn(def.rows[0], "config")).toContain('search_path=""');
      expect(readColumn(def.rows[0], "grantees")).toEqual([
        "authenticated",
        "postgres",
      ]);
      expect(String(readColumn(def.rows[0], "def"))).not.toMatch(
        /\bprofiles\b/i,
      );

      const primaryPost = publishablePostA;
      const posts = [primaryPost, restrictedPostA, postB];

      for (const actor of [adminUserA, ...STAFF_SUB_ROLES.map(staffActor)]) {
        const res = await asCaller(
          {
            userId: actor.userId,
            tenantHeader: tenantA,
            assignmentHeader: actor.assignmentId,
          },
          (db) =>
            db.query<{
              post_id: string;
              author_public_name: string | null;
              author_photo: string | null;
            }>(
              "select post_id, author_public_name, author_photo from public.staff_post_authors($1::uuid[]) order by post_id",
              [posts],
            ),
        );

        expect(res.ok).toBe(true);

        if (!res.ok) {
          continue;
        }

        const byId = new Map(res.value.rows.map((r) => [r.post_id, r]));
        expect(byId.size).toBe(2);
        expect(byId.get(publishablePostA)).toEqual({
          post_id: publishablePostA,
          author_public_name: "Grace Approved",
          author_photo: `/api/media/${photoAssetA}`,
        });
        expect(byId.get(restrictedPostA)).toEqual({
          post_id: restrictedPostA,
          author_public_name: "Alias Cedar",
          author_photo: null,
        });
        expect(byId.has(postB)).toBe(false);
      }

      const donorRes = await asCaller(
        {
          userId: donorA.userId,
          tenantHeader: tenantA,
          assignmentHeader: donorA.assignmentId,
        },
        (db) =>
          db.query("select * from public.staff_post_authors($1::uuid[])", [
            [primaryPost],
          ]),
      );

      assert.isTrue(donorRes.ok);
      expect(donorRes.value.rows).toEqual([]);

      for (const dbRole of ["anon", "service_role"] as const) {
        await expect(
          asCaller({ role: dbRole }, (db) =>
            db.query("select * from public.staff_post_authors($1::uuid[])", [
              [primaryPost],
            ]),
          ),
        ).resolves.toEqual({ ok: false, code: "42501" });
      }
    });

    it("public.mission_control_attention_items grants SELECT only to staff under authz.staff_read() and isolates tenants", async () => {
      const privs = await admin.query(`
        select has_table_privilege('authenticated', 'public.mission_control_attention_items', 'SELECT') as sel,
               has_table_privilege('authenticated', 'public.mission_control_attention_items', 'INSERT') as ins,
               has_table_privilege('authenticated', 'public.mission_control_attention_items', 'UPDATE') as upd,
               has_table_privilege('authenticated', 'public.mission_control_attention_items', 'DELETE') as del
      `);

      expect(privs.rows[0]).toEqual({
        sel: true,
        ins: false,
        upd: false,
        del: false,
      });

      for (const actor of [adminUserA, ...STAFF_SUB_ROLES.map(staffActor)]) {
        const res = await asCaller(
          {
            userId: actor.userId,
            tenantHeader: tenantA,
            assignmentHeader: actor.assignmentId,
          },
          (db) =>
            db.query(
              "select id, tenant_id from public.mission_control_attention_items",
            ),
        );

        assert.isTrue(res.ok);
        expect(res.value.rows).toEqual([
          { id: attentionItemA, tenant_id: tenantA },
        ]);
      }

      const betaRead = await asCaller(
        {
          userId: staffB.userId,
          tenantHeader: tenantB,
          assignmentHeader: staffB.assignmentId,
        },
        (db) =>
          db.query("select id from public.mission_control_attention_items"),
      );

      assert.isTrue(betaRead.ok);
      expect(betaRead.value.rows).toEqual([{ id: attentionItemB }]);

      const donorRead = await asCaller(
        {
          userId: donorA.userId,
          tenantHeader: tenantA,
          assignmentHeader: donorA.assignmentId,
        },
        (db) =>
          db.query("select id from public.mission_control_attention_items"),
      );

      assert.isTrue(donorRead.ok);
      expect(donorRead.value.rows).toEqual([]);

      const writeDenied = await asCaller(
        {
          userId: adminUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: adminUserA.assignmentId,
        },
        (db) =>
          db.query(
            "insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary) values ($1, 'bad', 'bad', 'bad')",
            [tenantA],
          ),
      );

      expect(writeDenied).toEqual({ ok: false, code: "42501" });
    });

    it("public.member_care_directory_rows names linked and unlinked workers from the Party without referencing missionaries.profile_id", async () => {
      const def = await admin.query(
        "select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'member_care_directory_rows'",
      );

      expect(String(readColumn(def.rows[0], "def"))).not.toMatch(
        /\bprofile_id\b/i,
      );

      const careActor = staffActor("member_care");

      const res = await asCaller(
        {
          userId: careActor.userId,
          tenantHeader: tenantA,
          assignmentHeader: careActor.assignmentId,
        },
        (db) =>
          db.query<{
            id: string;
            full_name: string | null;
            display_name: string | null;
            first_name: string | null;
            last_name: string | null;
          }>(
            "select id, full_name, display_name, first_name, last_name from public.member_care_directory_rows($1, null, 250)",
            [tenantA],
          ),
      );

      expect(res.ok).toBe(true);

      if (!res.ok) {
        return;
      }

      const byId = new Map(res.value.rows.map((r) => [r.id, r]));
      expect(byId.get(linkOnlyWorkerA)).toEqual({
        id: linkOnlyWorkerA,
        full_name: "Party Link Only",
        display_name: "Party Link Only",
        first_name: null,
        last_name: null,
      });
      expect(byId.get(unlinkedWorkerA)).toEqual({
        id: unlinkedWorkerA,
        full_name: "Party Unlinked Heron",
        display_name: "Party Unlinked Heron",
        first_name: null,
        last_name: null,
      });

      const financeActor = staffActor("finance");

      const financeRes = await asCaller(
        {
          userId: financeActor.userId,
          tenantHeader: tenantA,
          assignmentHeader: financeActor.assignmentId,
        },
        (db) =>
          db.query(
            "select id from public.member_care_directory_rows($1, null, 250)",
            [tenantA],
          ),
      );

      assert.isTrue(financeRes.ok);
      expect(financeRes.value.rows).toEqual([]);
    });

    it("suspending Org A in another committed session makes every moved read return 0 rows", async () => {
      await admin.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [tenantA],
      );

      try {
        const res = await asCaller(
          {
            userId: adminUserA.userId,
            tenantHeader: tenantA,
            assignmentHeader: adminUserA.assignmentId,
          },
          async (db) => ({
            shell: (
              await db.query("select * from public.current_tenant_shell()")
            ).rows,
            dir: (
              await db.query(
                "select * from public.admin_missionary_directory_rows()",
              )
            ).rows,
            authors: (
              await db.query(
                "select * from public.staff_post_authors($1::uuid[])",
                [[publishablePostA]],
              )
            ).rows,
            attention: (
              await db.query(
                "select id from public.mission_control_attention_items",
              )
            ).rows,
            posts: (await db.query("select id from public.posts")).rows,
          }),
        );

        expect(res).toEqual({
          ok: true,
          value: {
            shell: [],
            dir: [],
            authors: [],
            attention: [],
            posts: [],
          },
        });
      } finally {
        await admin.query(
          "update public.tenants set status = 'active' where id = $1",
          [tenantA],
        );
      }
    });

    it("CRM notes (#2768): revokes direct INSERT, enforces share_lock_tenant on concurrent suspension, enforces revocation across sessions, and scopes replay to actor_user_id", async () => {
      const insertGrant = await admin.query(
        "select has_table_privilege('authenticated', 'public.crm_notes', 'INSERT') as ins",
      );

      expect(readColumn(insertGrant.rows[0], "ins")).toBe(false);

      const insertPol = await admin.query(
        "select policyname from pg_policies where schemaname = 'public' and tablename = 'crm_notes' and policyname = 'crm_notes_tenant_insert'",
      );

      expect(insertPol.rows).toEqual([]);

      const directInsert = await asCaller(
        {
          userId: adminUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: adminUserA.assignmentId,
        },
        (db) =>
          db.query(
            "insert into public.crm_notes (tenant_id, title, body, visibility) values ($1, 'Direct', 'Denied', 'standard')",
            [tenantA],
          ),
      );

      expect(directInsert).toEqual({ ok: false, code: "42501" });

      const sharedKey = randomUUID();
      const firstCommitClient = new Client({ connectionString: ADMIN_URL });
      await firstCommitClient.connect();

      try {
        await firstCommitClient.query("begin");

        const sid = await fixtureSessionId(
          firstCommitClient,
          "authenticated",
          adminUserA.userId,
        );

        await firstCommitClient.query("set local role authenticated");
        await firstCommitClient.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
          [
            JSON.stringify({
              session_id: sid,
              sub: adminUserA.userId,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": tenantA,
              "x-asym-assignment": adminUserA.assignmentId,
            }),
          ],
        );

        const created = await firstCommitClient.query(
          "select public.create_crm_note($1, $2, 'Title', 'Body', 'standard', null, null, null, $3) as r",
          [tenantA, sharedKey, randomUUID()],
        );

        await firstCommitClient.query("commit");
        expect(readColumn(created.rows[0], "r", "duplicate")).toBe(false);
      } finally {
        await firstCommitClient.end();
      }

      const otherLoginReplay = await asCaller(
        {
          userId: secondStaffA.userId,
          tenantHeader: tenantA,
          assignmentHeader: secondStaffA.assignmentId,
        },
        (db) =>
          db.query(
            "select public.create_crm_note($1, $2, 'Title', 'Body', 'standard', null, null, null, $3)",
            [tenantA, sharedKey, randomUUID()],
          ),
      );

      expect(otherLoginReplay).toEqual({ ok: false, code: "23505" });

      const actorMismatchKey = randomUUID();

      const mismatchNoteId = readRowId(
        (
          await admin.query(
            `insert into public.crm_notes (tenant_id, title, body, visibility, author_profile_id, idempotency_key)
           values ($1, 'Same Title', 'Same Body', 'standard', $2, $3) returning id`,
            [tenantA, adminUserA.userId, actorMismatchKey],
          )
        ).rows[0],
      );

      await admin.query(
        `insert into public.crm_command_logs (tenant_id, actor_user_id, actor_profile_id, request_id, action, resource_type, resource_id, idempotency_key, status)
         values ($1, $2, $3, $4, 'crm.note.create', 'note', $5, $6, 'succeeded')`,
        [
          tenantA,
          secondStaffA.userId,
          adminUserA.userId,
          randomUUID(),
          mismatchNoteId,
          actorMismatchKey,
        ],
      );

      const actorMismatchReplay = await asCaller(
        {
          userId: adminUserA.userId,
          tenantHeader: tenantA,
          assignmentHeader: adminUserA.assignmentId,
        },
        (db) =>
          db.query(
            "select public.create_crm_note($1, $2, 'Same Title', 'Same Body', 'standard', null, null, null, $3)",
            [tenantA, actorMismatchKey, randomUUID()],
          ),
      );

      expect(actorMismatchReplay).toEqual({ ok: false, code: "23505" });

      const tempUser = await createUser("a-revoke-race", {
        full_name: "Race User",
        display_name: "Race User",
      });

      const tempAssign = await addMembership({
        userId: tempUser,
        tenantId: tenantA,
        role: "staff",
        staffRole: "finance",
      });

      await admin.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [tempAssign],
      );

      const afterRevoke = await asCaller(
        {
          userId: tempUser,
          tenantHeader: tenantA,
          assignmentHeader: tempAssign,
        },
        (db) =>
          db.query(
            "select public.create_crm_note($1, $2, 'Revoked', 'Body', 'standard', null, null, null, $3)",
            [tenantA, randomUUID(), randomUUID()],
          ),
      );

      expect(afterRevoke).toEqual({ ok: false, code: "42501" });

      const suspender = new Client({ connectionString: ADMIN_URL });
      const writer = new Client({ connectionString: ADMIN_URL });
      await suspender.connect();
      await writer.connect();
      const raceKey = randomUUID();

      try {
        const suspenderPid = readRequiredRow(
          (
            await suspender.query<{ pid: number }>(
              "select pg_backend_pid() as pid",
            )
          ).rows[0],
        ).pid;

        const writerPid = readRequiredRow(
          (
            await writer.query<{ pid: number }>(
              "select pg_backend_pid() as pid",
            )
          ).rows[0],
        ).pid;

        await suspender.query("begin");
        await suspender.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [tenantA],
        );

        await writer.query("begin");

        const sid = await fixtureSessionId(
          writer,
          "authenticated",
          adminUserA.userId,
        );

        await writer.query("set local role authenticated");
        await writer.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
          [
            JSON.stringify({
              session_id: sid,
              sub: adminUserA.userId,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": tenantA,
              "x-asym-assignment": adminUserA.assignmentId,
            }),
          ],
        );

        const pendingWrite = writer
          .query(
            "select public.create_crm_note($1, $2, 'Suspend Race', 'Body', 'standard', null, null, null, $3)",
            [tenantA, raceKey, randomUUID()],
          )
          .then(() => null)
          .catch(errorCode);

        let waiting = false;

        for (let i = 0; i < 40; i++) {
          const lockCheck = await admin.query<{ blocked: boolean }>(
            "select $2::int = any(pg_blocking_pids($1::int)) as blocked",
            [writerPid, suspenderPid],
          );

          if (lockCheck.rows[0]?.blocked === true) {
            waiting = true;
            break;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        expect(waiting).toBe(true);

        await suspender.query("commit");
        const raceCode = await pendingWrite;
        await writer.query("rollback").catch(() => undefined);
        expect(raceCode).toBe("42501");

        const written = await admin.query(
          "select count(*)::int as n from public.crm_notes where idempotency_key = $1",
          [raceKey],
        );

        expect(readInteger(readColumn(written.rows[0], "n"))).toBe(0);
      } finally {
        await suspender.query("rollback").catch(() => undefined);
        await writer.query("rollback").catch(() => undefined);
        await admin.query(
          "update public.tenants set status = 'active' where id = $1",
          [tenantA],
        );
        await suspender.end();
        await writer.end();
      }
    });

    it("#2864 item 1: the catalog gate passes the database as it is", async () => {
      const clean = await runCatalogWithPlanted("select 1;");
      expect(clean.failures).toEqual([]);
    });

    it("#2864 item 1: the catalog gate finds a super admin check that is called through a private search_path", async () => {
      const viaSearchPath = await runCatalogWithPlanted(`
        create function private.acc2677_super_test() returns boolean language sql stable set search_path = '' as $f$
          select exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin')
        $f$;
        create function public.acc2677_via_sp() returns boolean language sql stable set search_path = private as $f$
          select acc2677_super_test()
        $f$;
        create policy acc2677_sp on public.donors for select to authenticated
          using (tenant_id = (select authz.current_tenant_id()) and (select public.acc2677_via_sp()));
      `);

      expect(
        viaSearchPath.failures.map(
          (f) => `${readText(f.code)} ${readText(f.table ?? f.function)}`,
        ),
      ).toContain("POLICY_SUPER_ADMIN_BRANCH donors");
    });

    it("#2864 item 1: the catalog gate passes a safe helper that is called through the public search_path", async () => {
      const viaPublicSearchPath = await runCatalogWithPlanted(`
        create function public.acc2677_public_safe_helper() returns boolean language sql stable set search_path = '' as $f$
          select true
        $f$;
        create function public.acc2677_via_public_safe_sp() returns boolean language sql stable set search_path = public as $f$
          select acc2677_public_safe_helper()
        $f$;
        create policy acc2677_public_safe_sp on public.donors for select to authenticated
          using (tenant_id = (select authz.current_tenant_id()) and (select public.acc2677_via_public_safe_sp()));
      `);

      expect(viaPublicSearchPath.failures).toEqual([]);
    });

    it("#2864 item 1: the catalog gate finds a super admin check that is called through the public search_path", async () => {
      const viaPublicSuperSearchPath = await runCatalogWithPlanted(`
        create function public.acc2677_public_super_test() returns boolean language sql stable set search_path = '' as $f$
          select exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin')
        $f$;
        create function public.acc2677_via_public_super_sp() returns boolean language sql stable set search_path = public as $f$
          select acc2677_public_super_test()
        $f$;
        create policy acc2677_public_super_sp on public.donors for select to authenticated
          using (tenant_id = (select authz.current_tenant_id()) and (select public.acc2677_via_public_super_sp()));
      `);

      expect(
        viaPublicSuperSearchPath.failures.map(
          (f) => `${readText(f.code)} ${readText(f.table ?? f.function)}`,
        ),
      ).toContain("POLICY_SUPER_ADMIN_BRANCH donors");
    });

    it("#2864 item 1: the catalog gate refuses an unqualified call in a function without a search_path", async () => {
      const unsetSearchPath = await runCatalogWithPlanted(`
        create function public.acc2677_hidden_fn() returns boolean language sql stable set search_path = '' as $f$
          select true
        $f$;
        create function public.acc2677_unset_sp() returns boolean language sql stable as $f$
          select acc2677_hidden_fn()
        $f$;
        create policy acc2677_unset on public.donors for select to authenticated
          using (tenant_id = (select authz.current_tenant_id()) and (select public.acc2677_unset_sp()));
      `);

      expect(
        unsetSearchPath.failures.map(
          (f) => `${readText(f.code)} ${readText(f.table ?? f.function)}`,
        ),
      ).toContain("POLICY_FUNCTION_UNRESOLVED_CALL donors");
    });

    it('#2864 item 1: the catalog gate refuses an unqualified call in a function whose search_path names "$user"', async () => {
      const dollarUserSp = await runCatalogWithPlanted(`
        create function public.acc2677_unknown_helper() returns boolean language sql stable set search_path = '' as $f$
          select true
        $f$;
        create function public.acc2677_user_sp() returns boolean language sql stable set search_path = "$user", public as $f$
          select acc2677_unknown_helper()
        $f$;
        create policy acc2677_user on public.donors for select to authenticated
          using (tenant_id = (select authz.current_tenant_id()) and (select public.acc2677_user_sp()));
      `);

      expect(
        dollarUserSp.failures.map(
          (f) => `${readText(f.code)} ${readText(f.table ?? f.function)}`,
        ),
      ).toContain("POLICY_FUNCTION_UNRESOLVED_CALL donors");
    });
  },
);
