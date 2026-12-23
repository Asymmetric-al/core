import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  asHumanCommitted,
  asHumanInTx,
  endSessions,
  humanContext,
  laneOperatorCaller,
} from "./eve-human-commands-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  auditEvent,
  dedupeFor,
  envelopeFor,
  finding,
  hold,
  laneAdmin,
  retentionOrg,
  launchManifestCiting,
  lifecycleOf,
  recipient,
  removeRetentionOrgs,
  replayArtifact,
  rowOf,
  runSummary,
  unownedLifecycleCount,
  untilLockWait,
} from "./eve-retention-lane-harness";
import type { DueOptions, LaneOrg } from "./eve-retention-lane-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";

const GUARD = {
  auditEvent: "tenant_guard.expire_eve_audit_event(uuid,uuid)",
  runSummary: "tenant_guard.expire_eve_run_summary(uuid,uuid)",
  claim: "tenant_guard.claim_eve_replay_artifact_expiry(uuid,uuid)",
  release:
    "tenant_guard.release_eve_replay_artifact_deletion(uuid,uuid,timestamptz)",
  finalize: "tenant_guard.finalize_eve_replay_artifact_expiry(uuid,uuid)",
  ensure: "tenant_guard.ensure_eve_notification_channels(uuid,uuid)",
  enqueue:
    "tenant_guard.enqueue_eve_notification_record(uuid,uuid,text,text,uuid,jsonb,text,text,integer)",
};

const WRAPPERS = {
  auditEvent: "public.expire_eve_audit_event(uuid)",
  runSummary: "public.expire_eve_run_summary(uuid)",
  claim: "public.claim_eve_replay_artifact_expiry(uuid)",
  release: "public.release_eve_replay_artifact_deletion(uuid,timestamptz)",
  finalize: "public.finalize_eve_replay_artifact_expiry(uuid)",
  ensure: "public.ensure_eve_notification_channels(uuid)",
  enqueue:
    "public.enqueue_eve_notification_record(uuid,text,text,uuid,jsonb,text,text,integer)",
};

const LISTS = [
  "public.expired_eve_retention_records(integer)",
  "public.expired_eve_replay_artifacts(integer)",
];

const UNOWNED = "public.expire_eve_unowned_retention_records(integer)";

const RETIRED = [
  "public.begin_eve_replay_artifact_deletion(uuid)",
  "public.claim_eve_replay_artifact_expiry(integer)",
  "public.expire_eve_retention_records(integer)",
  "public.finalize_eve_replay_artifact_expiry(uuid[])",
  "public.release_eve_replay_artifact_deletion(uuid)",
  "tenant_guard.release_eve_replay_artifact_deletion(uuid,uuid)",
];

const LANE = [
  ...Object.values(GUARD),
  ...Object.values(WRAPPERS),
  ...LISTS,
  UNOWNED,
];

const expectedText: unknown = expect.any(String);

