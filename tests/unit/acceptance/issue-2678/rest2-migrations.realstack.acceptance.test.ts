import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MIG,
  checkSql,
  downSql,
  migration,
} from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { readColumn, readText, readRow } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FIRST = "20261127060000";

const FUNCTIONS = [
  "public.begin_donation_saga(uuid,uuid,uuid,bigint,text,uuid,uuid,text,text,text,jsonb)",
  "public.atomic_create_donation_with_audit(uuid,uuid,uuid,uuid,bigint,text,uuid,text,text,jsonb,text,text)",
  "tenant_guard.redeem_account_claim(uuid,text)",
  "private.login_party(uuid,uuid)",
  "private.record_claim_merge_candidate(uuid,uuid,uuid)",
  "tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)",
  "private.derive_ministry_assignment_id()",
  "private.rederive_ministry_assignment_children()",
  "private.repair_ministry_assignment_ids()",
  "public.missionary_task_write(uuid,uuid,uuid,text,uuid,jsonb)",
  "tenant_guard.confirm_worker_security_level(uuid,uuid,text,text,text)",
  "public.confirm_worker_security_level(uuid,uuid,text,text,text)",
  "private.insert_worker(uuid,text,uuid)",
  "tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text)",
  "public.create_worker(uuid,text,text,text,text,text,text,uuid,text)",
  "tenant_guard.accept_membership_invitation(text,text)",
  "private.accept_worker_invitation(uuid,uuid,uuid)",
  "tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)",
  "public.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)",
  "public.member_care_directory_rows(uuid,uuid,integer)",
  "authz.workspace_assignment(uuid,uuid)",
  "authz.workspace_place_for_write(uuid,uuid)",
  "public.missionary_workspace_post_delete(uuid,uuid,uuid,text,text)",
  "public.missionary_workspace_donor_write(uuid,uuid,uuid,jsonb)",
  "public.missionary_workspace_record(uuid,uuid)",
  "public.missionary_workspace_record_write(uuid,uuid,jsonb)",
  "public.missionary_workspace_tasks(uuid,uuid)",
  "public.missionary_workspace_task_write(uuid,uuid,text,uuid,jsonb)",
  "public.missionary_workspace_activities(uuid,uuid,uuid[])",
  "public.missionary_workspace_activity_create(uuid,uuid,uuid,text,text,text,timestamptz)",
  "public.missionary_workspace_follower_requests(uuid,uuid)",
  "public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)",
  "tenant_guard.own_ministry(tenant_guard.command_context)",
  "public.donors_fill_party_after_insert_temp()",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest 2a, fix round F6 of pull request 2859, WP5 rest 2b and 2c (D-18: parts B's and C's files join the cycle): on a scratch database built to just before 20261127060000, each file's committed check is valid and false before the file, true after it; its Down restores every function, comment and grant the file changed, changes only the rows the file changed, and leaves the check false; and the file applies again",
  () => {
    const name = `acc2678rest2_${randomUUID().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: ADMIN_URL });
    let db: Client;
    let url = "";
    let created = false;

    const psql = (target: string) => {
      const { connection, env } = psqlConnection(url);

      return spawnSync(
        "psql",
        [
          connection,
          "-X",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          ...(target.endsWith("/20260214090000_foundation_1_schema.sql")
            ? ["--single-transaction"]
            : []),
          "-f",
          target,
        ],
        { encoding: "utf-8", env, timeout: 120_000 },
      );
    };

    const applied = new Set<string>();

    const apply = (file: string) => {
      const run = psql(file);
      expect(run.status, run.stderr).toBe(0);
      applied.add(file);
    };

    const catchUp = (version: string) => {
      for (const f of readdirSync(MIG)
        .filter(
          (file) =>
            /^\d{14}_.+\.sql$/.test(file) &&
            file.slice(0, 14) >= FIRST &&
            file.slice(0, 14) < version,
        )
        .sort()) {
        if (!applied.has(`${MIG}/${f}`)) {
          apply(`${MIG}/${f}`);
        }
      }
    };

    const committed = async (file: string) =>
      Object.values(readRow((await db.query(checkSql(file))).rows[0]))[0];

    const snapshot = async () => ({
      functions: (
        await db.query(
          `select f, pg_get_functiondef(p.oid) as def, p.proacl::text as acl,
                  obj_description(p.oid, 'pg_proc') as comment, p.proowner::regrole::text as owner
             from unnest($1::text[]) as f
             left join pg_proc p on p.oid = to_regprocedure(f)
            order by f`,
          [FUNCTIONS],
        )
      ).rows,
      columns: (
        await db.query(
          "select attname, attacl::text from pg_attribute where attrelid = 'public.donors'::regclass and attacl is not null order by attname",
        )
      ).rows,
      schema: (
        await db.query(
          "select nspacl::text from pg_namespace where nspname = 'tenant_guard'",
        )
      ).rows,
      invitations: (
        await db.query(
          `select (select array_agg(attname::text order by attname) from pg_attribute where attrelid = 'public.membership_invitations'::regclass and attnum > 0 and not attisdropped) as columns,
                  (select array_agg(conname::text order by conname) from pg_constraint where conrelid = 'public.membership_invitations'::regclass) as constraints,
                  (select array_agg(indexname::text order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'membership_invitations') as indexes,
                  (select count(*)::int from public.field_policies where record_type = 'membership_invitations') as policies`,
        )
      ).rows,
      donorsParty: (
        await db.query(
          `select (select attnotnull from pg_attribute where attrelid = 'public.donors'::regclass and attname = 'party_id') as not_null,
                  (select coalesce(array_agg(tgname::text || ':' || tgtype::text || ':' || tgenabled::text || ':' || pg_get_triggerdef(oid) order by tgname), '{}')
                     from pg_trigger where tgrelid = 'public.donors'::regclass and not tgisinternal) as triggers`,
        )
      ).rows,
    });

    const upAndDown = async (
      suffix: string,
      data: {
        afterUp?: () => Promise<void>;
        afterDown?: () => Promise<void>;
      } = {},
    ) => {
      const file = migration(suffix);
      catchUp(file.slice(MIG.length + 1, MIG.length + 15));
      const before = await snapshot();
      await expect(committed(file), "before the file").resolves.toBe(false);
      apply(file);
      await expect(committed(file), "after the file").resolves.toBe(true);
      await data.afterUp?.();
      await db.query(downSql(file));
      await expect(snapshot(), "after the Down").resolves.toEqual(before);
      await expect(committed(file), "after the Down").resolves.toBe(false);
      await data.afterDown?.();
      apply(file);
      await expect(committed(file), "applied again").resolves.toBe(true);
    };

    async function prepareMigrationDatabase() {
      const target = new URL(ADMIN_URL);
      target.pathname = `/${name}`;
      url = target.toString();
      await admin.connect();
      await admin.query(`create database ${name} template template0`);
      created = true;

      for (const step of [
        "scripts/sql/supabase-compat-bootstrap.sql",
        ...readdirSync(MIG)
          .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) < FIRST)
          .sort()
          .map((f) => `${MIG}/${f}`),
      ]) {
        const run = psql(step);
        expect(run.status, `replay stopped at ${step}: ${run.stderr}`).toBe(0);
      }

      db = new Client({ connectionString: url });
      await db.connect();
    }

    beforeAll(prepareMigrationDatabase, 900_000);

    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        try {
          if (created) {
            await admin.query(`drop database ${name} with (force)`);
          }
        } finally {
          await admin.end();
        }
      }
    });

    it("20261127060000 (the Party lock): the check, the file, the Down (the saga, the atomic writer and the claim with its comment restored, the two helpers dropped) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2_party_lock");
    }, 300_000);

    it("20261127060100 (Add Partner's digest): the check, the file, the Down (the command and its comment restored, the column grant revoked) and the file again; the file corrects only add_partner's donors with no e-mail by private.normalize_safety_text and the old default, records each in the audit log, and its Down sets back only those still holding the corrected value: a preference of text, a phone that was there before, and one a missionary changed since stay", async () => {
      const tenant = randomUUID();
      const party = randomUUID();

      const ids = {
        corrected: randomUUID(),
        blankEmail: randomUUID(),
        text: randomUUID(),
        phoneBefore: randomUUID(),
        nbspEmail: randomUUID(),
        hasEmail: randomUUID(),
        notAdded: randomUUID(),
      };

      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2678 rest2', 'acc2678-rest2-' || $1::text)",
        [tenant],
      );
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Hand added')",
        [party, tenant],
      );

      const rows: [string, string | null, string | null, string][] = [
        [ids.corrected, null, "+256 700 000 001", "email"],
        [ids.blankEmail, "", null, "email"],
        [ids.text, null, null, "text"],
        [ids.phoneBefore, null, "+256 700 000 002", "phone"],
        [ids.nbspEmail, " ", "+256 700 000 003", "email"],
        [ids.hasEmail, "kept@example.test", null, "email"],
        [ids.notAdded, null, null, "email"],
      ];

      for (const [id, email, phone, preferred] of rows) {
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, name, email, phone, preferred_contact) values ($1, $2, $3, 'Hand added', $4, $5, $6)",
          [id, tenant, party, email, phone, preferred],
        );

        if (id !== ids.notAdded) {
          await db.query(
            "insert into public.crm_command_logs (tenant_id, actor_user_id, action, resource_type, resource_id, status, command_payload) values ($1, $2, 'missionary.partner.create', 'donor', $3, 'succeeded', '{\"name\":\"Hand added\"}')",
            [tenant, randomUUID(), id],
          );
        }
      }

      const preferences = async () =>
        Object.fromEntries(
          (
            await db.query(
              "select id, preferred_contact from public.donors where tenant_id = $1",
              [tenant],
            )
          ).rows.map((r) => [
            readText(
              Object.entries(ids).find(
                ([, value]) => value === readColumn(r, "id"),
              )?.[0],
            ),
            readColumn(r, "preferred_contact"),
          ]),
        );

      const audited = async () =>
        (
          await db.query(
            "select resource_id from public.audit_logs where tenant_id = $1 and action = 'donor_preferred_contact_corrected' order by resource_id",
            [tenant],
          )
        ).rows.map((r) => readText(readColumn(r, "resource_id")));

      await upAndDown("_wp5_rest2_add_partner_digest", {
        afterUp: async () => {
          await expect(preferences(), "after the file").resolves.toEqual({
            corrected: "phone",
            blankEmail: null,
            text: "text",
            phoneBefore: "phone",
            nbspEmail: "phone",
            hasEmail: "email",
            notAdded: "email",
          });
          await expect(audited()).resolves.toEqual(
            [ids.corrected, ids.blankEmail, ids.nbspEmail].sort(),
          );
          await db.query(
            "update public.donors set preferred_contact = 'text' where id = $1",
            [ids.blankEmail],
          );
        },
        afterDown: async () => {
          await expect(preferences(), "after the Down").resolves.toEqual({
            corrected: "email",
            blankEmail: "text",
            text: "text",
            phoneBefore: "phone",
            nbspEmail: "email",
            hasEmail: "email",
            notAdded: "email",
          });
        },
      });
    }, 300_000);

    it("20261127060200 (the assignment-key race): the check, the file, the Down (the four functions and three comments restored) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2_assignment_key_race");
    }, 300_000);

    it("20261127090000 (part B, the stale confirm's entry): the check, the file, the Down (the command and its wrapper dropped) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2b_confirm_level");
    }, 300_000);

    it("20261127090100 (part B, create_worker): the check, the file, the Down (the command, its wrapper and private.insert_worker dropped, tenant_guard's grant on its schema as before) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2b_create_worker");
    }, 300_000);

    it("20261127090200 (part B, issue 2835's items of 28 November): the check, the file, the Down (the claim's text and comment, and the two key triggers' comments, restored) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2b_claim_and_key_order");
    }, 300_000);

    it("20261127090300 (part B, worker invitations): the check, the file, the Down (the acceptance's text and comment restored, the invite command, its wrapper and the helper dropped, the column with its key, check, index and five field_policies rows removed) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2b_worker_invitations");
    }, 300_000);

    it("20261127090400 (part B, Care's worker names): the check, the file, the Down (the reader's text and comment restored) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2b_care_worker_names");
    }, 300_000);

    it("20261127120000 (part C, the workspace entries): the check, the file, the Down (the resolver and the eight entries dropped) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2c_workspace");
    }, 300_000);

    it("20261127120100 (part C, the commands' placement): the check, the file, the Down (own_ministry's and add_partner's texts and comments restored) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2c_command_placement");
    }, 300_000);

    it("20261127120200 (part C, issue 2835 item 10): the check, the file, the Down (the confirm's text and comment restored) and the file again", async () => {
      expect.hasAssertions();
      await upAndDown("_wp5_rest2c_confirm_not_found");
    }, 300_000);

    it("20261129020100 (r5b, donors.party_id NOT NULL): refuses with 23502 and changes nothing while any donor has no Party; once clean, the check, the file, a second-run refusal, the Down (nullable party_id and the fill trigger and function restored) and the file again", async () => {
      const file = migration("_wp5_r5b_donor_party_required");
      catchUp(file.slice(MIG.length + 1, MIG.length + 15));

      const tenant = randomUUID();
      const nullInTenant = randomUUID();
      const nullNoTenant = randomUUID();
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'r5b gate', 'r5b-gate-' || $1::text)",
        [tenant],
      );
      await db.query(
        "alter table public.donors disable trigger donors_fill_party_after_insert_temp",
      );
      await db.query(
        "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, null, 'Planted A', $3)",
        [nullInTenant, tenant, `r5b-cycle-a-${nullInTenant}@example.test`],
      );
      await db.query(
        "alter table public.donors enable trigger donors_fill_party_after_insert_temp",
      );
      await db.query(
        "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, null, null, 'Planted B', $2)",
        [nullNoTenant, `r5b-cycle-b-${nullNoTenant}@example.test`],
      );

      const beforeRefusal = await snapshot();

      const rowsBefore = (
        await db.query(
          "select id, tenant_id, party_id, name from public.donors where id = any($1::uuid[]) order by id",
          [[nullInTenant, nullNoTenant]],
        )
      ).rows;

      const refused = psql(file);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain(
        "2 donors have no Party; nothing was changed",
      );
      await expect(snapshot(), "after refused migration").resolves.toEqual(
        beforeRefusal,
      );
      await expect(committed(file), "after refused migration").resolves.toBe(
        false,
      );
      expect(
        (
          await db.query(
            "select id, tenant_id, party_id, name from public.donors where id = any($1::uuid[]) order by id",
            [[nullInTenant, nullNoTenant]],
          )
        ).rows,
      ).toEqual(rowsBefore);

      await db.query("delete from public.donors where id = any($1::uuid[])", [
        [nullInTenant, nullNoTenant],
      ]);
      await db.query("delete from public.tenants where id = $1", [tenant]);

      await upAndDown("_wp5_r5b_donor_party_required", {
        afterUp: async () => {
          const again = psql(file);
          expect(again.status).not.toBe(0);
          expect(again.stderr).toMatch(/does not exist/);
          await expect(committed(file), "after second run").resolves.toBe(true);
        },
      });
    }, 300_000);
  },
);
