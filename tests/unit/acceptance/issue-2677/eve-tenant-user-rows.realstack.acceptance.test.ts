import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/eve-human-commands-harness";
import {
  EVE_NAME,
  actAs,
  eveRelations,
  eveWorld,
  rowsIn,
  rowsWritten,
  tryAs,
} from "./eve-callers";

const EVE_BUCKET = "eve-replay-artifacts";

const HOLDS_A_ROW = [
  "public.eve_action_approvals",
  "public.eve_admin_memory_entries",
  "public.eve_audit_events",
  "public.eve_governance_state",
  "public.eve_model_policies",
  "public.eve_notification_channel_configs",
  "public.eve_notification_recipient_configs",
  "public.eve_retention_holds",
  "public.eve_run_summaries",
  "public.eve_session_ownership",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2910: no tenant user reaches an Eve row, no request role reaches an Eve file or live change, and an assigned aal2 operator reads the rows (ADR-0241:23-24; real stack, every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function operatorActs(world: Awaited<ReturnType<typeof eveWorld>>) {
      const { admitted, operator, tenant } = world;

      const { rows } = await db.query<{ version: string }>(
        "SELECT state_version::text AS version FROM public.eve_governance_state WHERE id = 'global'",
      );

      const acts: readonly (readonly [string, readonly unknown[]])[] = [
        [
          "SELECT public.create_eve_admin_memory_entry($1::uuid, 'admin_private', 'preference', 'Tone', 'Prefer brief summaries', 'manual', $2::uuid) AS r",
          [tenant, randomUUID()],
        ],
        [
          "SELECT public.claim_eve_session_ownership_for_session($1::uuid, $2, 'authenticated_admin') AS r",
          [tenant, `session-${randomUUID()}`],
        ],
        [
          "SELECT public.request_eve_policy_approval_for_session($1::uuid, 'engineering.github_operation.write', 'repo:core', $2::uuid) AS r",
          [tenant, randomUUID()],
        ],
        [
          "SELECT public.set_eve_notification_channel('email', true, NULL, NULL, NULL, $1::uuid) AS r",
          [randomUUID()],
        ],
        [
          "SELECT public.set_eve_notification_recipient($1::uuid, true, false, $2::uuid) AS r",
          [operator.user, randomUUID()],
        ],
        [
          "SELECT public.set_eve_retention_hold('legal', 'category', 'audit_record', 'Kept for review') AS r",
          [],
        ],
        [
          "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'all_automation', true, $2::bigint, $3::uuid, 'Operator drill') AS r",
          [tenant, rows[0]?.version, randomUUID()],
        ],
        [
          "SELECT public.read_eve_governance_snapshot_for_session($1::uuid) AS r",
          [tenant],
        ],
        ["SELECT public.platform_eve_history(5) AS r", []],
        [
          "SELECT public.platform_eve_retention_list_expired_records(5) AS r",
          [],
        ],
      ];

      for (const [sql, params] of acts) {
        const answer = await actAs(db, admitted, sql, [...params]);
        expect(answer.ok, `${sql}: ${answer.message}`).toBe(true);
      }
    }

    async function recordRun({
      operator,
      tenant,
    }: Awaited<ReturnType<typeof eveWorld>>) {
      await db.query(
        `INSERT INTO public.eve_run_summaries
           (id, tenant_id, action, governance_decision, decision_reason, status, initiated_by_profile_id)
         VALUES ($1, $2, 'rows.probe', 'allowed', 'governance_allowed', 'completed', $3)`,
        [randomUUID(), tenant, operator.user],
      );
      await db.query(
        `INSERT INTO public.eve_model_policies
           (id, scope_type, tenant_id, version, status, policy, policy_hash, eval_status, created_by_profile_id)
         VALUES ($1, 'tenant', $2, 1, 'draft', $3::jsonb, $4, 'not_evaluated', $5)`,
        [
          randomUUID(),
          tenant,
          JSON.stringify(createDefaultEveModelPolicy()),
          "1".repeat(64),
          operator.user,
        ],
      );
    }

    it("an assigned aal2 operator reads a row back from every Eve relation that holds one and is open to a session, and no one else reads any; for a relation that holds none, the policy test below is the proof", () =>
      inTx(db, async () => {
        const world = await eveWorld(db);
        const before = await rowsWritten(db);
        await operatorActs(world);
        await recordRun(world);
        const after = await rowsWritten(db);

        const written = Object.keys(after).filter(
          (name) => after[name] !== before[name],
        );

        expect(written).toEqual(expect.arrayContaining(HOLDS_A_ROW));

        const relations = await eveRelations(db);
        const read = [];

        for (const { name } of relations) {
          for (const who of [...world.refused, world.unassigned]) {
            const answer = await tryAs(
              db,
              who,
              `SELECT 1 AS seen FROM ${name} LIMIT 1`,
            );

            if (answer.ok ? answer.rows.length > 0 : answer.code !== "42501") {
              read.push({ relation: name, who: who.name, answer });
            }
          }
        }

        expect(read).toEqual([]);

        for (const { name } of relations.filter(
          (relation) => relation.readable && written.includes(relation.name),
        )) {
          const answer = await tryAs(
            db,
            world.admitted,
            `SELECT 1 AS seen FROM ${name} LIMIT 1`,
          );

          expect(answer.rows, name).toHaveLength(1);
        }
      }));

    it("no request role may write any Eve relation directly, an assigned aal2 operator included", () =>
      inTx(db, async () => {
        const world = await eveWorld(db);
        const before = await rowsWritten(db);
        const written = [];

        for (const { name } of await eveRelations(db)) {
          for (const who of [
            ...world.refused,
            world.unassigned,
            world.admitted,
          ]) {
            for (const sql of [
              `INSERT INTO ${name} DEFAULT VALUES`,
              `DELETE FROM ${name}`,
              `TRUNCATE ${name} CASCADE`,
            ]) {
              const { ok, code } = await tryAs(db, who, sql);

              if (ok || code !== "42501") {
                written.push({ sql, who: who.name, ok, code });
              }
            }
          }
        }

        expect(written).toEqual([]);

        const updatable = await db.query(
          `SELECT c.relname, r.role
             FROM pg_catalog.pg_class AS c
             CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(role)
            WHERE c.relname ~ $1
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
              AND c.relnamespace <> 'pg_catalog'::pg_catalog.regnamespace
              AND pg_catalog.has_any_column_privilege(r.role, c.oid, 'INSERT, UPDATE, REFERENCES')`,
          [EVE_NAME],
        );

        expect(updatable.rows).toEqual([]);
        await expect(rowsWritten(db)).resolves.toEqual(before);
      }));

    it("the row count this suite compares sees a write that was rolled back", () =>
      inTx(db, async () => {
        const world = await eveWorld(db);
        const before = await rowsWritten(db);

        const answer = await tryAs(
          db,
          world.admitted,
          "SELECT public.set_eve_notification_recipient($1::uuid, true, false, $2::uuid) AS r",
          [world.operator.user, randomUUID()],
        );

        expect(answer.ok, answer.message).toBe(true);
        await expect(
          rowsIn(
            db,
            `public.eve_notification_recipient_configs WHERE tenant_id = '${world.tenant}'`,
          ),
        ).resolves.toBe(0);
        expect(
          (await rowsWritten(db))["public.eve_notification_recipient_configs"],
        ).not.toBe(before["public.eve_notification_recipient_configs"]);
      }));

    it("Row Level Security is on for every Eve table, and every policy a request role can use asks for a verified operator who administers the request's organization", async () => {
      const unprotected = await db.query(
        `SELECT c.oid::pg_catalog.regclass::text AS name
           FROM pg_catalog.pg_class AS c
          WHERE c.relkind IN ('r', 'p') AND c.relname ~ $1
            AND c.relnamespace <> 'pg_catalog'::pg_catalog.regnamespace
            AND NOT c.relrowsecurity`,
        [EVE_NAME],
      );

      expect(unprotected.rows).toEqual([]);

      const policies = await db.query<{ cmd: string; qual: string }>(
        `SELECT DISTINCT cmd, pg_catalog.regexp_replace(qual, '\\s+', ' ', 'g') AS qual
           FROM pg_catalog.pg_policies
          WHERE tablename ~ $1
            AND roles && ARRAY['public', 'anon', 'authenticated']::name[]
          ORDER BY 2`,
        [EVE_NAME],
      );

      const operatorOnly =
        "(tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.assignment_is_tenant_admin() AS assignment_is_tenant_admin) AND ( SELECT authz.caller_is_verified_operator() AS caller_is_verified_operator)";

      expect(policies.rows).toEqual([
        {
          cmd: "SELECT",
          qual: `(${operatorOnly} AND (owner_profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids)))`,
        },
        { cmd: "SELECT", qual: `(${operatorOnly})` },
      ]);
    });

    it("no request role reads or writes a file of Eve's private bucket, whose name no Storage policy admits", () =>
      inTx(db, async () => {
        const world = await eveWorld(db);

        await db.query("GRANT USAGE ON SCHEMA storage TO anon, authenticated");
        await db.query(
          "GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated",
        );
        await db.query(
          `INSERT INTO storage.objects (id, bucket_id, name, owner)
           VALUES ($1, $2, $3, $4), ($5, 'profiles', $6, $4)`,
          [
            randomUUID(),
            EVE_BUCKET,
            `${world.tenant}/${world.admin.user}/replay.json`,
            world.admin.user,
            randomUUID(),
            `avatars/${world.tenant}/${world.admin.user}/portrait.png`,
          ],
        );

        const bucket = await db.query(
          "SELECT public FROM storage.buckets WHERE id = $1",
          [EVE_BUCKET],
        );

        expect(bucket.rows).toEqual([{ public: false }]);

        const before = await rowsWritten(db);

        for (const who of [
          ...world.refused,
          world.unassigned,
          world.admitted,
        ]) {
          const read = await tryAs(
            db,
            who,
            "SELECT name FROM storage.objects WHERE bucket_id = $1",
            [EVE_BUCKET],
          );

          expect(read, who.name).toMatchObject({ ok: true, rows: [] });

          const stored = await tryAs(
            db,
            who,
            "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, $2, $3)",
            [randomUUID(), EVE_BUCKET, `${world.tenant}/planted.json`],
          );

          expect(stored, who.name).toMatchObject({ ok: false, code: "42501" });

          for (const sql of [
            "UPDATE storage.objects SET name = name WHERE bucket_id = $1 RETURNING id",
            "DELETE FROM storage.objects WHERE bucket_id = $1 RETURNING id",
          ]) {
            const changed = await tryAs(db, who, sql, [EVE_BUCKET]);
            expect(changed, who.name).toMatchObject({ ok: true, rows: [] });
          }
        }

        await expect(rowsWritten(db)).resolves.toEqual(before);

        const ownAvatar = await tryAs(
          db,
          world.administrator,
          "SELECT name FROM storage.objects WHERE bucket_id = 'profiles'",
        );

        expect(ownAvatar.rows).toHaveLength(1);
      }));

    it("no publication carries an Eve table, so no change to one is sent to a subscriber", async () => {
      const published = await db.query(
        "SELECT pubname, tablename FROM pg_catalog.pg_publication_tables WHERE tablename ~ $1",
        [EVE_NAME],
      );

      const everyTable = await db.query(
        "SELECT pubname FROM pg_catalog.pg_publication WHERE puballtables",
      );

      expect(published.rows).toEqual([]);
      expect(everyTable.rows).toEqual([]);
    });
  },
);
