import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { randomUUID } from "node:crypto";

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
  serviceClient,
  untilLockWait,
} from "./eve-retention-lane-harness";
import type { LaneOrg } from "./eve-retention-lane-harness";
import { asCaller, inTx, verifiedOperator } from "./eve-human-commands-harness";
import { expireEveReplayArtifacts } from "../../../../packages/api/src/eve/retention/expiry";

import {
  readBoolean,
  readInteger,
  readRow,
  readRows,
  readText,
} from "./postgres-result";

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
  "AL-2681: a held summary keeps its organization, a release clears only its own claim's start, a finalize names a hold, and the enqueue locks its finding (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const summaries: string[] = [];
    let a: LaneOrg;
    let b: LaneOrg;
    let none: LaneOrg;
    let store: LaneOrg;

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

      return readRow(answer.rows[0]?.res);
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
      call: (caller: Client) => Promise<T>,
    ) {
      const holder = new Client({ connectionString: ADMIN_URL });
      const caller = new Client({ connectionString: ADMIN_URL });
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
      orgs.push(a);
      b = await retentionOrg(db, "Late B");
      orgs.push(b);
      none = await retentionOrg(db, "Late none");
      orgs.push(none);
      store = await retentionOrg(db, "Late Storage");
      orgs.push(store);
      await db.query(
        "UPDATE public.profiles SET tenant_id = NULL WHERE id = $1",
        [none.profile],
      );
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        none.profile,
      ]);
    });

    afterAll(async () => {
      try {
        await removeRetentionOrgs(db, orgs, { runSummaries: summaries });
      } finally {
        await db.end();
      }
    });

    function storageDouble() {
      const present = new Set<string>();
      const dispatched: string[] = [];
      const outstanding: (() => void)[] = [];
      let next: "removed" | "transport_failure" | "refused" = "removed";

      return {
        present,
        dispatched,
        answer(answer: typeof next) {
          next = answer;
        },
        completeOutstanding() {
          for (const finish of outstanding.splice(0)) {
            finish();
          }
        },
        from: (bucket: string) => ({
          remove: async (paths: string[]) => {
            const key = `${bucket}/${paths.join(",")}`;
            dispatched.push(key);

            if (next === "refused") {
              return {
                data: null,
                error: { message: "Forbidden", status: 403, statusCode: "403" },
              };
            }

            if (next === "transport_failure") {
              outstanding.push(() => {
                present.delete(key);
              });
              throw new TypeError("fetch failed: socket hang up");
            }

            present.delete(key);

            return { data: [{ name: paths[0] }], error: null };
          },
        }),
      };
    }

    const runArtifacts = (
      artifacts: string[],
      storage: ReturnType<typeof storageDouble>,
    ) => {
      const client = serviceClient(ADMIN_URL);

      return expireEveReplayArtifacts({
        limit: 10,
        removeStorageObject: (bucket, path) =>
          storage.from(bucket).remove([path]),
        supabaseAdmin: createFakeSupabaseClient(async (input, init) => {
          try {
            const { origin, pathname, searchParams } =
              postgrestRequestUrl(input);

            if (origin !== FAKE_SUPABASE_URL) {
              throw new Error("Unexpected Supabase origin");
            }

            const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

            if (
              init?.method !== "POST" ||
              searchParams.size !== 0 ||
              !name ||
              ![
                "expired_eve_replay_artifacts",
                "claim_eve_replay_artifact_expiry",
                "finalize_eve_replay_artifact_expiry",
                "release_eve_replay_artifact_deletion",
              ].includes(name)
            ) {
              throw new Error(`Unexpected RPC request ${pathname}`);
            }

            const params = readRow(await new Response(init.body).json());
            const { data, error } = await client.rpc(name, params);

            if (error) {
              return Response.json(error, { status: 400 });
            }

            return Response.json(
              name === "expired_eve_replay_artifacts" && Array.isArray(data)
                ? readRows(data).filter((row) =>
                    artifacts.includes(readText(row.id)),
                  )
                : data,
            );
          } catch (error) {
            transportFailures.push(error);
            throw error;
          }
        }),
      });
    };

    const legalHold = (scope: "artifact" | "category", target: string) =>
      inTx(db, async () => {
        const admin = await verifiedOperator(db, store.tenant);

        return await asCaller(
          db,
          admin,
          "SELECT public.set_eve_retention_hold('legal', $1, $2, 'Legal hold') AS r",
          [scope, target],
        );
      });

    const activeHolds = async (tenant: string) =>
      readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.eve_retention_holds WHERE tenant_id = $1 AND status = 'active'",
              [tenant],
            )
          ).rows[0],
        ).n,
      );

    const objectOf = async (artifact: string) => {
      const row = await rowOf(db, "eve_replay_artifacts", artifact);

      return {
        category: String(row?.category),
        key: `${String(row?.storage_bucket)}/${String(row?.storage_path)}`,
      };
    };

    it("review blocking 1: after a Storage call whose outcome is unknown (the client's connection failed while Storage went on deleting), no legal hold is acknowledged on the artifact or its category, at once or after fifteen minutes, nor after a later definite refusal, until a later run removes it again and finalizes it (D-18, AL-2910 under ADR-0241:23: the legal hold is set by a verified operator on an aal2 session)", async () => {
      const artifact = await replayArtifact(db, store);
      const { category, key } = await objectOf(artifact);
      const storage = storageDouble();
      storage.present.add(key);

      const refused = {
        ok: false,
        message: "eve_replay_artifact_deletion_in_progress",
      };

      const startOf = async () =>
        (await rowOf(db, "eve_replay_artifacts", artifact))
          ?.deletion_started_at;

      storage.answer("transport_failure");
      await expect(runArtifacts([artifact], storage)).resolves.toMatchObject({
        claimed: 1,
        expired: 0,
        released: 0,
        failed: 1,
        remaining: true,
      });
      expect(storage.dispatched).toEqual([key]);
      expect(storage.present.has(key)).toBe(true);
      await expect(
        rowOf(db, "eve_replay_artifacts", artifact),
      ).resolves.toMatchObject({
        status: "delete_pending",
      });
      await expect(startOf()).resolves.not.toBeNull();
      await expect(legalHold("artifact", artifact)).resolves.toMatchObject(
        refused,
      );
      await expect(legalHold("category", category)).resolves.toMatchObject(
        refused,
      );

      storage.completeOutstanding();
      expect(storage.present.has(key)).toBe(false);
      await expect(legalHold("artifact", artifact)).resolves.toMatchObject(
        refused,
      );

      await db.query(
        "UPDATE public.eve_replay_artifacts SET deletion_started_at = deletion_started_at - interval '20 minutes' WHERE id = $1",
        [artifact],
      );
      await expect(legalHold("artifact", artifact)).resolves.toMatchObject(
        refused,
      );
      await expect(legalHold("category", category)).resolves.toMatchObject(
        refused,
      );
      await expect(startOf()).resolves.not.toBeNull();

      storage.answer("refused");
      await expect(runArtifacts([artifact], storage)).resolves.toMatchObject({
        claimed: 1,
        released: 0,
        failed: 1,
        remaining: true,
      });
      await expect(startOf()).resolves.not.toBeNull();
      await expect(legalHold("artifact", artifact)).resolves.toMatchObject(
        refused,
      );
      await db.query(
        "UPDATE public.eve_replay_artifacts SET deletion_started_at = deletion_started_at - interval '20 minutes' WHERE id = $1",
        [artifact],
      );
      await expect(legalHold("artifact", artifact)).resolves.toMatchObject(
        refused,
      );
      await expect(activeHolds(store.tenant)).resolves.toBe(0);

      storage.answer("removed");
      await expect(runArtifacts([artifact], storage)).resolves.toMatchObject({
        claimed: 1,
        expired: 1,
        released: 0,
        failed: 0,
      });
      expect(storage.dispatched).toEqual([key, key, key]);
      await expect(
        rowOf(db, "eve_replay_artifacts", artifact),
      ).resolves.toMatchObject({
        status: "expired",
        deletion_started_at: null,
      });
    });

    it("review blocking 1: Storage's definite refusal (403) of a first attempt releases the artifact at once, and a legal hold on it is then acknowledged (D-18, AL-2910 under ADR-0241:23: the legal hold is set by a verified operator on an aal2 session)", async () => {
      const artifact = await replayArtifact(db, store);
      const { key } = await objectOf(artifact);
      const storage = storageDouble();
      storage.present.add(key);
      storage.answer("refused");

      await expect(runArtifacts([artifact], storage)).resolves.toMatchObject({
        claimed: 1,
        released: 1,
        failed: 1,
      });
      expect(storage.present.has(key)).toBe(true);
      await expect(
        rowOf(db, "eve_replay_artifacts", artifact),
      ).resolves.toMatchObject({
        status: "delete_pending",
        deletion_started_at: null,
      });
      const held = await legalHold("artifact", artifact);
      expect(held).toMatchObject({ ok: true });
      const holdId: unknown = expect.any(String);

      expect(held.rows[0]?.r).toMatchObject({ holdId });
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
          await expect(tenantOf(summary)).resolves.toBe(a.tenant);
          expect((await newInitiator(summary, b.profile)).error).toBeNull();
          await expect(tenantOf(summary)).resolves.toBe(a.tenant);

          const expired = await service(
            "SELECT public.expire_eve_run_summary($1) AS res",
            [summary],
          );

          expect(expired.error).toBeNull();
          expect(expired.rows[0]?.res).toMatchObject({
            tenant_id: a.tenant,
            expired: false,
          });
          await expect(
            rowOf(db, "eve_run_summaries", summary),
          ).resolves.toBeDefined();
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
      await expect(tenantOf(moved)).resolves.toBe(b.tenant);
      const cleared = await summaryOf(a.profile);
      expect((await newInitiator(cleared, null)).error).toBeNull();
      await expect(tenantOf(cleared)).resolves.toBe(a.tenant);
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

        return readRow(answer.rows[0]?.res);
      };

      const startIs = async (start: string | null) =>
        readBoolean(
          readRow(
            (
              await db.query(
                "SELECT deletion_started_at IS NOT DISTINCT FROM $2::timestamptz AS same FROM public.eve_replay_artifacts WHERE id = $1",
                [artifact, start],
              )
            ).rows[0],
          ).same,
        );

      const first = await claim(artifact);
      const startTime: unknown = expect.any(String);

      expect(first).toMatchObject({
        tenant_id: a.tenant,
        claimed: true,
        deletion_started_at: startTime,
      });
      const firstStart = String(first.deletion_started_at);
      await expect(startIs(firstStart)).resolves.toBe(true);
      await expect(release(firstStart)).resolves.toMatchObject({
        released: true,
      });
      await expect(startIs(null)).resolves.toBe(true);

      const second = await claim(artifact);
      expect(second).toMatchObject({ claimed: true });
      const secondStart = String(second.deletion_started_at);
      expect(secondStart).not.toBe(firstStart);

      await expect(release(firstStart)).resolves.toMatchObject({
        tenant_id: a.tenant,
        released: false,
      });
      await expect(startIs(secondStart)).resolves.toBe(true);
      await expect(release()).resolves.toMatchObject({ released: false });
      await expect(startIs(secondStart)).resolves.toBe(true);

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
      await expect(startIs(secondStart)).resolves.toBe(true);

      await expect(release(secondStart)).resolves.toMatchObject({
        released: true,
      });
      await expect(
        rowOf(db, "eve_replay_artifacts", artifact),
      ).resolves.toMatchObject({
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

        return readRow(answer.rows[0]?.res);
      };

      const kept = await replayArtifact(db, a);
      await expect(claim(kept)).resolves.toMatchObject({ claimed: true });
      const held = await hold(db, a, "artifact", kept);
      const notPending = await replayArtifact(db, a);
      const other = await replayArtifact(db, a);
      await expect(claim(other)).resolves.toMatchObject({ claimed: true });

      const category = String(
        (await rowOf(db, "eve_replay_artifacts", other))?.category,
      );

      const heldInB = await hold(db, b, "category", category);

      try {
        await expect(finalize(kept)).resolves.toEqual({
          tenant_id: a.tenant,
          artifact_id: kept,
          expired: false,
          held: true,
        });
        await expect(
          rowOf(db, "eve_replay_artifacts", kept),
        ).resolves.toMatchObject({
          status: "delete_pending",
        });
        await expect(finalize(notPending)).resolves.toEqual({
          tenant_id: a.tenant,
          artifact_id: notPending,
          expired: false,
        });
        await expect(finalize(other)).resolves.toEqual({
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
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.eve_notification_channel_configs WHERE tenant_id = $1",
                [a.tenant],
              )
            ).rows[0],
          ).n,
        ),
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
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.eve_notification_records WHERE tenant_id = $1 AND dedupe_key = $2",
                [a.tenant, dedupeFor(seed)],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    });

    it("a lock on B's finding holds up neither A's channel setup nor A's enqueue", async () => {
      const foundA = await finding(db, a);
      const foundB = await finding(db, b);
      const holder = new Client({ connectionString: ADMIN_URL });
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
            new Promise<"waited">((resolve) => {
              setTimeout(() => resolve("waited"), 4000);
            }),
          ]);

          expect({ name, waited: answer === "waited" }).toEqual({
            name,
            waited: false,
          });

          if (answer === "waited") {
            throw new Error("Unexpected wait");
          }

          expect(answer.error).toBeNull();
          expect(answer.rows[0]?.res).toMatchObject({
            tenant_id: a.tenant,
            finding_id: foundA.finding,
          });
        }
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
    });
  },
);
