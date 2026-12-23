import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import type { z } from "zod";

import { readRow, readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import {
  asService,
  emptyRefusal,
  eveSession,
  tableWrites,
} from "./database-rules-harness";
import type { Values } from "./database-rules-harness";

const MONITOR_TYPES = [
  "ci_failure",
  "stale_pull_request",
  "failing_eval",
  "dependency_security_alert",
  "protected_area_pull_request",
  "budget_rate_limit",
] as const;

type Changes = Record<string, z.infer<ReturnType<typeof z.json>>>;

const STALE_LEASE = "stale_eve_engineering_monitor_lease";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "Eve's monitors, findings and shared context keep the rules they were built on, whichever migration last changed them (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { insert, create } = tableWrites(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const monitor = (
      tenant: string,
      id: string,
      more: Values = {},
    ): Values => ({
      tenant_id: tenant,
      id,
      monitor_type: "ci_failure",
      source_type: "schedule",
      schedule: "*/5 * * * *",
      owner_key: "platform",
      repo_owner: "Asymmetric-al",
      repo_name: "core",
      dedupe_window_seconds: 3600,
      freshness_window_seconds: 3600,
      policy_version: 1,
      next_run_at: "2026-01-01T00:00:00Z",
      enabled: "true",
      paused: "false",
      ...more,
    });

    const claimDoors = {
      claim_due_eve_engineering_monitors: async (
        tenant: string,
        now: string,
        seconds = 60,
      ) => {
        const answer = await asService(
          db,
          `SELECT id, lease_token FROM public.claim_due_eve_engineering_monitors($1::uuid, $2::timestamptz, 25, $3)`,
          [tenant, now, seconds],
        );

        return answer.ok ? answer.rows : answer.message;
      },
      claim_eve_engineering_monitor_for_worker: async (
        tenant: string,
        now: string,
        seconds = 60,
      ) => {
        const answer = await asService(
          db,
          `SELECT r ->> 'id' AS id, (r ->> 'lease_token')::uuid AS lease_token
             FROM unnest(ARRAY['due', 'off', 'paused', 'later']) AS name,
                  LATERAL (SELECT public.claim_eve_engineering_monitor_for_worker($1::uuid, name,
                             $2::timestamptz, $3) AS r OFFSET 0) AS claimed
            WHERE r IS NOT NULL`,
          [tenant, now, seconds],
        );

        return answer.ok ? answer.rows : answer.message;
      },
    };

    const doors = [
      [
        "claim_due_eve_engineering_monitors",
        "release_eve_engineering_monitor_lease",
      ],
      [
        "claim_eve_engineering_monitor_for_worker",
        "release_eve_engineering_monitor_lease_for_worker",
      ],
    ] as const;

    it("a monitor starts switched off and paused, is one of six types on this repository's schedule, and is unique by type", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "monitors");
        const table = "eve_engineering_monitor_configs";
        const { enabled, paused, ...started } = monitor(tenant, "start");

        expect([enabled, paused]).toEqual(["true", "false"]);
        await expect(insert(table, started)).resolves.toBe("accepted 1");
        await expect(
          db.query(
            `SELECT enabled, paused FROM public.${table} WHERE tenant_id = $1`,
            [tenant],
          ),
        ).resolves.toHaveProperty("rows", [{ enabled: false, paused: true }]);

        for (const column of ["enabled", "paused"]) {
          await expect(
            insert(table, {
              ...started,
              id: column,
              monitor_type: "failing_eval",
              [column]: null,
            }),
          ).resolves.toBe(emptyRefusal(table, column));
        }

        for (const monitor_type of MONITOR_TYPES.slice(1)) {
          await expect(
            insert(table, monitor(tenant, monitor_type, { monitor_type })),
            monitor_type,
          ).resolves.toBe("accepted 1");
        }

        for (const [column, value] of [
          ["monitor_type", "product_opportunity"],
          ["schedule", "* * * * *"],
          ["repo_name", "another"],
          ["repo_owner", "another"],
        ] as const) {
          await expect(
            insert(table, monitor(tenant, "other", { [column]: value })),
            column,
          ).resolves.toBe(`23514 ${table}_${column}_check`);
        }
      }));

    it.each(doors)(
      "%s leases only what is due, enabled, not paused and in that organization, once per lease, and %s ends only the current lease",
      (claim, release) =>
        inTx(db, async () => {
          const A = await eveOrg(db, "A");
          const B = await eveOrg(db, "B");
          const table = "eve_engineering_monitor_configs";

          for (const [id, monitor_type, more] of [
            ["due", "ci_failure", {}],
            ["off", "stale_pull_request", { enabled: "false" }],
            ["paused", "failing_eval", { paused: "true" }],
            [
              "later",
              "budget_rate_limit",
              { next_run_at: "2026-01-02T00:00:00Z" },
            ],
          ] as const) {
            await expect(
              insert(table, monitor(A, id, { monitor_type, ...more })),
            ).resolves.toBe("accepted 1");
          }

          await expect(insert(table, monitor(B, "due"))).resolves.toBe(
            "accepted 1",
          );

          const lease = async (tenant: string, now: string) => {
            const rows = await claimDoors[claim](tenant, now);
            expect(rows).toHaveLength(1);
            expect(rows?.[0]).toMatchObject({ id: "due" });

            return readText(readRow(rows?.[0]).lease_token);
          };

          const end = async (tenant: string, token: string) => {
            const answer = await asService(
              db,
              `SELECT public.${release}($1::uuid, 'due', $2::uuid, '2026-01-01T01:00:00Z', 'mark', repeat('x', 600))`,
              [tenant, token],
            );

            return answer.ok ? "ended" : answer.message;
          };

          for (const seconds of [29, 901]) {
            await expect(
              claimDoors[claim](A, "2026-01-01T00:00:00Z", seconds),
            ).resolves.toBe("invalid_eve_engineering_monitor_lease");
          }

          const first = await lease(A, "2026-01-01T00:00:00Z");
          await expect(
            claimDoors[claim](A, "2026-01-01T00:00:59Z"),
          ).resolves.toEqual([]);

          const second = await lease(A, "2026-01-01T00:01:00Z");
          expect(second).not.toBe(first);
          await expect(end(A, first)).resolves.toBe(STALE_LEASE);
          await expect(end(B, second)).resolves.toBe(STALE_LEASE);
          await expect(end(A, second)).resolves.toBe("ended");
          await expect(end(A, second)).resolves.toBe(STALE_LEASE);
          await expect(
            db.query(
              `SELECT lease_token, lease_expires_at, checkpoint, length(last_error_summary) AS error
                 FROM public.${table} WHERE tenant_id = $1 AND id = 'due'`,
              [A],
            ),
          ).resolves.toHaveProperty("rows", [
            {
              lease_token: null,
              lease_expires_at: null,
              checkpoint: "mark",
              error: 500,
            },
          ]);
          await expect(
            claimDoors[claim](A, "2026-01-01T00:59:59Z"),
          ).resolves.toEqual([]);
          await lease(B, "2026-01-01T00:00:00Z");
        }),
    );

    it("one call leases at most the number of monitors it asks for, earliest first, and may ask for 1 to 25", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "limit");

        for (const [index, monitor_type] of MONITOR_TYPES.slice(
          0,
          3,
        ).entries()) {
          await insert(
            "eve_engineering_monitor_configs",
            monitor(tenant, monitor_type, {
              monitor_type,
              next_run_at: `2026-01-0${3 - index}T00:00:00Z`,
            }),
          );
        }

        const claim = async (limit: number) => {
          const answer = await asService(
            db,
            "SELECT id FROM public.claim_due_eve_engineering_monitors($1::uuid, '2026-02-01T00:00:00Z', $2, 60)",
            [tenant, limit],
          );

          return answer.ok ? answer.rows : answer.message;
        };

        for (const limit of [0, 26]) {
          await expect(claim(limit)).resolves.toBe(
            "invalid_eve_engineering_monitor_lease",
          );
        }

        await expect(claim(1)).resolves.toEqual([{ id: "failing_eval" }]);
        await expect(claim(25)).resolves.toEqual([
          { id: "stale_pull_request" },
          { id: "ci_failure" },
        ]);
      }));

    it("a claim passes over a monitor another worker is claiming, without waiting (committed fixture, removed after)", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();
      const tenant = await eveOrg(db, "claim at once");

      try {
        await create("eve_engineering_monitor_configs", monitor(tenant, "due"));
        await inTx(other, async () => {
          await other.query(
            "SELECT 1 FROM public.eve_engineering_monitor_configs WHERE tenant_id = $1 FOR UPDATE",
            [tenant],
          );

          for (const [claim] of doors) {
            await inTx(db, async () => {
              await db.query("SET LOCAL lock_timeout = '2s'");
              await expect(
                claimDoors[claim](tenant, "2026-01-01T00:00:00Z"),
                claim,
              ).resolves.toEqual([]);
            });
          }
        });
      } finally {
        await other.end();
        await db.query(
          "DELETE FROM public.eve_engineering_monitor_configs WHERE tenant_id = $1",
          [tenant],
        );
        await db.query("DELETE FROM public.tenants WHERE id = $1", [tenant]);
      }
    });

    it("a finding is kept once per organization and key, belongs to a run of its own monitor, and holds only safe evidence of this repository", () =>
      inTx(db, async () => {
        const table = "eve_engineering_monitor_configs";

        const side = async (label: string) => {
          const tenant = await eveOrg(db, label);

          const run = async (id: string, monitor_type: string) => {
            await insert(table, monitor(tenant, id, { monitor_type }));

            return await create("eve_engineering_monitor_runs", {
              id: randomUUID(),
              tenant_id: tenant,
              monitor_id: id,
              session_id: await eveSession(db, { tenant }),
              policy_version: 1,
              status: "running",
              started_at: "2026-01-01T00:00:00Z",
            });
          };

          return {
            tenant,
            run: await run("ci", "ci_failure"),
            otherRun: await run("eval", "failing_eval"),
          };
        };

        const A = await side("A");
        const B = await side("B");
        const key = "d".repeat(64);

        const find = async (
          who: Awaited<ReturnType<typeof side>>,
          more: Partial<{
            run: string;
            signal: string;
            evidence: object;
          }> = {},
        ) => {
          const answer = await asService(
            db,
            `SELECT f.observation_count AS seen, f.run_id = $2::uuid AS latest, f.safe_evidence = $5::jsonb AS kept
               FROM public.upsert_eve_engineering_finding(gen_random_uuid(), $1::uuid, 'ci', $2::uuid, $3,
                      'pull:1', 'revision', now(), 'high', 'open', $4, 1, $5::jsonb, 'Failing') AS f`,
            [
              who.tenant,
              more.run ?? who.run,
              more.signal ?? "ci_failure",
              key,
              JSON.stringify(
                more.evidence ?? { repository: "Asymmetric-al/core" },
              ),
            ],
          );

          return answer.ok ? answer.rows : answer.message;
        };

        await expect(find(A)).resolves.toEqual([
          { seen: 1, latest: true, kept: true },
        ]);
        await expect(find(A)).resolves.toEqual([
          { seen: 2, latest: true, kept: true },
        ]);
        await expect(find(B)).resolves.toEqual([
          { seen: 1, latest: true, kept: true },
        ]);

        for (const run of [B.run, A.otherRun, randomUUID()]) {
          await expect(find(A, { run })).resolves.toBe(
            "eve_engineering_monitor_run_mismatch",
          );
        }

        await expect(find(A, { signal: "failing_eval" })).resolves.toBe(
          "eve_engineering_monitor_type_mismatch",
        );

        const repository = "Asymmetric-al/core";
        const size = JSON.stringify({ repository, note: "" }).length + 3;

        await expect(
          find(A, {
            evidence: { repository, note: "x".repeat(16_384 - size) },
          }),
        ).resolves.toEqual([{ seen: 3, latest: true, kept: true }]);

        for (const evidence of [
          { repository, note: "x".repeat(16_385 - size) },
          { repository: "someone/else" },
          { repository, note: "a donor" },
          { repository, note: "a prompt" },
        ]) {
          await expect(find(A, { evidence })).resolves.toMatch(
            /violates check constraint "eve_engineering_findings_safe_evidence_check"$/,
          );
        }
      }));

    it("the monitor steps refuse a request that does not carry the service key", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "service only");
        await db.query(
          `SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true),
                  set_config('request.jwt.claim.role', 'authenticated', true)`,
        );
        await db.query("SET LOCAL ROLE service_role");

        for (const call of [
          "claim_due_eve_engineering_monitors($1::uuid, now(), 1, 60)",
          "release_eve_engineering_monitor_lease($1::uuid, 'due', $1::uuid, now(), NULL, NULL)",
          "upsert_eve_engineering_finding($1::uuid, $1::uuid, 'ci', $1::uuid, '', '', '', now(), '', '', '', 1, '{}', '')",
        ]) {
          await expect(
            tableWrites(db).outcome(`SELECT public.${call}`, [tenant]),
            call,
          ).resolves.toBe(
            "P0001 eve_engineering_monitor_service_role_required",
          );
        }
      }));

    it.each(["service", "session"] as const)(
      "shared context through the %s functions stays in one owned session: claims, conflicts and resolutions name only claims of the same organization, session and field",
      (door) =>
        inTx(db, async () => {
          const who = await verifiedOperator(db, await eveOrg(db, "A"));
          const B = await verifiedOperator(db, await eveOrg(db, "B"));
          const root = await eveSession(db, who);
          const otherRoot = await eveSession(db, who);
          const colleague = await verifiedOperator(db, who.tenant);
          const colleagueRoot = await eveSession(db, colleague);

          const call = async (
            name: string,
            ...documents: (Changes | null)[]
          ) => {
            const bodies = documents.map(
              (document) => document && JSON.stringify(document),
            );

            const answer =
              door === "service"
                ? await asService(
                    db,
                    `SELECT public.${name}(${bodies.map((_, index) => `$${index + 1}::jsonb`).join(", ")})`,
                    bodies,
                  )
                : await asCaller(
                    db,
                    who,
                    `SELECT public.${name}_for_session($1::uuid, ${bodies.map((_, index) => `$${index + 2}::jsonb`).join(", ")})`,
                    [who.tenant, ...bodies],
                  );

            return answer.ok ? "accepted" : answer.message;
          };

          const claim = (more: Changes = {}) => ({
            id: randomUUID(),
            tenant_id: who.tenant,
            root_session_id: root,
            session_id: root,
            accountable_run_id: root,
            writer_subagent_id: "reviewer",
            schema_version: 1,
            category: "finding",
            field_path: "repo.status",
            value: { ok: true },
            provenance: { source: "test" },
            confidence_bps: 8000,
            risk: "low",
            evidence: [{ kind: "test" }],
            relationship: "independent",
            related_claim_ids: [],
            created_at: "2026-01-01T00:00:00Z",
            ...more,
          });

          const append = (
            body: ReturnType<typeof claim>,
            conflict: Changes | null = null,
          ) => call("append_eve_shared_context_claim", body, conflict);

          const first = claim();
          const elsewhere = claim({ root_session_id: otherRoot });
          const otherField = claim({ field_path: "repo.owner" });

          for (const body of [first, elsewhere, otherField]) {
            await expect(append(body)).resolves.toBe("accepted");
          }

          for (const root_session_id of [
            await eveSession(db, B),
            await eveSession(db, { tenant: B.tenant, user: who.user }),
            randomUUID(),
            ...(door === "session" ? [colleagueRoot] : []),
          ]) {
            await expect(append(claim({ root_session_id }))).resolves.toBe(
              "eve_shared_context_session_ownership_required",
            );
          }

          for (const related of [elsewhere.id, otherField.id, randomUUID()]) {
            await expect(
              append(
                claim({
                  relationship: "supports",
                  related_claim_ids: [first.id, related],
                }),
              ),
            ).resolves.toBe("invalid_eve_shared_context_relationship");
          }

          const second = claim({
            relationship: "contradicts",
            related_claim_ids: [first.id],
          });

          const conflict = (more: Changes = {}) => ({
            id: randomUUID(),
            tenant_id: who.tenant,
            root_session_id: root,
            field_path: "repo.status",
            claim_ids: [first.id, second.id],
            risk: "low",
            created_at: "2026-01-01T00:00:00Z",
            ...more,
          });

          const wrongConflicts: Changes[] = [
            { root_session_id: otherRoot },
            { field_path: "repo.owner" },
            { claim_ids: [first.id, otherField.id] },
            { claim_ids: [second.id, elsewhere.id] },
            { claim_ids: [first.id, first.id] },
            ...(door === "service" ? [{ tenant_id: B.tenant }] : []),
          ];

          for (const more of wrongConflicts) {
            await expect(
              append(second, conflict(more)),
              JSON.stringify(more),
            ).resolves.toBe("invalid_eve_shared_context_conflict");
          }

          const open = conflict();
          await expect(append(second, open)).resolves.toBe("accepted");

          const resolution = (more: Changes = {}) => ({
            id: randomUUID(),
            tenant_id: who.tenant,
            conflict_id: open.id,
            resolver_actor_id: who.user,
            policy_id: "eve-shared-context-v1",
            selected_claim_ids: [second.id],
            evidence: [{ kind: "review" }],
            outcome: "Chosen",
            created_at: "2026-01-01T00:00:00Z",
            ...more,
          });

          const resolve = (more: Changes = {}) =>
            call("resolve_eve_shared_context_conflict", resolution(more));

          const wrongResolutions: Changes[] = [
            { selected_claim_ids: [second.id, otherField.id] },
            { conflict_id: randomUUID() },
            ...(door === "service" ? [{ tenant_id: B.tenant }] : []),
          ];

          for (const more of wrongResolutions) {
            await expect(resolve(more)).resolves.toBe(
              "invalid_eve_shared_context_resolution",
            );
          }

          await expect(
            asCaller(
              db,
              B,
              "SELECT public.resolve_eve_shared_context_conflict_for_session($1::uuid, $2::jsonb)",
              [
                B.tenant,
                JSON.stringify(
                  resolution({
                    tenant_id: B.tenant,
                    resolver_actor_id: B.user,
                  }),
                ),
              ],
            ),
            "another organization's operator, naming their own organization",
          ).resolves.toMatchObject({
            ok: false,
            message: "invalid_eve_shared_context_resolution",
          });

          await expect(resolve()).resolves.toBe("accepted");
          await expect(resolve()).resolves.toMatch(
            /eve_shared_context_resolutions_conflict_id_key/,
          );
          await expect(
            db.query(
              `SELECT (SELECT count(*)::int FROM public.eve_shared_context_claims WHERE tenant_id = $1) AS claims,
                      (SELECT count(*)::int FROM public.eve_shared_context_conflicts WHERE tenant_id = $1) AS conflicts,
                      (SELECT count(*)::int FROM public.eve_shared_context_resolutions WHERE tenant_id = $1) AS resolutions`,
              [who.tenant],
            ),
          ).resolves.toHaveProperty("rows", [
            { claims: 4, conflicts: 1, resolutions: 1 },
          ]);
        }),
    );

    it("shared context is append-only for the service role", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT name, privilege
             FROM unnest(ARRAY['eve_shared_context_claims', 'eve_shared_context_conflicts',
                               'eve_shared_context_resolutions']) AS name,
                  unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) AS privilege
            WHERE has_table_privilege('service_role', 'public.' || name, privilege)
               OR (privilege = 'UPDATE' AND has_any_column_privilege('service_role', 'public.' || name, privilege))`,
        );

        expect(readRows(rows)).toEqual([]);
      }));
  },
);
