import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { asRole } from "../issue-2674/harness";
import {
  callers,
  fixtureIds as id,
  seedPrivateRecords,
} from "../issue-2677/private-reads-fixture";
import type { CallerName } from "../issue-2677/private-reads-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

interface SeedTask {
  tenantId?: string;
  title?: string;
  description?: string;
  status?: "open" | "in_progress" | "completed" | "dismissed" | "suppressed";
  urgency?: "normal" | "high" | "critical";
  sourceModule?: string;
  issueType: string;
  assigneeProfileId?: string | null;
  dueAt?: string | null;
  attention?: {
    status?: "open" | "resolved" | "dismissed" | "suppressed";
    summary: string;
    issueType?: string;
    urgency?: "normal" | "high" | "critical";
    details?: { contributionId?: string; donorId?: string };
    lastSeenAt?: string;
  } | null;
}

describe.skipIf(!ADMIN_URL)("AL-612 CRM task queue reader", () => {
  const { db, rollback } = migrated();
  const as = asRole(db, id);

  const profileIdOf = async (userId: string) => {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.profiles where user_id = $1 limit 1",
      [userId],
    );

    const profileId = rows[0]?.id;
    expect(profileId).toBeTruthy();

    return profileId ?? "";
  };

  const seedTask = async (spec: SeedTask) => {
    const tenantId = spec.tenantId ?? id.organization;
    const taskId = randomUUID();

    await db.query(
      `insert into public.mission_control_tasks
         (id, tenant_id, title, description, status, urgency, source_module, issue_type, assignee_profile_id, due_at, created_by_kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'system')`,
      [
        taskId,
        tenantId,
        spec.title ?? "Operational task title",
        spec.description ?? "Raw internal description",
        spec.status ?? "open",
        spec.urgency ?? "normal",
        spec.sourceModule ?? "contribution_operations",
        spec.issueType,
        spec.assigneeProfileId ?? null,
        spec.dueAt ?? null,
      ],
    );

    if (spec.attention) {
      await db.query(
        `insert into public.mission_control_attention_items
           (tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, details, last_seen_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, coalesce($9::timestamptz, now()))`,
        [
          tenantId,
          taskId,
          `al612:${taskId}:${randomUUID()}`,
          spec.attention.issueType ?? spec.issueType,
          spec.attention.urgency ?? spec.urgency ?? "normal",
          spec.attention.status ?? "open",
          spec.attention.summary,
          JSON.stringify(spec.attention.details ?? {}),
          spec.attention.lastSeenAt ?? null,
        ],
      );
    }

    return taskId;
  };

  const runAs = (who: CallerName, sql: string) =>
    as(who === "visitor" ? "anon" : "authenticated", callers[who], sql);

  const readAs = async (who: CallerName, sql: string) => {
    const result = await runAs(who, sql);
    expect(result.code, result.message).toBeNull();

    return result.rows;
  };

  const setup = (work: () => Promise<void>) =>
    rollback(async () => {
      await seedPrivateRecords(db);
      await work();
    });

  it("enforces exact function ownership, grants, and keeps mission_control_tasks closed to authenticated", () =>
    setup(async () => {
      const { rows } = await db.query<{
        name: string;
        owner: string;
        definer: boolean;
        auth_exec: boolean;
        anon_exec: boolean;
        pub_exec: boolean;
        service_exec: boolean;
        table_auth_select: boolean;
      }>(`
        select format('%s.%s', n.nspname, p.proname) as name,
               pg_get_userbyid(p.proowner) as owner,
               p.prosecdef as definer,
               has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
               has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
               has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
               has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
               has_table_privilege('authenticated', 'public.mission_control_tasks', 'SELECT') as table_auth_select
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where (n.nspname = 'public' and p.proname = 'crm_task_rows')
            or (n.nspname = 'tenant_guard' and p.proname = 'crm_task_assignments')
         order by 1
      `);

      expect(rows).toEqual([
        {
          name: "public.crm_task_rows",
          owner: "postgres",
          definer: false,
          auth_exec: true,
          anon_exec: false,
          pub_exec: false,
          service_exec: false,
          table_auth_select: false,
        },
        {
          name: "tenant_guard.crm_task_assignments",
          owner: "tenant_guard",
          definer: true,
          auth_exec: true,
          anon_exec: false,
          pub_exec: false,
          service_exec: false,
          table_auth_select: false,
        },
      ]);
    }));

  it("isolates tasks across organizations and refuses non-staff callers", () =>
    setup(async () => {
      const orgATask = await seedTask({
        tenantId: id.organization,
        issueType: "receipt_failed",
        attention: { summary: "Org A receipt task" },
      });

      const orgBTask = await seedTask({
        tenantId: id.otherOrganization,
        issueType: "receipt_failed",
        attention: { summary: "Org B receipt task" },
      });

      const orgARows = await readAs(
        "administrator",
        `select task_id, summary from public.crm_task_rows('${id.organization}') order by task_id`,
      );

      expect(orgARows).toEqual([
        { task_id: orgATask, summary: "Org A receipt task" },
      ]);

      const orgBRows = await readAs(
        "foreignStaff",
        `select task_id, summary from public.crm_task_rows('${id.otherOrganization}') order by task_id`,
      );

      expect(orgBRows).toEqual([
        { task_id: orgBTask, summary: "Org B receipt task" },
      ]);

      for (const query of [
        `select * from public.crm_task_rows('${id.otherOrganization}')`,
        `select * from tenant_guard.crm_task_assignments('${id.otherOrganization}')`,
      ]) {
        await expect(runAs("administrator", query)).resolves.toMatchObject({
          code: "42501",
        });
      }

      for (const blocked of [
        "visitor",
        "donor",
        "worker",
        "outsider",
      ] as const) {
        await expect(
          runAs(
            blocked,
            `select * from public.crm_task_rows('${id.organization}')`,
          ),
        ).resolves.toMatchObject({ code: "42501" });
      }
    }));

  it("enforces per-source role capabilities without broadening access even when assignee_profile_id is set", () =>
    setup(async () => {
      const fundraiserProfile = await profileIdOf(id.fundraiser);
      const financeProfile = await profileIdOf(id.finance);

      const ordinaryTask = await seedTask({
        issueType: "receipt_failed",
        sourceModule: "contribution_operations",
        assigneeProfileId: fundraiserProfile,
        attention: { summary: "Retry bulk receipt resend." },
      });

      const financeTask = await seedTask({
        issueType: "payment_dispute",
        sourceModule: "payments",
        urgency: "critical",
        assigneeProfileId: fundraiserProfile,
        attention: { summary: "Payment dispute open." },
      });

      const paymentAccountTask = await seedTask({
        issueType: "payment_account_disconnected",
        sourceModule: "payments",
        urgency: "high",
        assigneeProfileId: financeProfile,
        attention: { summary: "A payment account was disconnected." },
      });

      const idsOf = async (who: CallerName, fn: "rows" | "assignments") => {
        const sql =
          fn === "rows"
            ? `select task_id from public.crm_task_rows('${id.organization}') order by task_id`
            : `select task_id from tenant_guard.crm_task_assignments('${id.organization}') order by task_id`;

        return (await readAs(who, sql)).map((row) => String(row.task_id));
      };

      for (const fn of ["rows", "assignments"] as const) {
        await expect(idsOf("fundraiser", fn)).resolves.toEqual([ordinaryTask]);
        await expect(idsOf("care", fn)).resolves.toEqual([ordinaryTask]);
        await expect(idsOf("finance", fn)).resolves.toEqual(
          [ordinaryTask, financeTask].toSorted(),
        );
        await expect(idsOf("administrator", fn)).resolves.toEqual(
          [ordinaryTask, financeTask, paymentAccountTask].toSorted(),
        );
      }
    }));

  it("selects only the newest authorized attention item per task without leaking restricted or member_care items", () =>
    setup(async () => {
      const mixedFinanceTask = await seedTask({
        issueType: "receipt_failed",
        sourceModule: "contribution_operations",
        attention: {
          summary: "Older safe receipt follow-up.",
          lastSeenAt: "2026-06-01T10:00:00Z",
        },
      });

      await db.query(
        `insert into public.mission_control_attention_items
           (tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, last_seen_at)
         values ($1, $2, $3, 'payment_dispute', 'critical', 'open', 'Newer restricted finance dispute.', '2026-06-01T12:00:00Z')`,
        [
          id.organization,
          mixedFinanceTask,
          `al612:dispute:${mixedFinanceTask}`,
        ],
      );

      const mixedCareTask = await seedTask({
        issueType: "receipt_failed",
        sourceModule: "contribution_operations",
        attention: {
          summary: "Older safe receipt alongside care.",
          lastSeenAt: "2026-06-01T10:00:00Z",
        },
      });

      await db.query(
        `insert into public.mission_control_attention_items
           (tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, last_seen_at)
         values ($1, $2, $3, 'member_care_follow_up', 'high', 'open', 'Newer private member care note.', '2026-06-01T12:00:00Z')`,
        [id.organization, mixedCareTask, `al612:care:${mixedCareTask}`],
      );

      const readSummary = (who: CallerName) =>
        readAs(
          who,
          `select task_id, issue_type, summary
             from public.crm_task_rows('${id.organization}')
            where task_id in ('${mixedFinanceTask}', '${mixedCareTask}')
            order by task_id`,
        );

      const expectedForFundraiser = [
        {
          task_id: mixedFinanceTask,
          issue_type: "receipt_failed",
          summary: "Older safe receipt follow-up.",
        },
        {
          task_id: mixedCareTask,
          issue_type: "receipt_failed",
          summary: "Older safe receipt alongside care.",
        },
      ].toSorted((a, b) => a.task_id.localeCompare(b.task_id));

      for (const who of ["fundraiser", "care"] as const) {
        const rows = await readSummary(who);
        expect(rows).toEqual(expectedForFundraiser);
        const text = JSON.stringify(rows);
        expect(text).not.toContain("Newer restricted finance dispute.");
        expect(text).not.toContain("Newer private member care note.");
      }

      const financeRows = await readSummary("finance");
      expect(financeRows).toEqual(
        [
          {
            task_id: mixedFinanceTask,
            issue_type: "payment_dispute",
            summary: "Newer restricted finance dispute.",
          },
          {
            task_id: mixedCareTask,
            issue_type: "receipt_failed",
            summary: "Older safe receipt alongside care.",
          },
        ].toSorted((a, b) => a.task_id.localeCompare(b.task_id)),
      );
      expect(JSON.stringify(financeRows)).not.toContain(
        "Newer private member care note.",
      );
    }));

  it("excludes unprojected tasks, raw descriptions, details payloads, retired items, synthetic items, closed rows, and member_care", () =>
    setup(async () => {
      const safeTask = await seedTask({
        issueType: "receipt_failed",
        title: "Internal secret title pi_hidden_001",
        description:
          "Stripe evt_secret_raw_123 pi_secret_raw_456 acct_secret_789",
        attention: {
          summary: "Safe staff follow-up instruction.",
          details: {
            contributionId: "11111111-1111-4111-8111-111111111111",
            donorId: "22222222-2222-4222-8222-222222222222",
          },
        },
      });

      await db.query(
        `insert into public.mission_control_attention_items
           (tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, last_seen_at)
         values ($1, $2, $3, 'receipt_failed', 'normal', 'open', 'Older duplicate instruction.', now() - interval '1 hour')`,
        [id.organization, safeTask, `dup:${safeTask}`],
      );

      await seedTask({
        issueType: "payment_account_drift",
        sourceModule: "payments",
        description: "acct_secret_drift_999",
        attention: null,
      });

      await seedTask({
        issueType: "provider_event_dead_letter",
        sourceModule: "payments",
        description: "evt_secret_dlq_888",
        attention: null,
      });

      await seedTask({
        issueType: "crm_post_failed",
        sourceModule: "contribution_operations",
        attention: { summary: "Retired CRM post failure." },
      });

      await seedTask({
        issueType: "receipt_failed",
        status: "completed",
        attention: { summary: "Completed task should stay hidden." },
      });

      await seedTask({
        issueType: "receipt_failed",
        status: "dismissed",
        attention: { summary: "Dismissed task should stay hidden." },
      });

      await seedTask({
        issueType: "receipt_failed",
        status: "suppressed",
        attention: { summary: "Suppressed task should stay hidden." },
      });

      await seedTask({
        issueType: "receipt_failed",
        status: "open",
        attention: {
          status: "resolved",
          summary: "Resolved attention should stay hidden.",
        },
      });

      await seedTask({
        issueType: "member_care_follow_up",
        sourceModule: "member_care_cases",
        attention: { summary: "Private member care item." },
      });

      await db.query(
        `insert into public.mission_control_attention_items
           (tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary)
         values ($1, null, $2, 'staged_gift_review', 'normal', 'open', 'Synthetic item without task.')`,
        [id.organization, `synthetic:${randomUUID()}`],
      );

      const rows = await readAs(
        "administrator",
        `select * from public.crm_task_rows('${id.organization}')`,
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        tenant_id: id.organization,
        task_id: safeTask,
        summary: "Safe staff follow-up instruction.",
        issue_type: "receipt_failed",
      });

      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain("evt_secret_raw_123");
      expect(serialized).not.toContain("pi_secret_raw_456");
      expect(serialized).not.toContain("acct_secret_789");
      expect(serialized).not.toContain("pi_hidden_001");
      expect(serialized).not.toContain("acct_secret_drift_999");
      expect(serialized).not.toContain("evt_secret_dlq_888");
      expect(serialized).not.toContain("11111111-1111-4111-8111-111111111111");
      expect(serialized).not.toContain("22222222-2222-4222-8222-222222222222");

      const probeRows = await readAs(
        "administrator",
        `select task_id from public.crm_task_rows('${id.organization}', 'evt_secret_raw_123')`,
      );

      expect(probeRows).toEqual([]);
    }));

  it("distinguishes My tasks from All tasks via assignee_profile_id and supports literal punctuation search", () =>
    setup(async () => {
      const adminProfile = await profileIdOf(id.administrator);
      const financeProfile = await profileIdOf(id.finance);
      const due = "2026-12-31T15:00:00.000Z";

      const mineTask = await seedTask({
        issueType: "receipt_failed",
        status: "in_progress",
        urgency: "critical",
        assigneeProfileId: adminProfile,
        dueAt: due,
        attention: { summary: "Check 100% receipt (batch, #42)" },
      });

      const teammateTask = await seedTask({
        issueType: "receipt_failed",
        status: "open",
        urgency: "high",
        assigneeProfileId: financeProfile,
        attention: { summary: "Check 1000 receipt batch 42" },
      });

      const queueTask = await seedTask({
        issueType: "receipt_failed",
        status: "open",
        urgency: "normal",
        assigneeProfileId: null,
        attention: { summary: "Unassigned queue receipt follow-up" },
      });

      const allRows = await readAs(
        "administrator",
        `select task_id, status, urgency, urgency_rank, assigned_to_me, is_assigned, due_at
           from public.crm_task_rows('${id.organization}')
          order by urgency_rank asc, task_id asc`,
      );

      expect(allRows).toEqual([
        {
          task_id: mineTask,
          status: "in_progress",
          urgency: "critical",
          urgency_rank: 0,
          assigned_to_me: true,
          is_assigned: true,
          due_at: new Date(due),
        },
        {
          task_id: teammateTask,
          status: "open",
          urgency: "high",
          urgency_rank: 1,
          assigned_to_me: false,
          is_assigned: true,
          due_at: null,
        },
        {
          task_id: queueTask,
          status: "open",
          urgency: "normal",
          urgency_rank: 2,
          assigned_to_me: false,
          is_assigned: false,
          due_at: null,
        },
      ]);

      const myRows = await readAs(
        "administrator",
        `select task_id from public.crm_task_rows('${id.organization}') where assigned_to_me`,
      );

      expect(myRows).toEqual([{ task_id: mineTask }]);

      const literalRows = await readAs(
        "administrator",
        `select task_id from public.crm_task_rows('${id.organization}', '100% receipt (batch,')`,
      );

      expect(literalRows).toEqual([{ task_id: mineTask }]);
    }));

  it("bounds summary_sort to 200 characters while preserving full multibyte summary text", () =>
    setup(async () => {
      const asciiLong = `${"A".repeat(1495)} tail`;
      const thaiLong = "ก".repeat(500);
      const emojiLong = "🙂".repeat(400);

      const asciiTask = await seedTask({
        issueType: "receipt_failed",
        attention: { summary: asciiLong },
      });

      const thaiTask = await seedTask({
        issueType: "receipt_failed",
        attention: { summary: thaiLong },
      });

      const emojiTask = await seedTask({
        issueType: "receipt_failed",
        attention: { summary: emojiLong },
      });

      const rows = await readAs(
        "administrator",
        `select task_id, summary, summary_sort
           from public.crm_task_rows('${id.organization}')`,
      );

      expect(rows).toHaveLength(3);
      expect(new Map(rows.map((row) => [row.task_id, row]))).toEqual(
        new Map([
          [
            asciiTask,
            {
              task_id: asciiTask,
              summary: asciiLong,
              summary_sort: "A".repeat(200),
            },
          ],
          [
            thaiTask,
            {
              task_id: thaiTask,
              summary: thaiLong,
              summary_sort: "ก".repeat(200),
            },
          ],
          [
            emojiTask,
            {
              task_id: emojiTask,
              summary: emojiLong,
              summary_sort: "🙂".repeat(200),
            },
          ],
        ]),
      );

      const tailMatch = await readAs(
        "administrator",
        `select task_id from public.crm_task_rows('${id.organization}', 'tail')`,
      );

      expect(tailMatch).toEqual([{ task_id: asciiTask }]);
    }));

  it("refuses expired staff sessions with SESSION_EXPIRED before tenant-header checks and preserves due_at microseconds", () =>
    setup(async () => {
      const microsecondDue = "2026-12-31T15:00:00.123456Z";

      const taskId = await seedTask({
        issueType: "receipt_failed",
        dueAt: microsecondDue,
        attention: { summary: "Microsecond due date task" },
      });

      const dueRows = await readAs(
        "administrator",
        `select task_id,
                to_char(due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as due_iso
           from public.crm_task_rows('${id.organization}')
          where task_id = '${taskId}'`,
      );

      expect(dueRows).toEqual([{ task_id: taskId, due_iso: microsecondDue }]);

      const sessionId = randomUUID();

      await db.query(
        "insert into auth.sessions (id, user_id, created_at) values ($1, $2, clock_timestamp())",
        [sessionId, id.administrator],
      );
      await db.query(
        "insert into private.staff_sessions (session_id, last_seen_at, ended_at) values ($1, clock_timestamp(), clock_timestamp())",
        [sessionId],
      );

      const pgErrorSchema = z.object({
        code: z.string().optional(),
        hint: z.string().optional(),
        message: z.string().optional(),
      });

      let caught: z.infer<typeof pgErrorSchema> | null = null;

      await db.query("savepoint al612_expired_session");

      try {
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: id.administrator,
              role: "authenticated",
            }),
            JSON.stringify(callers.administrator.headers ?? {}),
          ],
        );

        await db.query("select * from public.crm_task_rows($1)", [
          id.organization,
        ]);
      } catch (error) {
        caught = pgErrorSchema.parse(error);
      } finally {
        await db.query("rollback to savepoint al612_expired_session");
        await db.query("release savepoint al612_expired_session");
      }

      expect(caught).toEqual({
        code: "42501",
        hint: "SESSION_EXPIRED",
        message: "Staff verification required.",
      });

      const { rows: preAdmissionRows } = await db.query<{ proname: string }>(`
        select p.proname
          from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and p.proname = 'crm_task_rows'
           and position('authz.current_tenant_id()' in lower(p.prosrc)) > 0
           and exists (
             select from pg_proc c
              where c.pronamespace = 'tenant_guard'::regnamespace
                and c.prosrc ilike '%tenant_guard.begin_human_command(%'
                and strpos(lower(p.prosrc), 'tenant_guard.' || c.proname || '(')
                  > strpos(lower(p.prosrc), 'authz.current_tenant_id()')
           )
      `);

      expect(preAdmissionRows).toEqual([]);

      await expect(
        as(
          "authenticated",
          {
            sub: "administrator",
            headers: { "x-asym-tenant": id.otherOrganization },
          },
          `select * from public.crm_task_rows('${id.organization}')`,
        ),
      ).resolves.toMatchObject({ code: "42501" });
    }));
});
