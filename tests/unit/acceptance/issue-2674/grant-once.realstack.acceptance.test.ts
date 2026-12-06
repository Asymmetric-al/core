import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";

const MIGRATION = readFileSync(
  new URL(
    "../../../../supabase/migrations/20261223070000_eve_grants_apply_once.sql",
    import.meta.url,
  ),
  "utf8",
);

it.each([
  "public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT)",
  "public.apply_eve_model_budget_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT)",
])("makes postgres the owner of %s, as its sibling migrations do", (fn) => {
  expect(MIGRATION).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres;`);
});

it("reloads the Data API schema after it commits, so the new functions can be called at once", () => {
  expect(MIGRATION.trimEnd()).toMatch(
    /\nCOMMIT;\n+SELECT pg_notify\('pgrst', 'reload schema'\);$/,
  );
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "an emergency grant is applied once per identity",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const TA = randomUUID();
    const TB = randomUUID();
    const people = {
      actor: randomUUID(),
      other: randomUUID(),
      granter: randomUUID(),
    };
    type Person = keyof typeof people;

    beforeAll(() => db.connect());
    afterAll(() => db.end());

    async function tx(fn: () => Promise<void>) {
      await db.query("begin");
      try {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'grant once A', 'grant-once-' || $1::text), ($2::uuid, 'grant once B', 'grant-once-' || $2::text)",
          [TA, TB],
        );
        for (const [key, id] of Object.entries(people)) {
          await db.query(
            "insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, jsonb_build_object('tenant_id', $3::text))",
            [id, `${key}-${id}@example.invalid`, TA],
          );
          for (const tenant of [TA, TB])
            await db.query(
              "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true)",
              [id, tenant],
            );
        }
        for (const person of ["actor", "other"] as const)
          for (const tenant of [TA, TB])
            await db.query(
              "insert into public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) values ($1, $2, $3, 'budget.emergency_override')",
              [tenant, people[person], people.granter],
            );
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    async function asService<T>(sql: string, params: unknown[]) {
      await db.query("savepoint call");
      try {
        await db.query("set local role service_role");
        await db.query(
          `select set_config('request.jwt.claims', '{"role":"service_role"}', true),
                set_config('request.jwt.claim.role', 'service_role', true)`,
        );
        const { rows } = await db.query(sql, params);
        await db.query("reset role");
        await db.query("release savepoint call");
        return { rows: rows as T[], error: null };
      } catch (error) {
        await db.query("rollback to savepoint call");
        await db.query("reset role");
        return {
          rows: [] as T[],
          error: (error as { message?: string }).message ?? String(error),
        };
      }
    }

    const count = async (sql: string, params: unknown[]) =>
      Number((await db.query(sql, params)).rows[0].count);

    describe("the approval-budget emergency override", () => {
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      function grant(
        id: string,
        contents: {
          person?: Person;
          tenant?: string;
          requests?: number;
          reason?: string;
        } = {},
      ) {
        const person = people[contents.person ?? "actor"];
        return asService<{ granted: string | null }>(
          `select public.apply_eve_budget_emergency_override(
           $1, 'expensive_feature', 'policy-tracer', $2, 0, 0, 0, $3::timestamptz, $4,
           gen_random_uuid(), 'admin:' || $5::text, $5::uuid, 'admin', $6::uuid, 'admin_user', $5::text
         ) as granted`,
          [
            id,
            contents.requests ?? 1,
            expiresAt,
            contents.reason ?? "One-hour emergency allowance.",
            person,
            contents.tenant ?? TA,
          ],
        );
      }

      const grants = (ids: string[]) =>
        count(
          "select count(*) from public.eve_budget_emergency_overrides where id = any($1::uuid[])",
          [ids],
        );
      const decisions = (tenant = TA) =>
        count(
          "select count(*) from public.eve_policy_decisions where tenant_id = $1 and action_id = 'budget.emergency_override'",
          [tenant],
        );
      const audits = (tenant = TA) =>
        count(
          "select count(*) from public.eve_audit_events where tenant_id = $1 and action = 'budget.emergency_override'",
          [tenant],
        );

      it("applies one identity sent twice once, with one decision and one audit record, and answers both with it", () =>
        tx(async () => {
          const id = randomUUID();
          const first = await grant(id);
          const again = await grant(id);

          expect(first).toEqual({ rows: [{ granted: id }], error: null });
          expect(again).toEqual({ rows: [{ granted: id }], error: null });
          expect(await grants([id])).toBe(1);
          expect(await decisions()).toBe(1);
          expect(await audits()).toBe(1);
        }));

      it("applies two identities as two grants, with two decisions and two audit records", () =>
        tx(async () => {
          const ids = [randomUUID(), randomUUID()];
          for (const id of ids) expect((await grant(id)).error).toBeNull();

          expect(await grants(ids)).toBe(2);
          expect(await decisions()).toBe(2);
          expect(await audits()).toBe(2);
        }));

      it("applies one identity two sessions send at once once: the second waits for the first, then answers its identity", async () => {
        const tenant = randomUUID();
        const actor = randomUUID();
        const granter = randomUUID();
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'grant once at once', 'grant-once-' || $1::text)",
          [tenant],
        );
        for (const id of [actor, granter]) {
          await db.query(
            "insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, jsonb_build_object('tenant_id', $3::text))",
            [id, `at-once-${id}@example.invalid`, tenant],
          );
          await db.query(
            "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true)",
            [id, tenant],
          );
        }
        await db.query(
          "insert into public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) values ($1, $2, $3, 'budget.emergency_override')",
          [tenant, actor, granter],
        );

        const id = randomUUID();
        const sessions = await Promise.all(
          [0, 1].map(async () => {
            const session = new pg.Client({ connectionString: ADMIN_URL });
            await session.connect();
            await session.query(
              `select set_config('request.jwt.claims', '{"role":"service_role"}', false),
                      set_config('request.jwt.claim.role', 'service_role', false)`,
            );
            await session.query("set role service_role");
            return session;
          }),
        );
        const [first, second] = sessions as [pg.Client, pg.Client];
        const send = (session: pg.Client) =>
          session.query<{ granted: string | null }>(
            `select public.apply_eve_budget_emergency_override(
             $1, 'expensive_feature', 'policy-tracer', 1, 0, 0, 0, $2::timestamptz, 'One-hour emergency allowance.',
             gen_random_uuid(), 'admin:' || $3::text, $3::uuid, 'admin', $4::uuid, 'admin_user', $3::text
           ) as granted`,
            [id, expiresAt, actor, tenant],
          );
        try {
          const secondPid = (
            await second.query<{ pid: number }>(
              "select pg_backend_pid() as pid",
            )
          ).rows[0]!.pid;
          await first.query("begin");
          const firstAnswer = await send(first);
          const secondAnswer = send(second);
          let waiting = false;
          for (let tries = 0; !waiting && tries < 200; tries += 1) {
            waiting = (
              await db.query<{ waiting: boolean }>(
                "select cardinality(pg_blocking_pids($1)) > 0 as waiting",
                [secondPid],
              )
            ).rows[0]!.waiting;
            if (!waiting) await new Promise((done) => setTimeout(done, 25));
          }
          expect(waiting).toBe(true);
          await first.query("commit");

          expect(firstAnswer.rows).toEqual([{ granted: id }]);
          expect((await secondAnswer).rows).toEqual([{ granted: id }]);
          expect(await grants([id])).toBe(1);
          expect(await decisions(tenant)).toBe(1);
          expect(await audits(tenant)).toBe(1);
        } finally {
          await Promise.all(sessions.map((session) => session.end()));
        }
      });

      it.each([
        ["other contents", { requests: 2 }],
        ["another reason", { reason: "Another allowance." }],
        ["another person", { person: "other" as const }],
        ["another organization", { tenant: TB }],
      ])(
        "refuses the identity sent again with %s and changes nothing",
        (_, contents) =>
          tx(async () => {
            const id = randomUUID();
            expect((await grant(id)).error).toBeNull();

            expect((await grant(id, contents)).error).toMatch(
              /eve_budget_override_identity_reused/,
            );
            expect(await grants([id])).toBe(1);
            expect(await decisions()).toBe(1);
            expect(await audits()).toBe(1);
            expect(await decisions(TB)).toBe(0);
            expect(await audits(TB)).toBe(0);
          }),
      );
    });

    describe("the model-policy emergency allowance", () => {
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      async function activePolicy() {
        const id = randomUUID();
        await db.query(
          "update public.eve_model_policies set status = 'retired' where status = 'active'",
        );
        await db.query(
          `insert into public.eve_model_policies (id, version, status, policy, policy_hash, eval_status, created_by_profile_id, activated_at)
         values ($1, (select coalesce(max(version), 0) + 1 from public.eve_model_policies), 'active',
                 '{"roles": {"agent": {}}, "subagentOverrides": {}}'::jsonb, repeat('a', 64), 'passed', $2, now())`,
          [id, people.granter],
        );
        return id;
      }

      function grant(
        id: string,
        policyId: string,
        contents: {
          person?: Person;
          tenant?: string | null;
          requests?: number;
          reason?: string;
        } = {},
      ) {
        const person = people[contents.person ?? "actor"];
        return asService<{ granted: string | null }>(
          `select public.apply_eve_model_budget_override(
           $1, $2, 'role', 'agent', 1000000, 0, 0, $3, $4::timestamptz, $5,
           gen_random_uuid(), 'admin:' || $6::text, $6::uuid, 'admin', $7::uuid, 'admin_user', $6::text
         ) as granted`,
          [
            id,
            policyId,
            contents.requests ?? 10,
            expiresAt,
            contents.reason ?? "Emergency allowance.",
            person,
            contents.tenant === undefined ? TA : contents.tenant,
          ],
        );
      }

      const grants = (ids: string[]) =>
        count(
          "select count(*) from public.eve_model_budget_overrides where id = any($1::uuid[])",
          [ids],
        );
      const audits = () =>
        count(
          "select count(*) from public.eve_audit_events where actor_profile_id = any($1::uuid[]) and action = 'model_policy.budget_override' and result = 'succeeded'",
          [[people.actor, people.other]],
        );

      it("applies one identity sent twice once, with one audit record, and answers both with it", () =>
        tx(async () => {
          const policyId = await activePolicy();
          const id = randomUUID();
          const first = await grant(id, policyId);
          const again = await grant(id, policyId);

          expect(first).toEqual({ rows: [{ granted: id }], error: null });
          expect(again).toEqual({ rows: [{ granted: id }], error: null });
          expect(await grants([id])).toBe(1);
          expect(await audits()).toBe(1);
        }));

      it("applies one identity a platform operator sends twice, with no organization, once, and answers both with it", () =>
        tx(async () => {
          const policyId = await activePolicy();
          const id = randomUUID();
          const first = await grant(id, policyId, { tenant: null });
          const again = await grant(id, policyId, { tenant: null });

          expect(first).toEqual({ rows: [{ granted: id }], error: null });
          expect(again).toEqual({ rows: [{ granted: id }], error: null });
          expect(await grants([id])).toBe(1);
          expect(await audits()).toBe(1);
        }));

      it("applies two identities as two allowances, with two audit records", () =>
        tx(async () => {
          const policyId = await activePolicy();
          const ids = [randomUUID(), randomUUID()];
          for (const id of ids)
            expect((await grant(id, policyId)).error).toBeNull();

          expect(await grants(ids)).toBe(2);
          expect(await audits()).toBe(2);
        }));

      it.each([
        ["other contents", { requests: 20 }],
        ["another reason", { reason: "Another allowance." }],
        ["another person", { person: "other" as const }],
        ["another organization", { tenant: TB }],
      ])(
        "refuses the identity sent again with %s and changes nothing",
        (_, contents) =>
          tx(async () => {
            const policyId = await activePolicy();
            const id = randomUUID();
            expect((await grant(id, policyId)).error).toBeNull();

            expect((await grant(id, policyId, contents)).error).toMatch(
              /eve_model_budget_override_identity_reused/,
            );
            expect(await grants([id])).toBe(1);
            expect(await audits()).toBe(1);
          }),
      );
    });
  },
);