const RECORD_DETAIL = {
  retentionCategory: expectedText,
  recordCreatedAt: expectedText,
  retentionExpiresAt: expectedText,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the Eve retention run and the notification enqueue are guarded worker lanes anchored on their stored rows (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const strayAudit: string[] = [];
    const straySummaries: string[] = [];
    let a: LaneOrg;
    let b: LaneOrg;

    const service = (sql: string, params: unknown[] = []) =>
      asRole(db, "service_role", sql, params);

    async function sameRefusal(
      sql: string,
      foreign: unknown[],
      missing: unknown[],
    ) {
      const viaForeign = await service(sql, foreign);
      const viaMissing = await service(sql, missing);
      expect(viaForeign.error?.code).toBe("42501");
      expect(viaMissing.error?.code).toBe("42501");
      expect(viaForeign.error?.message).toBe(viaMissing.error?.message);
    }

    async function listed(sql: string): Promise<string[]> {
      const answer = await service(sql);
      expect(answer.error).toBeNull();

      const listedRecords = answer.rows[0]?.res;

      if (!Array.isArray(listedRecords)) {
        throw new TypeError("Expected expired records");
      }

      return listedRecords.map((record: unknown) => readRowId(record));
    }

    beforeAll(async () => {
      await db.connect();
      a = await retentionOrg(db, "Retention A");
      b = await retentionOrg(db, "Retention B");
      orgs.push(a, b);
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

    it("an audit event of B cannot be expired through an anchor of A, which answers for it as for an event that does not exist", async () => {
      const eventB = await auditEvent(db, b.tenant);
      const before = await rowOf(db, "eve_audit_events", eventB);

      await sameRefusal(
        "SELECT tenant_guard.expire_eve_audit_event($1, $2) AS res",
        [a.tenant, eventB],
        [a.tenant, randomUUID()],
      );

      await expect(rowOf(db, "eve_audit_events", eventB)).resolves.toEqual(
        before,
      );
      await expect(lifecycleOf(db, [eventB])).resolves.toEqual([]);
      const unknown = randomUUID();

      const viaWrapper = await service(
        "SELECT public.expire_eve_audit_event($1) AS res",
        [unknown],
      );

      expect(viaWrapper.error).toBeNull();
      expect(viaWrapper.rows[0]?.res).toEqual({
        outcome: "unknown_anchor",
        audit_event_id: unknown,
      });
    });

    it("a run summary of B cannot be expired through an anchor of A, which answers for it as for a summary that does not exist", async () => {
      const summaryB = await runSummary(db, b.profile);
      const before = await rowOf(db, "eve_run_summaries", summaryB);

      await sameRefusal(
        "SELECT tenant_guard.expire_eve_run_summary($1, $2) AS res",
        [a.tenant, summaryB],
        [a.tenant, randomUUID()],
      );

      await expect(rowOf(db, "eve_run_summaries", summaryB)).resolves.toEqual(
        before,
      );
      const unknown = randomUUID();

      const viaWrapper = await service(
        "SELECT public.expire_eve_run_summary($1) AS res",
        [unknown],
      );

      expect(viaWrapper.rows[0]?.res).toEqual({
        outcome: "unknown_anchor",
        run_summary_id: unknown,
      });
    });

    it("N1: when the wait for the hold mutex runs out, an audit event or run summary that is absent or of another organization is refused with 42501 and the message given when the mutex is free, and a row of the entered organization still answers busy", async () => {
      const eventA = await auditEvent(db, a.tenant);
      const eventB = await auditEvent(db, b.tenant);
      const summaryA = await runSummary(db, a.profile);
      const summaryB = await runSummary(db, b.profile);

      const commands = [
        [
          "tenant_guard.expire_eve_audit_event",
          eventA,
          eventB,
          "audit_event_id",
        ],
        [
          "tenant_guard.expire_eve_run_summary",
          summaryA,
          summaryB,
          "run_summary_id",
        ],
      ] as const;

      const held: Record<string, string | undefined> = {};
      const mutex = new Client({ connectionString: ADMIN_URL });
      await mutex.connect();

      try {
        await mutex.query("BEGIN");
        await mutex.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('eve_retention:record_hold_expiry', 0))",
        );

        for (const [fn, own, foreign, key] of commands) {
          const sql = `SELECT ${fn}($1, $2) AS res`;
          await sameRefusal(sql, [a.tenant, foreign], [a.tenant, randomUUID()]);
          held[fn] = (
            await service(sql, [a.tenant, randomUUID()])
          ).error?.message;
          expect((await service(sql, [a.tenant, own])).rows[0]?.res).toEqual({
            tenant_id: a.tenant,
            [key]: own,
            expired: false,
            busy: true,
          });
        }
      } finally {
        await mutex.query("ROLLBACK").catch(() => undefined);
        await mutex.end();
      }

      for (const [fn] of commands) {
        const free = await service(`SELECT ${fn}($1, $2) AS res`, [
          a.tenant,
          randomUUID(),
        ]);

        expect({ fn, code: free.error?.code, message: held[fn] }).toEqual({
          fn,
          code: "42501",
          message: free.error?.message,
        });
      }

      await expect(
        rowOf(db, "eve_audit_events", eventB),
      ).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_run_summaries", summaryB),
      ).resolves.toBeDefined();
      await expect(
        lifecycleOf(db, [eventA, eventB, summaryA, summaryB]),
      ).resolves.toEqual([]);
    });

    it("an artifact of B cannot be claimed, released or finalized through an anchor of A, which answers for it as for an artifact that does not exist", async () => {
      const artifactB = await replayArtifact(db, b);

      const startedB = await replayArtifact(db, b, {
        status: "delete_pending",
        deletionStartedIn: -60,
      });

      const before = await rowOf(db, "eve_replay_artifacts", artifactB);
      const beforeStarted = await rowOf(db, "eve_replay_artifacts", startedB);

      for (const command of ["claim", "release", "finalize"] as const) {
        const fn = GUARD[command].split("(")[0];

        const start =
          command === "release" ? [beforeStarted?.deletion_started_at] : [];

        await sameRefusal(
          `SELECT ${fn}($1, $2${start.length ? ", $3::timestamptz" : ""}) AS res`,
          [a.tenant, command === "claim" ? artifactB : startedB, ...start],
          [a.tenant, randomUUID(), ...start],
        );
        const unknown = randomUUID();

        const viaWrapper = await service(
          `SELECT ${WRAPPERS[command].split("(")[0]}($1) AS res`,
          [unknown],
        );

        expect({ command, res: viaWrapper.rows[0]?.res }).toEqual({
          command,
          res: { outcome: "unknown_anchor", artifact_id: unknown },
        });
      }

      await expect(
        rowOf(db, "eve_replay_artifacts", artifactB),
      ).resolves.toEqual(before);
      await expect(
        rowOf(db, "eve_replay_artifacts", startedB),
      ).resolves.toEqual(beforeStarted);
      await expect(lifecycleOf(db, [artifactB, startedB])).resolves.toEqual([]);
    });

    it("a hold of B protects B's audit events and run summaries and not A's, and each expired record leaves one content-free lifecycle row in its own organization", async () => {
      const eventA = await auditEvent(db, a.tenant);
      const eventB = await auditEvent(db, b.tenant);
      const heldEventA = await auditEvent(db, a.tenant);
      const summaryA = await runSummary(db, a.profile);
      const summaryB = await runSummary(db, b.profile);
      const notYet = await auditEvent(db, a.tenant, { expiresIn: 86_400 });
      await hold(db, b, "category", "audit_record");
      await hold(db, b, "run_summary", summaryB);
      await hold(db, a, "audit_event", heldEventA);
      await hold(db, b, "audit_event", eventA);

      const due = await listed(
        "SELECT public.expired_eve_retention_records(2000) AS res",
      );

      expect(due).toEqual(expect.arrayContaining([eventA, summaryA]));

      for (const id of [eventB, summaryB, heldEventA, notYet]) {
        expect(due).not.toContain(id);
      }

      const expire = async (kind: "audit_event" | "run_summary", id: string) =>
        (
          await service(
            kind === "audit_event"
              ? "SELECT public.expire_eve_audit_event($1) AS res"
              : "SELECT public.expire_eve_run_summary($1) AS res",
            [id],
          )
        ).rows[0]?.res;

      await expect(expire("audit_event", eventA)).resolves.toMatchObject({
        tenant_id: a.tenant,
        audit_event_id: eventA,
        expired: true,
      });
      await expect(expire("audit_event", eventB)).resolves.toMatchObject({
        tenant_id: b.tenant,
        expired: false,
      });
      await expect(expire("audit_event", heldEventA)).resolves.toMatchObject({
        tenant_id: a.tenant,
        expired: false,
      });
      await expect(expire("audit_event", notYet)).resolves.toMatchObject({
        expired: false,
      });
      await expect(expire("run_summary", summaryA)).resolves.toMatchObject({
        tenant_id: a.tenant,
        run_summary_id: summaryA,
        expired: true,
      });
      await expect(expire("run_summary", summaryB)).resolves.toMatchObject({
        tenant_id: b.tenant,
        expired: false,
      });

      await expect(
        rowOf(db, "eve_audit_events", eventA),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_run_summaries", summaryA),
      ).resolves.toBeUndefined();

      for (const [table, id] of [
        ["eve_audit_events", eventB],
        ["eve_audit_events", heldEventA],
        ["eve_audit_events", notYet],
        ["eve_run_summaries", summaryB],
      ] as const) {
        await expect(rowOf(db, table, id)).resolves.toBeDefined();
      }

      const rows = await lifecycleOf(db, [
        eventA,
        eventB,
        heldEventA,
        notYet,
        summaryA,
        summaryB,
      ]);

      expect(rows).toEqual(
        [
          { id: eventA, type: "audit_event", category: "audit_record" },
          { id: summaryA, type: "run_summary", category: "run_summary" },
        ]
          .sort((x, y) => x.id.localeCompare(y.id))
          .map(({ id, type, category }) => ({
            tenant_id: a.tenant,
            actor_profile_id: null,
            action: "records.expired",
            target_type: type,
            target_id: id,
            detail: { ...RECORD_DETAIL, retentionCategory: category },
          })),
      );
    });

    it("a hold of B protects B's artifacts and not A's; A's artifact is claimed and finalized with its two lifecycle rows in A, and a release puts a claimed artifact back", async () => {
      const artifactA = await replayArtifact(db, a);
      const artifactB = await replayArtifact(db, b);
      const heldA = await replayArtifact(db, a);
      const releasedA = await replayArtifact(db, a);

      const startedRecently = await replayArtifact(db, a, {
        status: "delete_pending",
        deletionStartedIn: -60,
      });

      await hold(db, b, "category", "replay_artifact");
      await hold(db, a, "artifact", heldA);

      const due = await listed(
        "SELECT public.expired_eve_replay_artifacts(500) AS res",
      );

      expect(due).toEqual(expect.arrayContaining([artifactA, releasedA]));

      for (const id of [artifactB, heldA, startedRecently]) {
        expect(due).not.toContain(id);
      }

      const claim = async (id: string) =>
        (
          await service(
            "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
            [id],
          )
        ).rows[0]?.res;

      const claimedA = await claim(artifactA);
      expect(claimedA).toMatchObject({
        tenant_id: a.tenant,
        artifact_id: artifactA,
        claimed: true,
        storage_bucket: "eve-replay-artifacts",
        storage_path: `${a.tenant}/${a.profile}/${artifactA}.json`,
      });
      await expect(claim(artifactB)).resolves.toMatchObject({
        tenant_id: b.tenant,
        claimed: false,
      });
      await expect(claim(heldA)).resolves.toMatchObject({ claimed: false });
      await expect(claim(startedRecently)).resolves.toMatchObject({
        claimed: false,
      });
      await expect(claim(artifactA)).resolves.toMatchObject({ claimed: false });

      const finalized = await service(
        "SELECT public.finalize_eve_replay_artifact_expiry($1) AS res",
        [artifactA],
      );

      expect(finalized.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        artifact_id: artifactA,
        expired: true,
      });

      const expiredArtifact = await rowOf(
        db,
        "eve_replay_artifacts",
        artifactA,
      );

      expect(expiredArtifact).toMatchObject({
        status: "expired",
        deletion_started_at: null,
      });
      expect(expiredArtifact).toHaveProperty(
        "storage_deleted_at",
        expect.any(String),
      );

      const claimedReleased = await claim(releasedA);
      expect(claimedReleased).toMatchObject({ claimed: true });

      const released = await service(
        "SELECT public.release_eve_replay_artifact_deletion($1, $2::timestamptz) AS res",
        [releasedA, readRow(claimedReleased).deletion_started_at],
      );

      expect(released.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        artifact_id: releasedA,
        released: true,
      });
      await expect(
        rowOf(db, "eve_replay_artifacts", releasedA),
      ).resolves.toMatchObject({
        status: "delete_pending",
        deletion_started_at: null,
      });

      for (const id of [artifactB, heldA]) {
        await expect(
          rowOf(db, "eve_replay_artifacts", id),
        ).resolves.toMatchObject({
          status: "available",
          deletion_started_at: null,
        });
      }

      await expect(
        lifecycleOf(db, [artifactA, artifactB, heldA]),
      ).resolves.toEqual([
        {
          tenant_id: a.tenant,
          actor_profile_id: a.profile,
          action: "artifact.expiry_claimed",
          target_type: "artifact",
          target_id: artifactA,
          detail: { status: "delete_pending" },
        },
        {
          tenant_id: a.tenant,
          actor_profile_id: a.profile,
          action: "artifact.expired",
          target_type: "artifact",
          target_id: artifactA,
          detail: {},
        },
      ]);
    });

    it("a finalize after a hold was set leaves the artifact unexpired", async () => {
      const artifact = await replayArtifact(db, a);

      const claimed = await service(
        "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
        [artifact],
      );

      expect(claimed.rows[0]?.res).toMatchObject({ claimed: true });
      await hold(db, a, "category", "replay_artifact");

      try {
        const finalized = await service(
          "SELECT public.finalize_eve_replay_artifact_expiry($1) AS res",
          [artifact],
        );

        expect(finalized.rows[0]?.res).toMatchObject({ expired: false });
        await expect(
          rowOf(db, "eve_replay_artifacts", artifact),
        ).resolves.toMatchObject({ status: "delete_pending" });
      } finally {
        await db.query(
          "DELETE FROM public.eve_retention_holds WHERE tenant_id = $1 AND scope_type = 'category' AND target_id = 'replay_artifact'",
          [a.tenant],
        );
      }
    });

    it("a run summary carries its initiator's organization, has none without an initiator, and keeps its organization and its hold when its initiator's login is deleted", async () => {
      const summaryA = await runSummary(db, a.profile);
      const orphan = await runSummary(db, null);
      straySummaries.push(orphan);
      await expect(
        rowOf(db, "eve_run_summaries", summaryA),
      ).resolves.toMatchObject({
        tenant_id: a.tenant,
      });
      await expect(
        rowOf(db, "eve_run_summaries", orphan),
      ).resolves.toMatchObject({
        tenant_id: null,
      });

      await db.query(
        "UPDATE public.eve_run_summaries SET initiated_by_profile_id = $2 WHERE id = $1",
        [summaryA, b.profile],
      );
      await expect(
        rowOf(db, "eve_run_summaries", summaryA),
      ).resolves.toMatchObject({
        tenant_id: b.tenant,
      });

      const leaver = randomUUID();
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [leaver]);
      await db.query(
        "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
        [leaver, a.tenant],
      );
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'donor', true)`,
        [leaver, a.tenant],
      );
      const held = await runSummary(db, leaver);
      straySummaries.push(held);
      await hold(db, a, "run_summary", held);
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        leaver,
      ]);
      await db.query("DELETE FROM auth.users WHERE id = $1", [leaver]);

      await expect(rowOf(db, "eve_run_summaries", held)).resolves.toMatchObject(
        {
          initiated_by_profile_id: null,
          tenant_id: a.tenant,
        },
      );
      await expect(
        listed("SELECT public.expired_eve_retention_records(2000) AS res"),
      ).resolves.not.toContain(held);

      const answer = await service(
        "SELECT public.expire_eve_run_summary($1) AS res",
        [held],
      );

      expect(answer.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        expired: false,
      });
      await expect(rowOf(db, "eve_run_summaries", held)).resolves.toBeDefined();
    });

    it("N4: a hold on a run summary is set through the summary's own organization: a summary whose initiator's login is deleted can still be held, and a summary of B named by A's administrator is refused as missing (D-18, AL-2910 under ADR-0241:23: the administrator who sets the hold is a verified operator on an aal2 session)", async () => {
      const admin = await laneAdmin(db, a, "SummaryHold");
      const leaver = randomUUID();
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [leaver]);
      await db.query(
        "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
        [leaver, a.tenant],
      );
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'donor', true)`,
        [leaver, a.tenant],
      );
      const orphaned = await runSummary(db, leaver);
      straySummaries.push(orphaned);
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        leaver,
      ]);
      await db.query("DELETE FROM auth.users WHERE id = $1", [leaver]);
      const ofB = await runSummary(db, b.profile);
      const who = await laneOperatorCaller(db, a.tenant, admin.profile);
      const ctx = await humanContext(db, who);

      const setHold = (target: string) =>
        asHumanCommitted(
          db,
          ctx,
          `SELECT public.set_eve_retention_hold('legal', 'run_summary', $1,
             'Kept for review') AS r`,
          [target],
        );

      try {
        const set = await setHold(orphaned);

        await expect(
          rowOf(
            db,
            "eve_retention_holds",
            readText(readCommand(set.rows[0]).holdId),
          ),
        ).resolves.toMatchObject({
          tenant_id: a.tenant,
          scope_type: "run_summary",
          target_id: orphaned,
          status: "active",
        });
        await expect(setHold(ofB)).rejects.toMatchObject({
          message: "missing_eve_run_summary",
        });
      } finally {
        await endSessions(db, who);
      }
    });

    it("an operator's expiry removes a due audit event and a due run summary, whatever another organization holds, and keeps those not yet due or under a hold of their own or of their category", async () => {
      const org = await retentionOrg(db, "Operator expiry");
      orgs.push(org);
      const admin = await laneAdmin(db, org, "OperatorExpiry");
      const who = await laneOperatorCaller(db, org.tenant, admin.profile);
      const ctx = await humanContext(db, who);

      try {
        for (const { scope, category, table, create } of [
          {
            scope: "audit_event",
            category: "audit_record",
            table: "eve_audit_events",
            create: (due?: DueOptions) => auditEvent(db, org.tenant, due),
          },
          {
            scope: "run_summary",
            category: "run_summary",
            table: "eve_run_summaries",
            create: (due?: DueOptions) => runSummary(db, org.profile, due),
          },
        ] as const) {
          const expired = async (id: string) =>
            readCommand(
              (
                await asHumanCommitted(
                  db,
                  ctx,
                  `SELECT public.platform_eve_retention_expire_${scope}($1) AS r`,
                  [id],
                )
              ).rows[0],
            ).expired;

          const free = await create();
          const held = await create();
          const heldByCategory = await create();
          const notDue = await create({ expiresIn: 86_400 });
          await hold(db, org, scope, held);
          await hold(db, b, scope, free);

          await expect(expired(free), scope).resolves.toBe(true);
          await expect(rowOf(db, table, free)).resolves.toBeUndefined();
          await expect(expired(held), scope).resolves.toBe(false);
          await expect(expired(notDue), scope).resolves.toBe(false);

          await hold(db, org, "category", category);
          await expect(expired(heldByCategory), category).resolves.toBe(false);

          for (const id of [held, notDue, heldByCategory]) {
            await expect(rowOf(db, table, id), scope).resolves.toBeDefined();
          }
        }
      } finally {
        await endSessions(db, who);
      }
    });

    it("records with no organization expire through the unowned step only, which writes no lifecycle row and leaves every record of an organization alone", async () => {
      const lonelyEvent = await auditEvent(db, null);
      const lonelySummary = await runSummary(db, null);
      const lateEvent = await auditEvent(db, null, { expiresIn: 86_400 });
      strayAudit.push(lonelyEvent, lateEvent);
      straySummaries.push(lonelySummary);
      const ownedEvent = await auditEvent(db, a.tenant);
      const unowned = await unownedLifecycleCount(db);

      const due = await listed(
        "SELECT public.expired_eve_retention_records(2000) AS res",
      );

      expect(due).not.toContain(lonelyEvent);
      expect(due).not.toContain(lonelySummary);

      const answer = await service(
        "SELECT public.expire_eve_unowned_retention_records(2000) AS res",
      );

      expect(answer.error).toBeNull();

      const counts = readRow(answer.rows[0]?.res);

      expect(Object.keys(counts).sort()).toEqual([
        "auditEvents",
        "referenced",
        "runSummaries",
      ]);
      expect(counts.auditEvents).toBeGreaterThanOrEqual(1);
      expect(counts.runSummaries).toBeGreaterThanOrEqual(1);

      await expect(
        rowOf(db, "eve_audit_events", lonelyEvent),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_run_summaries", lonelySummary),
      ).resolves.toBeUndefined();
      await expect(
        rowOf(db, "eve_audit_events", lateEvent),
      ).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_audit_events", ownedEvent),
      ).resolves.toBeDefined();
      await expect(unownedLifecycleCount(db)).resolves.toBe(unowned);
      await expect(
        lifecycleOf(db, [lonelyEvent, lonelySummary, ownedEvent]),
      ).resolves.toEqual([]);
    });

    it("an audit event a launch row still cites answers as referenced and stays, and the next record of its organization still expires", async () => {
      const cited = await auditEvent(db, a.tenant);
      await launchManifestCiting(db, a, cited);
      const next = await auditEvent(db, a.tenant);

      const answer = await service(
        "SELECT public.expire_eve_audit_event($1) AS res",
        [cited],
      );

      expect(answer.error).toBeNull();
      expect(answer.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        audit_event_id: cited,
        expired: false,
        referenced: true,
      });
      await expect(rowOf(db, "eve_audit_events", cited)).resolves.toBeDefined();
      await expect(lifecycleOf(db, [cited])).resolves.toEqual([]);

      const after = await service(
        "SELECT public.expire_eve_audit_event($1) AS res",
        [next],
      );

      expect(after.rows[0]?.res).toMatchObject({ expired: true });
    });

    it("N2: an audit event that a launch manifest, review or record still cites is not listed, so cited events never fill a page, and the next due event of their organization is listed", async () => {
      const o = await retentionOrg(db, "Cited page");
      orgs.push(o);
      const byManifest = await auditEvent(db, o.tenant);
      const manifest = await launchManifestCiting(db, o, byManifest);
      const byReview = await auditEvent(db, o.tenant);
      const byActivation = await auditEvent(db, o.tenant);
      const byClose = await auditEvent(db, o.tenant);
      await db.query(
        `INSERT INTO public.eve_launch_reviews
           (tenant_id, manifest_id, reviewer_profile_id, reviewer_role, decision, summary, audit_id)
         VALUES ($1, $2, $3, 'release', 'approved', 'Retention lane fixture.', $4)`,
        [o.tenant, manifest, o.profile, byReview],
      );
      await db.query(
        `INSERT INTO public.eve_launch_records
           (tenant_id, manifest_id, status, activated_by_profile_id, activation_audit_id,
            activated_at, canary_deadline, close_audit_id, closed_at)
         VALUES ($1, $2, 'completed', $3, $4, now() - interval '1 hour',
            now() - interval '50 minutes', $5, now() - interval '40 minutes')`,
        [o.tenant, manifest, o.profile, byActivation, byClose],
      );
      const next = await auditEvent(db, o.tenant, { expiresIn: -3600 });

      const ids = await listed(
        "SELECT public.expired_eve_retention_records(2000) AS res",
      );

      expect(ids).toContain(next);

      for (const id of [byManifest, byReview, byActivation, byClose]) {
        expect({ id, listed: ids.includes(id) }).toEqual({ id, listed: false });
      }
    });

    it("no step of the run writes a lifecycle row without an organization", async () => {
      const event = await auditEvent(db, a.tenant);
      const summary = await runSummary(db, b.profile);
      const artifact = await replayArtifact(db, a);
      const unowned = await unownedLifecycleCount(db);

      await service("SELECT public.expire_eve_audit_event($1) AS res", [event]);
      await service("SELECT public.expire_eve_run_summary($1) AS res", [
        summary,
      ]);
      await service(
        "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
        [artifact],
      );
      await service(
        "SELECT public.finalize_eve_replay_artifact_expiry($1) AS res",
        [artifact],
      );
      await service(
        "SELECT public.expire_eve_unowned_retention_records(10) AS res",
      );

      await expect(unownedLifecycleCount(db)).resolves.toBe(unowned);
      const rows = await lifecycleOf(db, [event, summary, artifact]);

      const owner = new Map([
        [event, a.tenant],
        [summary, b.tenant],
        [artifact, a.tenant],
      ]);

      expect(rows).toHaveLength(4);

      for (const row of rows) {
        expect({ target: row.target_id, tenant: row.tenant_id }).toEqual({
          target: row.target_id,
          tenant: owner.get(String(row.target_id)),
        });
      }
    });

    it("the enqueue creates a record only in its finding's organization, for a recipient of that organization, and takes no organization from its caller", async () => {
      const foundA = await finding(db, a);
      const foundB = await finding(db, b);
      await recipient(db, a);
      await recipient(db, b);

      const enqueue = (
        findingId: string,
        channel: "email" | "discord",
        recipientId: string | null,
        seed: string,
      ) =>
        service(
          `SELECT public.enqueue_eve_notification_record($1, $2, $3, $4, $5::jsonb, $6, $7, 21600) AS res`,
          [
            findingId,
            channel,
            channel === "email"
              ? `platform-owner:${recipientId}`
              : "discord:ops-primary",
            recipientId,
            JSON.stringify(envelopeFor(findingId)),
            dedupeFor(seed),
            `eve-notification/${dedupeFor(seed)}`,
          ],
        );

      const ensured = await service(
        "SELECT public.ensure_eve_notification_channels($1) AS res",
        [foundA.finding],
      );

      expect(ensured.error).toBeNull();
      expect(ensured.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        finding_id: foundA.finding,
      });

      const policyVersion = Number(
        readRow(
          (
            await db.query(
              "SELECT policy_version FROM public.eve_engineering_findings WHERE id = $1",
              [foundA.finding],
            )
          ).rows[0],
        ).policy_version,
      );

      const channelRows = (
        await db.query(
          `SELECT tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
                  destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
                  policy_version::int AS policy_version
             FROM public.eve_notification_channel_configs
            WHERE tenant_id = ANY($1::uuid[]) ORDER BY channel`,
          [[a.tenant, b.tenant]],
        )
      ).rows;

      expect(channelRows).toEqual(
        [
          ["discord", "high", "discord:ops-primary", 3600],
          ["email", "medium", "platform-owners", 21_600],
        ].map(([channel, severity, destination, window]) => ({
          tenant_id: a.tenant,
          channel,
          enabled: false,
          paused: true,
          minimum_severity: severity,
          rich_detail_enabled: false,
          destination_key: destination,
          dedupe_window_seconds: window,
          max_attempts: 3,
          retry_base_seconds: 60,
          policy_version: policyVersion,
        })),
      );
      await db.query(
        "UPDATE public.eve_notification_channel_configs SET paused = false WHERE tenant_id = $1 AND channel = 'discord'",
        [a.tenant],
      );
      expect(
        (
          await service(
            "SELECT public.ensure_eve_notification_channels($1) AS res",
            [foundA.finding],
          )
        ).error,
      ).toBeNull();
      expect(
        readRow(
          (
            await db.query(
              "SELECT paused FROM public.eve_notification_channel_configs WHERE tenant_id = $1 AND channel = 'discord'",
              [a.tenant],
            )
          ).rows[0],
        ).paused,
      ).toBe(false);

      const seed = randomUUID();
      const first = await enqueue(foundA.finding, "discord", null, seed);
      expect(first.error).toBeNull();

      const created = readRow(first.rows[0]?.res);

      expect(created).toMatchObject({
        tenant_id: a.tenant,
        finding_id: foundA.finding,
        created: true,
      });
      await expect(
        rowOf(
          db,
          "eve_notification_records",
          readText(created.notification_id),
        ),
      ).resolves.toMatchObject({
        tenant_id: a.tenant,
        finding_id: foundA.finding,
        status: "pending",
      });

      const deadline = Number(
        readRow(
          (
            await db.query(
              "SELECT extract(epoch FROM delivery_expires_at - clock_timestamp()) AS s FROM public.eve_notification_records WHERE id = $1",
              [created.notification_id],
            )
          ).rows[0],
        ).s,
      );

      expect(deadline).toBeGreaterThan(21_500);
      expect(deadline).toBeLessThanOrEqual(21_600);

      for (const seconds of [0, 86_401]) {
        const refused = await service(
          `SELECT public.enqueue_eve_notification_record($1, 'discord', 'discord:ops-primary', NULL, $2::jsonb, $3, $4, ${seconds}) AS res`,
          [
            foundA.finding,
            JSON.stringify(envelopeFor(foundA.finding)),
            dedupeFor(`bounds-${seconds}`),
            `eve-notification/${dedupeFor(`bounds-${seconds}`)}`,
          ],
        );

        expect({ seconds, code: refused.error?.code }).toEqual({
          seconds,
          code: "22023",
        });
      }

      const again = await enqueue(foundA.finding, "discord", null, seed);
      expect(again.rows[0]?.res).toMatchObject({
        created: false,
        notification_id: created.notification_id,
      });

      const recordsOf = async (tenant: string) =>
        Number(
          readRow(
            (
              await db.query(
                "SELECT count(*) AS n FROM public.eve_notification_records WHERE tenant_id = $1",
                [tenant],
              )
            ).rows[0],
          ).n,
        );

      const inB = await recordsOf(b.tenant);

      const foreignRecipient = await enqueue(
        foundA.finding,
        "email",
        b.profile,
        randomUUID(),
      );

      expect(foreignRecipient.error?.code).toBe("42501");
      await expect(recordsOf(b.tenant)).resolves.toBe(inB);

      const ownRecipient = await enqueue(
        foundA.finding,
        "email",
        a.profile,
        randomUUID(),
      );

      expect(ownRecipient.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        created: true,
      });

      const unknown = randomUUID();
      const viaUnknown = await enqueue(unknown, "discord", null, randomUUID());
      expect(viaUnknown.rows[0]?.res).toEqual({
        outcome: "unknown_anchor",
        finding_id: unknown,
      });

      await sameRefusal(
        "SELECT tenant_guard.enqueue_eve_notification_record($1, $2, 'discord', 'discord:ops-primary', NULL, $3::jsonb, $4, $5, 21600) AS res",
        [
          a.tenant,
          foundB.finding,
          JSON.stringify(envelopeFor(foundB.finding)),
          dedupeFor("foreign"),
          "eve-notification/foreign",
        ],
        [
          a.tenant,
          randomUUID(),
          JSON.stringify(envelopeFor(foundB.finding)),
          dedupeFor("foreign"),
          "eve-notification/foreign",
        ],
      );
      await expect(recordsOf(b.tenant)).resolves.toBe(inB);

      const direct = await service(
        `INSERT INTO public.eve_notification_records
           (id, tenant_id, channel, destination_class, safe_envelope, dedupe_key,
            idempotency_key, delivery_expires_at, retention_category, retention_expires_at)
         VALUES ($1, $2, 'discord', 'discord:ops-primary', $3::jsonb, $4, $5,
            now() + interval '6 hours', 'notification_record', now() + interval '180 days')`,
        [
          randomUUID(),
          b.tenant,
          JSON.stringify(envelopeFor(foundB.finding)),
          dedupeFor("direct"),
          "eve-notification/direct",
        ],
      );

      expect(direct.error?.code).toBe("42501");
    });

    it("N11: the channel defaults are written only through a finding of the entered organization: a finding of another organization is refused exactly as one that does not exist and nothing is written there, and the wrapper answers a finding that does not exist unknown_anchor", async () => {
      const c = await retentionOrg(db, "Retention channels");
      orgs.push(c);
      const foundC = await finding(db, c);

      const channelsOf = async (tenant: string) =>
        Number(
          readRow(
            (
              await db.query(
                "SELECT count(*) AS n FROM public.eve_notification_channel_configs WHERE tenant_id = $1",
                [tenant],
              )
            ).rows[0],
          ).n,
        );

      await sameRefusal(
        "SELECT tenant_guard.ensure_eve_notification_channels($1, $2) AS res",
        [a.tenant, foundC.finding],
        [a.tenant, randomUUID()],
      );

      await expect(channelsOf(c.tenant)).resolves.toBe(0);
      const unknown = randomUUID();

      const viaWrapper = await service(
        "SELECT public.ensure_eve_notification_channels($1) AS res",
        [unknown],
      );

      expect(viaWrapper.error).toBeNull();
      expect(viaWrapper.rows[0]?.res).toEqual({
        outcome: "unknown_anchor",
        finding_id: unknown,
      });
      await expect(channelsOf(c.tenant)).resolves.toBe(0);
    });

    it("a summary's organization is derived and never a caller's choice: an insert that names another organization and an update of the organization alone keep the initiator's; an organization that still has summaries cannot be deleted: its tenant key refuses it, and the trigger neither stops that nor puts an organization back", async () => {
      const named = randomUUID();
      straySummaries.push(named);
      await db.query(
        `INSERT INTO public.eve_run_summaries
           (id, action, governance_decision, decision_reason, status,
            initiated_by_profile_id, tenant_id)
         VALUES ($1, 'retention_lane.fixture', 'allowed', 'governance_allowed', 'completed', $2, $3)`,
        [named, a.profile, b.tenant],
      );
      await expect(
        rowOf(db, "eve_run_summaries", named),
      ).resolves.toMatchObject({
        tenant_id: a.tenant,
      });

      for (const tenant of [b.tenant, null]) {
        await db.query(
          "UPDATE public.eve_run_summaries SET tenant_id = $2 WHERE id = $1",
          [named, tenant],
        );
        await expect(
          rowOf(db, "eve_run_summaries", named),
        ).resolves.toMatchObject({
          tenant_id: a.tenant,
        });
      }

      const gone = await retentionOrg(db, "Retention gone");
      orgs.push(gone);
      const goneSummary = await runSummary(db, gone.profile);
      straySummaries.push(goneSummary);
      await expect(
        rowOf(db, "eve_run_summaries", goneSummary),
      ).resolves.toMatchObject({
        tenant_id: gone.tenant,
      });
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        gone.profile,
      ]);
      await db.query("DELETE FROM auth.users WHERE id = $1", [gone.profile]);
      await expect(
        rowOf(db, "eve_run_summaries", goneSummary),
      ).resolves.toMatchObject({
        initiated_by_profile_id: null,
        tenant_id: gone.tenant,
      });

      const refused = await db
        .query("DELETE FROM public.tenants WHERE id = $1", [gone.tenant])
        .then(() => null)
        .catch((error: unknown) => error);

      expect(refused).toMatchObject({
        code: "23503",
        constraint: "eve_run_summaries_tenant_id_fkey",
      });
      await expect(
        rowOf(db, "eve_run_summaries", goneSummary),
      ).resolves.toMatchObject({
        tenant_id: gone.tenant,
      });
      await db.query("DELETE FROM public.eve_run_summaries WHERE id = $1", [
        goneSummary,
      ]);
      await db.query("DELETE FROM public.tenants WHERE id = $1", [gone.tenant]);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.tenants WHERE id = $1",
                [gone.tenant],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);

      const multiOrg = await retentionOrg(db, "Retention multi-membership");
      orgs.push(multiOrg);
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
         VALUES ($1, $2, 'staff', 'finance', true, true)`,
        [a.profile, b.tenant],
      );

      try {
        const chosenB = randomUUID();
        straySummaries.push(chosenB);
        await db.query(
          `INSERT INTO public.eve_run_summaries
             (id, action, governance_decision, decision_reason, status,
              initiated_by_profile_id, tenant_id)
           VALUES ($1, 'retention_lane.multi_member_b', 'allowed', 'governance_allowed', 'completed', $2, $3)`,
          [chosenB, a.profile, b.tenant],
        );
        await expect(
          rowOf(db, "eve_run_summaries", chosenB),
        ).resolves.toMatchObject({
          tenant_id: b.tenant,
        });

        const unauthorizedC = randomUUID();
        straySummaries.push(unauthorizedC);
        await db.query(
          `INSERT INTO public.eve_run_summaries
             (id, action, governance_decision, decision_reason, status,
              initiated_by_profile_id, tenant_id)
           VALUES ($1, 'retention_lane.multi_member_unauth', 'allowed', 'governance_allowed', 'completed', $2, $3)`,
          [unauthorizedC, a.profile, multiOrg.tenant],
        );

        const derivedUnauth = await rowOf(
          db,
          "eve_run_summaries",
          unauthorizedC,
        );

        expect([a.tenant, b.tenant]).toContain(derivedUnauth?.tenant_id);
        expect(derivedUnauth?.tenant_id).not.toBe(multiOrg.tenant);
      } finally {
        await db.query(
          "DELETE FROM authz.memberships WHERE user_id = $1 AND tenant_id = $2",
          [a.profile, b.tenant],
        );
      }
    });

    it("the unowned step leaves a row that something still cites, counted as referenced, never waits on a row another transaction holds, and never deletes a row that has an organization when it deletes", async () => {
      const cited = await auditEvent(db, null);
      strayAudit.push(cited);
      await launchManifestCiting(db, a, cited);
      const gaining = await runSummary(db, null);
      straySummaries.push(gaining);
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        await holder.query("BEGIN");
        await holder.query(
          "UPDATE public.eve_run_summaries SET initiated_by_profile_id = $2 WHERE id = $1",
          [gaining, a.profile],
        );

        const answer = await Promise.race([
          service(
            "SELECT public.expire_eve_unowned_retention_records(2000) AS res",
          ),
          new Promise<"waited">((resolve) => {
            setTimeout(() => resolve("waited"), 4000);
          }),
        ]);

        expect(answer).not.toBe("waited");

        if (answer === "waited") {
          throw new Error("Unowned expiry waited");
        }

        const counts = readRow(answer.rows[0]?.res);

        expect(counts.referenced).toBeGreaterThanOrEqual(1);
        await holder.query("COMMIT");
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }

      await expect(rowOf(db, "eve_audit_events", cited)).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_run_summaries", gaining),
      ).resolves.toMatchObject({
        tenant_id: a.tenant,
      });
    });

    it("N11: a due run summary of no organization that another transaction has since given one, committed, is left by the unowned step and listed by its organization's record step", async () => {
      const gained = await runSummary(db, null);
      straySummaries.push(gained);
      const owner = new Client({ connectionString: ADMIN_URL });
      await owner.connect();

      try {
        await owner.query("BEGIN");
        await owner.query(
          "UPDATE public.eve_run_summaries SET initiated_by_profile_id = $2 WHERE id = $1",
          [gained, a.profile],
        );
        await owner.query("COMMIT");
      } finally {
        await owner.end();
      }

      const answer = await service(
        "SELECT public.expire_eve_unowned_retention_records(2000) AS res",
      );

      expect(answer.error).toBeNull();
      await expect(
        rowOf(db, "eve_run_summaries", gained),
      ).resolves.toMatchObject({
        tenant_id: a.tenant,
      });
      await expect(
        listed("SELECT public.expired_eve_retention_records(2000) AS res"),
      ).resolves.toContain(gained);
    });

    it("the record list and the artifact list take each organization's oldest first, then each one's second, so one organization's backlog cannot hold up another's", async () => {
      const c = await retentionOrg(db, "Retention backlog");
      const d = await retentionOrg(db, "Retention waiting");
      orgs.push(c, d);

      const olderC: [string, string] = [
        await auditEvent(db, c.tenant, { expiresIn: -30 * 86_400 }),
        await auditEvent(db, c.tenant, { expiresIn: -29 * 86_400 }),
      ];

      const newerD = await auditEvent(db, d.tenant, { expiresIn: -60 });

      const records = await listed(
        "SELECT public.expired_eve_retention_records(2000) AS res",
      );

      expect(records).toEqual(expect.arrayContaining([...olderC, newerD]));
      expect(records.indexOf(olderC[0])).toBeLessThan(
        records.indexOf(olderC[1]),
      );
      expect(records.indexOf(newerD)).toBeLessThan(records.indexOf(olderC[1]));

      const olderArtifacts: [string, string] = [
        await replayArtifact(db, c, { expiresIn: -30 * 86_400 }),
        await replayArtifact(db, c, { expiresIn: -29 * 86_400 }),
      ];

      const newerArtifact = await replayArtifact(db, d, { expiresIn: -60 });

      const artifacts = await listed(
        "SELECT public.expired_eve_replay_artifacts(500) AS res",
      );

      expect(artifacts).toEqual(
        expect.arrayContaining([...olderArtifacts, newerArtifact]),
      );
      expect(artifacts.indexOf(newerArtifact)).toBeLessThan(
        artifacts.indexOf(olderArtifacts[1]),
      );
    });

    it("an expiry never waits on a row another transaction holds: an audit event, a run summary and an artifact held elsewhere answer busy at once and stay as they were", async () => {
      const event = await auditEvent(db, a.tenant);
      const summary = await runSummary(db, a.profile);
      const artifact = await replayArtifact(db, a);
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.eve_audit_events WHERE id = $1 FOR UPDATE",
          [event],
        );
        await holder.query(
          "SELECT 1 FROM public.eve_run_summaries WHERE id = $1 FOR UPDATE",
          [summary],
        );
        await holder.query(
          "SELECT 1 FROM public.eve_replay_artifacts WHERE id = $1 FOR UPDATE",
          [artifact],
        );

        for (const [sql, id, busy] of [
          [
            "SELECT public.expire_eve_audit_event($1) AS res",
            event,
            { expired: false, busy: true },
          ],
          [
            "SELECT public.expire_eve_run_summary($1) AS res",
            summary,
            { expired: false, busy: true },
          ],
          [
            "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
            artifact,
            { claimed: false, busy: true },
          ],
        ] as const) {
          const answer = await Promise.race([
            service(sql, [id]),
            new Promise<"waited">((resolve) => {
              setTimeout(() => resolve("waited"), 4000);
            }),
          ]);

          expect({ sql, waited: answer === "waited" }).toEqual({
            sql,
            waited: false,
          });
          expect(
            answer === "waited" ? answer : answer.rows[0]?.res,
          ).toMatchObject({ tenant_id: a.tenant, ...busy });
        }
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }

      await expect(rowOf(db, "eve_audit_events", event)).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_run_summaries", summary),
      ).resolves.toBeDefined();
      await expect(
        rowOf(db, "eve_replay_artifacts", artifact),
      ).resolves.toMatchObject({
        status: "available",
      });
    });

    it("an expiry and a new hold cannot cross: a category hold that commits while an expiry waits on the hold's lock protects the record (D-18, AL-2910 under ADR-0241:23: the administrator who sets the hold is a verified operator on an aal2 session)", async () => {
      const admin = await laneAdmin(db, a, "RetentionHold");
      const who = await laneOperatorCaller(db, a.tenant, admin.profile);
      const ctx = await humanContext(db, who);
      const event = await auditEvent(db, a.tenant);
      const holder = new Client({ connectionString: ADMIN_URL });
      const caller = new Client({ connectionString: ADMIN_URL });
      await holder.connect();
      await caller.connect();

      try {
        await holder.query("BEGIN");
        await asHumanInTx(
          holder,
          ctx,
          `SELECT public.set_eve_retention_hold('legal', 'category',
             'audit_record', 'Kept while expiring')`,
        );
        let settled = false;

        const expiring = asRole(
          caller,
          "service_role",
          "SELECT public.expire_eve_audit_event($1) AS res",
          [event],
        ).finally(() => {
          settled = true;
        });

        await expect(
          untilLockWait(db, "expire_eve_audit_event", () => settled),
        ).resolves.toBe(true);
        await holder.query("COMMIT");
        const answer = await expiring;
        expect(answer.error).toBeNull();
        expect(answer.rows[0]?.res).toEqual({
          tenant_id: a.tenant,
          audit_event_id: event,
          expired: false,
        });
        await expect(
          rowOf(db, "eve_audit_events", event),
        ).resolves.toBeDefined();
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await caller.end();
        await endSessions(db, who);
        await db.query(
          "DELETE FROM public.eve_retention_holds WHERE tenant_id = $1 AND scope_type = 'category' AND target_id = 'audit_record'",
          [a.tenant],
        );
      }
    });

    it("an artifact left pending more than fifteen minutes ago, by a run that died or whose finalize failed after the removal, is served again, claimed and finalized; one started more recently is not", async () => {
      const died = await replayArtifact(db, a, {
        status: "delete_pending",
        deletionStartedIn: -20 * 60,
      });

      const recent = await replayArtifact(db, a, {
        status: "delete_pending",
        deletionStartedIn: -5 * 60,
      });

      const due = await listed(
        "SELECT public.expired_eve_replay_artifacts(500) AS res",
      );

      expect(due).toContain(died);
      expect(due).not.toContain(recent);

      const claimed = await service(
        "SELECT public.claim_eve_replay_artifact_expiry($1) AS res",
        [died],
      );

      expect(claimed.rows[0]?.res).toMatchObject({ claimed: true });

      const finalized = await service(
        "SELECT public.finalize_eve_replay_artifact_expiry($1) AS res",
        [died],
      );

      expect(finalized.rows[0]?.res).toMatchObject({ expired: true });
      await expect(
        rowOf(db, "eve_replay_artifacts", recent),
      ).resolves.toMatchObject({
        status: "delete_pending",
      });
    });

    it("no role but service_role may execute a function of these steps, and anon and authenticated are refused at the call", async () => {
      const catalog = await db.query(
        `SELECT s.sig,
                to_regprocedure(s.sig) IS NOT NULL AS present,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('anon', to_regprocedure(s.sig), 'EXECUTE') END AS anon,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('authenticated', to_regprocedure(s.sig), 'EXECUTE') END AS authenticated,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('service_role', to_regprocedure(s.sig), 'EXECUTE') END AS service,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE EXISTS (
                       SELECT 1 FROM pg_proc AS p, aclexplode(p.proacl) AS acl
                        WHERE p.oid = to_regprocedure(s.sig) AND acl.grantee = 0
                     ) END AS public
           FROM unnest($1::text[]) AS s(sig)
          ORDER BY s.sig`,
        [LANE],
      );

      expect(catalog.rows).toEqual(
        [...LANE].sort().map((sig) => ({
          sig,
          present: true,
          anon: false,
          authenticated: false,
          service: true,
          public: false,
        })),
      );

      const event = await auditEvent(db, a.tenant);

      const calls: [string, unknown[]][] = [
        ["SELECT public.expire_eve_audit_event($1)", [event]],
        ["SELECT public.expire_eve_run_summary($1)", [randomUUID()]],
        ["SELECT public.claim_eve_replay_artifact_expiry($1)", [randomUUID()]],
        [
          "SELECT public.release_eve_replay_artifact_deletion($1, now())",
          [randomUUID()],
        ],
        [
          "SELECT public.finalize_eve_replay_artifact_expiry($1)",
          [randomUUID()],
        ],
        ["SELECT public.ensure_eve_notification_channels($1)", [randomUUID()]],
        ["SELECT public.expired_eve_retention_records(10)", []],
        ["SELECT public.expired_eve_replay_artifacts(10)", []],
        ["SELECT public.expire_eve_unowned_retention_records(10)", []],
        [
          "SELECT public.enqueue_eve_notification_record($1, 'discord', 'discord:ops-primary', NULL, $2::jsonb, $3, $4, 21600)",
          [
            randomUUID(),
            JSON.stringify(envelopeFor(randomUUID())),
            dedupeFor("refused-call"),
            "eve-notification/refused-call",
          ],
        ],
        [
          "SELECT tenant_guard.expire_eve_audit_event($1, $2)",
          [a.tenant, event],
        ],
        [
          "SELECT tenant_guard.expire_eve_run_summary($1, $2)",
          [a.tenant, randomUUID()],
        ],
        [
          "SELECT tenant_guard.claim_eve_replay_artifact_expiry($1, $2)",
          [a.tenant, randomUUID()],
        ],
        [
          "SELECT tenant_guard.release_eve_replay_artifact_deletion($1, $2, now())",
          [a.tenant, randomUUID()],
        ],
        [
          "SELECT tenant_guard.finalize_eve_replay_artifact_expiry($1, $2)",
          [a.tenant, randomUUID()],
        ],
        [
          "SELECT tenant_guard.ensure_eve_notification_channels($1, $2)",
          [a.tenant, randomUUID()],
        ],
        [
          "SELECT tenant_guard.enqueue_eve_notification_record($1, $2, 'discord', 'discord:ops-primary', NULL, $3::jsonb, $4, $5, 21600)",
          [
            a.tenant,
            randomUUID(),
            JSON.stringify(envelopeFor(randomUUID())),
            dedupeFor("refused-call"),
            "eve-notification/refused-call",
          ],
        ],
      ];

      expect(
        calls
          .map(([call]) => /^SELECT ([\w.]+)\(/u.exec(call)?.[1])
          .sort((left, right) => {
            const leftText = String(left);
            const rightText = String(right);

            if (leftText === rightText) {
              return 0;
            }

            return leftText < rightText ? -1 : 1;
          }),
      ).toEqual(LANE.map((sig) => sig.slice(0, sig.indexOf("("))).sort());

      for (const role of ["anon", "authenticated"] as const) {
        for (const [call, params] of calls) {
          const answer = await asRole(db, role, call, params);
          expect({ role, call, code: answer.error?.code }).toEqual({
            role,
            call,
            code: "42501",
          });
        }
      }

      await expect(rowOf(db, "eve_audit_events", event)).resolves.toBeDefined();
    });

    it("each guard function belongs to tenant_guard as a definer, each wrapper and list is a postgres invoker, the unowned step a postgres definer, all with an empty search path; no public function takes an organization, and the old signatures are gone", async () => {
      const rows = (
        await db.query<{
          sig: string;
          owner: string | null;
          definer: boolean | null;
          config: string[] | null;
          result: string | null;
          names: string[];
        }>(
          `SELECT s.sig, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
                  p.proconfig AS config, pg_get_function_result(p.oid) AS result,
                  coalesce(p.proargnames, '{}') AS names
             FROM unnest($1::text[]) AS s(sig)
             LEFT JOIN pg_proc AS p ON p.oid = to_regprocedure(s.sig)
            ORDER BY s.sig`,
          [LANE],
        )
      ).rows;

      expect(
        rows.map(({ sig, owner, definer, config, result }) => ({
          sig,
          owner,
          definer,
          config,
          result,
        })),
      ).toEqual(
        [...LANE].sort().map((sig) => ({
          sig,
          owner: sig.startsWith("tenant_guard.") ? "tenant_guard" : "postgres",
          definer: sig.startsWith("tenant_guard.") || sig === UNOWNED,
          config: ['search_path=""'],
          result: "jsonb",
        })),
      );

      for (const row of rows.filter((r) => r.sig.startsWith("public."))) {
        expect({
          sig: row.sig,
          tenantArgs: row.names.filter((name) => name.includes("tenant")),
        }).toEqual({ sig: row.sig, tenantArgs: [] });
      }

      const retired = await db.query(
        "SELECT s.sig, to_regprocedure(s.sig) IS NULL AS gone FROM unnest($1::text[]) AS s(sig) ORDER BY s.sig",
        [RETIRED],
      );

      expect(retired.rows).toEqual(
        [...RETIRED].sort().map((sig) => ({ sig, gone: true })),
      );
    });
  },
);
