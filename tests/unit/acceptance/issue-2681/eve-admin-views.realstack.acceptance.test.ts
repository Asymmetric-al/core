import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  lifecycleEvent,
  removeRetentionOrgs,
  retentionOrg,
  runSummary,
  serviceClient,
} from "./eve-retention-lane-harness";
import type { LaneOrg } from "./eve-retention-lane-harness";
import { loadEveGovernanceAdminView } from "../../../../packages/api/src/eve/governance/store";
import { loadEveRetentionAdminView } from "../../../../packages/api/src/eve/retention/store";

import { readInteger, readRow, readText } from "./postgres-result";

const MONTH = 30 * 86_400;

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the Eve governance and retention views show a tenant administrator only their own organization (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const runSummaries: string[] = [];
    const lifecycleEvents: string[] = [];

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      try {
        await removeRetentionOrgs(db, orgs, {
          runSummaries,
          lifecycleEvents,
        });
      } finally {
        await db.end();
      }
    });

    const service = () => {
      const client = serviceClient(ADMIN_URL);

      return createFakeSupabaseClient(async (input, init) => {
        try {
          const { origin, pathname, searchParams } = postgrestRequestUrl(input);

          if (origin !== FAKE_SUPABASE_URL) {
            throw new Error("Unexpected Supabase origin");
          }

          const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

          if (
            init?.method !== "GET" ||
            !table ||
            ![
              "eve_governance_state",
              "eve_run_summaries",
              "eve_retention_categories",
              "eve_replay_artifacts",
              "eve_retention_holds",
              "eve_retention_lifecycle_events",
            ].includes(table)
          ) {
            throw new Error(`Unexpected view request ${pathname}`);
          }

          const counted = new Headers(init.headers)
            .get("prefer")
            ?.includes("count=exact");

          const query = client
            .from(table)
            .select(
              readText(searchParams.get("select")),
              counted ? { count: "exact" } : {},
            );

          for (const [field, value] of searchParams) {
            if (field === "select") {
              continue;
            }

            if (field === "order") {
              const clauses = value.split(",");

              if (
                clauses.length === 0 ||
                !clauses.every((clause) => /^[a-z_]+\.(asc|desc)$/.test(clause))
              ) {
                throw new Error(`Unexpected view filter ${field}`);
              }

              for (const clause of clauses) {
                query.order(readText(clause.split(".")[0]), {
                  ascending: clause.endsWith(".asc"),
                });
              }
            } else if (field === "limit" && /^\d+$/.test(value)) {
              query.limit(Number.parseInt(value, 10));
            } else if (value.startsWith("eq.")) {
              query.eq(field, value.slice(3));
            } else if (value.startsWith("neq.")) {
              query.neq(field, value.slice(4));
            } else if (value.startsWith("gt.")) {
              query.gt(field, value.slice(3));
            } else {
              throw new Error(`Unexpected view filter ${field}`);
            }
          }

          const answer = await query;

          if (answer.error !== null) {
            return Response.json(answer.error, { status: 400 });
          }

          const headers = new Headers();

          if (counted) {
            headers.set(
              "Content-Range",
              `*/${readInteger(readRow(answer).count)}`,
            );
          }

          return Response.json(answer.data, { headers });
        } catch (error) {
          transportFailures.push(error);
          throw error;
        }
      });
    };

    it("R1: the governance view returns only the runs of the caller's organization, newest first, and a run with no organization to neither", async () => {
      const a = await retentionOrg(db, "Governance view A");
      const b = await retentionOrg(db, "Governance view B");
      orgs.push(a, b);

      const olderA = await runSummary(db, a.profile, {
        createdIn: -40,
        expiresIn: MONTH,
      });

      const newerA = await runSummary(db, a.profile, {
        createdIn: -30,
        expiresIn: MONTH,
      });

      const ofB = await runSummary(db, b.profile, {
        createdIn: -20,
        expiresIn: MONTH,
      });

      const lonely = await runSummary(db, null, {
        createdIn: -10,
        expiresIn: MONTH,
      });

      runSummaries.push(lonely);

      const viewA = await loadEveGovernanceAdminView({
        supabaseAdmin: service(),
        tenantId: a.tenant,
      });

      const viewB = await loadEveGovernanceAdminView({
        supabaseAdmin: service(),
        tenantId: b.tenant,
      });

      expect(viewA.recentRuns.map((run) => run.id)).toEqual([newerA, olderA]);
      expect(viewB.recentRuns.map((run) => run.id)).toEqual([ofB]);
    });

    it("R1: the retention view returns only the caller's organization's lifecycle rows and expired-record count, and a row with no organization to neither", async () => {
      const a = await retentionOrg(db, "Retention view A");
      const b = await retentionOrg(db, "Retention view B");
      orgs.push(a, b);
      const heldA = await lifecycleEvent(db, a.tenant, "hold.set", -50);

      const expiredA = await lifecycleEvent(
        db,
        a.tenant,
        "artifact.expired",
        -40,
      );

      await lifecycleEvent(db, a.tenant, "records.expired", -35);

      const newestRecordsA = await lifecycleEvent(
        db,
        a.tenant,
        "records.expired",
        -30,
      );

      const heldB = await lifecycleEvent(db, b.tenant, "hold.set", -25);
      await lifecycleEvent(db, b.tenant, "records.expired", -20);
      lifecycleEvents.push(
        await lifecycleEvent(db, null, "artifact.expired", -10),
        await lifecycleEvent(db, null, "records.expired", -5),
      );

      const createdAt = async (id: string) => {
        const created = readRow(
          (
            await db.query(
              "SELECT created_at FROM public.eve_retention_lifecycle_events WHERE id = $1",
              [id],
            )
          ).rows[0],
        ).created_at;

        if (!(created instanceof Date)) {
          throw new TypeError("Expected a lifecycle timestamp");
        }

        return created.toISOString();
      };

      const viewA = await loadEveRetentionAdminView({
        supabaseAdmin: service(),
        tenantId: a.tenant,
        ownerProfileId: a.profile,
      });

      const viewB = await loadEveRetentionAdminView({
        supabaseAdmin: service(),
        tenantId: b.tenant,
        ownerProfileId: b.profile,
      });

      expect(viewA.lifecycle.map((row) => row.id)).toEqual([expiredA, heldA]);
      expect(viewA.expiredRecords.count).toBe(2);
      expect(
        new Date(readText(viewA.expiredRecords.newestAt)).toISOString(),
      ).toBe(await createdAt(newestRecordsA));
      expect(viewB.lifecycle.map((row) => row.id)).toEqual([heldB]);
      expect(viewB.expiredRecords.count).toBe(1);
    });
  },
);
