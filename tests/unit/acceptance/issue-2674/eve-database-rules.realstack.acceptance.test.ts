import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readBoolean,
  readColumn,
  readRows,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  caller,
  eveOrg,
  inTx,
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type { Caller } from "../issue-2681/eve-human-commands-harness";
import { role } from "../issue-2681/wp8a-p2r1a-harness";
import { emptyRefusal, tableWrites } from "./database-rules-harness";
import type { Values } from "./database-rules-harness";

const KILL_SWITCHES = [
  "all_automation",
  "active_runs",
  "github_actions",
  "production_writes",
  "sandbox_networking",
  "dynamic_workflows",
  "model_policy_changes",
  "force_approval",
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "Eve's audit, kill switch and session tables keep the rules they were built on, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { outcome, insert, create, change } = tableWrites(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("eve_audit_events lets the service role add an event, and never change or delete one", () =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "audit rules");
        await role(db, "service_role");

        const table = "eve_audit_events";
        const refusal = `42501 permission denied for table ${table}`;

        const id = await create(table, {
          tenant_id: tenant,
          actor_id: "eve-service",
          identity_mode: "service",
          initiator_type: "system",
          initiator_id: "nightly",
          policy_id: "database-rules",
          policy_status: "ready",
          action: "audit.check",
          result: "blocked",
          evidence_summary: "Evidence",
          change_summary: "Change",
          decision_summary: "Decision",
        });

        await expect(change(table, id, "result", "succeeded")).resolves.toBe(
          refusal,
        );
        await expect(
          outcome(`DELETE FROM public.${table} WHERE id = $1`, [id]),
        ).resolves.toBe(refusal);
        await expect(outcome(`TRUNCATE public.${table}`)).resolves.toBe(
          refusal,
        );

        const column = await db.query<{ updatable: boolean }>(
          "SELECT has_any_column_privilege('service_role', $1, 'UPDATE') AS updatable",
          [`public.${table}`],
        );

        expect(
          readBoolean(column.rows[0]?.updatable),
          "an UPDATE grant on any single column",
        ).toBe(false);
      }));

    it.each([
      [
        "eve_audit_events",
        [
          "id",
          "tenant_id",
          "run_id",
          "actor_id",
          "actor_profile_id",
          "actor_role",
          "identity_mode",
          "initiator_type",
          "initiator_id",
          "policy_id",
          "policy_status",
          "governance_state_version",
          "action",
          "target",
          "result",
          "model_role",
          "subagent_name",
          "tool_name",
          "evidence_summary",
          "change_summary",
          "decision_summary",
          "debug_metadata",
          "redaction_version",
          "retention_category",
          "expires_at",
          "created_at",
        ],
      ],
      [
        "eve_session_ownership",
        [
          "session_id",
          "tenant_id",
          "owner_actor_id",
          "owner_profile_id",
          "actor_role",
          "identity_mode",
          "initiator_type",
          "initiator_id",
          "created_at",
          "updated_at",
        ],
      ],
      [
        "eve_replay_artifacts",
        [
          "artifact_kind",
          "byte_size",
          "category",
          "content_type",
          "created_at",
          "deletion_started_at",
          "expires_at",
          "id",
          "owner_profile_id",
          "redacted_summary",
          "redaction_version",
          "run_id",
          "sha256",
          "status",
          "storage_bucket",
          "storage_deleted_at",
          "storage_path",
          "tenant_id",
          "updated_at",
          "uploaded_at",
        ],
      ],
      [
        "eve_notification_channel_configs",
        [
          "channel",
          "created_at",
          "dedupe_window_seconds",
          "destination_key",
          "enabled",
          "max_attempts",
          "minimum_severity",
          "paused",
          "policy_version",
          "retry_base_seconds",
          "rich_detail_enabled",
          "tenant_id",
          "updated_at",
        ],
      ],
      [
        "eve_notification_records",
        [
          "attempt_count",
          "channel",
          "created_at",
          "dedupe_key",
          "delivery_expires_at",
          "destination_class",
          "finding_id",
          "id",
          "idempotency_key",
          "last_error_code",
          "lease_expires_at",
          "lease_token",
          "next_attempt_at",
          "provider_message_id",
          "provider_response_class",
          "recipient_profile_id",
          "retention_category",
          "retention_expires_at",
          "safe_envelope",
          "status",
          "tenant_id",
          "updated_at",
        ],
      ],
    ])(
      "%s has no column that nobody checked for prompts, reasoning, payloads, provider secrets or messages",
      async (table, checked) => {
        const { rows } = await db.query<{ name: string }>(
          `SELECT attname::text AS name FROM pg_attribute
            WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
          [`public.${table}`],
        );

        expect(
          rows
            .map(({ name }) => name)
            .filter((name) => !checked.includes(name)),
          `${table} must never store a prompt, model reasoning, a payload, a continuation token, a provider secret or a message (docs/adr/0020-eve-audit-tracer.md, 0025-eve-retention-replay-lifecycle.md, 0027-eve-admin-auth-session-ownership.md, 0037-eve-email-discord-notifications.md). If the new column holds none of these, add its name to this list`,
        ).toEqual([]);
      },
    );

    it("eve_governance_state holds exactly the eight kill switches, each true or false", () =>
      inTx(db, async () => {
        await role(db, "service_role");

        const set = (expression: string, name: string) =>
          outcome(
            `UPDATE public.eve_governance_state
                SET kill_switch_state = kill_switch_state ${expression}
              WHERE id = 'global' RETURNING id`,
            [name],
          );

        const refusal = "23514 eve_governance_state_kill_switch_shape_check";
        const turnOn = "|| jsonb_build_object($1::text, true)";

        for (const name of KILL_SWITCHES) {
          await expect(
            set("- $1::text", name),
            `${name} removed`,
          ).resolves.toBe(refusal);
          await expect(
            set("|| jsonb_build_object($1::text, 'on'::text)", name),
            `${name} set to text`,
          ).resolves.toBe(refusal);
          await expect(set(turnOn, name), `${name} turned on`).resolves.toBe(
            "accepted 1",
          );
        }

        await expect(set(turnOn, "another_switch")).resolves.toBe(refusal);
      }));

    it("a kill switch change raises the version by one and is audited to its operator and organization, and a second operator who expects an older or a newer version changes and records nothing", () =>
      inTx(db, async () => {
        const first = await verifiedOperator(db, await eveOrg(db, "first"));
        const second = await verifiedOperator(db, await eveOrg(db, "second"));
        const audits = [randomUUID(), randomUUID(), randomUUID()] as const;

        const governance = async () =>
          (
            await db.query<{ version: number; on: boolean; by: string }>(
              `SELECT state_version::int AS version,
                      (kill_switch_state ->> 'force_approval')::boolean AS on,
                      updated_by_profile_id AS by
                 FROM public.eve_governance_state WHERE id = 'global'`,
            )
          ).rows[0];

        const recorded = async () =>
          readRows(
            (
              await db.query(
                `SELECT id, tenant_id, actor_id, actor_profile_id, initiator_id, action, target,
                      result, redaction_version, governance_state_version::int AS version
                 FROM public.eve_audit_events
                WHERE id = ANY($1::uuid[]) OR tenant_id = ANY($1::uuid[])`,
                [[...audits, first.tenant, second.tenant]],
              )
            ).rows,
          );

        const before = await governance();
        const version = Number(readColumn(before, "version"));
        const on = !readBoolean(readColumn(before, "on"));

        const set = (
          operator: Caller,
          enabled: boolean,
          expected: number,
          audit: string,
        ) =>
          asCaller(
            db,
            operator,
            "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'force_approval', $2::boolean, $3::bigint, $4::uuid, 'Drill') AS r",
            [operator.tenant, enabled, expected, audit],
          );

        const accepted = await set(first, on, version, audits[0]);
        const after = { version: version + 1, on, by: first.user };

        const event = {
          id: audits[0],
          tenant_id: first.tenant,
          actor_id: first.user,
          actor_profile_id: first.user,
          initiator_id: first.user,
          action: "kill_switch.set",
          target: "kill_switch:force_approval",
          result: "succeeded",
          redaction_version: "eve-audit-v1",
          version: version + 1,
        };

        expect(accepted.ok, accepted.message).toBe(true);
        await expect(governance()).resolves.toEqual(after);
        await expect(recorded()).resolves.toEqual([event]);

        for (const [expected, audit] of [
          [version, audits[1]],
          [version + 2, audits[2]],
        ] as const) {
          await expect(
            set(second, !on, expected, audit),
          ).resolves.toMatchObject({
            ok: false,
            message: "stale_eve_governance_state",
          });
          await expect(governance()).resolves.toEqual(after);
          await expect(recorded()).resolves.toEqual([event]);
        }
      }));

    it("set_eve_kill_switch refuses service_role (D-18, AL-2261: live operator calls run through set_eve_kill_switch_for_operator on caller sessions)", () =>
      inTx(db, async () => {
        await role(db, "service_role");

        await expect(
          outcome(
            `SELECT public.set_eve_kill_switch('force_approval', true, state_version, $1::uuid,
                      'operator', NULL, 'admin', NULL, 'authenticated_admin', 'operator', 'Drill')
               FROM public.eve_governance_state WHERE id = 'global'`,
            [randomUUID()],
          ),
        ).resolves.toMatch(/^42501 /);
      }));

    it("Eve's release switch, a new launch permission and a new notification channel start switched off, so a person must switch each on", () =>
      inTx(db, async () => {
        const { tenant, user } = await caller(
          db,
          await eveOrg(db, "closed defaults"),
          "admin",
        );

        await expect(
          insert("eve_launch_permission_grants", {
            tenant_id: tenant,
            profile_id: user,
            permission: "release.activate",
            granted_by_profile_id: user,
            reason: "Closed default",
          }),
        ).resolves.toBe("accepted 1");
        await expect(
          insert("eve_notification_channel_configs", {
            tenant_id: tenant,
            channel: "discord",
            minimum_severity: "high",
            destination_key: "discord:ops-primary",
            dedupe_window_seconds: 3600,
            max_attempts: 5,
            retry_base_seconds: 60,
            policy_version: 1,
          }),
        ).resolves.toBe("accepted 1");

        await db.query("DELETE FROM public.eve_governance_state");
        await db.query(
          "INSERT INTO public.eve_governance_state DEFAULT VALUES",
        );

        const { rows } = await db.query(
          `SELECT s.release_enabled, s.policy_status, g.is_active, c.enabled, c.paused, c.rich_detail_enabled
             FROM public.eve_launch_permission_grants AS g
             JOIN public.eve_notification_channel_configs AS c USING (tenant_id)
            CROSS JOIN public.eve_governance_state AS s
            WHERE tenant_id = $1`,
          [tenant],
        );

        expect(rows).toEqual([
          {
            release_enabled: false,
            policy_status: "not_configured",
            is_active: false,
            enabled: false,
            paused: true,
            rich_detail_enabled: false,
          },
        ]);
      }));

    it("each kind of Eve record keeps its retention period, and telemetry, notifications and launch evidence stay metadata only", async () => {
      const { rows } = await db.query(
        "SELECT category, retention_days, metadata_only FROM public.eve_retention_categories ORDER BY category",
      );

      expect(rows).toEqual([
        { category: "audit_record", retention_days: 180, metadata_only: false },
        {
          category: "gateway_telemetry",
          retention_days: 30,
          metadata_only: true,
        },
        {
          category: "launch_manifest",
          retention_days: 365,
          metadata_only: true,
        },
        {
          category: "notification_record",
          retention_days: 180,
          metadata_only: true,
        },
        {
          category: "replay_artifact",
          retention_days: 180,
          metadata_only: false,
        },
        { category: "run_summary", retention_days: 180, metadata_only: false },
      ]);
    });

    it("a replay file is JSON or plain text, not empty and at most 5 MB", () =>
      inTx(db, async () => {
        const { tenant, user } = await caller(
          db,
          await eveOrg(db, "replay files"),
          "admin",
        );

        const store = (content_type: string, byte_size: number) =>
          insert("eve_replay_artifacts", {
            tenant_id: tenant,
            owner_profile_id: user,
            artifact_kind: "replay",
            storage_path: `${tenant}/${user}/${randomUUID()}.json`,
            redacted_summary: "Redacted replay",
            content_type,
            byte_size,
            expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          });

        for (const type of ["application/json", "text/plain"]) {
          await expect(store(type, 5_000_000)).resolves.toBe("accepted 1");
        }

        for (const size of [5_000_001, 0, -1]) {
          await expect(
            store("application/json", size),
            `${size} bytes`,
          ).resolves.toBe("23514 eve_replay_artifacts_byte_size_check");
        }

        await expect(store("text/html", 1)).resolves.toBe(
          "23514 eve_replay_artifacts_content_type_check",
        );
      }));

    it("two notifications of one organization never share the key the provider uses to drop repeats, delivered or not, and an envelope that names a secret is refused", () =>
      inTx(db, async () => {
        const now = Date.now();

        const notify = (tenant: string, status = "pending", details = {}) =>
          insert("eve_notification_records", {
            id: randomUUID(),
            tenant_id: tenant,
            channel: "discord",
            destination_class: "discord:ops-primary",
            safe_envelope: JSON.stringify({
              version: "eve-notification-v1",
              sourceKind: "engineering_monitor",
              redactionVersion: "eve-notification-redaction-v1",
              ...details,
            }),
            dedupe_key: randomUUID().replaceAll("-", "").repeat(2),
            idempotency_key: "eve-one-delivery",
            status,
            next_attempt_at: new Date(now).toISOString(),
            delivery_expires_at: new Date(now + 3_600_000).toISOString(),
            retention_category: "notification_record",
            retention_expires_at: new Date(now + 86_400_000).toISOString(),
          });

        for (const first of ["pending", "delivered"]) {
          const tenant = await eveOrg(db, `one ${first}`);
          await expect(notify(tenant, first), first).resolves.toBe(
            "accepted 1",
          );
          await expect(notify(tenant), first).resolves.toBe(
            "23505 eve_notification_records_tenant_id_idempotency_key_key",
          );
        }

        await expect(
          notify(await eveOrg(db, "unsafe envelope"), "pending", {
            decisionSummary: "The provider password was printed.",
          }),
        ).resolves.toBe("23514 eve_notification_records_safe_envelope_check");
      }));

    it("eve_session_ownership ties an admin session to the admin who started it and a service session to no person", () =>
      inTx(db, async () => {
        const { tenant, user } = await caller(
          db,
          await eveOrg(db, "session rules"),
          "admin",
        );

        await role(db, "service_role");

        const admin = {
          tenant_id: tenant,
          identity_mode: "admin",
          owner_actor_id: user,
          owner_profile_id: user,
          initiator_type: "authenticated_admin",
          initiator_id: user,
        };

        const service = {
          tenant_id: tenant,
          identity_mode: "service",
          owner_actor_id: "eve-service",
          owner_profile_id: null,
          initiator_type: "schedule",
          initiator_id: "nightly",
        };

        const own = (values: Values) =>
          insert("eve_session_ownership", {
            session_id: randomUUID(),
            ...values,
          });

        await expect(own(admin)).resolves.toBe("accepted 1");

        for (const initiator_type of ["admin", "schedule", "system"]) {
          await expect(own({ ...service, initiator_type })).resolves.toBe(
            "accepted 1",
          );
        }

        for (const values of [
          { ...admin, owner_profile_id: null },
          { ...admin, initiator_id: "someone-else" },
          { ...admin, initiator_type: "admin" },
          { ...service, owner_profile_id: user },
          { ...service, initiator_type: "authenticated_admin" },
          { ...service, initiator_type: "anonymous" },
          { ...service, identity_mode: "github_bot" },
        ]) {
          await expect(own(values), JSON.stringify(values)).resolves.toBe(
            "23514 eve_session_ownership_check",
          );
        }

        for (const column of ["session_id", "owner_actor_id", "initiator_id"]) {
          await expect(own({ ...admin, [column]: null })).resolves.toBe(
            emptyRefusal("eve_session_ownership", column),
          );

          for (const value of ["  ", "x".repeat(201)]) {
            await expect(own({ ...service, [column]: value })).resolves.toBe(
              `23514 eve_session_ownership_${column}_check`,
            );
          }
        }
      }));
  },
);
