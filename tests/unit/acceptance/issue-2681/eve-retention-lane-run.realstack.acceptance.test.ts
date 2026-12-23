import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  auditEvent,
  hold,
  retentionOrg,
  lifecycleOf,
  removeRetentionOrgs,
  replayArtifact,
  rowOf,
  runSummary,
  serviceClient,
  unownedLifecycleCount,
} from "./eve-retention-lane-harness";
import type { LaneOrg } from "./eve-retention-lane-harness";
import { runEveRetentionExpiry } from "../../../../packages/api/src/eve/retention/control";

import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { readRow } from "./postgres-result";

const expectedCount: unknown = expect.any(Number);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the Eve retention run end to end on the guarded lanes (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const strayAudit: string[] = [];
    const straySummaries: string[] = [];

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      try {
        await removeRetentionOrgs(db, orgs, {
          auditEvents: strayAudit,
          runSummaries: straySummaries,
        });
      } finally {
        await db.end();
      }
    });

    function runClient(unexpected: string[]) {
      const service = serviceClient(ADMIN_URL);

      const procedures = new Set([
        "expired_eve_replay_artifacts",
        "claim_eve_replay_artifact_expiry",
        "finalize_eve_replay_artifact_expiry",
        "release_eve_replay_artifact_deletion",
        "expired_eve_retention_records",
        "expired_eve_notification_records",
        "expire_eve_notification_record",
        "expire_eve_audit_event",
        "expire_eve_run_summary",
        "expire_eve_unowned_retention_records",
        "expired_eve_launch_manifests",
      ]);

      return createFakeSupabaseClient(async (input, init) => {
        const { origin, pathname, search } = postgrestRequestUrl(input);
        const name = pathname.slice("/rest/v1/rpc/".length);

        if (
          origin !== FAKE_SUPABASE_URL ||
          init?.method !== "POST" ||
          search ||
          !pathname.startsWith("/rest/v1/rpc/") ||
          !procedures.has(name)
        ) {
          unexpected.push(pathname);
          throw new Error("Unexpected retention request");
        }

        if (name === "expired_eve_launch_manifests") {
          return Response.json([]);
        }

        const params = await parsePostgrestJsonBody(init, jsonObjectSchema);
        const { data, error } = await service.rpc(name, params);

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      });
    }

    it("one run expires, in each organization, exactly the artifacts and records whose time ended and that no hold of their organization covers, removes no record of a held organization, and writes no lifecycle row without an organization", async () => {
      const a = await retentionOrg(db, "Run A");
      const b = await retentionOrg(db, "Run B");
      orgs.push(a, b);

      const artifactA = await replayArtifact(db, a);
      const failingA = await replayArtifact(db, a);
      const artifactB = await replayArtifact(db, b);
      const eventA = await auditEvent(db, a.tenant);
      const eventB = await auditEvent(db, b.tenant);
      const summaryA = await runSummary(db, a.profile);
      const summaryB = await runSummary(db, b.profile);
      const lonelyEvent = await auditEvent(db, null);
      const lonelySummary = await runSummary(db, null);
      strayAudit.push(lonelyEvent);
      straySummaries.push(lonelySummary);
      await hold(db, b, "category", "replay_artifact");
      await hold(db, b, "category", "audit_record");
      await hold(db, b, "category", "run_summary");
      const unowned = await unownedLifecycleCount(db);

      const removed: string[] = [];
      const unexpected: string[] = [];

      const result = await runEveRetentionExpiry({
        auth: {
          isAuthenticated: true,
          tenantId: a.tenant,
          userId: a.profile,
          profileId: a.profile,
          email: `lane-${a.tenant.slice(0, 8)}@example.test`,
          role: "donor",
          memberships: membershipsForRole("donor", a.tenant),
        },
        limit: 500,
        platformOperator: true,
        supabaseAdmin: runClient(unexpected),
        removeStorageObject: async (bucket, key) => {
          const path = `${bucket}/${key}`;

          if (path.includes(failingA)) {
            return { error: { message: "storage refused", status: 403 } };
          }

          removed.push(path);

          return { error: null };
        },
      });

      expect(unexpected).toEqual([]);

      expect(removed).toContain(
        `eve-replay-artifacts/${a.tenant}/${a.profile}/${artifactA}.json`,
      );
      expect(removed.some((path) => path.includes(b.tenant))).toBe(false);
      await expect(
        rowOf(db, "eve_replay_artifacts", artifactA),
      ).resolves.toMatchObject({
        status: "expired",
      });
      await expect(
        rowOf(db, "eve_replay_artifacts", failingA),
      ).resolves.toMatchObject({
        status: "delete_pending",
        deletion_started_at: null,
      });
      await expect(
        rowOf(db, "eve_replay_artifacts", artifactB),
      ).resolves.toMatchObject({
        status: "available",
      });

      await expect(
        rowOf(db, "eve_audit_events", eventA),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_run_summaries", summaryA),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_audit_events", eventB),
      ).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_run_summaries", summaryB),
      ).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_audit_events", lonelyEvent),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_run_summaries", lonelySummary),
      ).resolves.toBeUndefined();

      await expect(unownedLifecycleCount(db)).resolves.toBe(unowned);

      const rows = await lifecycleOf(db, [
        artifactA,
        failingA,
        artifactB,
        eventA,
        eventB,
        summaryA,
        summaryB,
      ]);

      expect(
        rows.map((row) => `${String(row.target_id)}:${String(row.action)}`),
      ).toEqual(
        expect.arrayContaining([
          `${artifactA}:artifact.expiry_claimed`,
          `${artifactA}:artifact.expired`,
          `${failingA}:artifact.expiry_claimed`,
          `${eventA}:records.expired`,
          `${summaryA}:records.expired`,
        ]),
      );
      expect(rows.every((row) => row.tenant_id === a.tenant)).toBe(true);
      expect(rows).toHaveLength(5);

      expect(result).toMatchObject({
        artifacts: {
          failed: 1,
          failures: [
            {
              artifactId: failingA,
              reason: "Storage did not remove the artifact's object.",
            },
          ],
          remaining: true,
        },
        records: { failed: 0, remaining: false },
        unowned: {
          auditEvents: expectedCount,
          runSummaries: expectedCount,
          referenced: expectedCount,
        },
        failedSteps: ["artifacts"],
      });
      expect(readRow(result.unowned).auditEvents).toBeGreaterThanOrEqual(1);
      expect(readRow(result.unowned).runSummaries).toBeGreaterThanOrEqual(1);
      expect(result.expiredArtifacts).toBeGreaterThanOrEqual(1);
      expect(result.releasedArtifacts).toBeGreaterThanOrEqual(1);
    });
  },
);
