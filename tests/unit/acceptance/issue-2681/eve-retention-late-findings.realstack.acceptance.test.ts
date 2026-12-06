import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  dedupeFor,
  envelopeFor,
  finding,
  hold,
  removeRetentionOrgs,
  replayArtifact,
  retentionOrg,
  rowOf,
  runSummary,
  untilLockWait,
  type LaneOrg,
} from "./eve-retention-lane-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: a held summary keeps its organization, a release clears only its own claim's start, a finalize names a hold, and the enqueue locks its finding (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const summaries: string[] = [];
    let a: LaneOrg;
    let b: LaneOrg;
    let none: LaneOrg;

    const service = (sql: string, params: unknown[] = []) =>
      asRole(db, "service_role", sql, params);

    const summaryOf = async (initiator: string) => {
      const summary = await runSummary(db, initiator);
      summaries.push(summary);
      return summary;
    };

    const tenantOf = async (summary: string) =>
      (await rowOf(db, "eve_run_summaries", summary))?.tenant_id;

    const newInitiator = (summary: string, profile: string | null) =>
      service(
        "UPDATE public.eve_run_summaries SET initiated_by_profile_id = $2 WHERE id = $1",
        [summary, profile],
      );

    const claim = async (artifact: string) => {
      const answer = await service(
        "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
        [artifact],
      );
      expect(answer.error).toBeNull();
      return answer.rows[0]?.res as Record<string, unknown>;
    };

    const enqueueOf = (findingId: string, seed: string) =>
      service(
        `SELECT public.enqueue_eve_notification_record($1, 'discord', 'discord:ops-primary', NULL, $2::jsonb, $3, $4, 21600) AS res`,
        [
          findingId,
          JSON.stringify(envelopeFor(findingId)),
          dedupeFor(seed),
          `eve-notification/${dedupeFor(seed)}`,
        ],
      );

    async function whileDeleted<T>(
      findingId: string,
      fn: string,
      call: (caller: pg.Client) => Promise<T>,
    ) {
      const holder = new pg.Client({ connectionString: ADMIN_URL });
      const caller = new pg.Client({ connectionString: ADMIN_URL });
      await holder.connect();
      await caller.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "DELETE FROM public.eve_engineering_findings WHERE id = $1",
          [findingId],
        );
        let settled = false;
        const answer = call(caller).finally(() => {
          settled = true;
        });
        const waited = await untilLockWait(db, fn, () => settled);
        await holder.query("COMMIT");
        return { waited, answer: await answer };
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await caller.end();
      }
    }

    beforeAll(async () => {
      await db.connect();
      a = await retentionOrg(db, "Late A");
      b = await retentionOrg(db, "Late B");
      none = await retentionOrg(db, "Late none");
      orgs.push(a, b, none);
      await db.query(
        "UPDATE public.profiles SET tenant_id = NULL WHERE id = $1",
        [none.profile],
      );
    });

    afterAll(async () => {
      await removeRetentionOrgs(db, orgs, { runSummaries: summaries }).catch(
        () => undefined,
      );
      await db.end();
    });

    it.each(["run_summary", "category"] as const)(
      "while A holds a summary (a %s hold), a new initiator of B leaves it in A, and A's hold still keeps it from expiry",
      async (scope) => {
        const summary = await summaryOf(a.profile);
        const held = await hold(
          db,
          a,
          scope,
          scope === "run_summary" ? summary : "run_summary",
        );
        try {
          expect(await tenantOf(summary)).toBe(a.tenant);
          expect((await newInitiator(summary, b.profile)).error).toBeNull();
          expect(await tenantOf(summary)).toBe(a.tenant);
          const expired = await service(
            "SELECT public.expire_eve_run_summary($1) AS res",
            [summary],
          );
          expect(expired.error).toBeNull();
          expect(expired.rows[0]?.res).toMatchObject({
            tenant_id: a.tenant,
            expired: false,
          });
          expect(await rowOf(db, "eve_run_summaries", summary)).toBeDefined();
        } finally {
          await db.query(
            "DELETE FROM public.eve_retention_holds WHERE id = $1",
            [held],
          );
        }
      },
    );

    it("a summary never goes from an organization to none: held or not, a new initiator of no organization leaves it in its organization", async () => {
      const free = await summaryOf(a.profile);
      const kept = await summaryOf(a.profile);
      const held = await hold(db, a, "run_summary", kept);
      try {
        for (const summary of [free, kept]) {
          expect((await newInitiator(summary, none.profile)).error).toBeNull();
          expect({ summary, tenant: await tenantOf(summary) }).toEqual({
            summary,
            tenant: a.tenant,
          });
        }
      } finally {
        await db.query("DELETE FROM public.eve_retention_holds WHERE id = $1", [
          held,
        ]);
      }
    });

    it("with no hold, as before: a new initiator of B moves a summary to B, and clearing the initiator keeps its organization", async () => {
      const moved = await summaryOf(a.profile);
      expect((await newInitiator(moved, b.profile)).error).toBeNull();
      expect(await tenantOf(moved)).toBe(b.tenant);
      const cleared = await summaryOf(a.profile);
      expect((await newInitiator(cleared, null)).error).toBeNull();
      expect(await tenantOf(cleared)).toBe(a.tenant);
    });

    it("a release clears only the start its own claim wrote: a repeated release after another worker's claim changes nothing, a release with no start releases nothing, and B cannot release A's artifact", async () => {
      const artifact = await replayArtifact(db, a);
      const release = async (start?: string) => {
        const answer = await service(
          start === undefined
            ? "SELECT public.release_eve_replay_artifact_deletion($1) AS res"
            : "SELECT public.release_eve_replay_artifact_deletion($1, $2::timestamptz) AS res",
          start === undefined ? [artifact] : [artifact, start],
        );
        expect(answer.error).toBeNull();
        return answer.rows[0]?.res as Record<string, unknown>;
      };
      const startIs = async (start: string | null) =>
        (
          await db.query(
            "SELECT deletion_started_at IS NOT DISTINCT FROM $2::timestamptz AS same FROM public.eve_replay_artifacts WHERE id = $1",
            [artifact, start],
          )
        ).rows[0].same as boolean;

      const first = await claim(artifact);
      expect(first).toMatchObject({
        tenant_id: a.tenant,
        claimed: true,
        deletion_started_at: expect.any(String),
      });
      const firstStart = String(first.deletion_started_at);
      expect(await startIs(firstStart)).toBe(true);
      expect(await release(firstStart)).toMatchObject({ released: true });
      expect(await startIs(null)).toBe(true);

      const second = await claim(artifact);
      expect(second).toMatchObject({ claimed: true });
      const secondStart = String(second.deletion_started_at);
      expect(secondStart).not.toBe(firstStart);

      expect(await release(firstStart)).toMatchObject({
        tenant_id: a.tenant,
        released: false,
      });
      expect(await startIs(secondStart)).toBe(true);
      expect(await release()).toMatchObject({ released: false });
      expect(await startIs(secondStart)).toBe(true);

      const foreign = await service(
        "SELECT tenant_guard.release_eve_replay_artifact_deletion($1, $2, $3::timestamptz) AS res",
        [b.tenant, artifact, secondStart],
      );
      const missing = await service(
        "SELECT tenant_guard.release_eve_replay_artifact_deletion($1, $2, $3::timestamptz) AS res",
        [b.tenant, randomUUID(), secondStart],
      );
      expect(foreign.error?.code).toBe("42501");
      expect(foreign.error?.message).toBe(missing.error?.message);
      expect(await startIs(secondStart)).toBe(true);

      expect(await release(secondStart)).toMatchObject({ released: true });
      expect(await rowOf(db, "eve_replay_artifacts", artifact)).toMatchObject({
        status: "delete_pending",
        deletion_started_at: null,
      });
    });

    it("a finalize answers held for a claimed artifact an active hold of its organization covers, and no held otherwise; B's hold does not hold A's artifact", async () => {
      const finalize = async (artifact: string) => {
        const answer = await service(
          "SELECT public.finalize_eve_replay_artifact_expiry($1) AS res",
          [artifact],
        );
        expect(answer.error).toBeNull();
        return answer.rows[0]?.res as Record<string, unknown>;
      };
      const kept = await replayArtifact(db, a);
      expect(await claim(kept)).toMatchObject({ claimed: true });
      const held = await hold(db, a, "artifact", kept);
      const notPending = await replayArtifact(db, a);
      const other = await replayArtifact(db, a);
      expect(await claim(other)).toMatchObject({ claimed: true });
      const category = String(
        (await rowOf(db, "eve_replay_artifacts", other))?.category,
      );
      const heldInB = await hold(db, b, "category", category);
      try {
        expect(await finalize(kept)).toEqual({
          tenant_id: a.tenant,
          artifact_id: kept,
          expired: false,
          held: true,
        });
        expect(await rowOf(db, "eve_replay_artifacts", kept)).toMatchObject({
          status: "delete_pending",
        });
        expect(await finalize(notPending)).toEqual({
          tenant_id: a.tenant,
          artifact_id: notPending,
          expired: false,
        });
        expect(await finalize(other)).toEqual({
          tenant_id: a.tenant,
          artifact_id: other,
          expired: true,
        });
      } finally {
        await db.query(
          "DELETE FROM public.eve_retention_holds WHERE id = ANY($1::uuid[])",
          [[held, heldInB]],
        );
      }
    });

    it("channel setup waits for a concurrent delete of its finding, then refuses it (42501) and writes no channel", async () => {
      const found = await finding(db, a);
      const { waited, answer } = await whileDeleted(
        found.finding,
        "ensure_eve_notification_channels",
        (caller) =>
          asRole(
            caller,
            "service_role",
            "SELECT public.ensure_eve_notification_channels($1) AS res",
            [found.finding],
          ),
      );
      expect({ waited, code: answer.error?.code }).toEqual({
        waited: true,
        code: "42501",
      });
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.eve_notification_channel_configs WHERE tenant_id = $1",
            [a.tenant],
          )
        ).rows[0].n,
      ).toBe(0);
    });

    it("an enqueue waits for a concurrent delete of its finding, then refuses it with 42501, not 23503, and writes no record", async () => {
      const found = await finding(db, a);
      const seed = randomUUID();
      const { waited, answer } = await whileDeleted(
        found.finding,
        "enqueue_eve_notification_record",
        (caller) =>
          asRole(
            caller,
            "service_role",
            `SELECT public.enqueue_eve_notification_record($1, 'discord', 'discord:ops-primary', NULL, $2::jsonb, $3, $4, 21600) AS res`,
            [
              found.finding,
              JSON.stringify(envelopeFor(found.finding)),
              dedupeFor(seed),
              `eve-notification/${dedupeFor(seed)}`,
            ],
          ),
      );
      expect({ waited, code: answer.error?.code }).toEqual({
        waited: true,
        code: "42501",
      });
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.eve_notification_records WHERE tenant_id = $1 AND dedupe_key = $2",
            [a.tenant, dedupeFor(seed)],
          )
        ).rows[0].n,
      ).toBe(0);
    });

    it("a lock on B's finding holds up neither A's channel setup nor A's enqueue", async () => {
      const foundA = await finding(db, a);
      const foundB = await finding(db, b);
      const holder = new pg.Client({ connectionString: ADMIN_URL });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.eve_engineering_findings WHERE id = $1 FOR UPDATE",
          [foundB.finding],
        );
        for (const [name, ask] of [
          [
            "ensure",
            () =>
              service(
                "SELECT public.ensure_eve_notification_channels($1) AS res",
                [foundA.finding],
              ),
          ],
          ["enqueue", () => enqueueOf(foundA.finding, randomUUID())],
        ] as const) {
          const answer = await Promise.race([
            ask(),
            new Promise<"waited">((resolve) =>
              setTimeout(() => resolve("waited"), 4_000),
            ),
          ]);
          expect({ name, waited: answer === "waited" }).toEqual({
            name,
            waited: false,
          });
          expect(
            (answer as { error: unknown; rows: Array<{ res: unknown }> }).error,
          ).toBeNull();
          expect(
            (answer as { error: unknown; rows: Array<{ res: unknown }> })
              .rows[0]?.res,
          ).toMatchObject({ tenant_id: a.tenant, finding_id: foundA.finding });
        }
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
    });
  },
);
