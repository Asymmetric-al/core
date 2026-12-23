import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRoleInTx,
  attempt,
  caller,
  eveOrg,
  humanContext,
  inTx,
  onOperatorList,
  revoke,
  suspend,
} from "./eve-human-commands-harness";
import type { Answer, Caller } from "./eve-human-commands-harness";
import {
  finding,
  lifecycleOf,
  rowOf,
  runSummary,
} from "./eve-retention-lane-harness";
import { Replay } from "../issue-2674/privileges-harness";
import { readRow, readRows, readText } from "./postgres-result";

const DECISION_SUMMARY =
  "notification.configuration_updated succeeded. Rationale: A platform owner changed an app-owned notification setting.. Policy: eve-email-discord-notifications-v1 (updated). Risk: External operator delivery configuration. Follow-up: Pause or disable the channel in Mission Control..";

type Change = {
  enabled?: boolean;
  paused?: boolean;
  minimumSeverity?: string;
  richDetailEnabled?: boolean;
};

type Options = {
  aal?: string;
  headers?: Record<string, string> | null;
  requestId?: string;
};

const auditOrder = (left: unknown[], right: unknown[]) => {
  const x = left.join(",");
  const y = right.join(",");

  return Number(x > y) - Number(x < y);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 Eve human commands, B: notification settings under the guard, and the monitor decision's organization (real stack, every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      const A = await eveOrg(db, "A");
      const B = await eveOrg(db, "B");
      const opA = await caller(db, A, "admin");
      await onOperatorList(db, opA);
      const opB = await caller(db, B, "admin");
      await onOperatorList(db, opB);

      const colleagueA = await caller(db, A, "admin");
      await onOperatorList(db, colleagueA);

      return {
        A,
        B,
        opA,
        opB,
        colleagueA,
        adminA: await caller(db, A, "admin"),
      };
    }

    async function asOperator(
      who: Caller,
      sql: string,
      params: unknown[],
      options: Options = {},
    ): Promise<Answer> {
      const ctx = await humanContext(db, who, options.headers ?? null);

      const claims = JSON.stringify({
        ...readRow(JSON.parse(ctx.claims)),
        aal: options.aal ?? "aal2",
      });

      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [claims, ctx.headers],
      );
      await db.query("SET LOCAL ROLE authenticated");
      const answer = await attempt(db, sql, params);
      await db.query("RESET ROLE");
      await db.query(
        "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
      );

      return answer;
    }

    const setChannel = (
      who: Caller,
      channel: string,
      change: Change,
      options: Options = {},
    ) =>
      asOperator(
        who,
        "SELECT public.set_eve_notification_channel($1, $2::boolean, $3::boolean, $4, $5::boolean, $6::uuid) AS r",
        [
          channel,
          change.enabled ?? null,
          change.paused ?? null,
          change.minimumSeverity ?? null,
          change.richDetailEnabled ?? null,
          options.requestId ?? randomUUID(),
        ],
        options,
      );

    const setRecipient = (
      who: Caller,
      profile: string,
      enabled: boolean,
      optedOut: boolean,
      options: Options = {},
    ) =>
      asOperator(
        who,
        "SELECT public.set_eve_notification_recipient($1::uuid, $2::boolean, $3::boolean, $4::uuid) AS r",
        [profile, enabled, optedOut, options.requestId ?? randomUUID()],
        options,
      );

    const answer = (a: Answer) => {
      if (!a.ok) {
        throw new Error(`refused: ${a.code} ${a.message}`);
      }

      return readRow(a.rows[0]).r;
    };

    async function notificationState(tenant: string) {
      const rows = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows).map((r) =>
          readRow(r.row),
        );

      return {
        channels: await rows(
          "SELECT to_jsonb(c) AS row FROM public.eve_notification_channel_configs AS c WHERE c.tenant_id = $1 ORDER BY c.channel",
        ),
        recipients: await rows(
          "SELECT to_jsonb(r) AS row FROM public.eve_notification_recipient_configs AS r WHERE r.tenant_id = $1 ORDER BY r.profile_id",
        ),
        audit: await rows(
          "SELECT to_jsonb(e) AS row FROM public.eve_audit_events AS e WHERE e.tenant_id = $1 AND e.action = 'notification.configuration_updated' ORDER BY e.created_at, e.id",
        ),
      };
    }

    async function governanceVersion() {
      return Number(
        readRow(
          (
            await db.query(
              "SELECT state_version FROM public.eve_governance_state WHERE id = 'global'",
            )
          ).rows[0],
        ).state_version,
      );
    }

    function auditOf(who: Caller, tenant: string, version: number) {
      return {
        tenant_id: tenant,
        run_id: null,
        actor_id: who.user,
        actor_profile_id: who.user,
        actor_role: "super_admin",
        identity_mode: "admin",
        initiator_type: "authenticated_admin",
        initiator_id: who.user,
        policy_id: "eve-email-discord-notifications-v1",
        policy_status: "updated",
        governance_state_version: version,
        action: "notification.configuration_updated",
        result: "succeeded",
        tool_name: "eve_notification_configuration",
        subagent_name: null,
        model_role: "not_used",
        decision_summary: DECISION_SUMMARY,
        debug_metadata: {},
        redaction_version: "eve-audit-v1",
        retention_category: "audit_record",
      };
    }

    describe("A's administrator who is a platform operator acts in A, and every row names A and the caller", () => {
      it("saves a channel: the first save writes both channels' defaults and applies the change, a later save changes only what it names, and each writes one audit row", () =>
        inTx(db, async () => {
          const { A, opA } = await world();
          const version = await governanceVersion();
          const first = randomUUID();
          expect((await notificationState(A)).channels).toEqual([]);

          expect(
            answer(
              await setChannel(
                opA,
                "email",
                { enabled: true, minimumSeverity: "high" },
                { requestId: first },
              ),
            ),
          ).toEqual({ channel: "email", updated: true });
          const afterFirst = await notificationState(A);
          expect(afterFirst.channels).toEqual([
            expect.objectContaining({
              tenant_id: A,
              channel: "discord",
              enabled: false,
              paused: true,
              minimum_severity: "high",
              rich_detail_enabled: false,
              destination_key: "discord:ops-primary",
              dedupe_window_seconds: 3600,
              max_attempts: 3,
              retry_base_seconds: 60,
              policy_version: version,
            }),
            expect.objectContaining({
              tenant_id: A,
              channel: "email",
              enabled: true,
              paused: true,
              minimum_severity: "high",
              rich_detail_enabled: false,
              destination_key: "platform-owners",
              dedupe_window_seconds: 21_600,
              max_attempts: 3,
              retry_base_seconds: 60,
              policy_version: version,
            }),
          ]);
          expect(afterFirst.audit).toHaveLength(1);
          expect(afterFirst.audit[0]).toMatchObject({
            ...auditOf(opA, A, version),
            target: "notification:email",
            evidence_summary: `{"requestId":"${first}"}`,
            change_summary:
              '{"kind":"channel","channel":"email","enabled":true,"minimumSeverity":"high"}',
          });

          answer(await setChannel(opA, "email", { paused: false }));
          answer(await setChannel(opA, "discord", { richDetailEnabled: true }));
          const after = await notificationState(A);
          expect(after.channels).toEqual([
            expect.objectContaining({
              channel: "discord",
              enabled: false,
              paused: true,
              minimum_severity: "high",
              rich_detail_enabled: true,
              destination_key: "discord:ops-primary",
              dedupe_window_seconds: 3600,
              policy_version: version,
            }),
            expect.objectContaining({
              channel: "email",
              enabled: true,
              paused: false,
              minimum_severity: "high",
              rich_detail_enabled: false,
            }),
          ]);
          expect(
            after.audit
              .map((row) => [row.target, row.change_summary])
              .sort(auditOrder),
          ).toEqual(
            [
              [
                "notification:email",
                '{"kind":"channel","channel":"email","enabled":true,"minimumSeverity":"high"}',
              ],
              [
                "notification:email",
                '{"kind":"channel","channel":"email","paused":false}',
              ],
              [
                "notification:discord",
                '{"kind":"channel","channel":"discord","richDetailEnabled":true}',
              ],
            ].sort(auditOrder),
          );
        }));

      it("sets a recipient who is an operator and a live administrator of A with an email, turns them off again, and audits each change in A", () =>
        inTx(db, async () => {
          const { A, opA, colleagueA } = await world();
          const version = await governanceVersion();

          expect(
            answer(await setRecipient(opA, colleagueA.user, true, false)),
          ).toEqual({
            profileId: colleagueA.user,
            enabled: true,
            optedOut: false,
          });
          expect(
            answer(await setRecipient(opA, opA.user, true, false)),
          ).toEqual({ profileId: opA.user, enabled: true, optedOut: false });
          answer(await setRecipient(opA, colleagueA.user, false, true));

          const state = await notificationState(A);
          expect(
            state.recipients.map((row) => [
              row.profile_id,
              row.enabled,
              row.opted_out,
            ]),
          ).toEqual(
            [
              [colleagueA.user, false, true],
              [opA.user, true, false],
            ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
          );
          expect(state.audit).toHaveLength(3);
          expect(state.audit).toEqual(
            expect.arrayContaining(
              [
                [colleagueA.user, true, false],
                [opA.user, true, false],
                [colleagueA.user, false, true],
              ].map(([profile, enabled, optedOut]) => {
                const expected: unknown = expect.objectContaining({
                  ...auditOf(opA, A, version),
                  target: `notification-recipient:${profile}`,
                  change_summary: `{"kind":"recipient","profileId":"${profile}","enabled":${enabled},"optedOut":${optedOut}}`,
                });

                return expected;
              }),
            ),
          );
        }));

      it("refuses as missing a profile that is not both an operator and a live administrator of A with an email, writing nothing", () =>
        inTx(db, async () => {
          const { A, opA, adminA } = await world();
          const staff = await caller(db, A, "staff");
          const donor = await caller(db, A, "donor");
          const revoked = await caller(db, A, "admin");
          await revoke(db, revoked);
          const blank = await caller(db, A, "admin");
          await db.query(
            "UPDATE public.profiles SET email = '   ' WHERE id = $1",
            [blank.user],
          );

          for (const operator of [staff, donor, revoked, blank]) {
            await onOperatorList(db, operator);
          }

          const before = await notificationState(A);

          for (const profile of [
            adminA.user,
            staff.user,
            donor.user,
            revoked.user,
            blank.user,
            randomUUID(),
          ]) {
            await expect(
              setRecipient(opA, profile, true, false),
              profile,
            ).resolves.toMatchObject({
              ok: false,
              code: "P0002",
              message: "missing_eve_notification_recipient",
            });
          }

          await expect(notificationState(A)).resolves.toEqual(before);
        }));

      it("refuses a channel the notifications do not have", () =>
        inTx(db, async () => {
          const { A, opA } = await world();
          const before = await notificationState(A);

          await expect(
            setChannel(opA, "sms", { enabled: true }),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
          await expect(notificationState(A)).resolves.toEqual(before);
        }));
    });

    describe("the organization comes from the session", () => {
      it("names B's administrator as a recipient from A: answers as missing, and nothing changes in A or B", () =>
        inTx(db, async () => {
          const { A, B, opA, opB } = await world();
          answer(await setRecipient(opB, opB.user, true, false));
          const beforeA = await notificationState(A);
          const beforeB = await notificationState(B);

          await expect(
            setRecipient(opA, opB.user, false, true),
          ).resolves.toMatchObject({
            ok: false,
            code: "P0002",
            message: "missing_eve_notification_recipient",
          });
          await expect(notificationState(A)).resolves.toEqual(beforeA);
          await expect(notificationState(B)).resolves.toEqual(beforeB);
        }));

      it("a save in A leaves B's channels and audit as they were", () =>
        inTx(db, async () => {
          const { A, B, opA, opB } = await world();
          answer(await setChannel(opB, "email", { enabled: true }));
          const beforeB = await notificationState(B);

          answer(await setChannel(opA, "email", { enabled: false }));
          await expect(notificationState(B)).resolves.toEqual(beforeB);
          expect((await notificationState(A)).channels).toEqual([
            expect.objectContaining({ tenant_id: A, channel: "discord" }),
            expect.objectContaining({
              tenant_id: A,
              channel: "email",
              enabled: false,
            }),
          ]);
        }));

      it("refuses a request whose tenant header names another organization (42501) or none (22004), writing nothing", () =>
        inTx(db, async () => {
          const { A, B, opA, adminA } = await world();
          const beforeA = await notificationState(A);
          const beforeB = await notificationState(B);

          const elsewhere = {
            "x-asym-tenant": B,
            "x-asym-assignment": opA.assignment,
          };

          const nowhere = { "x-asym-assignment": opA.assignment };

          for (const [headers, code] of [
            [elsewhere, "42501"],
            [nowhere, "22004"],
          ] as const) {
            await expect(
              setChannel(opA, "email", { enabled: true }, { headers }),
            ).resolves.toMatchObject({ ok: false, code });
            await expect(
              setRecipient(opA, adminA.user, true, false, { headers }),
            ).resolves.toMatchObject({ ok: false, code });
          }

          await expect(notificationState(A)).resolves.toEqual(beforeA);
          await expect(notificationState(B)).resolves.toEqual(beforeB);
        }));
    });

    describe("every other caller is refused, with nothing written", () => {
      const kinds = [
        ["staff without the flag, on the operator list", "staff"],
        ["a donor on the operator list", "donor"],
        ["a revoked administrator on the operator list", "revoked"],
        [
          "the administrator of a suspended organization, on the operator list",
          "suspended",
        ],
        ["an administrator who is not on the operator list", "not_operator"],
        ["an operator administrator whose session has one factor", "aal1"],
        ["an operator with no row in A", "elsewhere"],
      ] as const;

      it.each(kinds)("%s", (_label, kind) =>
        inTx(db, async () => {
          const { A, opA, opB, adminA } = await world();
          let who: Caller = opA;
          let options: Options = {};

          if (kind === "staff" || kind === "donor") {
            who = await caller(db, A, kind);
            await onOperatorList(db, who);
          }

          if (kind === "revoked") {
            who = await caller(db, A, "admin");
            await onOperatorList(db, who);
            await revoke(db, who);
          }

          if (kind === "suspended") {
            await suspend(db, A);
          }

          if (kind === "not_operator") {
            who = adminA;
          }

          if (kind === "aal1") {
            options = { aal: "aal1" };
          }

          if (kind === "elsewhere") {
            who = opB;
            options = {
              headers: {
                "x-asym-tenant": A,
                "x-asym-assignment": opB.assignment,
              },
            };
          }

          const before = await notificationState(A);

          for (const refused of [
            await setChannel(who, "email", { enabled: true }, options),
            await setRecipient(who, adminA.user, true, false, options),
          ]) {
            expect(refused).toMatchObject({ ok: false, code: "42501" });
          }

          await expect(notificationState(A)).resolves.toEqual(before);
        }),
      );
    });

    describe("the service key", () => {
      it("writes neither configuration table, still reads both, and runs no command or helper", () =>
        inTx(db, async () => {
          const { A, opA, colleagueA } = await world();
          answer(await setChannel(opA, "email", { enabled: true }));
          answer(await setRecipient(opA, colleagueA.user, true, false));

          for (const [sql, params] of [
            [
              "INSERT INTO public.eve_notification_channel_configs (tenant_id, channel, minimum_severity, destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version) VALUES ($1, 'discord', 'high', 'discord:ops-primary', 3600, 3, 60, 1)",
              [A],
            ],
            [
              "UPDATE public.eve_notification_channel_configs SET paused = false WHERE tenant_id = $1",
              [A],
            ],
            [
              "INSERT INTO public.eve_notification_recipient_configs (tenant_id, profile_id) VALUES ($1, $2)",
              [A, opA.user],
            ],
            [
              "UPDATE public.eve_notification_recipient_configs SET enabled = false WHERE tenant_id = $1",
              [A],
            ],
          ] as const) {
            await expect(
              asRoleInTx(db, "service_role", sql, [...params]),
              sql,
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }

          for (const table of [
            "eve_notification_channel_configs",
            "eve_notification_recipient_configs",
          ]) {
            await expect(
              asRoleInTx(
                db,
                "service_role",
                `SELECT count(*) FROM public.${table} WHERE tenant_id = $1`,
                [A],
              ),
              table,
            ).resolves.toMatchObject({ ok: true });
          }

          for (const call of [
            `SELECT public.set_eve_notification_channel('email', true, NULL, NULL, NULL, '${randomUUID()}')`,
            `SELECT public.set_eve_notification_recipient('${colleagueA.user}', true, false, '${randomUUID()}')`,
            `SELECT tenant_guard.set_eve_notification_channel('${A}', 'email', true, NULL, NULL, NULL, '${randomUUID()}')`,
            `SELECT tenant_guard.set_eve_notification_recipient('${A}', '${colleagueA.user}', true, false, '${randomUUID()}')`,
            `SELECT private.eve_notification_recipient_eligible('${A}', '${colleagueA.user}')`,
            "SELECT private.eve_governance_version()",
          ]) {
            for (const roleName of ["service_role", "anon"] as const) {
              await expect(
                asRoleInTx(db, roleName, call),
                `${roleName}: ${call}`,
              ).resolves.toMatchObject({ ok: false, code: "42501" });
            }
          }
        }));

      const SERVICE_KEY_TABLES = [
        "eve_notification_channel_configs",
        "eve_notification_recipient_configs",
        "eve_run_summaries",
      ];

      const SERVICE_KEY_TABLE_PRIVILEGES = `
        SELECT c.relname, array_agg(a.privilege_type ORDER BY a.privilege_type) AS privileges
          FROM pg_class AS c
          CROSS JOIN LATERAL aclexplode(c.relacl) AS a
         WHERE c.relnamespace = 'public'::regnamespace
           AND c.relname = ANY($1)
           AND a.grantee = 'service_role'::regrole
         GROUP BY c.relname
         ORDER BY c.relname`;

      const SERVICE_KEY_COLUMN_PRIVILEGES = `
        SELECT c.relname || '.' || att.attname || ' ' || a.privilege_type AS grant
          FROM pg_attribute AS att
          JOIN pg_class AS c ON c.oid = att.attrelid
          CROSS JOIN LATERAL aclexplode(att.attacl) AS a
         WHERE c.relnamespace = 'public'::regnamespace
           AND c.relname = ANY($1)
           AND a.grantee = 'service_role'::regrole
         ORDER BY 1`;

      const SERVICE_KEY_KEEPS = [
        { relname: "eve_notification_channel_configs", privileges: ["SELECT"] },
        {
          relname: "eve_notification_recipient_configs",
          privileges: ["SELECT"],
        },
        {
          relname: "eve_run_summaries",
          privileges: ["INSERT", "SELECT", "UPDATE"],
        },
      ];

      it("holds SELECT alone on both configuration tables and SELECT, INSERT and UPDATE on the run summaries, here and on a database replayed with the hosted default privileges", async () => {
        expect(
          (await db.query(SERVICE_KEY_TABLE_PRIVILEGES, [SERVICE_KEY_TABLES]))
            .rows,
        ).toEqual(SERVICE_KEY_KEEPS);
        expect(
          (await db.query(SERVICE_KEY_COLUMN_PRIVILEGES, [SERVICE_KEY_TABLES]))
            .rows,
        ).toEqual([]);

        const hosted = new Replay(ADMIN_URL, true);

        try {
          await hosted.build();
          await expect(
            hosted.rows(SERVICE_KEY_TABLE_PRIVILEGES, [SERVICE_KEY_TABLES]),
          ).resolves.toEqual(SERVICE_KEY_KEEPS);
          await expect(
            hosted.rows(SERVICE_KEY_COLUMN_PRIVILEGES, [SERVICE_KEY_TABLES]),
          ).resolves.toEqual([]);
        } finally {
          await hosted.close();
        }
      }, 900_000);
    });

    describe("a monitor decision takes the organization of its monitor run", () => {
      async function decision(id: string, status = "started") {
        await db.query(
          `INSERT INTO public.eve_run_summaries
             (id, action, target, governance_decision, decision_reason, status, state_version,
              initiated_by_profile_id, accountable_trigger, summary, updated_at)
           VALUES ($1, 'engineering_monitor.run', 'Asymmetric-al/core:ci_failure', 'allowed',
              'governance_allowed', $2, 7, NULL, 'engineering-health-monitor-schedule', '{}'::jsonb, now())
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             initiated_by_profile_id = EXCLUDED.initiated_by_profile_id,
             updated_at = EXCLUDED.updated_at`,
          [id, status],
        );
      }

      async function monitorRun(tenant: string, id: string) {
        const monitor = `human-commands-b-${tenant.slice(0, 8)}`;
        const session = `human-commands-b-session-${randomUUID()}`;
        await db.query(
          `INSERT INTO public.eve_engineering_monitor_configs
             (tenant_id, id, monitor_type, source_type, schedule, owner_key, repo_owner, repo_name,
              dedupe_window_seconds, freshness_window_seconds, policy_version, next_run_at)
           VALUES ($1, $2, 'ci_failure', 'schedule', '*/5 * * * *', 'platform', 'Asymmetric-al', 'core',
              3600, 3600, 7, now() + interval '1 day')
           ON CONFLICT (tenant_id, id) DO NOTHING`,
          [tenant, monitor],
        );
        await db.query(
          `INSERT INTO public.eve_session_ownership
             (session_id, tenant_id, owner_actor_id, identity_mode, initiator_type, initiator_id)
           VALUES ($1, $2, 'service:eve-monitor-scheduler', 'service', 'schedule', $3)`,
          [session, tenant, monitor],
        );
        await db.query(
          `INSERT INTO public.eve_engineering_monitor_runs
             (id, tenant_id, monitor_id, session_id, policy_version, status, started_at)
           VALUES ($1, $2, $3, $4, 7, 'running', now())`,
          [id, tenant, monitor, session],
        );
      }

      const shownTo = async (tenant: string) =>
        (
          await db.query(
            "SELECT id FROM public.eve_run_summaries WHERE tenant_id = $1",
            [tenant],
          )
        ).rows.map((row: { id: string }) => row.id);

      it("is shown to that organization alone, keeps it on its next write, and an update naming another organization keeps the run's", () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const { run } = await finding(db, { tenant: A });

          await decision(run);
          await expect(
            rowOf(db, "eve_run_summaries", run),
          ).resolves.toMatchObject({
            tenant_id: A,
            initiated_by_profile_id: null,
          });
          await expect(shownTo(A)).resolves.toContain(run);
          await expect(shownTo(B)).resolves.not.toContain(run);

          await decision(run, "completed");
          await db.query(
            "UPDATE public.eve_run_summaries SET tenant_id = $2 WHERE id = $1",
            [run, B],
          );
          await expect(
            rowOf(db, "eve_run_summaries", run),
          ).resolves.toMatchObject({
            tenant_id: A,
            status: "completed",
          });
          await expect(shownTo(B)).resolves.not.toContain(run);
        }));

      it("a summary with neither an initiator nor a monitor run has no organization and is shown to nobody", () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const orphan = await runSummary(db, null);
          await db.query(
            "UPDATE public.eve_run_summaries SET tenant_id = $2 WHERE id = $1",
            [orphan, A],
          );

          await expect(
            rowOf(db, "eve_run_summaries", orphan),
          ).resolves.toMatchObject({
            tenant_id: null,
          });
          await expect(shownTo(A)).resolves.not.toContain(orphan);
          await expect(shownTo(B)).resolves.not.toContain(orphan);
        }));

      it("a decision written before its monitor run existed takes the run's organization on its next write, as the migration's backfill writes it", () =>
        inTx(db, async () => {
          const { A } = await world();
          const id = randomUUID();
          await decision(id);
          await expect(
            rowOf(db, "eve_run_summaries", id),
          ).resolves.toMatchObject({
            tenant_id: null,
          });

          await monitorRun(A, id);
          await db.query(
            "UPDATE public.eve_run_summaries SET updated_at = updated_at WHERE id = $1",
            [id],
          );
          await expect(
            rowOf(db, "eve_run_summaries", id),
          ).resolves.toMatchObject({
            tenant_id: A,
          });
        }));
    });

    describe("an abandoned replay artifact is left to the retention run, replacing the abandon of 20261224010000", () => {
      const prepare = (who: Caller) =>
        asOperator(
          who,
          "SELECT public.prepare_eve_replay_artifact(NULL, 'replay', 'Replay of a failed run.') AS r",
          [],
        );

      const complete = (who: Caller, id: string) =>
        asOperator(
          who,
          "SELECT public.complete_eve_replay_artifact($1::uuid, 'application/json', 42, $2) AS r",
          [id, "ab".repeat(32)],
        );

      const abandon = (who: Caller, id: string) =>
        asOperator(
          who,
          "SELECT public.abandon_eve_replay_artifact($1::uuid) AS r",
          [id],
        );

      const asService = async (sql: string, params: unknown[]) =>
        answer(await asRoleInTx(db, "service_role", sql, params));

      it("another organization's administrator finds no such artifact; its own administrator's abandon keeps the row, due now, with its record; it can then be neither completed nor downloaded; the next retention run is handed its file and marks it expired (D-18, AL-2910 under ADR-0241:23: both administrators are verified operators on an aal2 session)", () =>
        inTx(db, async () => {
          const { A, opA: adminA, opB } = await world();
          const prepared = readRow(answer(await prepare(adminA)));
          const id = readText(prepared.artifactId);
          const path = readText(prepared.storagePath);
          const registered = await rowOf(db, "eve_replay_artifacts", id);

          for (const refused of [
            await abandon(opB, id),
            await complete(opB, id),
          ]) {
            expect(refused).toMatchObject({
              ok: false,
              message: "missing_eve_replay_artifact",
            });
          }

          await expect(rowOf(db, "eve_replay_artifacts", id)).resolves.toEqual(
            registered,
          );

          expect(answer(await abandon(adminA, id))).toEqual({
            artifactId: id,
            abandoned: true,
          });
          const abandoned = await rowOf(db, "eve_replay_artifacts", id);
          expect(abandoned).toMatchObject({
            tenant_id: A,
            owner_profile_id: adminA.user,
            status: "upload_pending",
            storage_path: path,
          });
          expect(
            (
              await db.query(
                "SELECT expires_at <= clock_timestamp() AS due FROM public.eve_replay_artifacts WHERE id = $1",
                [id],
              )
            ).rows,
          ).toEqual([{ due: true }]);
          expect(
            (await lifecycleOf(db, [id])).map((l) => [
              l.action,
              l.tenant_id,
              l.actor_profile_id,
            ]),
          ).toEqual([
            ["artifact.abandoned", A, adminA.user],
            ["artifact.registered", A, adminA.user],
          ]);

          for (const refused of [
            await complete(adminA, id),
            await abandon(adminA, id),
          ]) {
            expect(refused).toMatchObject({
              ok: false,
              message: "missing_eve_replay_artifact",
            });
          }

          await expect(rowOf(db, "eve_replay_artifacts", id)).resolves.toEqual(
            abandoned,
          );
          await expect(
            asService(
              "SELECT count(*)::int AS r FROM public.eve_replay_artifacts WHERE id = $1 AND tenant_id = $2 AND owner_profile_id = $3 AND status = 'available' AND expires_at > now()",
              [id, A, adminA.user],
            ),
          ).resolves.toBe(0);

          await expect(
            asService(
              "SELECT public.expired_eve_replay_artifacts(500) AS r",
              [],
            ),
          ).resolves.toEqual(expect.arrayContaining([{ id, tenant_id: A }]));
          await expect(
            asService(
              "SELECT public.claim_eve_replay_artifact_expiry($1::uuid) AS r",
              [id],
            ),
          ).resolves.toMatchObject({
            tenant_id: A,
            artifact_id: id,
            claimed: true,
            storage_bucket: "eve-replay-artifacts",
            storage_path: path,
          });
          await expect(
            asService(
              "SELECT public.finalize_eve_replay_artifact_expiry($1::uuid) AS r",
              [id],
            ),
          ).resolves.toMatchObject({
            tenant_id: A,
            artifact_id: id,
            expired: true,
          });
          const deletionTime: unknown = expect.any(String);

          await expect(
            rowOf(db, "eve_replay_artifacts", id),
          ).resolves.toMatchObject({
            status: "expired",
            storage_deleted_at: deletionTime,
          });
        }));
    });
  },
);
