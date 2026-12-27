import { readPgFailure } from "../issue-2678/harness";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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

import {
  CEILING,
  scanSource,
} from "../../../../scripts/verify/service-role-client-gate.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";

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
  readFileSync(path.join(ROOT, rel), "utf-8");

function retiredRpcCallers(root: string) {
  const retiredNames = [
    "missionary_workspace_donor_write",
    "missionary_workspace_post_delete",
    "missionary_workspace_follower_request_write",
    "missionary_workspace_follower_requests",
    "missionary_workspace_activity_create",
    "missionary_workspace_activities",
    "missionary_workspace_task_write",
    "missionary_workspace_tasks",
    "missionary_workspace_record_write",
    "missionary_workspace_record",
    "workspace_place_for_write",
    "workspace_assignment",
    "missionary_directory",
    "missionary_own_record",
    "missionary_own_record_write",
  ];

  const retiredPattern = new RegExp(`\\b(${retiredNames.join("|")})\\b`);
  const callers: string[] = [];

  const eveSnapshots = path.join(
    root,
    "packages/eve-runtime/.eve/dev-runtime/snapshots",
  );

  const walk = (dir: string) => {
    if (dir === eveSnapshots) {
      return;
    }

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".next" ||
        entry.name === "tests"
      ) {
        continue;
      }

      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(ts|tsx|mts|cts)$/.test(entry.name) &&
        !entry.name.includes(".test.")
      ) {
        const rel = path.relative(root, full).replaceAll("\\", "/");

        if (
          rel !== "packages/database/types/supabase.generated.ts" &&
          retiredPattern.test(readFileSync(full, "utf-8"))
        ) {
          callers.push(rel);
        }
      }
    }
  };

  walk(path.join(root, "apps"));
  walk(path.join(root, "packages"));

  return callers;
}

