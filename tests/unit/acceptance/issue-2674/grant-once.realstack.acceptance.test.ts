import {
  readColumn,
  readInteger,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { isObject } from "../../helpers/workflow-values";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  asCaller,
  asHumanCommitted,
  asHumanInTx,
  humanContext,
} from "../issue-2681/eve-human-commands-harness";
import type { Caller } from "../issue-2681/eve-human-commands-harness";

const MIGRATION = readFileSync(
  new URL(
    "../../../../supabase/migrations/20261223070000_eve_grants_apply_once.sql",
    import.meta.url,
  ),
  "utf-8",
);

test.each([
  "public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT)",
  "public.apply_eve_model_budget_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT)",
])("makes postgres the owner of %s, as its sibling migrations do", (fn) => {
  expect(MIGRATION).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres;`);
});

test("reloads the Data API schema after it commits, so the new functions can be called at once", () => {
  expect(MIGRATION.trimEnd()).toMatch(
    /\nCOMMIT;\n+SELECT pg_notify\('pgrst', 'reload schema'\);$/,
  );
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

async function removeCommitted(
  db: Client,
  rows: {
    tenants: string[];
    users: string[];
    policies?: string[];
    restorePolicies?: string[];
  },
) {
  await db.query("begin");

  try {
    await db.query("set local session_replication_role = replica");

    for (const sql of [
      "delete from public.eve_policy_decisions where tenant_id = any($1::uuid[])",
      "delete from public.eve_budget_emergency_overrides where tenant_id = any($1::uuid[])",
      "delete from public.eve_policy_permission_grants where tenant_id = any($1::uuid[])",
      "delete from public.eve_audit_events where tenant_id = any($1::uuid[])",
    ]) {
      await db.query(sql, [rows.tenants]);
    }

    await db.query(
      "delete from public.eve_model_budget_overrides where created_by_profile_id = any($1::uuid[])",
      [rows.users],
    );
    await db.query(
      "delete from public.eve_model_policies where id = any($1::uuid[])",
      [rows.policies ?? []],
    );
    await db.query(
      "update public.eve_model_policies set status='active' where id=any($1::uuid[])",
      [rows.restorePolicies ?? []],
    );

    for (const sql of [
      "delete from private.staff_session_proofs where session_id in (select id from auth.sessions where user_id = any($1::uuid[]))",
      "delete from private.staff_sessions where session_id in (select id from auth.sessions where user_id = any($1::uuid[]))",
      "delete from auth.sessions where user_id = any($1::uuid[])",
      "delete from authz.platform_operators where user_id = any($1::uuid[])",
      "delete from authz.memberships where user_id = any($1::uuid[])",
      "delete from public.profiles where id = any($1::uuid[]) or user_id = any($1::uuid[])",
      "delete from auth.users where id = any($1::uuid[])",
    ]) {
      await db.query(sql, [rows.users]);
    }

    await db.query("delete from public.tenants where id = any($1::uuid[])", [
      rows.tenants,
    ]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

describe.skipIf(!ADMIN_URL)(
  "an emergency grant is applied once per identity",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const TA = randomUUID();
    const TB = randomUUID();

    const people = {
      actor: randomUUID(),
      other: randomUUID(),
      granter: randomUUID(),
    };

    type Person = keyof typeof people;

    const rows: Record<string, string> = {};

    const callerOf = (person: Person, tenant: string = TA): Caller => ({
      user: people[person],
      tenant,
      assignment: rows[`${person}:${tenant}`] ?? null,
      aal: "aal2",
    });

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

          for (const tenant of [TA, TB]) {
            rows[`${key}:${tenant}`] = readRowId(
              (
                await db.query(
                  "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true) returning id",
                  [id, tenant],
                )
              ).rows[0],
            );
          }
        }

        for (const person of ["actor", "other"] as const) {
          await db.query(
            "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'grant once fixture')",
            [people[person]],
          );

          for (const tenant of [TA, TB]) {
            await db.query(
              "insert into public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) values ($1, $2, $3, 'budget.emergency_override')",
              [tenant, people[person], people.granter],
            );
          }
        }

        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    async function asService(sql: string, params: unknown[]) {
      await db.query("savepoint call");

      try {
        await db.query("set local role service_role");
        await db.query(
          `select set_config('request.jwt.claims', '{"role":"service_role"}', true),
                set_config('request.jwt.claim.role', 'service_role', true)`,
        );
        const result = await db.query(sql, params);
        const granted = readRows(result.rows);
        await db.query("reset role");
        await db.query("release savepoint call");

        return { rows: granted, error: null };
      } catch (error) {
        await db.query("rollback to savepoint call");
        await db.query("reset role");

        const message =
          isObject(error) && "message" in error ? error.message : undefined;

        return {
          rows: [],
          error:
            message === undefined || message === null
              ? String(error)
              : readText(message),
        };
      }
    }

    const count = async (sql: string, params: unknown[]) =>
      readInteger(
        Number(
          z
            .union([z.int(), z.string().regex(/^\d+$/)])
            .parse(readColumn((await db.query(sql, params)).rows[0], "count")),
        ),
      );

    async function waitingOn(pid: number) {
      for (let tries = 0; tries < 200; tries += 1) {
        const waits = readRows(
          (
            await db.query(
              "select locktype from pg_locks where pid = $1 and not granted",
              [pid],
            )
          ).rows,
        ).map((row) => readText(row.locktype));

        if (waits.length) {
          return waits;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      return [];
    }

    describe("the approval-budget emergency override, a human command on the caller's own session (D-18, AL-2910 under ADR-0241:23: the caller is a verified operator on an aal2 session)", () => {
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      const GRANT = `select public.apply_eve_budget_emergency_override(
           $1::uuid, 'expensive_feature', 'policy-tracer', $2::bigint, 0, 0, 0, $3::timestamptz, $4
         ) ->> 'overrideId' as granted`;

      async function grant(
        id: string,
        contents: {
          person?: Person;
          tenant?: string;
          requests?: number;
          reason?: string;
        } = {},
      ) {
        const answer = await asCaller(
          db,
          callerOf(contents.person ?? "actor", contents.tenant ?? TA),
          GRANT,
          [
            id,
            contents.requests ?? 1,
            expiresAt,
            contents.reason ?? "One-hour emergency allowance.",
          ],
        );

        return answer.ok
          ? { rows: answer.rows, error: null }
          : { rows: [], error: answer.message ?? "" };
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
          await expect(grants([id])).resolves.toBe(1);
          await expect(decisions()).resolves.toBe(1);
          await expect(audits()).resolves.toBe(1);
        }));

      it("applies two identities as two grants, with two decisions and two audit records", () =>
        tx(async () => {
          const ids = [randomUUID(), randomUUID()];

          for (const id of ids) {
            expect((await grant(id)).error).toBeNull();
          }

          await expect(grants(ids)).resolves.toBe(2);
          await expect(decisions()).resolves.toBe(2);
          await expect(audits()).resolves.toBe(2);
        }));

      it("applies one identity two sessions send at once once: the second waits for the first, then answers its identity; every committed row is removed afterwards, even after a failed setup", async () => {
        const tenant = randomUUID();
        const actor = randomUUID();
        const granter = randomUUID();
        const id = randomUUID();
        const sessions: Client[] = [];

        try {
          await db.query(
            "insert into public.tenants (id, name, slug) values ($1::uuid, 'grant once at once', 'grant-once-' || $1::text)",
            [tenant],
          );
          let assignment = "";

          for (const user of [actor, granter]) {
            await db.query(
              "insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, jsonb_build_object('tenant_id', $3::text))",
              [user, `at-once-${user}@example.invalid`, tenant],
            );

            const row = readRowId(
              (
                await db.query(
                  "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true) returning id",
                  [user, tenant],
                )
              ).rows[0],
            );

            if (user === actor) {
              assignment = row;
            }
          }

          await db.query(
            "insert into public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) values ($1, $2, $3, 'budget.emergency_override')",
            [tenant, actor, granter],
          );
          await db.query(
            "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'grant once fixture')",
            [actor],
          );

          const ctx = await humanContext(db, {
            user: actor,
            tenant,
            assignment,
            aal: "aal2",
          });

          for (const _ of [0, 1]) {
            const session = new Client({ connectionString: ADMIN_URL });
            await session.connect();
            sessions.push(session);
          }

          const [first, second] = sessions;

          if (!first || !second) {
            throw new TypeError("Missing grant session");
          }

          const params = [id, 1, expiresAt, "One-hour emergency allowance."];

          const secondPid = readInteger(
            readColumn(
              (await second.query("select pg_backend_pid() as pid")).rows[0],
              "pid",
            ),
          );

          await first.query("begin");
          const firstAnswer = await asHumanInTx(first, ctx, GRANT, params);
          const secondAnswer = asHumanCommitted(second, ctx, GRANT, params);
          expect((await waitingOn(secondPid)).length).toBeGreaterThan(0);
          await first.query("commit");

          expect(firstAnswer.rows).toEqual([{ granted: id }]);
          expect((await secondAnswer).rows).toEqual([{ granted: id }]);
          await expect(grants([id])).resolves.toBe(1);
          await expect(decisions(tenant)).resolves.toBe(1);
          await expect(audits(tenant)).resolves.toBe(1);
        } finally {
          await Promise.all(sessions.map((session) => session.end()));
          await removeCommitted(db, {
            tenants: [tenant],
            users: [actor, granter],
          });
        }

        await expect(grants([id])).resolves.toBe(0);
        await expect(
          count("select count(*) from auth.users where id = any($1::uuid[])", [
            [actor, granter],
          ]),
        ).resolves.toBe(0);
        await expect(
          count("select count(*) from public.tenants where id = $1", [tenant]),
        ).resolves.toBe(0);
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
            await expect(grants([id])).resolves.toBe(1);
            await expect(decisions()).resolves.toBe(1);
            await expect(audits()).resolves.toBe(1);
            await expect(decisions(TB)).resolves.toBe(0);
            await expect(audits(TB)).resolves.toBe(0);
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

        return asService(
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
          await expect(grants([id])).resolves.toBe(1);
          await expect(audits()).resolves.toBe(1);
        }));

      it("returns a previously accepted grant during emergency off and audits a new identity as blocked", () =>
        tx(async () => {
          const policy = await activePolicy();
          const accepted = randomUUID();
          const blocked = randomUUID();
          await expect(grant(accepted, policy)).resolves.toEqual({
            rows: [{ granted: accepted }],
            error: null,
          });
          expect(
            (
              await db.query(
                "UPDATE public.eve_governance_state SET emergency_off=true WHERE id='global'",
              )
            ).rowCount,
          ).toBe(1);
          await expect(grant(accepted, policy)).resolves.toEqual({
            rows: [{ granted: accepted }],
            error: null,
          });

          const blockedAudits = () =>
            count(
              "SELECT count(*) FROM public.eve_audit_events WHERE tenant_id=$1 AND actor_profile_id=$2 AND action='model_policy.budget_override' AND result='blocked'",
              [TA, people.actor],
            );

          await expect(blockedAudits()).resolves.toBe(0);
          await expect(grant(blocked, policy)).resolves.toEqual({
            rows: [{ granted: null }],
            error: null,
          });
          await expect(grants([accepted])).resolves.toBe(1);
          await expect(grants([blocked])).resolves.toBe(0);
          await expect(blockedAudits()).resolves.toBe(1);
          await expect(audits()).resolves.toBe(1);
        }));

      it("applies one identity a platform operator sends twice, with no organization, once, and answers both with it", () =>
        tx(async () => {
          const policyId = await activePolicy();
          const id = randomUUID();
          const first = await grant(id, policyId, { tenant: null });
          const again = await grant(id, policyId, { tenant: null });

          expect(first).toEqual({ rows: [{ granted: id }], error: null });
          expect(again).toEqual({ rows: [{ granted: id }], error: null });
          await expect(grants([id])).resolves.toBe(1);
          await expect(audits()).resolves.toBe(1);
        }));

      it("applies two identities as two allowances, with two audit records", () =>
        tx(async () => {
          const policyId = await activePolicy();
          const ids = [randomUUID(), randomUUID()];

          for (const id of ids) {
            expect((await grant(id, policyId)).error).toBeNull();
          }

          await expect(grants(ids)).resolves.toBe(2);
          await expect(audits()).resolves.toBe(2);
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
            await expect(grants([id])).resolves.toBe(1);
            await expect(audits()).resolves.toBe(1);
          }),
      );

      it("serializes one identity before its first lookup: a retry sent while the first call is still open waits on the identity, not on the first call's row, and answers the committed grant; every committed row is removed afterwards", async () => {
        const tenant = randomUUID();
        const actor = randomUUID();
        const policy = randomUUID();
        const id = randomUUID();
        const sessions: Client[] = [];
        let restorePolicies: string[] = [];

        try {
          await db.query(
            "insert into public.tenants (id, name, slug) values ($1::uuid, 'allowance at once', 'allowance-' || $1::text)",
            [tenant],
          );
          await db.query(
            "insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, jsonb_build_object('tenant_id', $3::text))",
            [actor, `allowance-${actor}@example.invalid`, tenant],
          );
          await db.query("BEGIN");

          try {
            const retired = await db.query(
              "update public.eve_model_policies set status='retired' where scope_type='platform' and tenant_id is null and status='active' returning id",
            );

            await db.query(
              `insert into public.eve_model_policies (id, version, status, policy, policy_hash, eval_status, created_by_profile_id, activated_at)
             values ($1, (select coalesce(max(version), 0) + 1 from public.eve_model_policies), 'active',
                     '{"roles": {"agent": {}}, "subagentOverrides": {}}'::jsonb, repeat('a', 64), 'passed', $2, now())`,
              [policy, actor],
            );
            await db.query("COMMIT");
            restorePolicies = readRows(retired.rows).map(readRowId);
          } catch (error) {
            await db.query("ROLLBACK");
            throw error;
          }

          for (const _ of [0, 1]) {
            const session = new Client({ connectionString: ADMIN_URL });
            await session.connect();
            sessions.push(session);
            await session.query(
              `select set_config('request.jwt.claims', '{"role":"service_role"}', false),
                      set_config('request.jwt.claim.role', 'service_role', false)`,
            );
            await session.query("set role service_role");
          }

          const [first, second] = sessions;

          if (!first || !second) {
            throw new TypeError("Missing grant session");
          }

          const send = (session: Client) =>
            session.query(
              `select public.apply_eve_model_budget_override(
                 $1, $2, 'role', 'agent', 1000000, 0, 0, 10, $3::timestamptz, 'Emergency allowance.',
                 gen_random_uuid(), 'admin:' || $4::text, $4::uuid, 'admin', $5::uuid, 'admin_user', $4::text
               ) as granted`,
              [id, policy, expiresAt, actor, tenant],
            );

          const secondPid = readInteger(
            readColumn(
              (await second.query("select pg_backend_pid() as pid")).rows[0],
              "pid",
            ),
          );

          await first.query("begin");
          const firstAnswer = await send(first);
          const secondAnswer = send(second);
          await expect(waitingOn(secondPid)).resolves.toEqual(["advisory"]);
          await first.query("commit");

          expect(firstAnswer.rows).toEqual([{ granted: id }]);
          expect((await secondAnswer).rows).toEqual([{ granted: id }]);
          await expect(grants([id])).resolves.toBe(1);
        } finally {
          await Promise.all(sessions.map((session) => session.end()));
          await removeCommitted(db, {
            tenants: [tenant],
            users: [actor],
            policies: [policy],
            restorePolicies,
          });
        }

        await expect(grants([id])).resolves.toBe(0);
        await expect(
          count(
            "select count(*) from public.eve_model_policies where id = $1",
            [policy],
          ),
        ).resolves.toBe(0);
      });
    });
  },
);
