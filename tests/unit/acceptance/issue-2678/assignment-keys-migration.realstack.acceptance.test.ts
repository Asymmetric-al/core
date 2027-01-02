import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MIG,
  downSql,
  migration,
  readResponseRows,
  readResponse,
} from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  captureFingerprint,
  diffFingerprints,
} from "../../../../scripts/release/schema-fingerprint.mjs";
import { reviewLater } from "../issue-2680/later-gate-data";
import {
  readBoolean,
  readColumn,
  readRequiredRow,
  readText,
} from "../../../fixtures/pg-results";

const SUFFIX = "_wp5_2r3_assignment_keys";

const COMMITTED =
  "select to_regprocedure('private.repair_ministry_assignment_ids()') is not null as committed";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 part 2-r3, the migration on a scratch database: twice, the committed check and the Down",
  () => {
    const name = `acc2678r3_${randomUUID().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: ADMIN_URL });
    let db: Client;
    let url = "";
    let created = false;
    let file = "";
    let through = "";

    const psql = (target: string) => {
      const { connection, env } = psqlConnection(url);

      return spawnSync(
        process.env.PSQL_BIN?.trim() || "psql",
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

    const definitions = async () =>
      (
        await db.query<{
          fn: string;
          def: string;
          acl: string | null;
          comment: string | null;
          owner: string;
        }>(
          `select p.oid::regprocedure::text as fn, pg_get_functiondef(p.oid) as def, p.proacl::text as acl,
                  obj_description(p.oid, 'pg_proc') as comment, p.proowner::regrole::text as owner
             from pg_proc p where p.oid = any(array['public.missionary_owned_tasks(uuid,uuid,uuid)',
               'public.missionary_task_write(uuid,uuid,uuid,text,uuid,jsonb)', 'public.search_crm_donors(uuid,text)']::regprocedure[])
            order by 1`,
        )
      ).rows;

    const committed = async () =>
      readBoolean(readColumn((await db.query(COMMITTED)).rows[0], "committed"));

    const policies = async () =>
      readRequiredRow(
        (
          await db.query<{
            key_rows: number;
            total: number;
            digest: string | null;
          }>(
            `select count(*) filter (where p.record_type = 'donors' and p.field_key = 'ministry_assignment_id')::int as key_rows,
                  count(*)::int as total,
                  md5(string_agg(p::text, E'\\n' order by p::text)) as digest
             from public.field_policies p`,
          )
        ).rows[0],
      );

    async function prepareMigrationDatabase() {
      file = migration(SUFFIX);
      const version = path.basename(file).slice(0, 14);
      const target = new URL(ADMIN_URL);
      target.pathname = `/${name}`;
      url = target.toString();
      await admin.connect();
      await admin.query(`create database ${name} template template0`);
      created = true;

      const replayed = readdirSync(MIG)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) < version)
        .sort();

      through = readText(replayed.at(-1)).slice(0, 14);

      for (const step of [
        "scripts/sql/supabase-compat-bootstrap.sql",
        ...replayed.map((f) => `${MIG}/${f}`),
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

    it("10. the committed check is false before the file and true after; a second run stops at its first ADD COLUMN (42701) and changes nothing; the Down, in the header's order, restores the task functions and search_crm_donors byte for byte, removes the key's five field-policy rows (which the schema fingerprint does not see) so the table's contents are the base's again, and the catalog gate passes but for service_role's table privileges and CREATE on authz, which 20261126190000, later in the chain than this scratch database, closes (D-18, issue 2841: the gate holds service_role since then; D-18, AL-2675: and the super-admin branches, bare staff reads and field_policies_read pin, which 20261127040000, later in the chain, closes; D-18, AL-2681 PR 2a: and the anonymous checkout config read, which 20261127050200 creates later still, the allowlist naming it; D-18, AL-2681 PR 2b: in its four-argument form, which 20261128080100 creates), and for the claim redemption's review, which 20261127060000 moves (D-18, AL-2678 WP5 rest 2 item zero (b)), and the invitation acceptance's review, which 20261127090300 moves (D-18, AL-2678 WP5 rest 2b, invariant 11), and for the review's gate data, which 20261127070000 and 20261127070100 satisfy (AL-2680), and for the staff session leaf, which 20261205010000 creates (AL-2671); D-18, AL-2678 WP5 claim A: and on the claim start's review, which 20261226010000, later in the chain, moves; the media purge claims and storage generations tables arrive with 20270113010000; AL-2681 Eve human commands C: and for the four Eve launch tables the exception list no longer names, which 20270122010000 gives a policy; D-18, AL-2910 fix round H2: the gate is told the last file this database holds, so the empty definer search path that 20270142010000 establishes is not yet required of it, while the rule the gate held before it still is", async () => {
      const sources = await definitions();
      const base = captureFingerprint({ databaseUrl: url });
      const basePolicies = await policies();
      expect(basePolicies.key_rows, "no key rows before the file").toBe(0);
      await expect(committed(), "before the file").resolves.toBe(false);

      const first = psql(file);
      expect(first.status, first.stderr).toBe(0);
      await expect(committed(), "after the file").resolves.toBe(true);
      const applied = captureFingerprint({ databaseUrl: url });
      await expect(policies()).resolves.toMatchObject({
        key_rows: 5,
        total: basePolicies.total + 5,
      });

      const again = await db
        .query(readFileSync(file, "utf-8"))
        .then(() => null)
        .catch((error: unknown) => error);

      await db.query("rollback");
      expect(again).toMatchObject({
        code: "42701",
        message:
          'column "ministry_assignment_id" of relation "donors" already exists',
      });
      expect(
        diffFingerprints(applied, captureFingerprint({ databaseUrl: url })),
      ).toMatchObject({ equal: true });

      await db.query(downSql(file));
      await expect(committed(), "after the Down").resolves.toBe(false);
      await expect(definitions()).resolves.toEqual(sources);
      await expect(
        policies(),
        "field_policies after the Down",
      ).resolves.toEqual(basePolicies);
      expect(
        diffFingerprints(base, captureFingerprint({ databaseUrl: url })),
      ).toMatchObject({
        equal: true,
        missing: [],
        unexpected: [],
        changed: [],
      });

      const gate = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(pathToFileURL(path.resolve("scripts/verify/tenant-rls-catalog.mjs")).href)});
console.log(JSON.stringify(await m.runTenantRlsCatalogGate({ databaseUrl: process.env.ACC_URL, psqlBin: process.env.PSQL_BIN?.trim() || "psql", appliedThrough: process.env.ACC_THROUGH })));`,
        ],
        {
          encoding: "utf-8",
          env: { ...process.env, ACC_URL: url, ACC_THROUGH: through },
          timeout: 120_000,
        },
      );

      const verdict = readResponse(
        JSON.parse(gate.stdout.trim().split("\n").pop() || "{}"),
      );

      expect(verdict.failures, gate.stderr).toBeInstanceOf(Array);

      function isFailure(row: ReturnType<typeof readResponse>): row is {
        code: string;
        table?: string;
        function?: string;
        detail?: string;
      } {
        return (
          typeof row.code === "string" &&
          (row.table === undefined || typeof row.table === "string") &&
          (row.detail === undefined || typeof row.detail === "string") &&
          (row.function === undefined || typeof row.function === "string")
        );
      }

      const failures = readResponseRows(verdict.failures);

      if (!failures.every(isFailure)) {
        throw new TypeError("Malformed catalog failure");
      }

      const noSuperAdminBody = readFileSync(
        migration("_wp2c_rest_no_super_admin"),
        "utf-8",
      )
        .split("\n")
        .filter((line) => !/^\s*--/.test(line))
        .join("\n");

      const alteredByWp2cB = new Set(
        [
          ...noSuperAdminBody.matchAll(
            /^ALTER POLICY "([^"]+)" ON public\.([a-z_]+)$/gm,
          ),
        ].map((m) => `${m[2]}|${m[1]}`),
      );

      expect(alteredByWp2cB.size).toBe(62);

      const isAltered = (f: { table?: string; detail?: string }) => {
        const policy = /^policy "([^"]+)"/.exec(f.detail ?? "")?.[1];

        return (
          policy !== undefined && alteredByWp2cB.has(`${f.table}|${policy}`)
        );
      };

      const sessionReaderAddedLater = (f: {
        code: string;
        function?: string;
      }) =>
        f.code === "SESSION_CLAIM_READER_STALE" &&
        f.function === "private.staff_request_session_id()";

      expect(failures.filter(sessionReaderAddedLater)).toHaveLength(1);

      const staffSessionLeafAddedLater = (f: {
        code: string;
        function?: string;
      }) =>
        f.code === "STAFF_SESSION_LEAF_MISSING" &&
        f.function ===
          "private.staff_session_is_current(p_user_id uuid, p_session_id uuid)";

      expect(failures.filter(staffSessionLeafAddedLater)).toHaveLength(1);

      const launchPolicyAddedLater = (f: { code: string; table?: string }) =>
        f.code === "NO_POLICY_UNLISTED" &&
        [
          "eve_budget_emergency_overrides",
          "eve_launch_manifests",
          "eve_launch_records",
          "eve_policy_decisions",
        ].includes(f.table ?? "");

      expect(failures.filter(launchPolicyAddedLater)).toHaveLength(4);

      const attentionPolicyAddedLater = (f: { code: string; table?: string }) =>
        f.code === "NO_POLICY_UNLISTED" &&
        f.table === "mission_control_attention_items";

      expect(failures.filter(attentionPolicyAddedLater)).toHaveLength(1);

      const supportHubPolicyAddedLater = (f: {
        code: string;
        table?: string;
      }) =>
        f.code === "NO_POLICY_UNLISTED" &&
        [
          "email_inbound_messages",
          "support_bulk_move_operations",
          "support_inbound_routes",
          "support_inbound_routing_reviews",
        ].includes(f.table ?? "");

      expect(failures.filter(supportHubPolicyAddedLater)).toHaveLength(4);

      const redirectPolicyAddedLater = (f: { code: string; table?: string }) =>
        f.code === "NO_POLICY_UNLISTED" && f.table === "donor_merge_redirects";

      expect(
        failures.filter(redirectPolicyAddedLater),
        "20270357366735 adds the tenant guard policy on donor redirects",
      ).toHaveLength(1);

      const later = (f: {
        code: string;
        table?: string;
        detail?: string;
        function?: string;
      }) =>
        f.code === "SERVICE_ROLE_UNSAFE_PRIVILEGE" ||
        (f.code === "SERVICE_ROLE_SCHEMA_CREATE" && f.table === "authz") ||
        (f.code === "STALE_MISSING_TABLE" &&
          (f.table === "gift_receipt_files" ||
            f.table === "media_purge_claims" ||
            f.table === "media_storage_generations" ||
            f.table === "tenant_offboarding_exports")) ||
        sessionReaderAddedLater(f) ||
        staffSessionLeafAddedLater(f) ||
        launchPolicyAddedLater(f) ||
        attentionPolicyAddedLater(f) ||
        supportHubPolicyAddedLater(f) ||
        redirectPolicyAddedLater(f) ||
        reviewLater(f) ||
        (f.code === "ANON_ALLOWLIST_STALE" &&
          (f.function ===
            "public.checkout_giving_config(p_host text, p_targets jsonb, p_surface text, p_source_site uuid)" ||
            f.function ===
              "public.list_public_organization_funds(p_host text)" ||
            f.function ===
              "public.check_website_hand_off(p_site_id uuid, p_host text)" ||
            f.function === "public.resolve_donor_account_name(p_label text)" ||
            f.function ===
              "public.admit_public_request(p_host text, p_path text)" ||
            f.function ===
              "public.admit_public_request_v2(p_host text, p_path text)" ||
            f.function ===
              "public.read_public_old_address(p_host text, p_path text)" ||
            f.function ===
              "public.read_public_page_trail(p_host text, p_path text)" ||
            f.function ===
              "public.read_public_release(p_host text, p_path text, p_release_id uuid)" ||
            f.function ===
              "public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)" ||
            f.function ===
              "public.read_public_project_frame(p_host text, p_path text, p_release_id uuid)" ||
            f.function === "public.read_public_site(p_host text)" ||
            f.function ===
              "public.admit_public_media(p_host text, p_asset_id uuid)")) ||
        ((f.code === "POLICY_SUPER_ADMIN_BRANCH" ||
          f.code === "TENANT_CONDITION_MISSING" ||
          f.code === "STAFF_READ_ON_BARE_STAFF_CHECK") &&
          isAltered(f)) ||
        (f.code === "POLICY_EXCEPTION_CHANGED" &&
          f.table === "field_policies" &&
          (f.detail ?? "").startsWith('policy "field_policies_read"')) ||
        ([
          "tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)",
          "tenant_guard.start_account_claim(p_tenant_id uuid)",
          "tenant_guard.accept_membership_invitation(p_selector text, p_verifier text)",
        ].includes(f.function ?? "") &&
          [
            "COMMAND_EXCEPTION_UNREVIEWED",
            "COMMAND_HUMAN_NO_PREAMBLE",
          ].includes(f.code));

      expect(
        failures
          .filter((f) => f.code === "NO_POLICY_UNLISTED")
          .map((f) => f.table),
      ).toEqual([
        "contribution_receipt_snapshots",
        "donor_merge_redirects",
        "email_inbound_messages",
        "email_send_logs",
        "eve_budget_emergency_overrides",
        "eve_launch_manifests",
        "eve_launch_records",
        "eve_policy_decisions",
        "mission_control_attention_items",
        "support_bulk_move_operations",
        "support_inbound_routes",
        "support_inbound_routing_reviews",
        "tenant_email_settings",
      ]);
      expect(later({ code: "NO_POLICY_UNLISTED", table: "donations" })).toBe(
        false,
      );
      expect(
        later({
          code: "TENANT_CONDITION_MISSING",
          table: "donations",
          detail: 'policy "planted" (SELECT) admits a row without tenant',
        }),
      ).toBe(false);
      expect(
        later({
          code: "STAFF_READ_ON_BARE_STAFF_CHECK",
          table: "profiles",
          detail: 'policy "planted" admits staff',
        }),
      ).toBe(false);
      expect(
        later({
          code: "POLICY_EXCEPTION_CHANGED",
          table: "field_policies",
          detail: 'policy "planted" differs',
        }),
      ).toBe(false);
      expect(
        failures.filter((f) => !later(f)),
        gate.stderr,
      ).toEqual([]);
    }, 300_000);
  },
);