describe("AL-2677 WP4b Wave 2A static contract: retired allowlist, deleted route-helpers, WP5 unblockers, social_links manifest", () => {
  it("ignores Eve dev snapshots but detects retired RPC callers in live source and similarly named paths", () => {
    const root = mkdtempSync(path.join(tmpdir(), "portal-rpc-"));
    const types = "packages/database/types/supabase.generated.ts";

    const callers = [
      "apps/missionary/src/caller.ts",
      "packages/eve-runtime/.eve/dev-runtime/snapshots-old/caller.ts",
      `packages/example/.eve/dev-runtime/snapshots/run/source/${types}`,
    ];

    try {
      for (const file of [
        types,
        `packages/eve-runtime/.eve/dev-runtime/snapshots/run/source/${types}`,
        ...callers,
      ]) {
        const full = path.join(root, file);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, 'client.rpc("missionary_directory");');
      }

      expect(new Set(retiredRpcCallers(root))).toEqual(new Set(callers));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("retires all 18 Wave 2A allowlist entries and deletes both route-helpers (D-18, ADR 0012: the whole-gate re-run moved to the per-file case and the lint job)", () => {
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

    const allowlist = z
      .object({
        entries: z.array(
          z.object({ file: z.string(), kind: z.string(), count: z.number() }),
        ),
      })
      .parse(
        JSON.parse(
          readRepoFile("docs/security/service-role-client-allowlist.json"),
        ),
      );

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
  });

  it.each(RETIRED_ALLOWLIST_FILES)(
    "%s holds no service-role site of any kind (D-18, ADR 0012)",
    (file) => {
      const full = path.join(ROOT, file);

      const sites = existsSync(full)
        ? scanSource(file, readFileSync(full, "utf-8")).sites
        : [];

      expect(sites).toEqual([]);
    },
  );

  it("removes profile_id and profiles.tenant_id reads from Wave 2A modules, and the demo clean-up that kept a legacy fallback stays retired with its route (FR-32)", () => {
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
    expect(
      existsSync(
        path.join(ROOT, "packages/api/src/auth/cleanup-demo-users.ts"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(ROOT, "apps/donor/app/api/auth/cleanup-demo-users/route.ts"),
      ),
    ).toBe(false);
  });

  it("aligns missionaries.social_links in manifest.json: contact category, ve- on mission_control and missionary, denied on donor/public/export", () => {
    const manifest: unknown = JSON.parse(
      readRepoFile("docs/security/field-policies/manifest.json"),
    );

    const entry = readColumn(
      manifest,
      "record_types",
      "missionaries",
      "social_links",
    );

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
    expect(mod.projectPortalRow).toBeTypeOf("function");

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

        return fieldKey === "giving_preferences"
          ? Object.freeze({
              recordType: "donors",
              fieldKey,
              surface: "donor" as const,
              tenantId: null,
              visible: false,
              editable: false,
              exportable: false,
              sensitivityCategory: "security" as const,
            })
          : undefined;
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

        return fieldKey === "total_given"
          ? Object.freeze({
              recordType: "donors",
              fieldKey,
              surface: "missionary" as const,
              tenantId: null,
              visible: true,
              editable: false,
              exportable: false,
              sensitivityCategory: "financial" as const,
            })
          : undefined;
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

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b Wave 2A real-stack SQL isolation, suspension, concurrency, and retired RPCs",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const s1 = new Client({ connectionString: ADMIN_URL });
    const s2 = new Client({ connectionString: ADMIN_URL });
    let s1Pid = 0;
    let s2Pid = 0;

    async function waitsOn(waiterPid: number, holderPid: number) {
      const deadline = Date.now() + 5000;

      while (Date.now() < deadline) {
        const res = await admin.query<{ blocked: boolean }>(
          "SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS blocked FROM pg_stat_activity WHERE pid = $1::int",
          [waiterPid, holderPid],
        );

        if (res.rows[0]?.blocked) {
          return;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 15);
        });
      }

      throw new Error(
        `Timed out waiting for backend ${waiterPid} to block on ${holderPid}`,
      );
    }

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

    async function asCaller(
      client: Client,
      ctx: { userId: string; tenantId: string; assignmentId: string },
      sql: string,
      params: unknown[] = [],
    ): Promise<
      | { ok: true; rows: ReturnType<typeof readRows> }
      | { ok: false; code?: string; hint?: string; message: string }
    > {
      await client.query("BEGIN");
      let result;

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
        result = await client.query(sql, params);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        const e = readPgFailure(error);
        const message = e.message ?? String(error);

        if (error === null || error === undefined) {
          throw new TypeError("Expected a PostgreSQL failure", {
            cause: error,
          });
        }

        return {
          ok: false,
          code: e.code,
          hint: e.hint,
          message,
        };
      }

      return { ok: true, rows: readRows(result.rows) };
    }

    beforeAll(async () => {
      await Promise.all([admin.connect(), s1.connect(), s2.connect()]);
      s1Pid = readRequiredRow(
        (await s1.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0],
      ).pid;
      s2Pid = readRequiredRow(
        (await s2.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0],
      ).pid;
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
          `INSERT INTO public.missionary_tasks (id, tenant_id, ministry_assignment_id, donor_id, title, task_type, status, priority)
           VALUES ($1, $2, $3, $4, 'Call Named A', 'call', 'pending', 'medium')`,
          [ids.taskA, ids.tenantA, ids.workerA, ids.donorA],
        );
        await admin.query(
          `INSERT INTO public.follower_requests (id, tenant_id, donor_id, ministry_assignment_id, status, access_level)
           VALUES ($1, $2, $3, $4, 'pending', 'view')`,
          [ids.requestA, ids.tenantA, ids.donorA, ids.workerA],
        );
        await admin.query(
          `INSERT INTO public.donor_activities (id, tenant_id, donor_id, type, title, description, date)
           VALUES ($1, $2, $3, 'note', 'Initial Note', 'Hello', now())`,
          [ids.activityA, ids.tenantA, ids.donorA],
        );
        await admin.query(
          "UPDATE public.parties SET security_level_source = 'manual' WHERE tenant_id = $1 AND id = $2",
          [ids.tenantA, ids.partyMissA],
        );
        await admin.query(
          `INSERT INTO public.publication_policies (tenant_id, ministry_assignment_id, path, mode, reason, set_by, set_by_assignment_id)
           VALUES ($1, $2, 'update', 'automatic', 'fixture automatic', $3, $4)`,
          [ids.tenantA, ids.workerA, ids.userMissA, ids.memMissA],
        );
        await admin.query(
          `INSERT INTO public.posts (id, tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility, review_state)
           VALUES ($1, $4, $10, $7, 'Update A', 'Body A', 'published', 'public', 'approved'),
                  ($2, $5, $11, $8, 'Update B', 'Body B', 'published', 'public', 'approved'),
                  ($3, $6, $12, $9, 'Update S', 'Body S', 'published', 'public', 'approved')`,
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
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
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
          "DELETE FROM public.publication_policies WHERE tenant_id = ANY($1::uuid[])",
          [allTenants],
        );
        await admin.query(
          "DELETE FROM public.giving_target_entity_locks WHERE tenant_id = ANY($1::uuid[])",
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
      } catch (error) {
        await admin.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        await Promise.all([admin.end(), s1.end(), s2.end()]);
      }
    });

    it("keeps the 15 retired service_role-only workspace/directory RPCs expand-only for WP5 drop while removing every application caller", async () => {
      for (const sig of DROPPED_PROCEDURES) {
        const res = await admin.query<{
          found: string | null;
          auth_exec: boolean | null;
          anon_exec: boolean | null;
        }>(
          `SELECT to_regprocedure($1)::text AS found,
                  has_function_privilege('authenticated', to_regprocedure($1), 'EXECUTE') AS auth_exec,
                  has_function_privilege('anon', to_regprocedure($1), 'EXECUTE') AS anon_exec`,
          [sig],
        );

        expect(
          res.rows[0]?.found,
          `${sig} stays expand-only until WP5`,
        ).not.toBeNull();
        expect(
          res.rows[0]?.auth_exec,
          `${sig} not executable by authenticated`,
        ).toBe(false);
        expect(res.rows[0]?.anon_exec, `${sig} not executable by anon`).toBe(
          false,
        );
      }

      expect(retiredRpcCallers(ROOT)).toEqual([]);
    });

    it("B2/A4: enforces SQL-level anonymity and restricted-party redaction across all 5 authenticated missionary functions and executes tenant_guard donor commands end-to-end on PG17", async () => {
      const missA = {
        userId: ids.userMissA,
        tenantId: ids.tenantA,
        assignmentId: ids.memMissA,
      };

      const defaultAnonParty = randomUUID();
      const defaultAnonDonor = randomUUID();
      const defaultAnonAct = randomUUID();
      const defaultAnonTask = randomUUID();
      const defaultAnonReq = randomUUID();
      const restrictedParty = randomUUID();
      const restrictedDonor = randomUUID();
      const restrictedAct = randomUUID();
      const restrictedTask = randomUUID();
      const restrictedReq = randomUUID();
      const otherMissUser = randomUUID();
      const otherMissParty = randomUUID();
      const otherMissWorker = randomUUID();
      const otherDonorParty = randomUUID();
      const otherDonor = randomUUID();
      const otherDonorAct = randomUUID();

      await admin.query("BEGIN");
      await admin.query(
        "INSERT INTO auth.users (id, email) VALUES ($1::uuid, $1::text || '@b2.test')",
        [otherMissUser],
      );
      await admin.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name)
         VALUES ($1::uuid, $1::uuid, $1::text || '@b2.test', 'Other', 'Worker')
         ON CONFLICT (id) DO NOTHING`,
        [otherMissUser],
      );
      await admin.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, security_level, public_alias)
         VALUES ($1, $5, 'Default Anon Party', 'standard', NULL),
                ($2, $5, 'Restricted Party', 'restricted', 'Restricted Alias'),
                ($3, $5, 'Other Worker Party', 'standard', NULL),
                ($4, $5, 'Other Worker Donor', 'standard', NULL)`,
        [
          defaultAnonParty,
          restrictedParty,
          otherMissParty,
          otherDonorParty,
          ids.tenantA,
        ],
      );
      await admin.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'profile_backfill')`,
        [ids.tenantA, otherMissUser, otherMissParty],
      );
      await admin.query(
        `INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, location)
         VALUES ($1, $2, $3, $4, 'Other City')`,
        [otherMissWorker, ids.tenantA, otherMissParty, ids.entityA],
      );
      await admin.query(
        `INSERT INTO public.donors (
           id, tenant_id, party_id, ministry_assignment_id,
           name, email, phone, mobile, work_phone, preferred_contact,
           avatar_url, location, address, website, organization, title,
           birthday, anniversary, spouse, notes, tags, total_given, giving_preferences
         )
         VALUES
           ($1, $4, $5, $8,
            'Default Anon Name', 'def-anon@b2.test', '555-0001', '555-0002', '555-0003', 'email',
            'https://cdn.example/def.png', 'Secret City 1', '{"street":"1 Secret Way"}'::jsonb,
            'https://def.example', 'Def Org', 'Director', '1980-01-01', '2010-01-01',
            'Spouse 1', 'Private note 1', ARRAY['vip'], 99999, '{}'::jsonb),
           ($2, $4, $6, $8,
            'Restricted Named', 'restricted@b2.test', '555-1001', '555-1002', '555-1003', 'phone',
            'https://cdn.example/res.png', 'Secret City 2', '{"street":"2 Secret Way"}'::jsonb,
            'https://res.example', 'Res Org', 'Elder', '1981-02-02', '2011-02-02',
            'Spouse 2', 'Private note 2', ARRAY['care'], 88888, '{"defaultAnonymousToRecipient": false, "extra": "leak"}'::jsonb),
           ($3, $4, $7, $9,
            'Other Worker Donor', 'other-worker@b2.test', '555-2001', '555-2002', '555-2003', 'email',
            'https://cdn.example/oth.png', 'Other City', '{"street":"3 Other Way"}'::jsonb,
            'https://oth.example', 'Other Org', 'Pastor', '1982-03-03', '2012-03-03',
            'Spouse 3', 'Other note', ARRAY['other'], 77777, '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          defaultAnonDonor,
          restrictedDonor,
          otherDonor,
          ids.tenantA,
          defaultAnonParty,
          restrictedParty,
          otherDonorParty,
          ids.workerA,
          otherMissWorker,
        ],
      );
      await admin.query(
        `INSERT INTO public.donor_activities (id, tenant_id, donor_id, type, title, description, date)
         VALUES ($1, $4, $5, 'note', 'Def Anon Secret Activity', 'Body 1', now()),
                ($2, $4, $6, 'note', 'Restricted Secret Activity', 'Body 2', now()),
                ($3, $4, $7, 'note', 'Other Worker Secret Activity', 'Body 3', now())`,
        [
          defaultAnonAct,
          restrictedAct,
          otherDonorAct,
          ids.tenantA,
          defaultAnonDonor,
          restrictedDonor,
          otherDonor,
        ],
      );
      await admin.query(
        `INSERT INTO public.missionary_tasks (id, tenant_id, ministry_assignment_id, donor_id, title, task_type, status, priority)
         VALUES ($1, $3, $4, $5, 'Follow up def anon', 'call', 'pending', 'medium'),
                ($2, $3, $4, $6, 'Follow up restricted', 'call', 'pending', 'medium')`,
        [
          defaultAnonTask,
          restrictedTask,
          ids.tenantA,
          ids.workerA,
          defaultAnonDonor,
          restrictedDonor,
        ],
      );
      await admin.query(
        `INSERT INTO public.follower_requests (id, tenant_id, donor_id, ministry_assignment_id, status, access_level)
         VALUES ($1, $3, $4, $5, 'pending', 'view'),
                ($2, $3, $6, $5, 'pending', 'view')`,
        [
          defaultAnonReq,
          restrictedReq,
          ids.tenantA,
          defaultAnonDonor,
          ids.workerA,
          restrictedDonor,
        ],
      );
      await admin.query("COMMIT");

      const maskedPartnerColumns = [
        "name",
        "email",
        "phone",
        "mobile",
        "work_phone",
        "preferred_contact",
        "avatar_url",
        "location",
        "address",
        "website",
        "organization",
        "title",
        "birthday",
        "anniversary",
        "spouse",
        "notes",
        "tags",
      ] as const;

      try {
        const partnersRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_partners()",
        );

        assert.isTrue(partnersRes.ok);

        {
          const byId = new Map(partnersRes.rows.map((r) => [readRowId(r), r]));

          for (const hiddenId of [defaultAnonDonor, restrictedDonor]) {
            const row = byId.get(hiddenId);
            expect(
              row,
              `hidden donor ${hiddenId} must appear masked`,
            ).toBeDefined();

            for (const col of maskedPartnerColumns) {
              expect(row?.[col], `${hiddenId}.${col} must be NULL`).toBeNull();
            }

            expect(row?.giving_preferences).toBeNull();
            expect(row?.named_to_worker).toBe(false);
            expect(row?.donor_is_restricted_party).toBeNull();
          }

          expect(byId.get(ids.donorA)?.name).toBe("Named Donor A");
          expect(byId.get(ids.donorA)?.giving_preferences).toBeNull();
          expect(byId.get(ids.donorA)?.named_to_worker).toBe(true);
          expect(byId.get(ids.donorA)?.donor_is_restricted_party).toBe(false);
        }

        const pagedRes = await asCaller(
          admin,
          missA,
          "SELECT id FROM public.missionary_own_partners(NULL, 2, 1)",
        );

        assert.isTrue(pagedRes.ok);
        expect(pagedRes.rows).toHaveLength(2);

        const otherNoGiftRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_partners($1::uuid[])",
          [[otherDonor]],
        );

        expect(otherNoGiftRes).toEqual({ ok: true, rows: [] });

        const otherGiftId = randomUUID();
        await admin.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status)
           VALUES ($1, $2, $3, $4, $5, 1500, 'usd', 'completed')`,
          [otherGiftId, ids.tenantA, otherDonor, ids.workerA, ids.fundA],
        );

        const otherByIdsRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_partners($1::uuid[])",
          [[otherDonor]],
        );

        await admin.query("DELETE FROM public.donations WHERE id = $1", [
          otherGiftId,
        ]);
        assert.isTrue(otherByIdsRes.ok);

        {
          expect(otherByIdsRes.rows).toHaveLength(1);
          const otherRow = readRow(otherByIdsRes.rows[0]);

          for (const col of [
            ...maskedPartnerColumns,
            "total_given",
            "last_gift_date",
            "last_gift_amount",
            "gift_count",
            "frequency",
            "has_active_pledge",
          ]) {
            expect(
              otherRow[col],
              `other-worker ${col} must be NULL`,
            ).toBeNull();
          }

          expect(otherRow.id).toBe(otherDonor);
        }

        const hiddenActsRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_donor_activities($1::uuid[])",
          [[defaultAnonDonor, restrictedDonor, otherDonor]],
        );

        expect(hiddenActsRes).toEqual({ ok: true, rows: [] });

        const namedActsRes = await asCaller(
          admin,
          missA,
          "SELECT id FROM public.missionary_own_donor_activities($1::uuid[])",
          [[ids.donorA]],
        );

        assert.isTrue(namedActsRes.ok);
        expect(namedActsRes.rows.map(readRowId)).toContain(ids.activityA);

        const tasksRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_tasks()",
        );

        assert.isTrue(tasksRes.ok);

        {
          const byId = new Map(tasksRes.rows.map((r) => [readRowId(r), r]));

          for (const taskId of [defaultAnonTask, restrictedTask]) {
            const row = byId.get(taskId);
            expect(row).toBeDefined();
            expect(row?.donor_name).toBeNull();
            expect(row?.donor_email).toBeNull();
            expect(row?.donor_avatar_url).toBeNull();
          }

          expect(byId.get(ids.taskA)?.donor_name).toBe("Named Donor A");
        }

        const reqsRes = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.missionary_own_follower_requests()",
        );

        assert.isTrue(reqsRes.ok);

        {
          const byId = new Map(reqsRes.rows.map((r) => [readRowId(r), r]));

          for (const reqId of [defaultAnonReq, restrictedReq]) {
            const row = byId.get(reqId);
            expect(row).toBeDefined();
            expect(row?.donor_id).toBeNull();
            expect(row?.donor_name).toBeNull();
            expect(row?.donor_avatar_url).toBeNull();
          }

          expect(byId.get(ids.requestA)?.donor_name).toBe("Named Donor A");
        }

        for (const reqId of [defaultAnonReq, restrictedReq]) {
          const decided = await asCaller(
            admin,
            missA,
            "SELECT * FROM public.decide_follower_request($1, 'update', $2, 'approved', 'view')",
            [ids.tenantA, reqId],
          );

          assert.isTrue(decided.ok, `decide_follower_request(${reqId})`);

          {
            expect(decided.rows).toHaveLength(1);
            const row = readRow(decided.rows[0]);
            expect("donor_total_given" in row).toBe(false);
            expect(row.donor_id).toBeNull();
            expect(row.donor_name).toBeNull();
            expect(row.donor_avatar_url).toBeNull();
            expect(row.status).toBe("approved");
          }
        }

        const decidedNamed = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.decide_follower_request($1, 'update', $2, 'approved', 'comment')",
          [ids.tenantA, ids.requestA],
        );

        assert.isTrue(decidedNamed.ok);

        {
          const row = readRow(decidedNamed.rows[0]);
          expect("donor_total_given" in row).toBe(false);
          expect(row.donor_id).toBe(ids.donorA);
          expect(row.donor_name).toBe("Named Donor A");
        }

        const updatedPartner = await asCaller(
          admin,
          missA,
          "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
          [
            ids.tenantA,
            ids.donorA,
            JSON.stringify({
              location: "Updated City A",
              notes: "Updated Partner Note",
            }),
          ],
        );

        expect(updatedPartner).toEqual({
          ok: true,
          rows: [{ id: ids.donorA }],
        });

        const updatedRestricted = await asCaller(
          admin,
          missA,
          "SELECT public.update_missionary_partner($1, $2, $3::jsonb) AS id",
          [ids.tenantA, restrictedDonor, JSON.stringify({ notes: "Blocked" })],
        );

        expect(updatedRestricted).toEqual({ ok: true, rows: [{ id: null }] });

        const actRestricted = await asCaller(
          admin,
          missA,
          "SELECT * FROM public.record_missionary_partner_activity($1, $2, 'note', 'Blocked', 'Desc', now())",
          [ids.tenantA, restrictedDonor],
        );

        expect(actRestricted).toEqual({ ok: true, rows: [] });

        const restrictedActsAfter = await admin.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM public.donor_activities WHERE donor_id = $1 AND title = 'Blocked'",
          [restrictedDonor],
        );

        expect(restrictedActsAfter.rows[0]?.count).toBe("0");
      } finally {
        await admin.query("BEGIN");
        await admin.query(
          "DELETE FROM public.follower_requests WHERE id = ANY($1::uuid[])",
          [[defaultAnonReq, restrictedReq]],
        );
        await admin.query(
          "DELETE FROM public.missionary_tasks WHERE id = ANY($1::uuid[])",
          [[defaultAnonTask, restrictedTask]],
        );
        await admin.query(
          "DELETE FROM public.donor_activities WHERE id = ANY($1::uuid[])",
          [[defaultAnonAct, restrictedAct, otherDonorAct]],
        );
        await admin.query(
          "DELETE FROM public.donors WHERE id = ANY($1::uuid[])",
          [[defaultAnonDonor, restrictedDonor, otherDonor]],
        );
        await admin.query("DELETE FROM public.missionaries WHERE id = $1", [
          otherMissWorker,
        ]);
        await admin.query(
          "DELETE FROM public.account_links WHERE user_id = $1",
          [otherMissUser],
        );
        await admin.query(
          "DELETE FROM public.parties WHERE id = ANY($1::uuid[])",
          [
            [
              defaultAnonParty,
              restrictedParty,
              otherMissParty,
              otherDonorParty,
            ],
          ],
        );
        await admin.query("DELETE FROM public.profiles WHERE id = $1", [
          otherMissUser,
        ]);
        await admin.query("DELETE FROM auth.users WHERE id = $1", [
          otherMissUser,
        ]);
        await admin.query("COMMIT");
      }
    });

    it("A5/A6/N9: hardens react_to_ministry_update, update_own_profile (role/field/avatar/account_links), and missionary_tenant_directory scope checks", async () => {
      const donorA = {
        userId: ids.userDonorA,
        tenantId: ids.tenantA,
        assignmentId: ids.memDonorA,
      };

      const missA = {
        userId: ids.userMissA,
        tenantId: ids.tenantA,
        assignmentId: ids.memMissA,
      };

      const draftPostId = randomUUID();
      const staffUser = randomUUID();
      const staffMem = randomUUID();
      const revokedMissUser = randomUUID();
      const revokedMissMem = randomUUID();
      const linkOnlyUser = randomUUID();
      const linkOnlyParty = randomUUID();
      const linkOnlyWorker = randomUUID();
      const linkOnlyMem = randomUUID();

      await admin.query("BEGIN");
      await admin.query(
        `INSERT INTO public.posts (id, tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility, review_state)
         VALUES ($1, $2, $4, $3, 'Draft A', 'Secret draft', 'draft', 'public', 'draft')`,
        [draftPostId, ids.tenantA, ids.userMissA, ids.workerA],
      );
      await admin.query(
        "INSERT INTO auth.users (id, email) VALUES ($1::uuid, $1::text || '@a6.test'), ($2::uuid, $2::text || '@a6.test'), ($3::uuid, $3::text || '@a6.test')",
        [staffUser, revokedMissUser, linkOnlyUser],
      );
      await admin.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name)
         VALUES ($1::uuid, $1::uuid, $1::text || '@a6.test', 'Staff', 'User'),
                ($2::uuid, $2::uuid, $2::text || '@a6.test', 'Revoked', 'Miss'),
                ($3::uuid, $3::uuid, $3::text || '@a6.test', 'Link', 'Only')
         ON CONFLICT (id) DO NOTHING`,
        [staffUser, revokedMissUser, linkOnlyUser],
      );
      await admin.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at)
         VALUES ($1, $4, $7, 'staff', 'development', true, NULL),
                ($2, $5, $7, 'missionary', NULL, false, now()),
                ($3, $6, $7, 'missionary', NULL, true, NULL)`,
        [
          staffMem,
          revokedMissMem,
          linkOnlyMem,
          staffUser,
          revokedMissUser,
          linkOnlyUser,
          ids.tenantA,
        ],
      );
      await admin.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Link Only Worker')",
        [linkOnlyParty, ids.tenantA],
      );
      await admin.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
        [ids.tenantA, linkOnlyUser, linkOnlyParty],
      );
      await admin.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, location)
         VALUES ($1, $2, NULL, $3, $4, 'Initial Link City')`,
        [linkOnlyWorker, ids.tenantA, linkOnlyParty, ids.entityA],
      );
      await admin.query("COMMIT");

      try {
        const reactDraft = await asCaller(
          admin,
          donorA,
          "SELECT public.react_to_ministry_update($1, $2, 'like') AS res",
          [ids.tenantA, draftPostId],
        );

        expect(reactDraft).toMatchObject({ ok: false, code: "P0002" });

        const reactMissing = await asCaller(
          admin,
          donorA,
          "SELECT public.react_to_ministry_update($1, $2, 'like') AS res",
          [ids.tenantA, randomUUID()],
        );

        expect(reactMissing).toMatchObject({ ok: false, code: "P0002" });

        const reactValid = await asCaller(
          admin,
          donorA,
          "SELECT public.react_to_ministry_update($1, $2, 'like') AS res",
          [ids.tenantA, ids.postA],
        );

        expect(reactValid).toEqual({
          ok: true,
          rows: [{ res: { applied: true, duplicate: false, like_count: 1 } }],
        });

        const donorAvatarRejected = await asCaller(
          admin,
          donorA,
          "SELECT public.update_own_profile($1, $2::jsonb, '{}'::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({ avatar_url: "https://evil.example/a.png" }),
          ],
        );

        expect(donorAvatarRejected).toMatchObject({ ok: false, code: "42501" });

        for (const [label, pPatch, mPatch] of [
          ["missionary bio", {}, { bio: "Unreviewed bio" }],
          ["missionary tagline", {}, { tagline: "Unreviewed tagline" }],
          ["missionary mission_field", {}, { mission_field: "Own choice" }],
          [
            "missionary cover_url",
            {},
            { cover_url: "https://evil.example/c.png" },
          ],
          ["missionary display_name", { display_name: "Unreviewed Name" }, {}],
          [
            "missionary avatar_url",
            { avatar_url: "https://evil.example/m.png" },
            {},
          ],
        ] as const) {
          const res = await asCaller(
            admin,
            missA,
            "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
            [ids.tenantA, JSON.stringify(pPatch), JSON.stringify(mPatch)],
          );

          expect(res, label).toMatchObject({ ok: false, code: "42501" });
        }

        const staffCtx = {
          userId: staffUser,
          tenantId: ids.tenantA,
          assignmentId: staffMem,
        };

        const staffBadAvatar = await asCaller(
          admin,
          staffCtx,
          "SELECT public.update_own_profile($1, $2::jsonb, '{}'::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({ avatar_url: "https://evil.example/x.png" }),
          ],
        );

        expect(staffBadAvatar).toMatchObject({ ok: false, code: "22023" });

        const staffTraversalAvatar = await asCaller(
          admin,
          staffCtx,
          "SELECT public.update_own_profile($1, $2::jsonb, '{}'::jsonb)",
          [
            ids.tenantA,
            JSON.stringify({
              avatar_url: `https://proj.supabase.co/storage/v1/object/public/profiles/avatars/${ids.tenantA}/${staffUser}/../other/x.png`,
            }),
          ],
        );

        expect(staffTraversalAvatar).toMatchObject({
          ok: false,
          code: "22023",
        });

        const validStaffAvatar = `https://proj.supabase.co/storage/v1/object/public/profiles/avatars/${ids.tenantA}/${staffUser}/photo.webp`;

        const staffOkAvatar = await asCaller(
          admin,
          staffCtx,
          "SELECT public.update_own_profile($1, $2::jsonb, '{}'::jsonb) AS res",
          [ids.tenantA, JSON.stringify({ avatar_url: validStaffAvatar })],
        );

        assert.isTrue(staffOkAvatar.ok);

        expect(
          readColumn(staffOkAvatar.rows[0], "res", "profile", "avatar_url"),
        ).toBe(validStaffAvatar);

        const linkOnlyUpdate = await asCaller(
          admin,
          {
            userId: linkOnlyUser,
            tenantId: ids.tenantA,
            assignmentId: linkOnlyMem,
          },
          "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb) AS res",
          [
            ids.tenantA,
            JSON.stringify({ phone: "+15551234567" }),
            JSON.stringify({ location: "Account Link City" }),
          ],
        );

        assert.isTrue(linkOnlyUpdate.ok);

        {
          const missionary = readRow(
            readColumn(linkOnlyUpdate.rows[0], "res", "missionary"),
          );

          expect(missionary.id).toBe(linkOnlyWorker);
          expect(missionary.location).toBe("Account Link City");
        }

        const dirOk = await asCaller(
          admin,
          missA,
          "SELECT id, linked_user_id, display_name FROM public.missionary_tenant_directory()",
        );

        assert.isTrue(dirOk.ok);

        {
          const returnedIds = dirOk.rows.map((r) => readRowId(r));
          expect(returnedIds).toContain(ids.workerA);
          expect(returnedIds).not.toContain(ids.workerB);
        }

        const dirWrongRole = await asCaller(
          admin,
          staffCtx,
          "SELECT id FROM public.missionary_tenant_directory()",
        );

        expect(dirWrongRole).toMatchObject({ ok: false, code: "42501" });

        const dirCrossTenant = await asCaller(
          admin,
          {
            userId: ids.userMissA,
            tenantId: ids.tenantB,
            assignmentId: ids.memMissA,
          },
          "SELECT id FROM public.missionary_tenant_directory()",
        );

        expect(dirCrossTenant).toMatchObject({ ok: false, code: "42501" });

        const dirRevoked = await asCaller(
          admin,
          {
            userId: revokedMissUser,
            tenantId: ids.tenantA,
            assignmentId: revokedMissMem,
          },
          "SELECT id FROM public.missionary_tenant_directory()",
        );

        expect(dirRevoked).toMatchObject({ ok: false, code: "42501" });

        const dirSuspended = await asCaller(
          admin,
          {
            userId: ids.userMissS,
            tenantId: ids.tenantS,
            assignmentId: ids.memMissS,
          },
          "SELECT id FROM public.missionary_tenant_directory()",
        );

        expect(dirSuspended).toMatchObject({ ok: false, code: "42501" });
      } finally {
        await admin.query("BEGIN");
        await admin.query("DELETE FROM public.posts WHERE id = $1", [
          draftPostId,
        ]);
        await admin.query("DELETE FROM public.missionaries WHERE id = $1", [
          linkOnlyWorker,
        ]);
        await admin.query(
          "DELETE FROM public.account_links WHERE user_id = $1",
          [linkOnlyUser],
        );
        await admin.query("DELETE FROM public.parties WHERE id = $1", [
          linkOnlyParty,
        ]);
        await admin.query(
          "DELETE FROM authz.memberships WHERE id = ANY($1::uuid[])",
          [[staffMem, revokedMissMem, linkOnlyMem]],
        );
        await admin.query(
          "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
          [[staffUser, revokedMissUser, linkOnlyUser]],
        );
        await admin.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
          [staffUser, revokedMissUser, linkOnlyUser],
        ]);
        await admin.query("COMMIT");
      }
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

      assert.isTrue(ownRecA.ok);
      expect(ownRecA.rows).toHaveLength(1);
      expect(ownRecA.rows[0]?.id).toBe(ids.workerA);
      expect("health_status" in readRow(ownRecA.rows[0])).toBe(false);
      expect("profile_id" in readRow(ownRecA.rows[0])).toBe(false);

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

      assert.isTrue(donorGiftA.ok);

      {
        expect(donorGiftA.rows.length).toBeGreaterThan(0);

        const rawDonation = readRow(readColumn(donorGiftA.rows[0], "donation"));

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

    it("AL-3632: a missionary's own save refuses mission_field alone or beside fields the missionary may save, and writes none of them", async () => {
      const missionary = {
        userId: ids.userMissA,
        tenantId: ids.tenantA,
        assignmentId: ids.memMissA,
      };

      const stored = async () =>
        readRequiredRow(
          (
            await admin.query<{
              mission_field: string | null;
              location: string | null;
              phone: string | null;
            }>(
              "SELECT mission_field, location, phone FROM public.missionaries WHERE id = $1",
              [ids.workerA],
            )
          ).rows[0],
        );

      const original = await stored();

      try {
        await admin.query(
          "UPDATE public.missionaries SET mission_field = 'Set by staff' WHERE id = $1",
          [ids.workerA],
        );
        const before = await stored();
        expect(before.mission_field).toBe("Set by staff");

        for (const patch of [
          { mission_field: "Own choice" },
          { mission_field: null },
          { mission_field: "Own choice", location: "After", phone: "1" },
        ]) {
          const refused = await asCaller(
            admin,
            missionary,
            "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
            [ids.tenantA, "{}", JSON.stringify(patch)],
          );

          expect(refused, JSON.stringify(patch)).toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(stored()).resolves.toEqual(before);
        }
      } finally {
        await admin.query(
          "UPDATE public.missionaries SET mission_field = $2 WHERE id = $1",
          [ids.workerA, original.mission_field],
        );
      }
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

        await waitsOn(s2Pid, s1Pid);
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

        await waitsOn(s2Pid, s1Pid);
        await s1.query("COMMIT");

        const donorRaceResult = await donorRacePromise;
        expect(donorRaceResult).toMatchObject({ ok: false, code: "42501" });

        const donorRowAfter = await admin.query<{ location: string }>(
          "SELECT location FROM public.donors WHERE id = $1",
          [tempDonorRow],
        );

        expect(donorRowAfter.rows[0]?.location).toBe("Start");

        const unlinkUser = randomUUID();
        const unlinkParty = randomUUID();
        const unlinkWorker = randomUUID();
        const unlinkMem = randomUUID();
        await admin.query("BEGIN");
        await admin.query(
          "INSERT INTO auth.users (id, email) VALUES ($1::uuid, $1::text || '@unlink.test')",
          [unlinkUser],
        );
        await admin.query(
          `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, phone)
           VALUES ($1::uuid, $1::uuid, $1::text || '@unlink.test', 'Unlink', 'Race', '111')
           ON CONFLICT (id) DO UPDATE SET phone = '111'`,
          [unlinkUser],
        );
        await admin.query(
          `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
           VALUES ($1, $2, $3, 'missionary', true)`,
          [unlinkMem, unlinkUser, ids.tenantA],
        );
        await admin.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Unlink Race')",
          [unlinkParty, ids.tenantA],
        );
        await admin.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
          [ids.tenantA, unlinkUser, unlinkParty],
        );
        await admin.query(
          `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, location)
           VALUES ($1, $2, NULL, $3, $4, 'Before Unlink')`,
          [unlinkWorker, ids.tenantA, unlinkParty, ids.entityA],
        );
        await admin.query("COMMIT");

        try {
          await s1.query("BEGIN");
          await s1.query(
            "SELECT pg_advisory_xact_lock(hashtext('ministry_assignment_key'), hashtext($1::text || ':' || $2::text))",
            [ids.tenantA, unlinkUser],
          );
          await s1.query(
            "DELETE FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
            [ids.tenantA, unlinkUser],
          );

          const unlinkRacePromise = asCaller(
            s2,
            {
              userId: unlinkUser,
              tenantId: ids.tenantA,
              assignmentId: unlinkMem,
            },
            "SELECT public.update_own_profile($1, $2::jsonb, $3::jsonb)",
            [
              ids.tenantA,
              JSON.stringify({ phone: "+15558887777" }),
              JSON.stringify({ location: "After Unlink" }),
            ],
          );

          await waitsOn(s2Pid, s1Pid);
          await s1.query("COMMIT");

          const unlinkRaceResult = await unlinkRacePromise;
          expect(unlinkRaceResult).toMatchObject({
            ok: false,
            code: "42501",
            hint: "worker_record_not_set_up",
          });

          const unlinkedWorkerAfter = await admin.query<{ location: string }>(
            "SELECT location FROM public.missionaries WHERE id = $1",
            [unlinkWorker],
          );

          expect(unlinkedWorkerAfter.rows[0]?.location).toBe("Before Unlink");

          const unlinkedProfileAfter = await admin.query<{ phone: string }>(
            "SELECT phone FROM public.profiles WHERE id = $1",
            [unlinkUser],
          );

          expect(unlinkedProfileAfter.rows[0]?.phone).toBe("111");
        } finally {
          await admin.query("BEGIN");
          await admin.query("DELETE FROM public.missionaries WHERE id = $1", [
            unlinkWorker,
          ]);
          await admin.query(
            "DELETE FROM public.account_links WHERE user_id = $1",
            [unlinkUser],
          );
          await admin.query("DELETE FROM public.parties WHERE id = $1", [
            unlinkParty,
          ]);
          await admin.query("DELETE FROM authz.memberships WHERE id = $1", [
            unlinkMem,
          ]);
          await admin.query("DELETE FROM public.profiles WHERE id = $1", [
            unlinkUser,
          ]);
          await admin.query("DELETE FROM auth.users WHERE id = $1", [
            unlinkUser,
          ]);
          await admin.query("COMMIT");
        }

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

    it("staff_resolve_metrics_worker and staff_donor_recipient_anonymity enforce live staff scope, resolve via account_links without profile_id, and fold restricted/opt-in anonymity", async () => {
      const staffUserA = randomUUID();
      const staffMemA = randomUUID();
      const staffUserS = randomUUID();
      const staffMemS = randomUUID();
      const restrictedParty = randomUUID();
      const restrictedDonor = randomUUID();

      await admin.query("BEGIN");

      try {
        await admin.query(
          "INSERT INTO auth.users (id, email) SELECT u, u::text || '@w2a.test' FROM unnest($1::uuid[]) AS u",
          [[staffUserA, staffUserS]],
        );
        await admin.query(
          `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
           SELECT u, u, u::text || '@w2a.test', 'Staff', 'User', 'Staff User', 'Staff User'
             FROM unnest($1::uuid[]) AS u
           ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id`,
          [[staffUserA, staffUserS]],
        );
        await admin.query(
          `INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role)
           VALUES ($1, $2, $3, 'staff', 'development'),
                  ($4, $5, $6, 'staff', 'development')`,
          [
            staffMemA,
            staffUserA,
            ids.tenantA,
            staffMemS,
            staffUserS,
            ids.tenantS,
          ],
        );
        await admin.query(
          `INSERT INTO public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias)
           VALUES ($1, $2, 'Restricted Donor Party', 'restricted', 'manual', 'AliasR')`,
          [restrictedParty, ids.tenantA],
        );
        await admin.query(
          `INSERT INTO public.donors (id, tenant_id, party_id, ministry_assignment_id, giving_preferences, name, email)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, '{"defaultAnonymousToRecipient": false}', 'Restricted Donor', $5::text)`,
          [
            restrictedDonor,
            ids.tenantA,
            restrictedParty,
            ids.workerA,
            `${restrictedDonor}@w2a.test`,
          ],
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }

      try {
        const staffA = {
          userId: staffUserA,
          tenantId: ids.tenantA,
          assignmentId: staffMemA,
        };

        const staffS = {
          userId: staffUserS,
          tenantId: ids.tenantS,
          assignmentId: staffMemS,
        };

        const byWorkerId = await asCaller(
          admin,
          staffA,
          "SELECT * FROM public.staff_resolve_metrics_worker($1)",
          [ids.workerA],
        );

        expect(byWorkerId).toEqual({
          ok: true,
          rows: [{ id: ids.workerA, tenant_id: ids.tenantA }],
        });

        const byUserId = await asCaller(
          admin,
          staffA,
          "SELECT * FROM public.staff_resolve_metrics_worker($1)",
          [ids.userMissA],
        );

        expect(byUserId).toEqual({
          ok: true,
          rows: [{ id: ids.workerA, tenant_id: ids.tenantA }],
        });

        const crossTenantWorker = await asCaller(
          admin,
          staffA,
          "SELECT * FROM public.staff_resolve_metrics_worker($1)",
          [ids.workerB],
        );

        expect(crossTenantWorker).toEqual({ ok: true, rows: [] });

        const anonRes = await asCaller(
          admin,
          staffA,
          "SELECT * FROM public.staff_donor_recipient_anonymity($1::uuid[]) ORDER BY id",
          [[ids.donorA, ids.donorAnonA, restrictedDonor, ids.donorB]],
        );

        assert.isTrue(anonRes.ok);
        expect(
          Object.fromEntries(
            anonRes.rows.map((r) => [
              readRowId(r),
              readColumn(r, "is_anonymous_to_recipient"),
            ]),
          ),
        ).toEqual({
          [ids.donorA]: false,
          [ids.donorAnonA]: true,
          [restrictedDonor]: true,
        });

        const suspendedResolve = await asCaller(
          admin,
          staffS,
          "SELECT * FROM public.staff_resolve_metrics_worker($1)",
          [ids.workerS],
        );

        expect(suspendedResolve).toMatchObject({ ok: false, code: "42501" });

        const suspendedAnon = await asCaller(
          admin,
          staffS,
          "SELECT * FROM public.staff_donor_recipient_anonymity($1::uuid[])",
          [[ids.donorS]],
        );

        expect(suspendedAnon).toMatchObject({ ok: false, code: "42501" });

        const missionaryRefused = await asCaller(
          admin,
          {
            userId: ids.userMissA,
            tenantId: ids.tenantA,
            assignmentId: ids.memMissA,
          },
          "SELECT * FROM public.staff_resolve_metrics_worker($1)",
          [ids.workerA],
        );

        expect(missionaryRefused).toMatchObject({ ok: false, code: "42501" });

        const donorRefused = await asCaller(
          admin,
          {
            userId: ids.userDonorA,
            tenantId: ids.tenantA,
            assignmentId: ids.memDonorA,
          },
          "SELECT * FROM public.staff_donor_recipient_anonymity($1::uuid[])",
          [[ids.donorA]],
        );

        expect(donorRefused).toMatchObject({ ok: false, code: "42501" });
      } finally {
        await admin.query("BEGIN");
        await admin.query("DELETE FROM public.donors WHERE id = $1", [
          restrictedDonor,
        ]);
        await admin.query(
          "DELETE FROM private.party_restricted WHERE party_id = $1",
          [restrictedParty],
        );
        await admin.query("DELETE FROM public.parties WHERE id = $1", [
          restrictedParty,
        ]);
        await admin.query(
          "DELETE FROM authz.memberships WHERE id = ANY($1::uuid[])",
          [[staffMemA, staffMemS]],
        );
        await admin.query(
          "DELETE FROM public.profiles WHERE id = ANY($1::uuid[])",
          [[staffUserA, staffUserS]],
        );
        await admin.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
          [staffUserA, staffUserS],
        ]);
        await admin.query("COMMIT");
      }
    });
  },
);
