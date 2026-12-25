import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  asRoleInTx,
  caller,
  eveOrg,
  inTx,
  onOperatorList,
  retentionState,
  revoke,
  suspend,
  verifiedOperator,
} from "./eve-human-commands-harness";
import type { Answer, Caller } from "./eve-human-commands-harness";
import {
  auditEvent,
  hold,
  lifecycleOf,
  removeRetentionOrgs,
  replayArtifact,
  rowOf,
  runSummary,
} from "./eve-retention-lane-harness";
import { readCommand, readRow, readRowId, readText } from "./postgres-result";

const MIGRATION =
  "supabase/migrations/20261224010000_eve_retention_human_commands.sql";

const MAPPING_BEFORE =
  "supabase/migrations/20261126200200_wp5_rest_add_partner.sql";

const SHA = "ab".repeat(32);
const ADDED_ROW = "      ('tenant_administration', 'eve.manage'),";
const RETIRED_CRM_POST = "contributions.retry_crm_post";

const LATER_FINANCE = new Set([
  "accounting.adjust_closed_periods",
  "accounting.confirm_policy",
  "accounting.manage_setup",
  "accounting.release",
  "accounting.view",
  "field_accounts.manage_assignments",
  "field_accounts.view",
  "field_accounts.view_assignments",
]);

const LATER_FINANCE_ALONE = new Set(["field_accounts.manage_people"]);

const LATER_MISSIONARY = new Set(["field_accounts.view_own"]);

const LATER_ADMINISTRATION = new Set([
  "accounting.open_closed_periods",
  "workspace_guide.manage",
  "workspace_resources.manage",
]);

const KEPT_MARK = "PARALLEL SAFE";

const MARK_BEFORE =
  "supabase/migrations/20261220030000_n6_assignment_capabilities_parallel_safe.sql";

