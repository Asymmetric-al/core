import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  HOSTED_SERVICE_GRANTS,
  IN_MIGRATE_JOB,
  PROVIDER_STATUSES,
  attempt,
  claim,
  enterAs,
  expireLease,
  grant,
  guardIntake,
  inTx,
  legacySagaGift,
  paymentIntent,
  pgQueryClient,
  refusal,
  replica,
  report,
  role,
  seedTwoTenants,
} from "./wp8a-p2r1a-harness";
import type { Fixture, Intake } from "./wp8a-p2r1a-harness";
import { summarizeWorkflowRuns } from "../../../../packages/api/src/workflows/summaries";
import { runTenantRlsCatalogGate } from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { readInteger, readRow, readRows, readText } from "./postgres-result";

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

function workflowClient(db: Client) {
  const reader = pgQueryClient(db, "service_role");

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
          "workflow_dispatch_requests",
          "donation_saga_outbox",
          "stripe_raw_events",
          "email_inbound_messages",
          "support_inbound_routing_reviews",
        ].includes(table)
      ) {
        throw new Error(`Unexpected summary request ${pathname}`);
      }

      const query = reader
        .from(table)
        .select(readText(searchParams.get("select")));

      const tenant = readText(searchParams.get("tenant_id"));

      if (!tenant.startsWith("eq.")) {
        throw new Error("Expected a tenant filter");
      }

      query.eq("tenant_id", tenant.slice(3));

      if (table === "workflow_dispatch_requests") {
        const limit = readText(searchParams.get("limit"));

        if (
          !/^\d+$/.test(limit) ||
          searchParams.get("order") !== "created_at.desc" ||
          searchParams.size !== 4
        ) {
          throw new Error("Unexpected dispatch ledger query");
        }

        const { data, error } = await query
          .order("created_at", { ascending: false })
          .limit(Number.parseInt(limit, 10));

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      }

      const review = table === "support_inbound_routing_reviews";
      const column = review ? "inbound_email_id" : "id";
      const ids = readText(searchParams.get(column));

      if (
        !/^in\.\([a-zA-Z0-9_,-]+\)$/.test(ids) ||
        searchParams.size !== (review ? 4 : 3)
      ) {
        throw new Error("Expected summary subject IDs");
      }

      if (review) {
        if (searchParams.get("status") !== "eq.pending") {
          throw new Error("Expected pending routing reviews");
        }

        query.eq("status", "pending");
      }

      const { data, error } = await query.in(
        column,
        ids.slice(4, -1).split(","),
      );

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 R1a: the live build is blind to provider requests, and the new functions and table keep their lanes (real stack; every test rolls back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function requestIn(
      fx: Fixture,
      status: string,
      older: string,
    ): Promise<Intake> {
      const intake = await guardIntake(db, fx.A, { maxAttempts: 1 });
      const sent = status !== "queued";

      if (status === "abandoned") {
        await enterAs(db, "tenant_guard", fx.A.tenant);
        await db.query(
          "UPDATE public.donation_saga_outbox SET status = 'abandoned' WHERE id = $1",
          [intake.operationId],
        );
        await role(db, null);
      } else if (sent) {
        await claim(db, intake.operationId);

        if (status === "linked") {
          await report(db, intake.operationId, 1, {
            result: "succeeded",
            provider_object_id: paymentIntent(),
          });
        }

        if (status === "refused") {
          await report(db, intake.operationId, 1, { result: "refused" });
        }

        if (status === "dead_letter") {
          await report(db, intake.operationId, 1, {
            result: "not_performed",
            retry_delay_seconds: 30,
          });
        }

        if (status === "parked" || status === "adopted") {
          await report(db, intake.operationId, 1, {
            result: "unknown",
            retry_delay_seconds: 30,
          });
        }

        if (status === "adopted") {
          await enterAs(db, "tenant_guard", fx.A.tenant);
          await db.query(
            "UPDATE public.donation_saga_outbox SET status = 'adopted', provider_object_id = $2, outcome_unknown = false WHERE id = $1",
            [intake.operationId, paymentIntent()],
          );
          await role(db, null);
        }

        if (status === "retry_wait") {
          await replica(
            db,
            "UPDATE public.donation_saga_outbox SET max_attempts = 5 WHERE id = $1",
            [intake.operationId],
          );
          await report(db, intake.operationId, 1, {
            result: "not_performed",
            retry_delay_seconds: 30,
          });
        }
      }

      await replica(
        db,
        `UPDATE public.donation_saga_outbox
            SET next_attempt_at = $2::timestamptz,
                created_at = $2::timestamptz,
                first_sent_at = CASE WHEN first_sent_at IS NULL THEN NULL ELSE $2::timestamptz END,
                send_deadline = CASE WHEN send_deadline IS NULL THEN NULL ELSE $2::timestamptz + interval '23 hours' END,
                lease_expires_at = CASE WHEN lease_expires_at IS NULL THEN NULL ELSE $2::timestamptz + interval '1 hour' END,
                parked_at = CASE WHEN parked_at IS NULL THEN NULL ELSE $2::timestamptz END
          WHERE id = $1`,
        [intake.operationId, older],
      );

      return intake;
    }

    it("E21 (F10): with 30 older provider requests in every new status and one due legacy row, the recovery scanner's due-row query, run as the service role, finds only the legacy row (D-18, AL-2681 part C-2a: the scanner itself is retired with its job, so the test runs its query and records the dispatch); the legacy claims, completion and failure are dropped (42883; D-18, AL-2681 WP8b, which also stores the legacy row as its owner); reconciliation reads none; the real summary reader reports the dispatched legacy subject (the positive control) and no provider request, dead_letter ones included; begin_donation_saga, dropped by WP8b, is 42883 for a provider key and writes nothing (it refused it with 23505 at the base) (D-18, AL-2678 WP5 rest, ruling Q-C: its two idempotency lookups read only legacy_saga rows, so a provider request's key is never answered as a replay) (AL-2681 part C-2a: the routes that refused a replay through giftMismatches are retired, and that check with them)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await grant(db, [
          ...HOSTED_SERVICE_GRANTS,
          "GRANT UPDATE ON TABLE public.donation_saga_outbox TO service_role",
        ]);
        const requests: Intake[] = [];

        for (let i = 0; i < 30; i += 1) {
          const status = PROVIDER_STATUSES[i % PROVIDER_STATUSES.length];
          assert.isDefined(status);
          requests.push(
            await requestIn(
              fx,
              status,
              `1999-12-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
            ),
          );
        }

        await role(db, null);

        const statuses = readRows(
          (
            await db.query(
              "SELECT DISTINCT status FROM public.donation_saga_outbox WHERE id = ANY($1::uuid[]) ORDER BY status",
              [requests.map((r) => r.operationId)],
            )
          ).rows,
        ).map((r) => readText(r.status));

        expect(statuses).toEqual([...PROVIDER_STATUSES].sort());
        const legacy = await legacySagaGift(db, fx.A.tenant);
        await role(db, "service_role");
        await role(db, null);
        await db.query(
          "UPDATE public.donation_saga_outbox SET next_attempt_at = '2000-01-01T00:00:00Z' WHERE id = $1",
          [legacy.outbox_id],
        );

        const snapshot = async () =>
          readRows(
            (
              await db.query(
                "SELECT id, status, attempt_count, updated_at, lease_expires_at FROM public.donation_saga_outbox WHERE id = ANY($1::uuid[]) ORDER BY id",
                [requests.map((r) => r.operationId)],
              )
            ).rows,
          );

        const before = await snapshot();
        const ids = new Set(requests.map((r) => r.operationId));

        await role(db, "service_role");

        const dueRows = readRows(
          (
            await db.query(
              "SELECT id, tenant_id, attempt_count FROM public.donation_saga_outbox WHERE status = ANY($1::text[]) AND next_attempt_at <= now() ORDER BY next_attempt_at ASC LIMIT 25",
              [["pending", "failed"]],
            )
          ).rows,
        ).map((row) => ({
          id: readText(row.id),
          tenant_id: readText(row.tenant_id),
          attempt_count: readInteger(row.attempt_count),
        }));

        await role(db, null);

        for (const row of dueRows) {
          if (row.tenant_id === fx.A.tenant) {
            await db.query(
              `INSERT INTO public.workflow_dispatch_requests
                 (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, dispatch_attempts, dispatched_at)
               VALUES ($1, 'donations', 'donations/saga.recovery.requested', 'donation_saga_outbox', $2, $3, 'dispatched', 1, now())`,
              [
                row.tenant_id,
                row.id,
                `donation-saga-recovery/${row.id}/attempt-${row.attempt_count}`,
              ],
            );
          }
        }

        const scanned = dueRows.map((row) => row.id);
        expect(scanned).toContain(legacy.outbox_id);
        expect(scanned.filter((id) => ids.has(id))).toEqual([]);
        await role(db, "service_role");

        const dropped: string[] = [];

        for (const r of requests.slice(0, 3)) {
          for (const sql of [
            "SELECT public.claim_donation_saga_event($1, gen_random_uuid())",
            "SELECT public.claim_donation_saga_event_with_fee_quote($1, gen_random_uuid(), '{}'::jsonb)",
            "SELECT public.complete_donation_saga_event($1, gen_random_uuid(), 'pi_x', NULL, '{}'::jsonb)",
            "SELECT public.record_donation_saga_failure($1, gen_random_uuid(), 'x', 'x', 60, 5, NULL)",
          ]) {
            dropped.push(
              (await attempt(db, sql, [r.operationId])).code ?? "ok",
            );
          }
        }

        dropped.push(
          (
            await attempt(
              db,
              "SELECT outbox_id FROM public.claim_due_donation_saga_events($1, 100, gen_random_uuid())",
              [fx.A.tenant],
            )
          ).code ?? "ok",
        );
        expect(new Set(dropped)).toEqual(new Set(["42883"]));

        const reconciliation = readRows(
          (
            await db.query(
              "SELECT id FROM public.donation_saga_outbox WHERE tenant_id = $1 AND status = 'completed' LIMIT 500",
              [fx.A.tenant],
            )
          ).rows,
        ).map((r) => readText(r.id));

        expect(reconciliation.filter((id) => ids.has(id))).toEqual([]);
        await role(db, null);
        await db.query(
          "UPDATE public.donation_saga_outbox SET status = 'dead_letter' WHERE id = $1",
          [legacy.outbox_id],
        );

        const deadLetters = requests.filter(
          (_r, i) =>
            PROVIDER_STATUSES[i % PROVIDER_STATUSES.length] === "dead_letter",
        );

        expect(deadLetters.length).toBeGreaterThan(0);

        const summaries = await summarizeWorkflowRuns(
          workflowClient(db),
          fx.A.tenant,
          { limit: 50 },
        );

        expect(
          summaries
            .filter((s) => s.subjectType === "donation_saga_outbox")
            .map((s) => [s.subjectId, s.state]),
        ).toEqual([[legacy.outbox_id, "dead_letter"]]);
        expect(summaries.filter((s) => ids.has(s.subjectId))).toEqual([]);
        await expect(snapshot()).resolves.toEqual(before);

        const target = requests.find((r) => r.side === fx.A);
        assert.isDefined(target);
        await role(db, "service_role");

        const counts = async () =>
          readRow(
            (
              await db.query(
                "SELECT (SELECT count(*) FROM public.donations)::int AS d, (SELECT count(*) FROM public.donation_saga_outbox)::int AS o, (SELECT count(*) FROM public.audit_logs)::int AS a",
              )
            ).rows[0],
          );

        const beforeCounts = await counts();

        const refused = await attempt(
          db,
          `SELECT public.begin_donation_saga($1, NULL, NULL, 10300, 'usd', NULL, NULL, $2, NULL, NULL, '{}'::jsonb) AS r`,
          [fx.A.tenant, `gift:${target.donationId}:create_payment`],
        );

        expect(refused.ok).toBe(false);
        expect(refused.code).toBe("42883");
        await expect(counts()).resolves.toEqual(beforeCounts);

        const stored = readRow(
          (
            await db.query(
              "SELECT donor_id FROM public.donations WHERE id = $1",
              [target.donationId],
            )
          ).rows[0],
        );

        await role(db, null);
        expect(stored.donor_id).toBeNull();
      }));

    it("F25: each new function has its owner, security, search path and grants; anon and authenticated cannot run a wrapper (42501); a guard command with another tenant is 42501 not_found; a wrapper given a legacy_saga id answers unknown_anchor", () =>
      inTx(db, async () => {
        const table = (
          await db.query(
            `SELECT p.oid::regprocedure::text AS f, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
                    p.proconfig AS config,
                    (SELECT coalesce(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, '+' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END), '-')
                       FROM aclexplode(p.proacl) AS a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) AS execute
               FROM pg_proc AS p
              WHERE p.oid IN (
                'tenant_guard.claim_provider_operation(uuid,uuid,integer)'::regprocedure,
                'tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)'::regprocedure,
                'tenant_guard.money_park_operation(uuid,text,text)'::regprocedure,
                'public.claim_provider_operation(uuid,integer)'::regprocedure,
                'public.record_provider_operation_result(uuid,integer,jsonb)'::regprocedure,
                'private.donations_intake_generation()'::regprocedure,
                'private.donation_saga_outbox_kind()'::regprocedure,
                'private.donation_saga_outbox_provider_rules()'::regprocedure,
                'private.payment_repair_cases_rules()'::regprocedure)
              ORDER BY 1`,
          )
        ).rows;

        const sp = ['search_path=""'];
        expect(table).toEqual([
          {
            f: "claim_provider_operation(uuid,integer)",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "service_role",
          },
          {
            f: "private.donation_saga_outbox_kind()",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "-",
          },
          {
            f: "private.donation_saga_outbox_provider_rules()",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "-",
          },
          {
            f: "private.donations_intake_generation()",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "-",
          },
          {
            f: "private.payment_repair_cases_rules()",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "-",
          },
          {
            f: "record_provider_operation_result(uuid,integer,jsonb)",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "service_role",
          },
          {
            f: "tenant_guard.claim_provider_operation(uuid,uuid,integer)",
            owner: "tenant_guard",
            definer: true,
            config: sp,
            execute: "service_role",
          },
          {
            f: "tenant_guard.money_park_operation(uuid,text,text)",
            owner: "postgres",
            definer: false,
            config: sp,
            execute: "tenant_guard",
          },
          {
            f: "tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)",
            owner: "tenant_guard",
            definer: true,
            config: sp,
            execute: "service_role",
          },
        ]);

        const fx = await seedTwoTenants(db);
        const intake = await guardIntake(db, fx.A);
        const denied: string[] = [];

        for (const who of ["anon", "authenticated"]) {
          await role(db, who);
          denied.push(
            `${who} claim: ${(await attempt(db, "SELECT public.claim_provider_operation($1, 60)", [intake.operationId])).code}`,
            `${who} report: ${(await attempt(db, "SELECT public.record_provider_operation_result($1, 1, '{}'::jsonb)", [intake.operationId])).code}`,
            `${who} guard claim: ${(await attempt(db, "SELECT tenant_guard.claim_provider_operation($1, $2, 60)", [fx.A.tenant, intake.operationId])).code}`,
          );
          await role(db, null);
        }

        expect(denied).toEqual([
          "anon claim: 42501",
          "anon report: 42501",
          "anon guard claim: 42501",
          "authenticated claim: 42501",
          "authenticated report: 42501",
          "authenticated guard claim: 42501",
        ]);
        await role(db, null);
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "service_role");

        const wrongTenant = [
          refusal(
            await attempt(
              db,
              "SELECT tenant_guard.claim_provider_operation($1, $2, 60)",
              [fx.B.tenant, intake.operationId],
            ),
          ),
          refusal(
            await attempt(
              db,
              'SELECT tenant_guard.record_provider_operation_result($1, $2, 0, \'{"result":"refused"}\'::jsonb)',
              [fx.B.tenant, intake.operationId],
            ),
          ),
        ];

        await role(db, null);
        expect(wrongTenant).toEqual(["42501 not_found", "42501 not_found"]);

        await grant(db, HOSTED_SERVICE_GRANTS);
        const legacy = await legacySagaGift(db, fx.A.tenant);
        await role(db, "service_role");

        const anchors = [
          readRow(
            (
              await db.query(
                "SELECT public.claim_provider_operation($1, 60) AS r",
                [legacy.outbox_id],
              )
            ).rows[0],
          ).r,
          readRow(
            (
              await db.query(
                'SELECT public.record_provider_operation_result($1, 1, \'{"result":"refused"}\'::jsonb) AS r',
                [legacy.outbox_id],
              )
            ).rows[0],
          ).r,
        ];

        await role(db, null);
        expect(anchors).toEqual([
          { outcome: "unknown_anchor", operation_id: legacy.outbox_id },
          { outcome: "unknown_anchor", operation_id: legacy.outbox_id },
        ]);
        await role(db, "service_role");

        const direct = refusal(
          await attempt(
            db,
            "SELECT tenant_guard.claim_provider_operation($1, $2, 60)",
            [fx.A.tenant, legacy.outbox_id],
          ),
        );

        await role(db, null);
        expect(direct).toBe("42501 not_found");
      }));

    it("F26: the guard's policies hide every legacy row: on donations it sees only line-based intakes, on the outbox only provider requests, of the entered tenant (D-18, AL-2678 WP5 rest: the legacy gift is begun before the guard's intakes enter tenant B in the same transaction, because the Party writer the saga now calls writes only in the tenant a transaction entered)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await grant(db, HOSTED_SERVICE_GRANTS);
        const legacy = await legacySagaGift(db, fx.A.tenant);
        await role(db, "service_role");
        await role(db, null);
        const a = await guardIntake(db, fx.A);
        const b = await guardIntake(db, fx.B);
        await enterAs(db, "tenant_guard", fx.A.tenant);

        const intakes = (
          await db.query("SELECT id, intake_format FROM public.donations")
        ).rows;

        const requests = (
          await db.query("SELECT id, kind FROM public.donation_saga_outbox")
        ).rows;

        const legacyByUpdate = await attempt(
          db,
          "UPDATE public.donation_saga_outbox SET status = status WHERE id = $1 RETURNING id",
          [legacy.outbox_id],
        );

        await role(db, null);
        expect(intakes).toEqual([
          { id: a.donationId, intake_format: "line_based" },
        ]);
        expect(requests).toEqual([
          { id: a.operationId, kind: "provider_request" },
        ]);
        expect([legacyByUpdate.ok, legacyByUpdate.rows]).toEqual([true, []]);
        expect(b.side.tenant).toBe(fx.B.tenant);

        const policies = (
          await db.query(
            `SELECT polrelid::regclass::text AS t, polcmd, polroles::regrole[]::text AS roles,
                    pg_get_expr(polqual, polrelid) AS using_expr, pg_get_expr(polwithcheck, polrelid) AS check_expr
               FROM pg_policy
              WHERE polname = 'tenant_guard_isolation'
                AND polrelid IN ('public.donations'::regclass, 'public.donation_saga_outbox'::regclass)
              ORDER BY 1`,
          )
        ).rows;

        expect(policies).toEqual([
          {
            t: "donation_saga_outbox",
            polcmd: "*",
            roles: "{tenant_guard}",
            using_expr:
              "((tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id)) AND (kind = 'provider_request'::text))",
            check_expr:
              "((tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id)) AND (kind = 'provider_request'::text))",
          },
          {
            t: "donations",
            polcmd: "*",
            roles: "{tenant_guard}",
            using_expr:
              "((tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id)) AND (intake_format = 'line_based'::text))",
            check_expr:
              "((tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id)) AND (intake_format = 'line_based'::text))",
          },
        ]);
      }));

    it("F27: only the guard reads repair cases, opens an anchored case, and writes its staff resolution under tenant isolation", () =>
      inTx(db, async () => {
        const row = readRow(
          (
            await db.query(
              `SELECT c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
                    (SELECT string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text, a.privilege_type)
                       FROM aclexplode(c.relacl) AS a WHERE a.grantee <> c.relowner) AS grants,
                    (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text, ',') FROM pg_policy WHERE polrelid = c.oid) AS policies,
                    (SELECT array_agg(a.grantee::regrole::text || ':' || a.privilege_type || ':' || t.attname ORDER BY a.privilege_type,t.attname)
                       FROM pg_attribute AS t CROSS JOIN LATERAL aclexplode(t.attacl) a
                      WHERE t.attrelid = c.oid AND a.grantee<>c.relowner) AS column_grants
               FROM pg_class AS c WHERE c.oid = 'public.payment_repair_cases'::regclass`,
            )
          ).rows[0],
        );

        expect(row).toEqual({
          relrowsecurity: true,
          relforcerowsecurity: true,
          owner: "postgres",
          grants: "tenant_guard:SELECT",
          policies: "tenant_guard_isolation * {tenant_guard}",
          column_grants: [
            "tenant_guard:INSERT:donation_id",
            "tenant_guard:INSERT:kind",
            "tenant_guard:INSERT:operation_id",
            "tenant_guard:INSERT:tenant_id",
            "tenant_guard:UPDATE:resolution",
            "tenant_guard:UPDATE:resolution_details",
            "tenant_guard:UPDATE:resolution_reason",
            "tenant_guard:UPDATE:resolved_assignment_id",
            "tenant_guard:UPDATE:resolved_at",
            "tenant_guard:UPDATE:resolved_by",
          ],
        });

        const denied = (
          await db.query(
            `SELECT r AS role, bool_or(has_table_privilege(r, 'public.payment_repair_cases', p)) AS any
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r,
                    unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
              GROUP BY r ORDER BY r`,
          )
        ).rows;

        expect(denied).toEqual([
          { role: "anon", any: false },
          { role: "authenticated", any: false },
          { role: "service_role", any: false },
        ]);

        const gate = runTenantRlsCatalogGate({
          databaseUrl: ADMIN_URL,
          appliedThrough: undefined,
          authenticatedDefiners: undefined,
        });

        expect(gate.failures).toEqual([]);
        expect(gate.ok).toBe(true);
        const fx = await seedTwoTenants(db);
        const intake = await guardIntake(db, fx.A, { maxAttempts: 1 });
        await claim(db, intake.operationId);
        await expireLease(db, intake.operationId);
        await expect(claim(db, intake.operationId)).resolves.toMatchObject({
          outcome: "parked",
        });
        await enterAs(db, "tenant_guard", fx.B.tenant);

        const hidden = (
          await db.query("SELECT id FROM public.payment_repair_cases")
        ).rows;

        await role(db, null);
        expect(hidden).toEqual([]);
      }));
  },
);