function mappingText(file: string) {
  const text = readFileSync(file, "utf-8");

  const start = text.indexOf(
    "CREATE OR REPLACE FUNCTION authz.assignment_capabilities(",
  );

  const end = text.indexOf("\n$$;\n", start);

  if (start === -1 || end === -1) {
    throw new Error(`${file} replaces no capability mapping`);
  }

  return text.slice(start, end + "\n$$;".length);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

test("the capability mapping is replaced with one row added and its parallel mark stated, and nothing else changed", () => {
  const before = mappingText(MAPPING_BEFORE).split("\n");
  const after = mappingText(MIGRATION).split("\n");
  const added = after.filter((line) => !before.includes(line));
  expect(added).toEqual([KEPT_MARK, ADDED_ROW]);
  expect(
    after.filter((line) => line !== ADDED_ROW && line !== KEPT_MARK),
  ).toEqual(before);
  expect(readFileSync(MARK_BEFORE, "utf-8")).toContain(
    `ALTER FUNCTION authz.assignment_capabilities(uuid) ${KEPT_MARK};`,
  );
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 Eve human commands, A: the retention commands under the guard (real stack, every test rolled back; D-18, AL-2910 under ADR-0241:23, every Eve endpoint enforces a verified operator identity with MFA: each acting administrator is on the operator list with an aal2 session)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      const A = await eveOrg(db, "A");
      const B = await eveOrg(db, "B");

      return {
        A,
        B,
        adminA: await verifiedOperator(db, A),
        adminB: await verifiedOperator(db, B),
      };
    }

    const own = (who: Caller) => ({ tenant: who.tenant, profile: who.user });

    const answer = (a: Answer) => {
      if (!a.ok) {
        throw new Error(`refused: ${a.code} ${a.message}`);
      }

      return readCommand(a.rows[0]);
    };

    const prepare = (
      who: Caller,
      run: string | null = null,
      kind = "replay",
      headers: Record<string, string> | null = null,
    ) =>
      asCaller(
        db,
        who,
        "SELECT public.prepare_eve_replay_artifact($1::uuid, $2, '  Replay of a failed run.  ') AS r",
        [run, kind],
        headers,
      );

    const complete = (who: Caller, id: string) =>
      asCaller(
        db,
        who,
        "SELECT public.complete_eve_replay_artifact($1::uuid, 'application/json', 42, $2) AS r",
        [id, SHA.toUpperCase()],
      );

    const abandon = (who: Caller, id: string) =>
      asCaller(
        db,
        who,
        "SELECT public.abandon_eve_replay_artifact($1::uuid) AS r",
        [id],
      );

    const setHold = (who: Caller, scope: string, target: string) =>
      asCaller(
        db,
        who,
        "SELECT public.set_eve_retention_hold('legal', $1, $2, '  Kept for review  ') AS r",
        [scope, target],
      );

    const clearHold = (who: Caller, id: string) =>
      asCaller(
        db,
        who,
        "SELECT public.clear_eve_retention_hold($1::uuid, '  Review finished  ') AS r",
        [id],
      );

    describe("A's administrator acts in A, and every row names A and the caller", () => {
      it("prepares an artifact: the database names its id, path and expiry, and writes the pending row and one lifecycle row", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const run = await runSummary(db, adminA.user);

          const json = answer(await prepare(adminA));
          const debug = answer(await prepare(adminA, run, "debug"));

          expect(json.storagePath).toBe(
            `${A}/${adminA.user}/${String(json.artifactId)}.json`,
          );
          expect(debug.storagePath).toBe(
            `${A}/${adminA.user}/${String(debug.artifactId)}.txt`,
          );

          const row = await rowOf(
            db,
            "eve_replay_artifacts",
            readText(json.artifactId),
          );

          expect(row).toMatchObject({
            tenant_id: A,
            owner_profile_id: adminA.user,
            run_id: null,
            category: "replay_artifact",
            artifact_kind: "replay",
            status: "upload_pending",
            redacted_summary: "  Replay of a failed run.  ",
          });
          expect(
            (
              await rowOf(
                db,
                "eve_replay_artifacts",
                readText(debug.artifactId),
              )
            )?.run_id,
          ).toBe(run);

          const days =
            (Date.parse(String(json.expiresAt)) - Date.now()) / 86_400_000;

          expect(days).toBeGreaterThan(179.9);
          expect(days).toBeLessThan(180.1);
          const expiresAt: unknown = expect.any(String);
          await expect(
            lifecycleOf(db, [readText(json.artifactId)]),
          ).resolves.toEqual([
            {
              tenant_id: A,
              actor_profile_id: adminA.user,
              action: "artifact.registered",
              target_type: "artifact",
              target_id: json.artifactId,
              detail: {
                category: "replay_artifact",
                expiresAt,
              },
            },
          ]);
        }));

      it("completes their own pending artifact, and abandons another; a completed artifact cannot be abandoned", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const kept = readText(answer(await prepare(adminA)).artifactId);
          const dropped = readText(answer(await prepare(adminA)).artifactId);

          expect(answer(await complete(adminA, kept))).toEqual({
            artifactId: kept,
            completed: true,
          });
          expect(answer(await abandon(adminA, dropped))).toEqual({
            artifactId: dropped,
            abandoned: true,
          });

          await expect(
            rowOf(db, "eve_replay_artifacts", kept),
          ).resolves.toMatchObject({
            tenant_id: A,
            status: "available",
            content_type: "application/json",
            byte_size: 42,
            sha256: SHA,
          });
          await expect(
            rowOf(db, "eve_replay_artifacts", dropped),
          ).resolves.toMatchObject({ tenant_id: A, status: "upload_pending" });
          expect(
            (await lifecycleOf(db, [kept])).map((l) => [
              l.action,
              l.tenant_id,
              l.actor_profile_id,
            ]),
          ).toEqual([
            ["artifact.registered", A, adminA.user],
            ["artifact.uploaded", A, adminA.user],
          ]);
          const again = await abandon(adminA, kept);
          expect(again).toMatchObject({
            ok: false,
            message: "missing_eve_replay_artifact",
          });
          await expect(
            rowOf(db, "eve_replay_artifacts", kept),
          ).resolves.toMatchObject({
            status: "available",
          });
        }));

      it("sets a hold of each scope and clears one; each hold and lifecycle row names A and the caller", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const artifact = await replayArtifact(db, own(adminA));
          const event = await auditEvent(db, A);
          const run = await runSummary(db, adminA.user);

          const ids: string[] = [];

          for (const [scope, target] of [
            ["artifact", artifact],
            ["category", "audit_record"],
            ["audit_event", event],
            ["run_summary", run],
          ] as const) {
            const set = answer(await setHold(adminA, scope, target));
            ids.push(readText(set.holdId));
            await expect(
              rowOf(db, "eve_retention_holds", readText(set.holdId)),
            ).resolves.toMatchObject({
              tenant_id: A,
              hold_type: "legal",
              scope_type: scope,
              target_id: target,
              reason: "Kept for review",
              status: "active",
              set_by_profile_id: adminA.user,
            });
          }

          await expect(
            setHold(adminA, "category", "audit_record"),
          ).resolves.toMatchObject({ ok: false, code: "23505" });

          const categoryHold = readText(ids[1]);
          expect(answer(await clearHold(adminA, categoryHold))).toEqual({
            holdId: ids[1],
            cleared: true,
          });
          await expect(
            rowOf(db, "eve_retention_holds", categoryHold),
          ).resolves.toMatchObject({
            status: "cleared",
            cleared_by_profile_id: adminA.user,
            cleared_reason: "Review finished",
          });
          await expect(clearHold(adminA, categoryHold)).resolves.toMatchObject({
            ok: false,
            message: "missing_eve_retention_hold",
          });
          expect(
            (await lifecycleOf(db, ["audit_record"])).map((l) => [
              l.action,
              l.tenant_id,
              l.actor_profile_id,
              l.detail,
            ]),
          ).toEqual([
            ["hold.cleared", A, adminA.user, { holdId: ids[1] }],
            ["hold.set", A, adminA.user, { holdId: ids[1], holdType: "legal" }],
          ]);
        }));

      it("keeps the hold's checks: an unknown category, and an artifact whose deletion began less than fifteen minutes ago, are refused", () =>
        inTx(db, async () => {
          const { adminA } = await world();

          const deleting = await replayArtifact(db, own(adminA), {
            status: "delete_pending",
            deletionStartedIn: -60,
          });

          const before = await retentionState(db, adminA.tenant);

          await expect(
            setHold(adminA, "category", "no_such_category"),
          ).resolves.toMatchObject({
            ok: false,
            message: "missing_eve_retention_category",
          });
          await expect(
            setHold(adminA, "artifact", deleting),
          ).resolves.toMatchObject({
            ok: false,
            message: "eve_replay_artifact_deletion_in_progress",
          });
          await expect(retentionState(db, adminA.tenant)).resolves.toEqual(
            before,
          );
        }));

      it("clears a hold only with a reason: a missing or blank reason is refused and the hold stays active", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();

          const held = readText(
            answer(await setHold(adminA, "category", "audit_record")).holdId,
          );

          const before = await retentionState(db, A);

          for (const reason of [null, "", "   "]) {
            await expect(
              asCaller(
                db,
                adminA,
                "SELECT public.clear_eve_retention_hold($1::uuid, $2::text) AS r",
                [held, reason],
              ),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_retention_hold_reason",
            });
          }

          await expect(retentionState(db, A)).resolves.toEqual(before);
          await expect(
            rowOf(db, "eve_retention_holds", held),
          ).resolves.toMatchObject({
            status: "active",
            cleared_reason: null,
          });
        }));

      it("completes an artifact only with its type, its size and its hash: one missing, or a type not of the artifact's kind, is refused and the artifact stays pending", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const replay = readText(answer(await prepare(adminA)).artifactId);

          const debug = readText(
            answer(await prepare(adminA, null, "debug")).artifactId,
          );

          const before = await retentionState(db, A);

          const completeWith = (
            id: string,
            type: string | null,
            size: number | null,
            sha: string | null,
          ) =>
            asCaller(
              db,
              adminA,
              "SELECT public.complete_eve_replay_artifact($1::uuid, $2::text, $3::bigint, $4::text) AS r",
              [id, type, size, sha],
            );

          for (const [id, type, size, sha] of [
            [replay, null, 42, SHA],
            [replay, "application/json", null, SHA],
            [replay, "application/json", 42, null],
            [replay, "text/plain", 42, SHA],
            [debug, "application/json", 42, SHA],
          ] as const) {
            await expect(
              completeWith(id, type, size, sha),
            ).resolves.toMatchObject({
              ok: false,
              code: "22023",
              message: "invalid_eve_replay_artifact_upload",
            });
          }

          await expect(retentionState(db, A)).resolves.toEqual(before);
          expect(
            answer(await completeWith(debug, "text/plain", 7, SHA)),
          ).toEqual({ artifactId: debug, completed: true });
        }));

      it("abandons nothing a hold keeps: an artifact hold or a category hold of A keeps the pending artifact, refused with nothing changed; B's hold on the category keeps nothing of A's", () =>
        inTx(db, async () => {
          const { A, adminA, adminB } = await world();
          const byArtifact = readText(answer(await prepare(adminA)).artifactId);
          const byCategory = readText(answer(await prepare(adminA)).artifactId);
          const free = readText(answer(await prepare(adminA)).artifactId);
          await hold(db, own(adminB), "category", "replay_artifact");

          expect(answer(await abandon(adminA, free))).toEqual({
            artifactId: free,
            abandoned: true,
          });

          answer(await setHold(adminA, "artifact", byArtifact));
          let before = await retentionState(db, A);
          await expect(abandon(adminA, byArtifact)).resolves.toMatchObject({
            ok: false,
            message: "eve_replay_artifact_held",
          });
          await expect(retentionState(db, A)).resolves.toEqual(before);

          await hold(db, own(adminA), "category", "replay_artifact");
          before = await retentionState(db, A);
          await expect(abandon(adminA, byCategory)).resolves.toMatchObject({
            ok: false,
            message: "eve_replay_artifact_held",
          });
          await expect(retentionState(db, A)).resolves.toEqual(before);

          for (const kept of [byArtifact, byCategory]) {
            await expect(
              rowOf(db, "eve_replay_artifacts", kept),
            ).resolves.toMatchObject({
              tenant_id: A,
              status: "upload_pending",
            });
          }
        }));

      it("abandoning leaves its own lifecycle record beside the registration, naming A and the caller", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const dropped = readText(answer(await prepare(adminA)).artifactId);

          answer(await abandon(adminA, dropped));

          expect(
            (await lifecycleOf(db, [dropped])).map((l) => [
              l.action,
              l.tenant_id,
              l.actor_profile_id,
              l.target_type,
            ]),
          ).toEqual([
            ["artifact.abandoned", A, adminA.user, "artifact"],
            ["artifact.registered", A, adminA.user, "artifact"],
          ]);
        }));

      it("a platform operator who holds the flag acts as any administrator (D-18, AL-2910: on an aal2 session)", () =>
        inTx(db, async () => {
          const { A } = await world();
          const operator = await verifiedOperator(db, A);

          const set = answer(
            await setHold(operator, "category", "run_summary"),
          );

          await expect(
            rowOf(db, "eve_retention_holds", readText(set.holdId)),
          ).resolves.toMatchObject({
            tenant_id: A,
            set_by_profile_id: operator.user,
          });
        }));
    });

    describe("the organization comes from the session and the stored row", () => {
      it("names B's artifact, run, record or hold from A: each answers as missing, and nothing changes in A or B", () =>
        inTx(db, async () => {
          const { A, B, adminA, adminB } = await world();

          const pendingB = await replayArtifact(db, own(adminB), {
            status: "upload_pending",
          });

          const availableB = await replayArtifact(db, own(adminB));
          const runB = await runSummary(db, adminB.user);
          const eventB = await auditEvent(db, B);
          const holdB = await hold(db, own(adminB), "category", "audit_record");
          const beforeA = await retentionState(db, A);
          const beforeB = await retentionState(db, B);

          const refusals = [
            [await complete(adminA, pendingB), "missing_eve_replay_artifact"],
            [await abandon(adminA, pendingB), "missing_eve_replay_artifact"],
            [await prepare(adminA, runB), "eve_replay_run_owner_mismatch"],
            [
              await setHold(adminA, "artifact", availableB),
              "missing_eve_replay_artifact",
            ],
            [
              await setHold(adminA, "audit_event", eventB),
              "missing_eve_audit_event",
            ],
            [
              await setHold(adminA, "run_summary", runB),
              "missing_eve_run_summary",
            ],
            [await clearHold(adminA, holdB), "missing_eve_retention_hold"],
          ] as const;

          for (const [refused, message] of refusals) {
            expect(refused).toMatchObject({ ok: false, message });
          }

          await expect(retentionState(db, A)).resolves.toEqual(beforeA);
          await expect(retentionState(db, B)).resolves.toEqual(beforeB);
        }));

      it("names B's artifact, run, record or hold from A while B holds their row locks: each answers as an absent id does, without waiting, and nothing changes in A or B (committed fixtures, removed after)", async () => {
        const A = await eveOrg(db, "A, B locked");
        const B = await eveOrg(db, "B, locked");
        const adminA = await caller(db, A, "admin");
        const adminB = await caller(db, B, "admin");

        const pendingB = await replayArtifact(db, own(adminB), {
          status: "upload_pending",
        });

        const availableB = await replayArtifact(db, own(adminB));
        const runB = await runSummary(db, adminB.user);
        const eventB = await auditEvent(db, B);
        const holdB = await hold(db, own(adminB), "category", "audit_record");
        const holder = new Client({ connectionString: ADMIN_URL });
        await holder.connect();

        try {
          await holder.query("BEGIN");

          for (const [table, id] of [
            ["eve_replay_artifacts", pendingB],
            ["eve_replay_artifacts", availableB],
            ["eve_run_summaries", runB],
            ["eve_audit_events", eventB],
            ["eve_retention_holds", holdB],
          ] as const) {
            await holder.query(
              `SELECT 1 FROM public.${table} WHERE id = $1 FOR UPDATE`,
              [id],
            );
          }

          await inTx(db, async () => {
            await db.query("SET LOCAL lock_timeout = '6s'");
            const beforeA = await retentionState(db, A);
            const beforeB = await retentionState(db, B);
            const absent = randomUUID();

            const timed = async (ask: () => Promise<Answer>) => {
              const started = performance.now();
              const { ok, code, message } = await ask();

              return { ok, code, message, ms: performance.now() - started };
            };

            const asks = [
              ["complete", (id: string) => complete(adminA, id), pendingB],
              ["abandon", (id: string) => abandon(adminA, id), pendingB],
              ["prepare on a run", (id: string) => prepare(adminA, id), runB],
              [
                "hold an artifact",
                (id: string) => setHold(adminA, "artifact", id),
                availableB,
              ],
              [
                "hold an audit event",
                (id: string) => setHold(adminA, "audit_event", id),
                eventB,
              ],
              [
                "hold a run summary",
                (id: string) => setHold(adminA, "run_summary", id),
                runB,
              ],
              ["clear a hold", (id: string) => clearHold(adminA, id), holdB],
            ] as const;

            for (const [label, ask, foreign] of asks) {
              const viaForeign = await timed(() => ask(foreign));
              const viaAbsent = await timed(() => ask(absent));
              expect(viaAbsent.ok, label).toBe(false);
              expect({
                label,
                ok: viaForeign.ok,
                code: viaForeign.code,
                message: viaForeign.message,
              }).toEqual({
                label,
                ok: false,
                code: viaAbsent.code,
                message: viaAbsent.message,
              });
              expect({
                label,
                waited: Math.max(viaForeign.ms, viaAbsent.ms) > 2000,
              }).toEqual({ label, waited: false });
            }

            await expect(retentionState(db, A)).resolves.toEqual(beforeA);
            await expect(retentionState(db, B)).resolves.toEqual(beforeB);
          });
        } finally {
          await holder.query("ROLLBACK").catch(() => undefined);
          await holder.end();
          await removeRetentionOrgs(db, [
            { tenant: A, profile: adminA.user },
            { tenant: B, profile: adminB.user },
          ]);
        }
      });

      it("refuses another person's pending artifact and run in A as missing", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const colleague = await caller(db, A, "admin");

          const theirs = await replayArtifact(db, own(colleague), {
            status: "upload_pending",
          });

          const theirRun = await runSummary(db, colleague.user);
          const before = await retentionState(db, A);

          await expect(complete(adminA, theirs)).resolves.toMatchObject({
            ok: false,
            message: "missing_eve_replay_artifact",
          });
          await expect(abandon(adminA, theirs)).resolves.toMatchObject({
            ok: false,
            message: "missing_eve_replay_artifact",
          });
          await expect(prepare(adminA, theirRun)).resolves.toMatchObject({
            ok: false,
            message: "eve_replay_run_owner_mismatch",
          });
          await expect(retentionState(db, A)).resolves.toEqual(before);
        }));

      it("refuses a request whose tenant header names another organization (42501) or none (22004), writing nothing", () =>
        inTx(db, async () => {
          const { A, B, adminA } = await world();
          const beforeA = await retentionState(db, A);
          const beforeB = await retentionState(db, B);

          await expect(
            prepare(adminA, null, "replay", {
              "x-asym-tenant": B,
              "x-asym-assignment": adminA.assignment,
            }),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            prepare(adminA, null, "replay", {
              "x-asym-assignment": adminA.assignment,
            }),
          ).resolves.toMatchObject({ ok: false, code: "22004" });
          await expect(retentionState(db, A)).resolves.toEqual(beforeA);
          await expect(retentionState(db, B)).resolves.toEqual(beforeB);
        }));

      it("refuses an artifact kind that stores no body", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const before = await retentionState(db, A);

          await expect(
            prepare(adminA, null, "gateway_telemetry"),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
          await expect(retentionState(db, A)).resolves.toEqual(before);
        }));
    });

    describe("every other caller is refused, with nothing written", () => {
      const kinds = [
        ["staff without the flag", "staff"],
        ["a donor", "donor"],
        ["a revoked administrator", "revoked"],
        ["the administrator of a suspended organization", "suspended"],
        ["a platform operator without the flag", "operator"],
      ] as const;

      it.each(kinds)(
        "%s (D-18, AL-2910: the revoked administrator, the suspended organization's administrator and the operator without the flag are verified operators on an aal2 session, so each is refused for its own reason)",
        (_label, kind) =>
          inTx(db, async () => {
            const { A, adminA } = await world();

            const who =
              kind === "revoked" || kind === "suspended"
                ? await verifiedOperator(db, A)
                : await caller(
                    db,
                    A,
                    kind === "staff" || kind === "operator" ? "staff" : "donor",
                  );

            if (kind === "operator") {
              await onOperatorList(db, who);
              who.aal = "aal2";
            }

            const theirs = await replayArtifact(db, own(who), {
              status: "upload_pending",
            });

            const held = await hold(
              db,
              own(adminA),
              "category",
              "audit_record",
            );

            if (kind === "revoked") {
              await revoke(db, who);
            }

            if (kind === "suspended") {
              await suspend(db, A);
            }

            const before = await retentionState(db, A);

            for (const refused of [
              await prepare(who),
              await complete(who, theirs),
              await abandon(who, theirs),
              await setHold(who, "category", "run_summary"),
              await clearHold(who, held),
            ]) {
              expect(refused).toMatchObject({ ok: false, code: "42501" });
            }

            await expect(retentionState(db, A)).resolves.toEqual(before);
          }),
      );
    });

    describe("the service key", () => {
      it("writes none of the four retention tables, still reads them, and runs no command; the old functions are gone", () =>
        inTx(db, async () => {
          const { A, adminA } = await world();
          const artifact = await replayArtifact(db, own(adminA));
          const held = await hold(db, own(adminA), "category", "audit_record");

          for (const write of [
            [
              "INSERT INTO public.eve_replay_artifacts (tenant_id, owner_profile_id, artifact_kind, storage_path, redacted_summary, expires_at) VALUES ($1, $2, 'replay', $3, 'x', now())",
              [A, adminA.user, `${A}/${adminA.user}/${randomUUID()}.json`],
            ],
            [
              "UPDATE public.eve_replay_artifacts SET status = 'expired' WHERE id = $1",
              [artifact],
            ],
            [
              "DELETE FROM public.eve_replay_artifacts WHERE id = $1",
              [artifact],
            ],
            [
              "UPDATE public.eve_retention_holds SET status = 'cleared' WHERE id = $1",
              [held],
            ],
            ["DELETE FROM public.eve_retention_holds WHERE id = $1", [held]],
            [
              "INSERT INTO public.eve_retention_lifecycle_events (tenant_id, action, target_type, target_id) VALUES ($1, 'hold.set', 'category', 'x')",
              [A],
            ],
            [
              "DELETE FROM public.eve_retention_lifecycle_events WHERE tenant_id = $1",
              [A],
            ],
            [
              "UPDATE public.eve_retention_categories SET retention_days = 1 WHERE category = 'replay_artifact'",
              [],
            ],
            ["TRUNCATE public.eve_retention_lifecycle_events", []],
          ] as const) {
            await expect(
              asRoleInTx(db, "service_role", write[0], [...write[1]]),
              write[0],
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }

          for (const table of [
            "eve_replay_artifacts",
            "eve_retention_holds",
            "eve_retention_lifecycle_events",
            "eve_retention_categories",
          ]) {
            await expect(
              asRoleInTx(
                db,
                "service_role",
                `SELECT count(*) FROM public.${table}`,
              ),
              table,
            ).resolves.toMatchObject({ ok: true });
          }

          for (const call of [
            "SELECT public.prepare_eve_replay_artifact(NULL, 'replay', 'x')",
            `SELECT public.complete_eve_replay_artifact('${artifact}', 'application/json', 1, '${SHA}')`,
            `SELECT public.abandon_eve_replay_artifact('${artifact}')`,
            "SELECT public.set_eve_retention_hold('legal', 'category', 'audit_record', 'x')",
            `SELECT public.clear_eve_retention_hold('${held}', 'x')`,
            `SELECT tenant_guard.set_eve_retention_hold('${A}', 'legal', 'category', 'audit_record', 'x')`,
            "SELECT * FROM private.eve_retention_category('replay_artifact')",
          ]) {
            for (const roleName of ["service_role", "anon"] as const) {
              await expect(
                asRoleInTx(db, roleName, call),
                `${roleName}: ${call}`,
              ).resolves.toMatchObject({ ok: false, code: "42501" });
            }
          }

          const gone = await db.query(
            `SELECT array_agg(s ORDER BY s) FILTER (WHERE to_regprocedure(s) IS NOT NULL) AS present
               FROM unnest($1::text[]) AS s`,
            [
              [
                "public.prepare_eve_replay_artifact(uuid,uuid,uuid,text,uuid,text,text,text)",
                "public.complete_eve_replay_artifact(uuid,uuid,uuid,text,text,bigint,text)",
                "public.set_eve_retention_hold(uuid,uuid,text,text,text,text,text)",
                "public.clear_eve_retention_hold(uuid,uuid,uuid,text,text)",
                "public.assert_eve_retention_actor(uuid,uuid,text)",
              ],
            ],
          );

          expect(readRow(gone.rows[0]).present).toBeNull();
        }));
    });

    describe("the capability mapping", () => {
      it("answers as before for every subject and every capability that existed but the retired contributions.retry_crm_post, and grants eve.manage to no subject (D-18, AL-2910 under ADR-0241:24, `tenantAdministrator` grants zero read or write access to Eve governance state: the administrator's eve.manage that this migration added is gone since 20270145010000; D-18, AL-2681 under ADR-0001, Twenty CRM is retired: contributions.retry_crm_post, which only live finance staff and tenant administrators held, has no holder since 20270185010000; D-18, AL-1041, AL-1052, AL-1134, AL-1136 and AL-3702: the four accounting and the three Field Accounts capabilities came later, held by live finance staff and tenant administrators, and are compared by themselves, as are AL-2147's workspace_guide.manage and AL-3702's accounting.open_closed_periods, held by live tenant administrators alone, and AL-1137's field_accounts.manage_people, held by live finance staff alone, and field_accounts.view_own, held by live missionaries alone)", () =>
        inTx(db, async () => {
          const tenant = await eveOrg(db, "capabilities");
          await db.query(
            mappingText(MAPPING_BEFORE).replace(
              "authz.assignment_capabilities(",
              "pg_temp.assignment_capabilities_before(",
            ),
          );

          const memberships: [string, string | null, boolean, boolean][] = [
            ["donor", null, false, true],
            ["missionary", null, false, true],
            ...[
              "finance",
              "mobilizer",
              "development",
              "hr",
              "member_care",
            ].flatMap((s) =>
              [false, true].map(
                (flag) =>
                  ["staff", s, flag, true] satisfies [
                    string,
                    string,
                    boolean,
                    boolean,
                  ],
              ),
            ),
            ["staff", "finance", false, false],
          ];

          let compared = 0;

          for (const [roleName, staffRole, flag, live] of memberships) {
            const user = readRowId(
              (
                await db.query(
                  "INSERT INTO auth.users (id) VALUES (gen_random_uuid()) RETURNING id",
                )
              ).rows[0],
            );

            const assignment = readRowId(
              (
                await db.query(
                  `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, revoked_at)
                 VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 THEN NULL ELSE now() END) RETURNING id`,
                  [user, tenant, roleName, staffRole, flag, live],
                )
              ).rows[0],
            );

            const { rows } = await db.query<{
              now: string[];
              before: string[];
            }>(
              `SELECT authz.assignment_capabilities($1) AS now,
                      pg_temp.assignment_capabilities_before($1) AS before`,
              [assignment],
            );

            const grants = rows[0];

            if (!grants) {
              throw new TypeError("Expected both capability lists");
            }

            const { now, before } = grants;
            const label = `${roleName}:${staffRole ?? "-"}${flag ? "+admin" : ""}${live ? "" : " revoked"}`;

            const isFinanceOrAdmin =
              live && roleName === "staff" && (staffRole === "finance" || flag);

            expect(before.includes(RETIRED_CRM_POST), label).toBe(
              isFinanceOrAdmin,
            );
            expect(
              now.filter((capability) => LATER_FINANCE.has(capability)),
              label,
            ).toEqual(isFinanceOrAdmin ? [...LATER_FINANCE] : []);
            expect(
              now.filter((capability) => LATER_FINANCE_ALONE.has(capability)),
              label,
            ).toEqual(
              live && roleName === "staff" && staffRole === "finance"
                ? [...LATER_FINANCE_ALONE]
                : [],
            );
            expect(
              now.filter((capability) => LATER_MISSIONARY.has(capability)),
              label,
            ).toEqual(
              live && roleName === "missionary" ? [...LATER_MISSIONARY] : [],
            );
            expect(
              now.filter((capability) => LATER_ADMINISTRATION.has(capability)),
              label,
            ).toEqual(
              live && roleName === "staff" && flag
                ? [...LATER_ADMINISTRATION]
                : [],
            );
            expect(
              now.filter(
                (capability) =>
                  !LATER_FINANCE.has(capability) &&
                  !LATER_FINANCE_ALONE.has(capability) &&
                  !LATER_MISSIONARY.has(capability) &&
                  !LATER_ADMINISTRATION.has(capability),
              ),
              label,
            ).toEqual(
              before.filter((capability) => capability !== RETIRED_CRM_POST),
            );
            expect(now, label).not.toContain("eve.manage");
            compared += 1;
          }

          expect(compared).toBe(memberships.length);
        }));
    });
  },
);
