/**
 * AL-2675 real-stack acceptance (WP2b, second release: the policy migration;
 * plan 5.1, 5.2, 5.4, 5.5 and WP2b's acceptance list): the database admits a
 * signed-in read only for the tenant and the assignment the request names.
 *
 * Callers are emulated as PostgREST does it for the Data API (SET LOCAL ROLE,
 * request.jwt.claims and request.headers with lower-case names; see
 * ../issue-2674/harness.ts). Every case runs in one transaction that is always
 * rolled back. The activation review behind the lists here is
 * docs/security/tenant-policy-activation-review.md.
 *
 * Runs against TENANT_GUARD_IT_ADMIN_DATABASE_URL (see ./harness.ts).
 */
import { z } from "zod";
import {
  readBoolean,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { requiredColumn } from "./no-super-admin-fixture";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, asRole } from "./harness";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  commentAuthorsOf,
  commentsForReaderSql,
} from "../shared/comments-for-reader";
import { fixtureSessionId } from "../shared/provider-session";
import { REOPEN_DIRECT_READS } from "../issue-2678/close-direct-reads";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

/** People. Each holds exactly the membership rows of ROWS. */
const USERS = [
  "UP", // staff in both tenants
  "USG", // staff and donor in TA
  "UMG", // missionary and donor in TA
  "UFC", // finance and member-care staff in TA
  "UADM", // tenant administrator in TA
  "UDON", // donor in TA only
  "UMIS", // missionary in TA only
  "UREV", // a revoked staff row in TA
  "UB", // staff in TB only
  "UX", // signed in, no membership
] as const;

type User = (typeof USERS)[number];

const ROWS: [
  string,
  User,
  "TA" | "TB",
  string,
  string | null,
  boolean,
  boolean,
][] = [
  ["mPA", "UP", "TA", "staff", "development", false, true],
  ["mPB", "UP", "TB", "staff", "finance", false, true],
  ["mSGs", "USG", "TA", "staff", "finance", false, true],
  ["mSGd", "USG", "TA", "donor", null, false, true],
  ["mMGm", "UMG", "TA", "missionary", null, false, true],
  ["mMGd", "UMG", "TA", "donor", null, false, true],
  ["mFin", "UFC", "TA", "staff", "finance", false, true],
  ["mCare", "UFC", "TA", "staff", "member_care", false, true],
  ["mAdm", "UADM", "TA", "staff", "development", true, true],
  ["mDon", "UDON", "TA", "donor", null, false, true],
  ["mMis", "UMIS", "TA", "missionary", null, false, true],
  ["mRev", "UREV", "TA", "staff", "hr", false, false],
  ["mB", "UB", "TB", "staff", "finance", false, true],
];

/**
 * The tables the activation review marks staff-only (its section 5): a donor
 * or missionary assignment reads no row of them. The deny-all finance tables
 * admit no one; of pdf_templates only a tenant admin reads a row.
 */
const EXTERNAL_TARGET = {
  target_type: "'party'",
  target_id: "'00000000-0000-4000-8000-000000002678'",
  party_id: "'00000000-0000-4000-8000-000000002678'",
};

const STAFF_ONLY = [
  "donation_crm_links",
  "staged_gift_allocations",
  "staged_gifts",
  "account_claim_requests",
  "audit_logs",
  "crm_command_logs",
  "crm_notes",
  "crm_record_links",
  "legacy_account_invitations",
  "notification_queue",
  "pdf_template_artifacts",
  "pdf_template_audit_events",
  "pdf_template_batch_jobs",
  "pdf_template_batches",
  "pdf_template_renders",
  "pdf_template_versions",
  "external_identifiers",
  "support_contacts",
  "support_tickets",
  "support_agents",
  "support_assignments",
  "support_audit_log",
  "support_automation_rules",
  "support_business_hours",
  "support_canned_responses",
  "support_conversation_labels",
  "support_conversations",
  "support_inbox_settings",
  "support_inboxes",
  "support_labels",
  "support_macros",
  "support_message_attachments",
  "support_messages",
  "support_notification_preferences",
  "support_saved_views",
  "support_signatures",
  "support_sla_policies",
  "support_teams",
];

const CARE_ONLY = [
  "member_care_activities",
  "member_care_goals",
  "member_care_private_notes",
  "member_care_requirements",
];

const NOBODY = [
  "giving_reconciliation_runs",
  "staged_gift_audit_events",
  "stripe_raw_events",
];

const ADMIN_ONLY = ["pdf_templates"];

/** Values a generated row needs where a column's check constraint asks for one. */
const OVERRIDES = {
  audit_logs: { action: "'staged_gift_posted'" },
  contribution_adjustments: { source_surface: "'api'", status: "'applied'" },
  contribution_corrections: {
    correction_type: "'metadata_update'",
    source_surface: "'api'",
    status: "'pending'",
  },
  contribution_correction_requests: {
    source_surface: "'api'",
    status: "'pending'",
  },
  contribution_operation_audit_events: {
    source_surface: "'api'",
  },
  crm_relationship_types: {
    from_party_kinds: "array['person']",
    to_party_kinds: "array['person']",
  },
  donor_merge_candidates: { confidence: "'possible'", status: "'open'" },
  donations: { intake_format: "'legacy_header'" },
  email_send_logs: {
    purpose: "'receipt'",
    source_kind: "'staged_gift'",
    source_id: "gen_random_uuid()",
    staged_gift_id: "gen_random_uuid()",
    recipient_kind: "'donor'",
    recipient_id: "gen_random_uuid()",
    consent: "'{}'::jsonb",
    request_digest: "repeat('a', 64)",
  },
  email_template_versions: { builder: "'unlayer'" },
  funds: { fund_kind: "'other'" },
  mission_control_automation_rules: { mode: "'simple'" },
  staged_gifts: { intake_format: "'legacy_header'" },
  staged_gift_allocations: { intake_format: "'legacy_header'" },
  crm_command_logs: { status: "'queued'" },
  legal_entities: { country_code: "'US'", currency: "'usd'" },
  payment_account_bindings: {
    status: "'pending'",
    provider_account_ref: "'acct_acc2675'",
  },
  payment_provider_accounts: { provider_account_id: "'acct_acc2675'" },
  crm_notes: { visibility: "'standard'", title: "'t'", body: "'b'" },
  member_care_activities: { type: "'check_in'" },
  member_care_requirements: {
    activity_type: "'check_in'",
    interval_days: "30",
  },
  pdf_template_artifacts: { kind: "'pdf'", storage_path: "'p'" },
  pdf_template_renders: {
    mode: "'preview'",
    renderer: "'local'",
    status: "'queued'",
  },
  support_tickets: {
    queue_id: "'donor_care'",
    channel: "'email'",
    priority: "'normal'",
    status: "'open'",
  },
  support_agents: { email: "'agent@example.org'" },
  email_inbound_messages: {
    body_retrieval_status: "'pending'",
    attachment_retrieval_status: "'none'",
  },
  support_bulk_move_operations: {
    reason: "'Move reason'",
    status: "'completed'",
  },
  support_inbound_routes: { scope: "'recipient'" },
  support_inbound_routing_reviews: {
    status: "'pending'",
    reason: "'no_route'",
  },
  support_automation_rules: {
    actions: "'[{}]'::jsonb",
    conditions: "'[]'::jsonb",
    trigger: "'conversation_created'",
  },
  support_conversations: {
    channel: "'email'",
    external_contact_email: "'contact@example.org'",
    first_message_at: "now()",
    last_message_at: "now()",
    last_message_direction: "'inbound'",
    priority: "'normal'",
    status: "'open'",
  },
  support_inboxes: {
    channel: "'email'",
    from_address: "'from@example.org'",
    from_name: "'Support'",
    inbound_address: "'in@example.org'",
  },
  support_messages: {
    direction: "'inbound'",
    type: "'email'",
    delivery_state: "'sent'",
    author: "'{}'::jsonb",
    body: "'{}'::jsonb",
  },
  support_saved_views: { scope: "'personal'", filter: "'{}'::jsonb" },
  support_teams: { initials: "'AC'" },
  giving_reconciliation_runs: {
    run_type: "'stripe_raw_events_vs_donations'",
    status: "'running'",
  },
  media_assets: {
    status: "'uploading'",
    declared_mime_type: "'image/jpeg'",
  },
  media_uses: {
    post_id: "gen_random_uuid()",
    content_version: "1",
  },
  ministry_profile_revisions: {
    review_state: "'submitted'",
  },
  posted_gifts: {
    posting_kind: "'manual'",
    currency: "'usd'",
    receipt_eligibility: "'eligible'",
    posted_by_mode: "'human'",
  },
  posted_gift_lines: {
    currency: "'usd'",
    fund_id: "gen_random_uuid()",
  },
  posted_gift_entries: {
    currency: "'usd'",
    entry_kind: "'correction_delta'",
    posted_gift_line_id: "gen_random_uuid()",
    entry_number: "1",
  },
  contribution_dating_facts: {
    currency: "'usd'",
    delivery_basis: "'received'",
    gift_method: "'cash'",
    tax_year: "EXTRACT(YEAR FROM CURRENT_DATE)::integer",
    source_digest: "sha256('acc2675'::bytea)",
  },
  posted_gift_successors: {
    action: "'amount_correction'",
    command_digest: "sha256('acc2675'::bytea)",
  },
  gift_receipt_facts: {
    fact_reason: "'initial'",
    issuer_country_code: "'US'",
    currency: "'usd'",
    total_amount_cents: "100",
    tax_deductible_amount_cents: "100",
    lines_snapshot: '\'[{"line_number":1,"amount":100}]\'::jsonb',
  },
  publication_reach_defaults: {
    default_reach: "'link_only'",
    reason: "'acc2675'",
  },
  publish_intents: {
    requested_reach: "'link_only'",
    resolved_reach: "'link_only'",
    page_doc_id: "gen_random_uuid()",
    page_version_id: "gen_random_uuid()",
    page_path: "'/about'",
    expected_page_head_revision: "0",
    subject_kind: "'standard'",
    status: "'pending'",
    expires_at: "now() + interval '5 minutes'",
  },
  site_releases: {
    doc_kind: "'page'",
    doc_version_id: "gen_random_uuid()",
    path: "'/about'",
    subject_kind: "'standard'",
    reach: "'link_only'",
    content_digest:
      "'0000000000000000000000000000000000000000000000000000000000000000'",
    body: "'{}'::jsonb",
  },
  site_release_heads: {
    doc_kind: "'page'",
    path: "'/about'",
    status: "'withdrawn'",
    withdrawal_cause: "'manual'",
    head_revision: "1",
  },
  eve_action_approvals: {
    trust_zone: "'engineering'",
    approval_level: "'zone'",
  },
  eve_admin_memory_entries: {
    scope_type: "'tenant_operational'",
    category: "'preference'",
  },
  eve_admin_memory_history: {
    action: "'created'",
    category: "'preference'",
    source: "'manual'",
  },
  eve_admin_memory_settings: {
    category: "'preference'",
  },
  eve_audit_events: {
    identity_mode: "'admin'",
    result: "'succeeded'",
  },
  eve_budget_emergency_overrides: {
    additional_requests: "1",
    expires_at: "now() + interval '1 hour'",
  },
  eve_engineering_findings: {
    signal_type: "'ci_failure'",
    severity: "'low'",
    status: "'open'",
    dedupe_key: "repeat('a', 64)",
    safe_evidence: `'{"repository":"Asymmetric-al/core"}'::jsonb`,
  },
  eve_engineering_monitor_configs: {
    monitor_type: "'ci_failure'",
    source_type: "'event'",
    schedule: "'*/5 * * * *'",
    repo_owner: "'Asymmetric-al'",
    repo_name: "'core'",
    dedupe_window_seconds: "60",
    freshness_window_seconds: "60",
  },
  eve_engineering_monitor_runs: {
    status: "'succeeded'",
  },
  eve_launch_manifests: {
    status: "'ready'",
    content_hash: "repeat('a', 64)",
    environment: "'staging'",
    revision: "repeat('b', 40)",
    migration_version: "'20270137010000_acc'",
    model_policy_revision: "repeat('c', 64)",
    eval_config_revision: "repeat('d', 64)",
    expires_at: "now() + interval '1 hour'",
    document: `'{"schemaVersion":"eve-launch-manifest-v1"}'::jsonb`,
    evaluation: `'{"ready":false,"blockers":[]}'::jsonb`,
    retention_expires_at: "now() + interval '1 day'",
  },
  eve_launch_permission_grants: {
    permission: "'release.review'",
  },
  eve_launch_records: {
    status: "'active'",
    canary_deadline: "now() + interval '15 minutes'",
  },
  eve_launch_reviews: {
    reviewer_role: "'release'",
    decision: "'approved'",
  },
  eve_model_policies: {
    scope_type: "'tenant'",
    policy_hash: "repeat('a', 64)",
  },
  eve_notification_attempts: {
    status: "'delivered'",
  },
  eve_notification_channel_configs: {
    channel: "'email'",
    minimum_severity: "'high'",
    destination_key: "'platform-owners'",
    dedupe_window_seconds: "60",
    max_attempts: "3",
    retry_base_seconds: "60",
  },
  eve_notification_records: {
    channel: "'discord'",
    safe_envelope: `'{"version":"eve-notification-v1","sourceKind":"engineering_monitor","redactionVersion":"eve-notification-redaction-v1"}'::jsonb`,
    dedupe_key: "repeat('a', 64)",
    status: "'pending'",
    delivery_expires_at: "now() + interval '1 hour'",
    retention_expires_at: "now() + interval '1 day'",
  },
  eve_policy_decisions: {
    actor_profile_id: "gen_random_uuid()",
    trust_zone: "'engineering'",
    write_class: "'operational'",
    decision: "'allow'",
  },
  eve_replay_artifacts: {
    artifact_kind: "'replay'",
    storage_path:
      "'00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002/00000000-0000-0000-0000-000000000003.json'",
  },
  eve_retention_holds: {
    hold_type: "'incident'",
    scope_type: "'artifact'",
    target_id: "'acc2675'",
  },
  eve_retention_lifecycle_events: {
    action: "'artifact.registered'",
  },
  eve_run_summaries: {
    governance_decision: "'allowed'",
    status: "'completed'",
  },
  eve_session_ownership: {
    identity_mode: "'service'",
    initiator_type: "'system'",
  },
  eve_shared_context_claims: {
    category: "'finding'",
    risk: "'low'",
    evidence: `'[{"kind":"test"}]'::jsonb`,
    relationship: "'independent'",
  },
  eve_shared_context_conflicts: {
    claim_ids: "array[gen_random_uuid(), gen_random_uuid()]",
    risk: "'low'",
  },
  eve_shared_context_resolutions: {
    selected_claim_ids: "array[gen_random_uuid()]",
    evidence: `'[{"kind":"test"}]'::jsonb`,
  },
} satisfies Record<string, Record<string, string>>;

/**
 * Whether policy `p` admits no write, judged by the predicate Postgres applies
 * to each write it governs (review of pull request 2737, thread 4641188131):
 * INSERT by its WITH CHECK; DELETE by its USING; UPDATE by both, either one
 * false denying it; FOR ALL by both being false. A missing USING admits every
 * row, and a missing WITH CHECK is the USING.
 */
const DENIES_WRITES = `(
  case p.polcmd
    when 'a' then coalesce(pg_get_expr(p.polwithcheck, p.polrelid), 'true') = 'false'
    when 'd' then coalesce(pg_get_expr(p.polqual, p.polrelid), 'true') = 'false'
    when 'w' then coalesce(pg_get_expr(p.polqual, p.polrelid), 'true') = 'false'
               or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), pg_get_expr(p.polqual, p.polrelid), 'true') = 'false'
    else coalesce(pg_get_expr(p.polqual, p.polrelid), 'true') = 'false'
         and coalesce(pg_get_expr(p.polwithcheck, p.polrelid), pg_get_expr(p.polqual, p.polrelid), 'true') = 'false'
  end)`;

const SEVEN_REALTIME = [
  "funds",
  "locations",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
  "posts",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2675 WP2b second release: the policy migration (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id: Record<string, string> & { TA: string; TB: string } = {
      TA: randomUUID(),
      TB: randomUUID(),
    };

    for (const k of [
      ...USERS,
      ...ROWS.map((r) => r[0]),
      ..."dSG dMG dDON dOther dB misMG misMIS misB g1 g2 g3 g4 g5".split(" "),
    ]) {
      id[k] = randomUUID();
    }

    const as = asRole(db, id);
    const q = (k: string) => `'${id[k]}'`;

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const readCount = (result: { rows: unknown[] }) =>
      readInteger(readRow(result.rows[0]).n);

    const rows = async (sql: string, params: unknown[] = []) =>
      readRows((await db.query(sql, params)).rows);

    /**
     * Inserts one row as the superuser with triggers and foreign keys off
     * (session_replication_role = replica): the given columns, every NOT NULL
     * column without a default filled by type, and the table's overrides.
     */
    async function insertRow(table: string, given: Record<string, string>) {
      const cols = await rows(
        `select a.attname::text name, format_type(a.atttypid, a.atttypmod) typ, t.typtype::text kind,
                t.typcategory::text cat,
                (select e.enumlabel::text from pg_enum e where e.enumtypid = a.atttypid order by e.enumsortorder limit 1) label
           from pg_attribute a join pg_type t on t.oid = a.atttypid
          where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
            and a.attnotnull and not a.atthasdef and a.attgenerated = '' and a.attidentity = ''`,
        [`public.${table}`],
      );

      const values = {
        ...Object.fromEntries(
          cols.map((c) => requiredColumn(c, () => "'acc2675'")),
        ),
        ...Object.entries(OVERRIDES).find(([name]) => name === table)?.[1],
        ...given,
      };

      const names = Object.keys(values);
      await db.query(
        `insert into public.${table} (${names.map((n) => `"${n}"`).join(", ")}) values (${Object.values(values).join(", ")})`,
      );
    }

    /** The fixture: two tenants, the people of ROWS, and their gifts. */
    async function fixture() {
      await db.query(
        `insert into public.tenants (id, name, slug) values (${q("TA")}, 'acc2675r2 A', 'acc2675r2-' || ${q("TA")}), (${q("TB")}, 'acc2675r2 B', 'acc2675r2-' || ${q("TB")})`,
      );
      const users = USERS.map(q).join(", ");
      await db.query(
        `insert into auth.users (id) select unnest(array[${users}]::uuid[])`,
      );
      await db.query(
        `delete from authz.memberships where user_id = any(array[${users}]::uuid[])`,
      );
      // Legacy profile columns as a pre-WP2 profile would hold them, so a
      // test of the old profile-keyed policies can tell them apart.
      await db.query(
        `update public.profiles set tenant_id = ${q("TA")}, display_name = 'acc2675r2' where user_id = any(array[${users}]::uuid[])`,
      );
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ${ROWS.map(
          ([m, u, t, role, staff, admin, live]) =>
            `(${q(m)}, ${q(u)}, ${q(t)}, '${role}', ${staff ? `'${staff}'` : "null"}, ${admin}, ${live})`,
        ).join(", ")}`,
      );
      await db.query("set local session_replication_role = replica");

      for (const [d, tenant, profile] of [
        ["dSG", "TA", "USG"],
        ["dMG", "TA", "UMG"],
        ["dDON", "TA", "UDON"],
        ["dOther", "TA", null],
        ["dB", "TB", null],
      ] as const) {
        await insertRow("donors", {
          id: q(d),
          tenant_id: q(tenant),
          profile_id: profile ? q(profile) : "null",
          email: `'${d.toLowerCase()}-${id[d]}@example.org'`,
        });
      }

      for (const [m, tenant, profile] of [
        ["misMG", "TA", "UMG"],
        ["misMIS", "TA", "UMIS"],
        ["misB", "TB", null],
      ] as const) {
        await insertRow("missionaries", {
          id: q(m),
          tenant_id: q(tenant),
          profile_id: profile ? q(profile) : "null",
        });
      }

      await db.query(
        `update public.missionaries set party_id = id where id in (${q("misMG")}, ${q("misMIS")}, ${q("misB")});
         update public.donors set party_id = id where id in (${q("dSG")}, ${q("dDON")}, ${q("dOther")}, ${q("dB")});
         update public.donors set party_id = ${q("misMG")} where id = ${q("dMG")};
         insert into public.parties (id, tenant_id, display_name)
           select id, tenant_id, 'acc2675' from public.missionaries where id in (${q("misMG")}, ${q("misMIS")}, ${q("misB")})
           union all select id, tenant_id, 'acc2675' from public.donors where id in (${q("dSG")}, ${q("dDON")}, ${q("dOther")}, ${q("dB")});
         insert into public.account_links (tenant_id, user_id, party_id, linked_via)
           select distinct tenant_id, profile_id, party_id, 'profile_backfill' from (
             select tenant_id, profile_id, party_id from public.donors where id in (${q("dSG")}, ${q("dMG")}, ${q("dDON")})
             union select tenant_id, profile_id, party_id from public.missionaries where id in (${q("misMG")}, ${q("misMIS")})) as linked;`,
      );

      for (const [g, tenant, donor, missionary] of [
        ["g1", "TA", "dSG", "misMIS"],
        ["g2", "TA", "dMG", "misMIS"],
        ["g3", "TA", "dOther", "misMG"],
        ["g4", "TA", "dDON", "misMIS"],
        ["g5", "TB", "dB", "misB"],
      ] as const) {
        await insertRow("donations", {
          id: q(g),
          tenant_id: q(tenant),
          donor_id: q(donor),
          missionary_id: q(missionary),
        });
      }

      await db.query("set local session_replication_role = origin");
    }

    async function tx(fn: () => Promise<void>) {
      await db.query("begin");

      try {
        await fixture();
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    /** The request headers of a caller acting under membership row `m`. */
    const under = (m: string, tenant?: string) => {
      const row = ROWS.find((r) => r[0] === m);
      assert.isDefined(row, m);

      return {
        "x-asym-tenant": readText(id[tenant ?? row[2]]),
        "x-asym-assignment": readText(id[m]),
      };
    };

    const ids = (r: { rows: { id?: unknown }[] }) =>
      r.rows.map((x) => Object.keys(id).find((k) => id[k] === x.id) ?? x.id);

    const sorted = (xs: unknown[]) => [...xs].map(String).sort();

    describe("the request's tenant and assignment", () => {
      it("current_tenant_id() is the named tenant only when the request's assignment resolves there, and never the token claim", () =>
        tx(async () => {
          const tenantOf = async (
            sub: User,
            headers?: Record<string, string>,
          ) => {
            const r = await as(
              "authenticated",
              { sub, headers },
              "select authz.current_tenant_id() t",
            );

            expect(r.code, r.message).toBeNull();

            return readRow(r.rows[0]).t ?? null;
          };

          await expect(tenantOf("UP", under("mPA"))).resolves.toBe(id.TA);
          await expect(tenantOf("UP", under("mPB"))).resolves.toBe(id.TB);
          // The caller's one live row there, with no assignment header.
          await expect(
            tenantOf("UP", { "x-asym-tenant": id.TA }),
          ).resolves.toBe(id.TA);
          // An assignment in another tenant than the one named.
          await expect(tenantOf("UP", under("mPB", "TA"))).resolves.toBeNull();
          // No tenant header: no tenant, whatever else the request carries.
          await expect(tenantOf("UP")).resolves.toBeNull();
          await expect(
            tenantOf("UP", { "x-asym-assignment": readText(id.mPA) }),
          ).resolves.toBeNull();
          // A forged tenant, someone else's row, a revoked row.
          await expect(
            tenantOf("UB", { "x-asym-tenant": id.TA }),
          ).resolves.toBeNull();
          await expect(tenantOf("UB", under("mPB"))).resolves.toBeNull();
          await expect(tenantOf("UREV", under("mRev"))).resolves.toBeNull();
          await expect(
            tenantOf("UX", { "x-asym-tenant": id.TA }),
          ).resolves.toBeNull();
          // Several live rows and none named: no assignment, so no tenant.
          await expect(
            tenantOf("USG", { "x-asym-tenant": id.TA }),
          ).resolves.toBeNull();
          await expect(
            tenantOf("UFC", { "x-asym-tenant": id.TA }),
          ).resolves.toBeNull();
        }));

      it("ignores the app_metadata.tenant_id claim", () =>
        tx(async () => {
          await db.query("savepoint claim");
          await db.query("set local role authenticated");
          await db.query(
            "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
            [
              JSON.stringify({
                sub: id.UP,
                role: "authenticated",
                app_metadata: { tenant_id: id.TA },
              }),
            ],
          );
          const r = await rows("select authz.current_tenant_id() t");
          await db.query("rollback to savepoint claim");
          expect(readRow(r[0]).t).toBeNull();
        }));

      // Ruled on the activation review's Q11: a hyphenated UUID in any letter
      // case is accepted, as the command lane accepts it; the upper-case case
      // moved to the Q11 test below, which asserts that it works.
      it("refuses a tenant or assignment header that is not a hyphenated UUID (22P02), and is not an empty read", () =>
        tx(async () => {
          for (const bad of [
            "not-a-uuid",
            id.TA.replaceAll("-", ""),
            `{${id.TA}}`,
          ]) {
            const r = await as(
              "authenticated",
              {
                sub: "UP",
                headers: {
                  "x-asym-tenant": bad,
                  "x-asym-assignment": readText(id.mPA),
                },
              },
              "select id from public.donors",
            );

            expect(r.code, bad).toBe("22P02");
          }

          const r = await as(
            "authenticated",
            {
              sub: "UP",
              headers: { "x-asym-tenant": id.TA, "x-asym-assignment": "nope" },
            },
            "select id from public.donors",
          );

          expect(r.code).toBe("22P02");
        }));

      it("the helpers are STABLE and PARALLEL SAFE; the one definer resolves the row and only signed-in users may call the helpers (D-18, AL-2675: the super-admin branch is gone with its function; the staff-read helper the staff-wide reads call in its place must not deny caller-token reads a parallel plan either)", () =>
        tx(async () => {
          const fns = await rows(
            `select p.oid::regprocedure::text collate "C" fn, p.provolatile v, p.proparallel par, p.prosecdef def,
                    pg_get_userbyid(p.proowner) owner,
                    has_function_privilege('anon', p.oid, 'EXECUTE') anon,
                    has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
                    exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                             where a.grantee = 0 and a.privilege_type = 'EXECUTE') pub
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'authz'
                and p.proname in ('request_tenant_id', 'request_assignment_id', 'request_assignment',
                                  'current_tenant_id', 'assignment_is', 'assignment_is_tenant_admin',
                                  'assignment_holds', 'caller_profile_ids', 'has_membership',
                                  'has_staff_membership')
              order by 1`,
          );

          expect(fns.map((f) => f.fn)).toEqual([
            "authz.assignment_holds(text)",
            "authz.assignment_is(authz.membership_role,authz.staff_role[])",
            "authz.assignment_is_tenant_admin()",
            "authz.caller_profile_ids()",
            "authz.current_tenant_id()",
            "authz.has_membership(uuid,authz.membership_role[])",
            "authz.has_staff_membership(uuid,authz.staff_role[])",
            "authz.request_assignment()",
            "authz.request_assignment_id()",
            "authz.request_tenant_id()",
          ]);

          for (const f of fns) {
            expect(f.v, readText(f.fn)).toBe("s");
            expect(f.par, readText(f.fn)).toBe("s");
            expect(f.auth, readText(f.fn)).toBe(true);

            // current_tenant_id keeps the PUBLIC EXECUTE that #2270 (C1)
            // pins for the invoker helpers; anon still reaches no row, since
            // it may not call the resolver beneath it.
            if (f.fn === "authz.current_tenant_id()") {
              continue;
            }

            expect(f.anon, readText(f.fn)).toBe(false);
          }

          const staffRead = await rows(
            "select provolatile v, proparallel par from pg_proc where oid = 'authz.staff_read()'::regprocedure",
          );

          expect(staffRead).toEqual([{ v: "s", par: "s" }]);

          const anon = await as(
            "anon",
            {},
            "select authz.current_tenant_id() t",
          );

          expect(anon.code).toBe("42501");

          const definers = fns
            .filter((f) => readBoolean(f.def))
            .map((f) => f.fn);

          expect(definers).toEqual([
            "authz.assignment_holds(text)",
            "authz.has_membership(uuid,authz.membership_role[])",
            "authz.has_staff_membership(uuid,authz.staff_role[])",
            "authz.request_assignment()",
          ]);

          for (const f of fns.filter((x) => readBoolean(x.def))) {
            expect(f.owner).toBe("postgres");
            expect(f.pub, readText(f.fn)).toBe(false);
          }
        }));
    });

    describe("what a person can and cannot read", () => {
      // A request that names no tenant receives no row of a tenant table,
      // outside the named exceptions of the activation review's section 3:
      // the public reads of posts, locations and the post tables (WP7), the
      // claimant's own claims (WP5), the caller's own profile and the global
      // field_policies rows. This case reads donors and donations.
      it("a person in both tenants who reads with no filter receives one tenant's rows; a request that names no tenant receives none (outside the named exceptions)", () =>
        tx(async () => {
          const ta = await as(
            "authenticated",
            { sub: "UP", headers: under("mPA") },
            "select id, tenant_id from public.donors where id = any($$" +
              `{${[id.dSG, id.dMG, id.dDON, id.dOther, id.dB].join(",")}}` +
              "$$::uuid[])",
          );

          expect(ta.code, ta.message).toBeNull();
          expect(sorted(ids(ta))).toEqual(
            sorted(["dSG", "dMG", "dDON", "dOther"]),
          );

          const giftsA = await as(
            "authenticated",
            { sub: "UP", headers: under("mPA") },
            `select id from public.donations where tenant_id in (${q("TA")}, ${q("TB")})`,
          );

          expect(sorted(ids(giftsA))).toEqual(sorted(["g1", "g2", "g3", "g4"]));

          // The unfiltered read: every row returned belongs to the named tenant.
          const all = await as(
            "authenticated",
            { sub: "UP", headers: under("mPB") },
            "select distinct tenant_id from public.donations",
          );

          expect(all.rows.map((r) => r.tenant_id)).toEqual([id.TB]);

          const giftsB = await as(
            "authenticated",
            { sub: "UP", headers: under("mPB") },
            `select id from public.donations where tenant_id in (${q("TA")}, ${q("TB")})`,
          );

          expect(ids(giftsB)).toEqual(["g5"]);

          for (const headers of [
            undefined,
            { "x-asym-assignment": readText(id.mPA) },
          ]) {
            const none = await as(
              "authenticated",
              { sub: "UP", headers },
              "select count(*)::int n from public.donations",
            );

            expect(readCount(none)).toBe(0);

            const noDonors = await as(
              "authenticated",
              { sub: "UP", headers },
              "select count(*)::int n from public.donors",
            );

            expect(readCount(noDonors)).toBe(0);
          }
        }));

      it("a revoked membership is refused at the next request; an assignment that is revoked or not the caller's is refused", () =>
        tx(async () => {
          const read = () =>
            as(
              "authenticated",
              { sub: "UP", headers: under("mPA") },
              `select count(*)::int n from public.donations where tenant_id = ${q("TA")}`,
            );

          expect(readCount(await read())).toBe(4);
          await db.query(
            "update authz.memberships set revoked_at = now() where id = $1",
            [id.mPA],
          );
          expect(readCount(await read())).toBe(0);

          const revoked = await as(
            "authenticated",
            { sub: "UREV", headers: under("mRev") },
            "select count(*)::int n from public.donations",
          );

          expect(readCount(revoked)).toBe(0);

          // UB names UP's row in TB, then UP's row in TA.
          for (const m of ["mPB", "mAdm"]) {
            const notTheirs = await as(
              "authenticated",
              { sub: "UB", headers: under(m) },
              "select count(*)::int n from public.donations",
            );

            expect(readCount(notTheirs), m).toBe(0);
          }
        }));

      it("refuses a direct update of a support audit row, a staff member's direct insert into support_messages, notification_queue, crm_command_logs and pdf_template_audit_events, and a direct read of another member's profile row", () =>
        tx(async () => {
          await db.query("set local session_replication_role = replica");
          await insertRow("support_audit_log", { tenant_id: q("TA") });
          await db.query("set local session_replication_role = origin");

          const update = await as(
            "authenticated",
            { sub: "UADM", headers: under("mAdm") },
            `update public.support_audit_log set tenant_id = tenant_id where tenant_id = ${q("TA")}`,
          );

          expect(update.code).toBe("42501");
          expect(update.message).toMatch(
            /permission denied for table support_audit_log/,
          );

          for (const t of [
            "support_messages",
            "notification_queue",
            "crm_command_logs",
            "pdf_template_audit_events",
          ]) {
            const insert = await as(
              "authenticated",
              { sub: "UADM", headers: under("mAdm") },
              `insert into public.${t} (tenant_id) values (${q("TA")})`,
            );

            expect(insert.code, t).toBe("42501");
            expect(insert.message, t).toMatch(
              new RegExp(`permission denied for table ${t}`),
            );
          }

          // UP is staff in TA; UADM's profile names TA (fixture). Only the
          // caller's own profile row is readable.
          const other = await as(
            "authenticated",
            { sub: "UP", headers: under("mPA") },
            `select id from public.profiles where id in (${q("UADM")}, ${q("UP")})`,
          );

          expect(other.code, other.message).toBeNull();
          expect(ids(other)).toEqual(["UP"]);
        }));

      it("refuses a direct insert into audit_logs, each member-care table and field_policies on a signed-in token, for a row of every class", () =>
        tx(async () => {
          const callers: [User, string][] = [
            ["UDON", "mDon"],
            ["UMIS", "mMis"],
            ["UFC", "mFin"],
            ["UFC", "mCare"],
            ["UADM", "mAdm"],
          ];

          for (const t of [
            "audit_logs",
            "member_care_activities",
            "member_care_goals",
            "member_care_private_notes",
            "member_care_requirements",
            "field_policies",
          ]) {
            for (const [u, m] of callers) {
              const r = await as(
                "authenticated",
                { sub: u, headers: under(m) },
                `insert into public.${t} (tenant_id) values (${q("TA")})`,
              );

              expect(r.code, `${t} ${m}`).toBe("42501");
              expect(r.message, `${t} ${m}`).toMatch(
                new RegExp(`permission denied for table ${t}`),
              );
            }
          }
        }));

      it("a donor-class or missionary-class member reads no row of a staff-only table, which a staff member of the tenant does read; care-only tables admit member_care only (AL-2677 WP4b part 1, D-18) (D-18, AL-2678: external_identifiers joins the staff-only tables with a typed target) (D-18, AL-2677 WP4b Wave 3: pdf_templates moves from no grant to a tenant-admin read, so a non-admin staff member reads no row of it) (AL-2671: the three tables no signed-in caller reads hold no grant for authenticated beside their restrictive deny, so every signed-in read of them is refused, not empty)", () =>
        tx(async () => {
          await db.query("set local session_replication_role = replica");

          for (const t of [
            ...STAFF_ONLY,
            ...CARE_ONLY,
            ...NOBODY,
            ...ADMIN_ONLY,
          ]) {
            const columns: Record<string, string> = {};
            columns.tenant_id = q("TA");

            if (t === "member_care_private_notes") {
              columns.author_user_id = q("UFC");
            }

            if (t === "external_identifiers") {
              Object.assign(columns, EXTERNAL_TARGET);
            }

            await insertRow(t, columns);
          }

          await db.query("set local session_replication_role = origin");

          for (const t of [
            ...STAFF_ONLY,
            ...CARE_ONLY,
            ...NOBODY,
            ...ADMIN_ONLY,
          ]) {
            for (const [u, m] of [
              ["UDON", "mDon"],
              ["UMIS", "mMis"],
              ["USG", "mSGd"],
              ["UMG", "mMGm"],
            ] satisfies [User, string][]) {
              const r = await as(
                "authenticated",
                { sub: u, headers: under(m) },
                `select count(*)::int n from public.${t}`,
              );

              const refused = NOBODY.includes(t);
              expect(r.code, `${t} ${m}: ${r.message}`).toBe(
                refused ? "42501" : null,
              );
              expect(refused ? 0 : readCount(r), `${t} ${m}`).toBe(0);
            }

            const staff = await as(
              "authenticated",
              { sub: "UADM", headers: under("mAdm") },
              `select count(*)::int n from public.${t}`,
            );

            const refused = NOBODY.includes(t);
            const adminOnly = ADMIN_ONLY.includes(t);
            const careOnly = !adminOnly && CARE_ONLY.includes(t);
            const canRead = adminOnly || (!careOnly && !refused);
            expect(staff.code, `${t}: ${staff.message}`).toBe(
              refused ? "42501" : null,
            );
            expect(
              refused ? 0 : readCount(staff),
              adminOnly || careOnly ? `${t} UADM` : t,
            ).toBe(canRead ? 1 : 0);

            if (refused || (!adminOnly && !careOnly)) {
              continue;
            }

            const finance = await as(
              "authenticated",
              { sub: "UFC", headers: under("mFin") },
              `select count(*)::int n from public.${t}`,
            );

            expect(finance.code, `${t} mFin`).toBeNull();
            expect(readCount(finance), `${t} mFin`).toBe(0);

            if (adminOnly) {
              continue;
            }

            const care = await as(
              "authenticated",
              { sub: "UFC", headers: under("mCare") },
              `select count(*)::int n from public.${t}`,
            );

            expect(care.code, `${t} mCare`).toBeNull();
            expect(readCount(care), `${t} mCare`).toBe(1);
          }
        }));

      it("a donor row and a missionary row still read field_policies", () =>
        tx(async () => {
          for (const [u, m] of [
            ["UDON", "mDon"],
            ["UMIS", "mMis"],
          ] satisfies [User, string][]) {
            const r = await as(
              "authenticated",
              { sub: u, headers: under(m) },
              "select count(*)::int n from public.field_policies",
            );

            expect(r.code, r.message).toBeNull();
            expect(readCount(r), m).toBeGreaterThan(0);
          }

          const none = await as(
            "authenticated",
            { sub: "UDON" },
            "select count(*)::int n from public.field_policies",
          );

          expect(readCount(none)).toBe(0);
        }));

      const ownGifts =
        "select gift ->> 'id' as id from jsonb_array_elements(public.donor_own_donations()) as gift";

      it("a staff member who also gives receives under the donor assignment their own gifts and no others, and nothing with no assignment header (AL-2671: through donor_own_donations; donations itself answers a donor no row)", () =>
        tx(async () => {
          const gifts = (m: string | null) =>
            as(
              "authenticated",
              {
                sub: "USG",
                headers: m ? under(m) : { "x-asym-tenant": id.TA },
              },
              "select id from public.donations",
            );

          const own = await as(
            "authenticated",
            { sub: "USG", headers: under("mSGd") },
            ownGifts,
          );

          expect(ids(own)).toEqual(["g1"]);
          const direct = await gifts("mSGd");
          expect(direct.code, direct.message).toBeNull();
          expect(direct.rows).toEqual([]);
          // A successful empty answer, not a failed read (thread 4641188149).
          const unnamed = await gifts(null);
          expect(unnamed.code, unnamed.message).toBeNull();
          expect(unnamed.rows).toEqual([]);
          expect(sorted(ids(await gifts("mSGs")))).toEqual(
            sorted(["g1", "g2", "g3", "g4"]),
          );
        }));

      it("a missionary who also gives receives under the donor assignment the gifts they gave and none given to them, and the reverse under the missionary assignment (AL-2671: through donor_own_donations and missionary_own_legacy_gifts; donations itself answers either no row)", () =>
        tx(async () => {
          const gifts = (m: string, sql: string) =>
            as("authenticated", { sub: "UMG", headers: under(m) }, sql);

          expect(ids(await gifts("mMGd", ownGifts))).toEqual(["g2"]);
          expect(
            ids(
              await gifts(
                "mMGm",
                "select id from public.missionary_own_legacy_gifts()",
              ),
            ),
          ).toEqual(["g3"]);

          for (const m of ["mMGd", "mMGm"]) {
            const direct = await gifts(m, "select id from public.donations");
            expect(direct.code, direct.message).toBeNull();
            expect(direct.rows).toEqual([]);
          }

          for (const m of ["mMGm", "mMGd"]) {
            const donors = await gifts(m, "select id from public.donors");
            expect(donors.code, donors.message).toBeNull();
            expect(donors.rows).toEqual([]);
          }

          const own = await gifts(
            "mMGd",
            "select id from public.donor_own_record()",
          );

          expect(own.code, own.message).toBeNull();
          expect(ids(own)).toEqual(["dMG"]);
        }));

      it("a person with finance and member-care rows holds no care.access under the finance row, in the database's own judgment, and does under the other", () =>
        tx(async () => {
          const holds = async (m: string) => {
            const r = await as(
              "authenticated",
              { sub: "UFC", headers: under(m) },
              "select authz.assignment_holds('care.access') ok, authz.assignment_is('staff', array['member_care']::authz.staff_role[]) care",
            );

            expect(r.code, r.message).toBeNull();

            return r.rows[0];
          };

          await expect(holds("mFin")).resolves.toEqual({
            ok: false,
            care: false,
          });
          await expect(holds("mCare")).resolves.toEqual({
            ok: true,
            care: true,
          });

          const none = await as(
            "authenticated",
            { sub: "UFC", headers: { "x-asym-tenant": id.TA } },
            "select authz.assignment_holds('care.access') ok",
          );

          expect(readRow(none.rows[0]).ok).toBe(false);
        }));

      it("a finance staff member cannot read a restricted note, whatever the profile role; the tenant administrator can", () =>
        tx(async () => {
          await db.query("set local session_replication_role = replica");
          await insertRow("crm_notes", {
            tenant_id: q("TA"),
            visibility: "'restricted'",
            title: "'restricted'",
          });
          await insertRow("crm_notes", {
            tenant_id: q("TA"),
            visibility: "'standard'",
            title: "'standard'",
          });
          await db.query("set local session_replication_role = origin");
          // The old gate read profiles.role; give the finance member that role.
          await db.query(
            "update public.profiles set role = 'admin' where user_id = $1",
            [id.UFC],
          );

          const notes = (u: User, m: string) =>
            as(
              "authenticated",
              { sub: u, headers: under(m) },
              "select title from public.crm_notes order by title",
            );

          expect((await notes("UFC", "mFin")).rows).toEqual([
            { title: "standard" },
          ]);
          expect((await notes("UADM", "mAdm")).rows).toEqual([
            { title: "restricted" },
            { title: "standard" },
          ]);
        }));
    });

    describe("Storage and Realtime", () => {
      /** Storage's own grants on a hosted project, inside the case's transaction. */
      const storageGrants = () =>
        db.query(
          "grant usage on schema storage to anon, authenticated; grant select, insert, update, delete on storage.objects to anon, authenticated",
        );

      it("an anonymous listing of email-assets returns nothing, and the bucket stays public so an image loads by its address", () =>
        tx(async () => {
          await storageGrants();
          await db.query(
            `insert into storage.objects (bucket_id, name) values ('email-assets', 'acc2675/${id.TA}.png')`,
          );

          const anon = await as(
            "anon",
            {},
            "select count(*)::int n from storage.objects where bucket_id = 'email-assets'",
          );

          expect(anon.code, anon.message).toBeNull();
          expect(readCount(anon)).toBe(0);

          const signedIn = await as(
            "authenticated",
            { sub: "UP", headers: under("mPA") },
            "select count(*)::int n from storage.objects where bucket_id = 'email-assets'",
          );

          expect(readCount(signedIn)).toBe(0);
          await expect(
            rows(
              "select public from storage.buckets where id = 'email-assets'",
            ),
          ).resolves.toEqual([{ public: true }]);

          const policies = await rows(
            "select polname from pg_policy where polrelid = 'storage.objects'::regclass and (pg_get_expr(polqual, polrelid) like '%email-assets%' or pg_get_expr(polwithcheck, polrelid) like '%email-assets%')",
          );

          expect(policies).toEqual([]);
        }));

      it("avatar and editor-image uploads work for a person with two memberships and for a person with two rows in one tenant, with no headers, and only in a tenant where the person holds a live row (AL-2671: an editor-image upload also needs a live member_care staff row there, so UFC's finance and member-care rows admit it and UP's and USG's rows without one are refused)", () =>
        tx(async () => {
          await storageGrants();

          const upload = (u: User, bucket: string, path: string) =>
            as(
              "authenticated",
              { sub: u },
              `insert into storage.objects (bucket_id, name, owner) values ('${bucket}', '${path}', ${q(u)}) returning name`,
            );

          for (const [u, t] of [
            ["UP", "TA"],
            ["UP", "TB"],
            ["USG", "TA"],
            ["UFC", "TA"],
          ] satisfies [User, string][]) {
            const avatar = await upload(
              u,
              "profiles",
              `avatars/${id[t]}/${id[u]}/a.png`,
            );

            expect(avatar.code, `${u} ${t}: ${avatar.message}`).toBeNull();

            const editor = await upload(
              u,
              "document-uploads",
              `editor/${id[t]}/${id[u]}/e.png`,
            );

            expect(editor.code, `${u} ${t}: ${editor.message}`).toBe(
              u === "UFC" ? null : "42501",
            );
          }

          for (const [u, t] of [
            ["UB", "TA"],
            ["UREV", "TA"],
            ["UX", "TA"],
          ] satisfies [User, string][]) {
            const refused = await upload(
              u,
              "profiles",
              `avatars/${id[t]}/${id[u]}/a.png`,
            );

            expect(refused.code, `${u} ${t}`).toBe("42501");
          }
        }));

      it("none of the seven tables is in the Realtime publication", () =>
        tx(async () => {
          const published = await rows(
            "select tablename::text t from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = any($1)",
            [SEVEN_REALTIME],
          );

          expect(published).toEqual([]);
        }));
    });

    /**
     * The coordinator's rulings of 19 November 2026 on the activation
     * review's questions (docs/security/tenant-policy-activation-review.md,
     * section 8), each with the test the ruling names.
     */
    describe("the rulings on the activation review", () => {
      /** As `as`, with extra token claims (the seed writes app_metadata.tenant_id). */
      async function asClaims(
        sub: User,
        headers: Record<string, string> | undefined,
        extra: { app_metadata: { tenant_id: string | undefined } },
        sql: string,
      ) {
        await db.query("savepoint claims");

        try {
          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            id[sub],
          );

          await db.query("set local role authenticated");
          await db.query(
            "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
            [
              JSON.stringify({
                session_id: sessionId,
                sub: id[sub],
                role: "authenticated",
                ...extra,
              }),
              headers ? JSON.stringify(headers) : "",
            ],
          );
          const r = await db.query(sql);

          return {
            rows: readRows(r.rows),
            code: null,
          };
        } catch (error) {
          return { rows: [], code: readText(readRow(error).code ?? "?") };
        } finally {
          await db.query("rollback to savepoint claims");
        }
      }

      const replica = (on: boolean) =>
        db.query(
          `set local session_replication_role = ${on ? "replica" : "origin"}`,
        );

      it("Q2: assets, campaigns and funds are staff-only: a donor or missionary assignment reads no row, even with the tenant claim; staff read their own tenant's rows only (D-18, AL-2675: WP2c rest B moved those three staff-wide reads to authz.staff_read())", () =>
        tx(async () => {
          await replica(true);

          for (const t of ["assets", "campaigns", "funds"]) {
            for (const tenant of ["TA", "TB"]) {
              await insertRow(t, { tenant_id: q(tenant) });
            }
          }

          await replica(false);

          for (const t of ["assets", "campaigns", "funds"]) {
            for (const [u, m] of [
              ["UDON", "mDon"],
              ["UMIS", "mMis"],
              ["USG", "mSGd"],
              ["UMG", "mMGm"],
            ] satisfies [User, string][]) {
              const r = await asClaims(
                u,
                under(m),
                { app_metadata: { tenant_id: id.TA } },
                `select count(*)::int n from public.${t}`,
              );

              expect(r.code, `${t} ${m}`).toBeNull();
              expect(readCount(r), `${t} ${m}`).toBe(0);
            }

            const staff = await as(
              "authenticated",
              { sub: "UP", headers: under("mPA") },
              `select distinct tenant_id from public.${t}`,
            );

            expect(
              staff.rows.map((r) => r.tenant_id),
              t,
            ).toEqual([id.TA]);

            const policy = await rows(
              "select pg_get_expr(polqual, polrelid) q from pg_policy where polrelid = $1::regclass and polname = 'tenant scoped read'",
              [`public.${t}`],
            );

            expect(readRow(policy[0]).q, t).toContain("authz.staff_read()");
          }
        }));

      it("Q1: a staff member without the flag reads no row of another agent's notification preferences or personal saved views; the tenant administrator reads them", () =>
        tx(async () => {
          await replica(true);

          for (const [agent, user] of [
            ["aADM", "UADM"],
            ["aFIN", "UFC"],
          ] as const) {
            await insertRow("support_agents", {
              tenant_id: q("TA"),
              id: `'${agent}'`,
              user_id: q(user),
              email: `'${agent}@example.org'`,
            });
            await insertRow("support_notification_preferences", {
              tenant_id: q("TA"),
              id: `'np-${agent}'`,
              agent_id: `'${agent}'`,
            });
            await insertRow("support_saved_views", {
              tenant_id: q("TA"),
              id: `'sv-${agent}'`,
              owner_agent_id: `'${agent}'`,
              scope: "'personal'",
              slug: `'${agent}'`,
            });
          }

          await insertRow("support_saved_views", {
            tenant_id: q("TA"),
            id: "'sv-shared'",
            owner_agent_id: "null",
            scope: "'workspace'",
            slug: "'shared'",
          });
          await replica(false);

          const read = (u: User, m: string, t: string) =>
            as(
              "authenticated",
              { sub: u, headers: under(m) },
              `select id from public.${t} order by id`,
            );

          expect(
            (await read("UFC", "mFin", "support_notification_preferences"))
              .rows,
          ).toEqual([{ id: "np-aFIN" }]);
          expect(
            (await read("UFC", "mFin", "support_saved_views")).rows,
          ).toEqual([{ id: "sv-aFIN" }, { id: "sv-shared" }]);
          expect(
            (await read("UADM", "mAdm", "support_notification_preferences"))
              .rows,
          ).toEqual([{ id: "np-aADM" }, { id: "np-aFIN" }]);
          expect(
            (await read("UADM", "mAdm", "support_saved_views")).rows,
          ).toEqual([
            { id: "sv-aADM" },
            { id: "sv-aFIN" },
            { id: "sv-shared" },
          ]);
          // Signatures and the other tables stay staff-wide.
          expect((await read("UFC", "mFin", "support_agents")).rows).toEqual([
            { id: "aADM" },
            { id: "aFIN" },
          ]);
        }));

      it("Q3, amended by WP7 pull request 1 (AL-2680): a signed-in unfiltered read of posts returns rows of the request's tenant only: approved, published and public ones to a donor, published ones of any visibility to a reviewer, and none with no assignment", () =>
        tx(async () => {
          const posts: Record<string, string> = {};
          await replica(true);

          for (const [key, tenant, status, visibility] of [
            ["aPublic", "TA", "published", "public"],
            ["aDraft", "TA", "draft", "public"],
            ["aFollowers", "TA", "published", "followers"],
            ["bDraft", "TB", "draft", "public"],
            ["bFollowers", "TB", "published", "followers"],
          ] as const) {
            posts[key] = randomUUID();
            await insertRow("posts", {
              id: `'${posts[key]}'`,
              tenant_id: q(tenant),
              status: `'${status}'`,
              visibility: `'${visibility}'`,
              review_state: "'approved'",
            });
          }

          await replica(false);
          const postIds = `'{${Object.values(posts).join(",")}}'::uuid[]`;

          for (const [sub, headers, tenants, expected] of [
            ["UP", under("mPA"), ["TA"], ["aPublic", "aFollowers"]],
            ["UP", under("mPB"), ["TB"], ["bFollowers"]],
            ["UDON", under("mDon"), ["TA"], ["aPublic"]],
            ["UX", undefined, [], []],
          ] satisfies [
            User,
            Record<string, string> | undefined,
            string[],
            string[],
          ][]) {
            const label = `${sub} ${JSON.stringify(headers)}`;

            const all = await as(
              "authenticated",
              { sub, headers },
              "select distinct tenant_id from public.posts",
            );

            expect(all.code, label).toBeNull();
            expect(
              all.rows.map((r) => r.tenant_id),
              label,
            ).toEqual(tenants.map((t) => id[t]));

            const mine = await as(
              "authenticated",
              { sub, headers },
              `select id from public.posts where id = any(${postIds})`,
            );

            expect(mine.code, label).toBeNull();
            expect(mine.rows.map((r) => readText(r.id)).sort(), label).toEqual(
              expected.map((k) => readText(posts[k])).sort(),
            );
          }
        }));

      it("Q7, Q8: no signed-in write policy remains on a table whose write grants went, and a staff member's direct insert or update of crm_command_logs is refused", () =>
        tx(async () => {
          const left = await rows(
            `select c.relname::text t, p.polname::text p from pg_policy p join pg_class c on c.oid = p.polrelid
              where c.relnamespace = 'public'::regnamespace and p.polcmd in ('a', 'w', 'd', '*')
                and p.polroles && array[0::oid, 'authenticated'::regrole::oid]
                and not ${DENIES_WRITES}
                and c.relname = any($1) order by 1, 2`,
            [
              [
                ...STAFF_ONLY.filter(
                  (t) =>
                    ![
                      "account_claim_requests",
                      "crm_record_links",
                      "legacy_account_invitations",
                      "external_identifiers",
                      "support_assignments",
                      "support_automation_rules",
                      "support_business_hours",
                      "support_canned_responses",
                      "support_conversation_labels",
                      "support_conversations",
                      "support_inbox_settings",
                      "support_labels",
                      "support_macros",
                      "support_notification_preferences",
                      "support_saved_views",
                      "support_signatures",
                      "support_sla_policies",
                      "support_teams",
                    ].includes(t),
                ),
                "field_policies",
              ],
            ],
          );

          expect(left).toEqual([]);

          for (const sql of [
            `insert into public.crm_command_logs (tenant_id) values (${q("TA")})`,
            `update public.crm_command_logs set tenant_id = tenant_id where tenant_id = ${q("TA")}`,
          ]) {
            const r = await as(
              "authenticated",
              { sub: "UADM", headers: under("mAdm") },
              sql,
            );

            expect(r.code, sql).toBe("42501");
            expect(r.message, sql).toMatch(
              /permission denied for table crm_command_logs/,
            );
          }
        }));

      // The coordinator's follow-up on Q7: no signed-in write policy on a
      // table where signed-in users hold no write grant, so a grant that came
      // back by accident fails the catalog gate instead of admitting every
      // staff sub-role. The catalog half fails before the drop; the refusal
      // half is a regression guard, because signed-in users already held no
      // write grant on either table.
      it("Q7: pdf_templates and crm_record_links carry no signed-in write policy, and a staff member's direct insert and update on each are refused", () =>
        tx(async () => {
          // FOR ALL policies write too (review of pull request 2737, thread
          // 4641188140); only a plain deny of every write may stand.
          const left = await rows(
            `select c.relname::text t, p.polname::text p from pg_policy p join pg_class c on c.oid = p.polrelid
              where c.relnamespace = 'public'::regnamespace and p.polcmd in ('a', 'w', 'd', '*')
                and p.polroles && array[0::oid, 'authenticated'::regrole::oid]
                and not ${DENIES_WRITES}
                and c.relname in ('pdf_templates', 'crm_record_links') order by 1, 2`,
          );

          expect(left).toEqual([]);

          for (const t of ["pdf_templates", "crm_record_links"]) {
            for (const sql of [
              `insert into public.${t} (tenant_id) values (${q("TA")})`,
              `update public.${t} set tenant_id = tenant_id where tenant_id = ${q("TA")}`,
            ]) {
              const r = await as(
                "authenticated",
                { sub: "UADM", headers: under("mAdm") },
                sql,
              );

              expect(r.code, sql).toBe("42501");
              expect(r.message, sql).toMatch(
                new RegExp(`permission denied for table ${t}`),
              );
            }
          }
        }));

      // Amended by council R1 (record D-18): the commenter read and the
      // comments route's move onto it ship in the first release (slice B,
      // JB11), because the release job migrates before it promotes the apps;
      // this migration no longer defines public.post_comment_authors. What
      // stays here is the policy drop: another member's profile row is not
      // readable. Where the chain holds a migration that defines the read, it
      // is asserted as the coordinator ruled it: a display name only, NULL
      // when blank with no fallback to another name field, and a name and an
      // avatar only for a caller with a live membership of any class in the
      // post's organization; others get the rows with no name. The columns
      // are assumed to be (user_id, display_name, avatar_url), as ruled.
      it("Q9: a donor cannot read another member's profile row; where the chain defines the commenter read, it names an author by display name alone, to a member of the post's organization only (AL-2680: on an approved post, and to no one else at all; AL-2671: the member read is post_comments_for_reader, which carries no login id)", () =>
        tx(async () => {
          const post = randomUUID();
          await db.query(
            "update public.profiles set display_name = 'Blair Admin', full_name = 'Blair Full', avatar_url = 'https://example.org/a.png', email = 'blair@example.org' where user_id = $1",
            [id.UADM],
          );
          await db.query(
            "update public.profiles set display_name = '  ', full_name = 'Pat Full' where user_id = $1",
            [id.UP],
          );
          await replica(true);
          await insertRow("posts", {
            id: `'${post}'`,
            tenant_id: q("TA"),
            status: "'published'",
            visibility: "'public'",
            review_state: "'approved'",
          });

          for (const u of ["UADM", "UP"]) {
            await insertRow("post_comments", {
              tenant_id: q("TA"),
              post_id: `'${post}'`,
              user_id: q(u),
              content: "'hello'",
            });
          }

          await replica(false);

          const profile = await as(
            "authenticated",
            { sub: "UDON", headers: under("mDon") },
            `select id from public.profiles where id in (${q("UADM")}, ${q("UP")})`,
          );

          expect(profile.code, profile.message).toBeNull();
          expect(profile.rows).toEqual([]);

          const defines = (file: string) =>
            readFileSync(`supabase/migrations/${file}`, "utf-8").includes(
              "FUNCTION public.post_comments_for_reader",
            );

          const shipped = readdirSync("supabase/migrations").some(
            (f) => /^\d{14}_.+\.sql$/.test(f) && defines(f),
          );

          const defined = readBoolean(
            readRow(
              (
                await rows(
                  "select to_regprocedure('public.post_comments_for_reader(uuid)') is not null defined",
                )
              )[0],
            ).defined,
          );

          expect(defined).toBe(shipped);

          if (!defined) {
            return;
          }

          const authors = async (u: User, m?: string) => {
            const r = await as(
              "authenticated",
              { sub: u, headers: m ? under(m) : undefined },
              commentsForReaderSql(post),
            );

            expect(r.code, r.message).toBeNull();

            return Object.fromEntries(
              (await commentAuthorsOf(db, r.rows)).map(
                (row): [string, [unknown, unknown]] => [
                  String(Object.keys(id).find((k) => id[k] === row.user_id)),
                  [row.display_name, row.avatar_url],
                ],
              ),
            );
          };

          // A member of the post's organization, of any class.
          await expect(authors("UDON", "mDon")).resolves.toEqual({
            UADM: ["Blair Admin", "https://example.org/a.png"],
            UP: [null, null],
          });
          // A signed-in person with no row there: no row at all.
          await expect(authors("UB", "mB")).resolves.toEqual({});

          const anon = await as("anon", {}, commentsForReaderSql(post));

          expect(anon.code).toBe("42501");
        }));

      it("Q10: after a revoke, a person's delete or read of their own image in that tenant's folder is refused; with a live row it works", () =>
        tx(async () => {
          await db.query(
            "grant usage on schema storage to authenticated; grant select, insert, update, delete on storage.objects to authenticated",
          );

          const paths = {
            profiles: [
              `avatars/${id.TA}/${id.UP}/one.png`,
              `avatars/${id.TA}/${id.UP}/two.png`,
            ],
            "document-uploads": [
              `editor/${id.TA}/${id.UP}/one.png`,
              `editor/${id.TA}/${id.UP}/two.png`,
            ],
          };

          for (const [bucket, [a, b]] of Object.entries(paths)) {
            await db.query(
              "insert into storage.objects (bucket_id, name, owner) values ($1, $2, $4), ($1, $3, $4)",
              [bucket, a, b, id.UP],
            );
          }

          for (const [bucket, [a]] of Object.entries(paths)) {
            const read = await as(
              "authenticated",
              { sub: "UP" },
              `select name from storage.objects where bucket_id = '${bucket}' and name = '${a}'`,
            );

            expect(read.rows, bucket).toHaveLength(1);

            const del = await as(
              "authenticated",
              { sub: "UP" },
              `delete from storage.objects where bucket_id = '${bucket}' and name = '${a}' returning name`,
            );

            expect(del.rows, bucket).toHaveLength(1);
          }

          await db.query(
            "update authz.memberships set revoked_at = now() where id = $1",
            [id.mPA],
          );

          // Each call must succeed with no row: asRole answers no rows when
          // the statement fails, so the code is checked first (review of
          // pull request 2737, thread 4641188149).
          for (const [bucket, [, b]] of Object.entries(paths)) {
            const read = await as(
              "authenticated",
              { sub: "UP" },
              `select name from storage.objects where bucket_id = '${bucket}' and name = '${b}'`,
            );

            expect(read.code, `${bucket}: ${read.message}`).toBeNull();
            expect(read.rows, bucket).toEqual([]);

            const del = await as(
              "authenticated",
              { sub: "UP" },
              `delete from storage.objects where bucket_id = '${bucket}' and name = '${b}' returning name`,
            );

            expect(del.code, `${bucket}: ${del.message}`).toBeNull();
            expect(del.rows, bucket).toEqual([]);
          }

          // Each call above runs in its own rolled-back savepoint, so the
          // refused deletes left both objects in place: the superuser still
          // sees all four.
          await expect(
            rows(
              "select count(*)::int n from storage.objects where owner = $1",
              [id.UP],
            ),
          ).resolves.toEqual([{ n: 4 }]);
        }));

      // Review of pull request 2737 (thread 4641188158). USG holds two live
      // rows in TA (staff mSGs, donor mSGd), so with no row named nothing
      // resolves: an upper-case header read as absent would show here, where
      // a caller with one row there falls back to it.
      it("Q11: an upper-case assignment header selects the row it names on a Data API read, the member directory and a command; garbage raises 22P02 on all three; a blank header answers as an omitted one", () =>
        tx(async () => {
          const upper = (m: string) => ({
            "x-asym-tenant": id.TA.toUpperCase(),
            "x-asym-assignment": readText(id[m]).toUpperCase(),
          });

          const resolved = async (headers: Record<string, string>) => {
            const r = await as(
              "authenticated",
              { sub: "USG", headers },
              "select membership_id::text m from authz.request_assignment()",
            );

            expect(r.code, r.message).toBeNull();

            return readRow(r.rows[0]).m ?? null;
          };

          await expect(resolved(upper("mSGs"))).resolves.toBe(id.mSGs);
          await expect(resolved(upper("mSGd"))).resolves.toBe(id.mSGd);
          await expect(
            resolved({ "x-asym-tenant": id.TA }),
          ).resolves.toBeNull();

          const outcome = async (
            sub: User,
            headers: Record<string, string> | undefined,
            sql: string,
          ) => {
            const r = await as("authenticated", { sub, headers }, sql);

            return { code: r.code, rows: r.rows };
          };

          const calls = [
            "select id::text from public.donors order by 1",
            `select membership_id::text from public.tenant_member_directory(${q("TA")}) order by 1`,
            `select (public.resolve_command_assignment(${q("TA")}))::text n`,
          ];

          for (const sql of calls) {
            // Upper case answers exactly as lower case, for the named row.
            const up = await outcome("USG", upper("mSGs"), sql);
            expect(up.code, sql).toBeNull();
            expect(up.rows.length, sql).toBeGreaterThan(0);
            expect(up, sql).toEqual(await outcome("USG", under("mSGs"), sql));

            const bad = await outcome(
              "USG",
              { "x-asym-tenant": id.TA, "x-asym-assignment": "garbage" },
              sql,
            );

            expect(bad.code, sql).toBe("22P02");

            // A blank header answers exactly as an omitted one, for a caller
            // with one row there and for one with two.
            for (const sub of ["UP", "USG"] satisfies User[]) {
              const blank = await outcome(
                sub,
                { "x-asym-tenant": id.TA, "x-asym-assignment": "   " },
                sql,
              );

              const omitted = await outcome(
                sub,
                { "x-asym-tenant": id.TA },
                sql,
              );

              expect(blank, `${sub} ${sql}`).toEqual(omitted);
            }
          }

          // The command resolves the row the upper-case header names, not
          // only the same answer in both cases (thread 4643328526).
          await expect(
            outcome(
              "USG",
              upper("mSGs"),
              `select (public.resolve_command_assignment(${q("TA")})) ->> 'assignment_id' a`,
            ),
          ).resolves.toEqual({ code: null, rows: [{ a: id.mSGs }] });
          const donors = "select count(*)::int n from public.donors";
          expect((await outcome("USG", upper("mSGs"), donors)).rows).toEqual([
            { n: 4 },
          ]);
          expect(
            (await outcome("UP", { "x-asym-tenant": "garbage" }, donors)).code,
          ).toBe("22P02");

          for (const sub of ["UP", "USG"] satisfies User[]) {
            const blank = await outcome(sub, { "x-asym-tenant": " " }, donors);
            const omitted = await outcome(sub, undefined, donors);
            expect(blank, sub).toEqual(omitted);
          }
        }));

      it("defect 9: with no assignment header, a person with a staff and a donor row in the tenant passes no staff check of the member directory; naming the staff row does (D-18: AL-2676, D-16 ruling on caller_assignment Q3: drops USG no-header call, asserts directory message, and requires x-asym-tenant for UADM one-row fallback)", () =>
        tx(async () => {
          const dirMsg =
            "Forbidden: the member directory requires a live staff membership in this tenant.";

          const dir = (headers?: Record<string, string>) =>
            as(
              "authenticated",
              { sub: "USG", headers },
              `select count(*)::int n from public.tenant_member_directory(${q("TA")})`,
            );

          const tenantOnly = await dir({ "x-asym-tenant": id.TA });
          expect(tenantOnly.code).toBe("42501");
          expect(tenantOnly.message).toBe(dirMsg);
          const donorRow = await dir(under("mSGd"));
          expect(donorRow.code).toBe("42501");
          expect(donorRow.message).toBe(dirMsg);
          const named = await dir(under("mSGs"));
          expect(named.code, named.message).toBeNull();

          const one = await as(
            "authenticated",
            { sub: "UADM", headers: { "x-asym-tenant": id.TA } },
            `select count(*)::int n from public.tenant_member_directory(${q("TA")})`,
          );

          expect(one.code, one.message).toBeNull();

          const oneNoHeader = await as(
            "authenticated",
            { sub: "UADM" },
            `select count(*)::int n from public.tenant_member_directory(${q("TA")})`,
          );

          expect(oneNoHeader.code).toBe("42501");
          expect(oneNoHeader.message).toBe(dirMsg);
          expect(oneNoHeader.rows).toEqual([]);
        }));

      it("defect 10: both own-row reads of donor_pledges answer on a signed-in token: given under the donor assignment, received under the missionary one (AL-2671: given through donor_own_pledges, received through missionary_own_pledge_rows; donor_pledges itself answers either no row)", () =>
        tx(async () => {
          await replica(true);
          await insertRow("donor_pledges", {
            id: "'7e000000-0000-4000-8000-000000000001'",
            tenant_id: q("TA"),
            donor_id: q("dMG"),
            missionary_id: q("misMIS"),
          });
          await insertRow("donor_pledges", {
            id: "'7e000000-0000-4000-8000-000000000002'",
            tenant_id: q("TA"),
            donor_id: q("dOther"),
            missionary_id: q("misMG"),
          });
          await replica(false);

          const pledges = (
            m: string,
            sql = "select id::text from public.donor_pledges order by id",
          ) => as("authenticated", { sub: "UMG", headers: under(m) }, sql);

          for (const m of ["mMGd", "mMGm"]) {
            const direct = await pledges(m);
            expect(direct.code, direct.message).toBeNull();
            expect(direct.rows).toEqual([]);
          }

          const gave = await pledges(
            "mMGd",
            "select pledge ->> 'id' as id from jsonb_array_elements(public.donor_own_pledges()) as pledge",
          );

          expect(gave.code, gave.message).toBeNull();
          expect(gave.rows).toEqual([
            { id: "7e000000-0000-4000-8000-000000000001" },
          ]);

          const received = await pledges(
            "mMGm",
            "select id::text from public.missionary_own_pledge_rows()",
          );

          expect(received.code, received.message).toBeNull();
          expect(received.rows).toEqual([
            { id: "7e000000-0000-4000-8000-000000000002" },
          ]);
        }));

      it("Q13, defect 2: a super_admin profile with an unflagged staff row reads no restricted note there; a staff member cannot insert a note in another's name, and a signed-in insert gets its author name and timestamps stamped", () =>
        tx(async () => {
          await db.query(
            "update public.profiles set role = 'super_admin' where user_id = $1",
            [id.UB],
          );
          await replica(true);
          await insertRow("crm_notes", {
            tenant_id: q("TB"),
            visibility: "'restricted'",
            title: "'restricted'",
          });
          await replica(false);

          const notes = await as(
            "authenticated",
            { sub: "UB", headers: under("mB") },
            "select title from public.crm_notes",
          );

          expect(notes.code, notes.message).toBeNull();
          expect(notes.rows).toEqual([]);

          const foreign = await as(
            "authenticated",
            { sub: "UADM", headers: under("mAdm") },
            `insert into public.crm_notes (tenant_id, title, body, visibility, author_profile_id) values (${q("TA")}, 't', 'b', 'standard', ${q("UFC")})`,
          );

          expect(foreign.code).toBe("42501");

          const ownDirect = await as(
            "authenticated",
            { sub: "UADM", headers: under("mAdm") },
            `insert into public.crm_notes (tenant_id, title, body, visibility, author_profile_id, author_name, created_at, updated_at)
             values (${q("TA")}, 't', 'b', 'standard', ${q("UADM")}, 'Someone Else', '2000-01-01', '2000-01-01')
             returning author_name, created_at = now() fresh, updated_at = now() fresh_update`,
          );

          expect(ownDirect.code).toBe("42501");

          const ownViaCmd = await as(
            "authenticated",
            { sub: "UADM", headers: under("mAdm") },
            `select (r->'note'->>'author_profile_id') as author_profile_id,
                    (r->'note'->>'author_name') as author_name,
                    (r->'note'->>'created_at')::timestamptz = now() as fresh,
                    (r->'note'->>'updated_at')::timestamptz = now() as fresh_update
               from public.create_crm_note(${q("TA")}, '${randomUUID()}', 't', 'b', 'standard', null, null, null, null) as r`,
          );

          expect(ownViaCmd.code, ownViaCmd.message).toBeNull();
          expect(ownViaCmd.rows).toEqual([
            {
              author_profile_id: id.UADM,
              author_name: "Mission Control",
              fresh: true,
              fresh_update: true,
            },
          ]);
        }));
    });

    describe("the council's findings", () => {
      const replica = (on: boolean) =>
        db.query(
          `set local session_replication_role = ${on ? "replica" : "origin"}`,
        );

      // R7: the sweep of "a request that names no tenant receives none", as
      // the staff-only case is swept: every public table with a tenant column,
      // a signed-in read policy and a signed-in read grant on the table or on
      // any column of it (missionaries holds column grants only), less the
      // reviewed exceptions. The tables the exceptions name are swept too,
      // through a row whose subject is none of the callers and which is not
      // public: they admit a row with no header only to its subject
      // (profiles, account_claim_requests), to anyone when it is published
      // (posts) or to a super admin (field_policies, swept whole).
      // Callers include a donor and a missionary whose own rows the sweep
      // holds, with a positive control each, so a table whose rows only their
      // subject reads can fail the sweep (fixcheck F3).
      it("R7: no row of any tenant table without the headers, nor with the assignment header alone, outside the reviewed exceptions (D-18, AL-2678: the requester's own read of account_claim_requests is gone, so its row is swept and its requester reads none of it with no header; persons is gone and external_identifiers is staff-only; the fixture donors and missionaries are linked to their Parties as the migration backfills; AL-2680: posts and the four post tables keep anonymous exceptions only, so their signed-in reads are swept like any tenant table's; AL-2677 WP4b Wave 3: the settings, template, automation and notification-policy tables gain signed-in reads, so they are swept too, with the two values their check constraints need)", () =>
        tx(async () => {
          const pinned = new Set(
            z
              .object({
                entries: z.array(
                  z.object({ table: z.string(), roles: z.array(z.string()) }),
                ),
              })
              .parse(
                JSON.parse(
                  readFileSync(
                    "docs/security/tenant-policy-exceptions.json",
                    "utf-8",
                  ),
                ),
              )
              .entries.filter((e) => e.roles.some((role) => role !== "anon"))
              .map((e) => e.table),
          );

          const candidates = (
            await rows(
              `select c.relname::text t
                 from pg_class c
                where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
                  and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
                  and exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polcmd in ('r', '*')
                                and p.polroles && array[0::oid, 'authenticated'::regrole::oid])
                  and has_any_column_privilege('authenticated', c.oid, 'SELECT')
                order by 1`,
            )
          ).map((r) => readText(r.t));

          const tables = candidates.filter((t) => !pinned.has(t));
          expect(tables.length).toBeGreaterThan(40);
          expect(tables).toEqual(
            expect.arrayContaining([
              "missionaries",
              "donor_feed_preferences",
              "gift_disputes",
            ]),
          );

          // A row of each pinned table that no caller below may read.
          const pinnedRow = {
            profiles: {},
          } satisfies Record<string, Record<string, string>>;

          expect(candidates.filter((t) => pinned.has(t))).toEqual(
            [...Object.keys(pinnedRow).sort(), "field_policies"].sort(),
          );
          const donationId = `'${randomUUID()}'`;
          const eventId = `'${randomUUID()}'`;
          const entityId = `'${randomUUID()}'`;
          const bindingId = `'${randomUUID()}'`;
          const account = "'acct_acc2675'";
          const intent = "'pi_acc2675'";

          const subject = {
            account_claim_requests: { requested_by: q("UB") },
            account_links: { linked_via: "'account_claim'" },
            contribution_correction_requests: { donation_id: q("g1") },
            crm_table_named_views: { profile_id: q("UADM") },
            donations: {
              id: donationId,
              intake_format: "'line_based'",
              legal_entity_id: entityId,
              payment_account_binding_id: bindingId,
              provider_account_ref: account,
              stripe_payment_intent_id: intent,
              livemode: "false",
              currency: "'usd'",
              amount: "100",
              status: "'completed'",
              is_anonymous: "false",
            },
            legal_entities: { id: entityId },
            payment_account_bindings: {
              id: bindingId,
              legal_entity_id: entityId,
              provider_account_ref: account,
              livemode: "false",
            },
            payment_provider_accounts: {
              legal_entity_id: entityId,
              provider_account_id: account,
              livemode: "false",
            },
            external_identifiers: EXTERNAL_TARGET,
            member_care_private_notes: { author_user_id: q("UADM") },
            donor_feed_preferences: { donor_id: q("dDON") },
            publication_policies: { path: "'update'", mode: "'review'" },
          } satisfies Record<string, Record<string, string>>;

          const only: Record<string, string> = {};
          await replica(true);

          for (const t of tables) {
            if (t !== "gift_disputes") {
              await insertRow(t, {
                tenant_id: q("TA"),
                ...Object.entries(subject).find(([name]) => name === t)?.[1],
              });
            }
          }

          for (const [t, given] of Object.entries(pinnedRow)) {
            only[t] = randomUUID();
            const columns: Record<string, string> = {};
            Object.assign(columns, {
              id: `'${only[t]}'`,
              tenant_id: q("TA"),
              ...given,
            });

            if (t === "profiles") {
              columns.user_id = `'${only[t]}'`;
            }

            await insertRow(t, columns);
          }

          await replica(false);
          await insertRow("stripe_connect_events", {
            id: eventId,
            tenant_id: q("TA"),
            provider_account_id: account,
            livemode: "false",
            stripe_event_id: "'evt_acc2675'",
            event_type: "'charge.dispute.created'",
            payload_sha256: "repeat('0', 64)",
          });
          await insertRow("gift_disputes", {
            tenant_id: q("TA"),
            donation_id: donationId,
            provider_account_ref: account,
            livemode: "false",
            payment_intent_id: intent,
            dispute_id: "'dp_acc2675'",
            amount_cents: "100",
            currency: "'usd'",
            status: "'open'",
            last_event_id: eventId,
          });

          /** A pinned table counts only its swept row; field_policies whole. */
          const scope = (t: string) =>
            only[t] ? ` where id = '${only[t]}'` : "";

          const count = async (
            u: User,
            headers: Record<string, string> | undefined,
            t: string,
            where = scope(t),
          ) => {
            const r = await as(
              "authenticated",
              { sub: u, headers },
              `select count(*)::int n from public.${t}${where}`,
            );

            expect(r.code, `${t} ${u}: ${r.message}`).toBeNull();

            return readCount(r);
          };

          // UADM holds one live row, in TA; UP one in each tenant; UDON a
          // donor row and UMIS a missionary row, in TA.
          const callers: [User, Record<string, string> | undefined][] = [
            ["UADM", undefined],
            ["UADM", { "x-asym-assignment": readText(id.mAdm) }],
            ["UP", undefined],
            ["UP", { "x-asym-assignment": readText(id.mPA) }],
            ["UDON", undefined],
            ["UDON", { "x-asym-assignment": readText(id.mDon) }],
            ["UMIS", undefined],
            ["UMIS", { "x-asym-assignment": readText(id.mMis) }],
          ];

          for (const t of [...tables, ...Object.keys(only), "field_policies"]) {
            const there = await rows(
              t === "field_policies" || only[t]
                ? `select count(*)::int n from public.${t}${scope(t)}`
                : `select count(*)::int n from public.${t} where tenant_id = $1`,
              t === "field_policies" || only[t] ? [] : [id.TA],
            );

            expect(readInteger(readRow(there[0]).n), t).toBeGreaterThan(0);

            for (const [u, headers] of callers) {
              await expect(
                count(u, headers, t),
                `${t} ${u} ${JSON.stringify(headers)}`,
              ).resolves.toBe(0);
            }
          }

          // Positive controls: with both headers the subject's rows come back.
          await expect(
            count("UFC", under("mFin"), "gift_disputes"),
          ).resolves.toBe(1);
          await expect(
            count("UDON", under("mDon"), "donor_feed_preferences"),
          ).resolves.toBeGreaterThan(0);
          await expect(
            count("UMIS", under("mMis"), "missionaries"),
          ).resolves.toBeGreaterThan(0);
          await expect(
            count("UADM", under("mAdm"), "field_policies"),
          ).resolves.toBeGreaterThan(0);
          await expect(
            count("UADM", under("mAdm"), "account_claim_requests"),
          ).resolves.toBeGreaterThan(0);
          await expect(
            count("UB", undefined, "account_claim_requests"),
          ).resolves.toBe(0);
        }));

      // R8: the member directory answers only for the tenant the request
      // selected.
      it("R8: the member directory refuses a tenant header naming another tenant or none, and keeps the one-row fallback when x-asym-tenant alone names that tenant (D-18: AL-2676, D-16 ruling on caller_assignment Q3: no-header fallback removed; UB one-row fallback requires x-asym-tenant and no-header is refused)", () =>
        tx(async () => {
          const dirMsg =
            "Forbidden: the member directory requires a live staff membership in this tenant.";

          const directory = (tenant: string) =>
            `select membership_id from public.tenant_member_directory('${id[tenant]}')`;

          // UP's request names TA, while the argument and the row say TB.
          const conflict = await as(
            "authenticated",
            {
              sub: "UP",
              headers: {
                "x-asym-tenant": id.TA,
                "x-asym-assignment": readText(id.mPB),
              },
            },
            directory("TB"),
          );

          expect(conflict.code, JSON.stringify(conflict.rows)).toBe("42501");
          expect(conflict.message).toBe(dirMsg);
          expect(conflict.rows).toEqual([]);

          // The same call naming TB is answered.
          const own = await as(
            "authenticated",
            { sub: "UP", headers: under("mPB") },
            directory("TB"),
          );

          expect(own.code, own.message).toBeNull();

          const members = own.rows.map(
            (r) =>
              Object.keys(id).find((k) => id[k] === r.membership_id) ??
              r.membership_id,
          );

          expect(sorted(members)).toEqual(sorted(["mPB", "mB"]));

          const fallback = await as(
            "authenticated",
            { sub: "UB", headers: { "x-asym-tenant": id.TB } },
            directory("TB"),
          );

          expect(fallback.code, fallback.message).toBeNull();
          expect(fallback.rows).toHaveLength(2);

          const noHeader = await as(
            "authenticated",
            { sub: "UB" },
            directory("TB"),
          );

          expect(noHeader.code).toBe("42501");
          expect(noHeader.message).toBe(dirMsg);
          expect(noHeader.rows).toEqual([]);
        }));

      // R11: an own-row sub-select carries the request's tenant itself, so a
      // super administrator who is a donor in two organizations cannot link a
      // row of one to their donor record in the other.
      it("R11: a super administrator who is a donor in both tenants cannot set feed preferences in one tenant for their donor record in the other (D-18, AL-2678: each donor record is linked to its Party, as the migration backfills; AL-2671: donations and donor_activities have no own-row sub-select left to bound)", () =>
        tx(async () => {
          const user = randomUUID();
          const row = randomUUID();
          const [mine, theirs] = [randomUUID(), randomUUID()];
          id.USA = user;
          await db.query("insert into auth.users (id) values ($1)", [user]);
          await db.query("delete from authz.memberships where user_id = $1", [
            user,
          ]);
          await db.query(
            "update public.profiles set role = 'super_admin' where user_id = $1",
            [user],
          );
          await db.query(
            `insert into authz.memberships (id, user_id, tenant_id, role, is_active)
             values ($1, $2, $3, 'donor', true)`,
            [row, user, id.TA],
          );
          await replica(true);

          for (const [donor, tenant] of [
            [mine, "TA"],
            [theirs, "TB"],
          ] as const) {
            await insertRow("donors", {
              id: `'${donor}'`,
              tenant_id: q(tenant),
              profile_id: `'${user}'`,
              email: `'${donor}@example.org'`,
            });
          }

          await db.query(
            `update public.donors set party_id = id where id in ('${mine}', '${theirs}');
             insert into public.parties (id, tenant_id, display_name) select id, tenant_id, 'acc2675' from public.donors where id in ('${mine}', '${theirs}');
             insert into public.account_links (tenant_id, user_id, party_id, linked_via) select tenant_id, profile_id, party_id, 'profile_backfill' from public.donors where id in ('${mine}', '${theirs}');`,
          );
          await replica(false);
          const headers = { "x-asym-tenant": id.TA, "x-asym-assignment": row };

          // Without RETURNING, so the INSERT policy alone judges it: with it,
          // the SELECT policy could be what refuses (thread 4643328537).
          const across = await as(
            "authenticated",
            { sub: "USA", headers },
            `insert into public.donor_feed_preferences (donor_id, tenant_id) values ('${theirs}', ${q("TA")})`,
          );

          expect(across.code, across.message).toBe("42501");

          const own = await as(
            "authenticated",
            { sub: "USA", headers },
            `insert into public.donor_feed_preferences (donor_id, tenant_id) values ('${mine}', ${q("TA")}) returning id`,
          );

          expect(own.code, own.message).toBeNull();
          expect(own.rows).toHaveLength(1);

          // Every own-row sub-select over donors or support_agents carries the
          // tenant. The one over missionaries cannot (signed-in users may
          // select only its id and profile_id; defect 10), and the
          // missionaries policy, with no super-admin branch, bounds it. Each
          // sub-select's whole WHERE clause is read, so its tenant comparison
          // counts wherever it stands (thread 4643328558).
          const policies = await rows(
            `select c.relname || ': ' || p.polname n,
                    coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') e
               from pg_policy p join pg_class c on c.oid = p.polrelid
              where c.relnamespace = 'public'::regnamespace
              order by 1`,
          );

          const subselects: { n: string; alias: string; where: string }[] = [];

          for (const policy of policies) {
            const n = readText(policy.n);
            const e = readText(policy.e);

            for (const m of e.matchAll(
              /FROM (donors d|support_agents a)\s+WHERE (?=\()/g,
            )) {
              assert.isDefined(m[1]);
              const start = m.index + m[0].length;
              let depth = 0;
              let end = start;

              for (; end < e.length; end++) {
                if (e[end] === "(") {
                  depth++;
                } else if (e[end] === ")" && --depth === 0) {
                  break;
                }
              }

              subselects.push({
                n,
                alias: m[1].slice(-1),
                where: e.slice(start, end + 1),
              });
            }
          }

          const [caller] = await rows(
            "select pg_get_functiondef('authz.caller_donor_ids()'::regprocedure) e",
          );

          expect(readText(caller?.e)).toContain(
            "d.tenant_id = authz.current_tenant_id()",
          );

          const preferences = policies
            .filter((p) => readText(p.n).startsWith("donor_feed_preferences: "))
            .map((p) => readText(p.e));

          expect(preferences).toHaveLength(3);

          for (const e of preferences) {
            expect(e).toContain("authz.caller_donor_ids()");
          }

          for (const table of ["support_notification_preferences"]) {
            expect(
              subselects.some((s) => s.n.startsWith(`${table}: `)),
              table,
            ).toBe(true);
          }

          const missing = subselects.flatMap((s) =>
            s.where.includes(
              `${s.alias}.tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)`,
            )
              ? []
              : [s.n],
          );

          expect(missing).toEqual([]);
        }));

      // R12 (b): the policies compare the caller through the parallel-safe
      // caller-id helper, not auth.uid().
      it("R12: the Support Hub reads and the private-notes read compare the caller through authz.current_user_id(), which is PARALLEL SAFE", () =>
        tx(async () => {
          const policies = await rows(
            `select c.relname || ': ' || p.polname n,
                    coalesce(pg_get_expr(p.polqual, p.polrelid), '') q
               from pg_policy p join pg_class c on c.oid = p.polrelid
              where c.relnamespace = 'public'::regnamespace
                and (c.relname, p.polname) in (
                  ('support_notification_preferences', 'support hub staff select'),
                  ('support_saved_views', 'support hub staff select'),
                  ('member_care_private_notes', 'member care private notes select'))
              order by 1`,
          );

          expect(policies).toHaveLength(3);

          for (const p of policies) {
            expect(p.q, readText(p.n)).toContain(
              "SELECT authz.current_user_id() AS current_user_id",
            );
            expect(p.q, readText(p.n)).not.toMatch(/auth\.uid\(\)/);
          }

          await expect(
            rows(
              "select proparallel::text p from pg_proc where oid = 'authz.current_user_id()'::regprocedure",
            ),
          ).resolves.toEqual([{ p: "s" }]);
        }));

      // R13: a malformed header is an error only where a policy's lookup runs.
      it("R13: a malformed header raises 22P02 when the donor policy runs, and a missing key can end the lookup first", () =>
        tx(async () => {
          const headers = {
            "x-asym-tenant": "not-a-uuid",
            "x-asym-assignment": readText(id.mPA),
          };

          const skipped = await as(
            "authenticated",
            { sub: "UP", headers },
            "select id from public.donors where false",
          );

          expect(skipped.code, skipped.message).toBeNull();
          expect(skipped.rows).toEqual([]);

          const absent = randomUUID();

          const byKey = await as(
            "authenticated",
            { sub: "UP", headers },
            `select id from public.donors where id = '${absent}'`,
          );

          expect(byKey.rows).toEqual([]);
          expect([null, "22P02"]).toContain(byKey.code);

          // Where rows are there to judge, the lookup runs and raises.
          for (const sql of [
            `with visible as materialized (select id from public.donors)
             select id from visible where id = '${absent}'`,
            `select id from public.donors where id = ${q("dOther")}`,
            "select id from public.donors",
          ]) {
            const judged = await as(
              "authenticated",
              { sub: "UP", headers },
              sql,
            );

            expect(judged.code, sql).toBe("22P02");
          }
        }));

      // R15: "refused" on the Data API is an empty answer; the resolving
      // function returns one all-null record, not an empty set.
      it("R15: authz.request_assignment() returns exactly one record, all null when nothing resolves", () =>
        tx(async () => {
          // USG holds two live rows in TA, so the tenant alone selects none.
          // Every field of the record, whatever fields it has (review of
          // pull request 2737, thread 4641188164).
          const assignmentSummary = (headers?: Record<string, string>) =>
            as(
              "authenticated",
              { sub: "USG", headers },
              `select count(*)::int n,
                      bool_and(not exists (select 1 from jsonb_each(to_jsonb(a)) f where f.value <> 'null'::jsonb)) all_null,
                      max(a.membership_id::text) membership
                 from authz.request_assignment() a`,
            );

          const unresolved: (Record<string, string> | undefined)[] = [
            undefined,
            { "x-asym-tenant": id.TA },
            { "x-asym-tenant": id.TA, "x-asym-assignment": readText(id.mPB) },
            { "x-asym-tenant": id.TB },
          ];

          for (const headers of unresolved) {
            const r = await assignmentSummary(headers);
            expect(r.code, r.message).toBeNull();
            expect(r.rows, JSON.stringify(headers)).toEqual([
              { n: 1, all_null: true, membership: null },
            ]);
          }

          const resolved = await assignmentSummary(under("mSGs"));
          expect(resolved.rows).toEqual([
            { n: 1, all_null: false, membership: id.mSGs },
          ]);
        }));

      // R5: a replace tests the membership on the object as it stands, too.
      // A statement whose WHERE or RETURNING reads the row also needs the
      // select policy, which tests the membership since Q10; a statement that
      // does not read it (no WHERE, no RETURNING) was held by the update
      // policy's USING alone, which tested the bucket and the owner. The case
      // sends that statement, as the caller, and counts the moved objects as
      // the superuser before the savepoint is rolled back.
      it("R5: a person revoked in one tenant and live in another cannot move an object under the first, however the statement is phrased (AL-2671: UP's two staff rows are made member_care here, since only Member Care staff write the editor folder)", () =>
        tx(async () => {
          await db.query(
            "grant usage on schema storage to authenticated; grant select, insert, update, delete on storage.objects to authenticated",
          );

          await db.query(
            "update authz.memberships set staff_role = 'member_care' where id = any($1::uuid[])",
            [[id.mPA, id.mPB]],
          );

          const locations: [string, string][] = [
            ["profiles", "avatars"],
            ["document-uploads", "editor"],
          ];

          const objects = locations.map(([bucket, folder]) => ({
            bucket,
            from: `${folder}/${id.TA}/${id.UP}/r5.png`,
            to: `${folder}/${id.TB}/${id.UP}/r5.png`,
          }));

          /**
           * With UP's one object of the bucket under TA, sends, as UP, an
           * update that reads no column of the row (a constant name, no
           * WHERE, no RETURNING), and returns whether the object moved to
           * TB's folder.
           */
          const moved = async (o: (typeof objects)[number]) => {
            await db.query("savepoint r5");

            try {
              await db.query(
                "insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)",
                [o.bucket, o.from, id.UP],
              );

              const sessionId = await fixtureSessionId(
                db,
                "authenticated",
                id.UP,
              );

              await db.query("set local role authenticated");
              await db.query(
                `select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)`,
                [
                  JSON.stringify({
                    sub: id.UP,
                    role: "authenticated",
                    session_id: sessionId,
                  }),
                ],
              );
              await db.query(`update storage.objects set name = '${o.to}'`);
              await db.query("reset role");

              const n = readInteger(
                readRow(
                  (
                    await rows(
                      "select count(*)::int n from storage.objects where name = $1",
                      [o.to],
                    )
                  )[0],
                ).n,
              );

              return n === 1;
            } finally {
              await db.query("rollback to savepoint r5");
            }
          };

          // With UP's row in TA live, the object moves.
          for (const o of objects) {
            await expect(moved(o), o.bucket).resolves.toBe(true);
          }

          await db.query(
            "update authz.memberships set revoked_at = now() where id = $1",
            [id.mPA],
          );

          // Revoked in TA and live in TB: it does not.
          for (const o of objects) {
            await expect(moved(o), o.bucket).resolves.toBe(false);
          }

          // And both update policies test the path's tenant in USING.
          const using = await rows(
            `select polname n, pg_get_expr(polqual, polrelid) q from pg_policy
              where polrelid = 'storage.objects'::regclass
                and polname in ('profiles owner folder update', 'editor images owner folder update')`,
          );

          expect(using).toHaveLength(2);

          for (const p of using) {
            expect(p.q, readText(p.n)).toContain("authz.caller_tenant_ids()");
          }

          expect(
            using
              .filter((p) =>
                readText(p.q).includes("authz.caller_member_care_tenant_ids()"),
              )
              .map((p) => p.n),
          ).toEqual(["editor images owner folder update"]);
        }));
    });

    // R19: "own profile" matches p.user_id or p.id; the schema allows a row
    // whose id is one login and whose user_id another, which WP5 resolves.
    // The seeded chain holds none. The migrate job seeds before this suite
    // runs, so an empty profiles table means the check proves nothing
    // (fixcheck F6).
    it("R19: no profile row has an id that is one login and a user_id that is another", async () => {
      expect(
        readInteger(
          readRow(
            (await rows("select count(*)::int n from public.profiles"))[0],
          ).n,
        ),
      ).toBeGreaterThan(0);
      await expect(
        rows(
          `select count(*)::int n from public.profiles p
            where p.id in (select u.id from auth.users u)
              and p.user_id is distinct from p.id`,
        ),
      ).resolves.toEqual([{ n: 0 }]);
    });

    // Fixcheck F1: the rollback is run by hand. Its statements run here inside
    // the case's own transaction, which is always rolled back.
    describe("the rollback", () => {
      const file = readFileSync(
        "supabase/migrations/rollback_20261119135300_request_tenant_policies.sql",
        "utf-8",
      );

      const body = file.slice(
        file.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
        file.lastIndexOf("\nCOMMIT;"),
      );

      /** The marked block, run only on a database built by replaying the chain. */
      const block = [
        ...body.matchAll(
          /^-- (ALTER PUBLICATION supabase_realtime ADD TABLE public\.\w+;)$/gm,
        ),
      ].map((m) => {
        assert.isDefined(m[1]);

        return m[1];
      });

      const inTx = async (fn: () => Promise<void>) => {
        await db.query("begin");

        try {
          await fn();
        } finally {
          await db.query("rollback");
        }
      };

      /** Runs SQL under a savepoint; the error message, or null. */
      const run = async (sql: string) => {
        await db.query("savepoint rollback_case");

        try {
          await db.query(sql);
          await db.query("release savepoint rollback_case");

          return null;
        } catch (error) {
          await db.query("rollback to savepoint rollback_case");

          return readText(readRow(error).message);
        }
      };

      /** A migration ledger whose versions from this migration on are `versions`. */
      const ledger = async (versions: string[]) => {
        await db.query("create schema if not exists supabase_migrations");
        await db.query(
          "create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)",
        );
        await db.query(
          "delete from supabase_migrations.schema_migrations where version >= '20261119135300'",
        );

        for (const v of versions) {
          await db.query(
            "insert into supabase_migrations.schema_migrations (version, name) values ($1, 'acc2675')",
            [v],
          );
        }
      };

      const members = async () =>
        (
          await rows(
            "select tablename::text t from pg_publication_tables where pubname = 'supabase_realtime' order by 1",
          )
        ).map((r) => r.t);

      it("refuses, changing nothing, on a database with no migration ledger", () =>
        inTx(async () => {
          await db.query("drop schema if exists supabase_migrations cascade");
          const refused = await run(body);
          expect(refused).toMatch(/^rollback_20261119135300: /);
          expect(refused).toMatch(/nothing was changed/);
        }));

      it("refuses, changing nothing, while a later migration is recorded, and says to reverse it first", () =>
        inTx(async () => {
          await ledger(["20261119135300", "20991231000000"]);
          const refused = await run(body);
          expect(refused).toMatch(/20991231000000/);
          expect(refused).toMatch(/reverse/i);
          expect(refused).toMatch(/nothing was changed/);
        }));

      // The whole file runs on a replayed database in the fingerprint proof
      // its header describes. Here, where the suites of the program share one
      // database, a run of the whole file would hold locks on fifty tables
      // while their transactions run, and could deadlock one; so this case
      // runs the guard and sections 6 and 7, which touch the publication
      // alone.
      it("by default leaves an empty publication empty, and its marked block restores the seven members", () =>
        inTx(async () => {
          const guard = body.slice(0, body.indexOf("\n-- 1. Policies"));

          const tail = body.slice(
            body.indexOf("\n-- 6. The Realtime publication"),
          );

          expect(guard).toMatch(/RAISE EXCEPTION 'rollback_20261119135300: /);
          expect(tail).toMatch(/^\n-- 6\. /);
          await ledger(["20261119135300"]);
          await db.query("drop publication if exists supabase_realtime");
          await db.query("create publication supabase_realtime");
          await expect(run(`${guard}\n${tail}`)).resolves.toBeNull();
          await expect(members()).resolves.toEqual([]);
          // Nothing else in the file adds to a publication.
          expect(body).not.toMatch(/^ALTER PUBLICATION .* ADD /m);
          expect(block).toHaveLength(SEVEN_REALTIME.length);
          await expect(run(block.join("\n"))).resolves.toBeNull();
          await expect(members()).resolves.toEqual([...SEVEN_REALTIME].sort());
        }));

      // Review of pull request 2737 (thread 4641188062). After the rollback,
      // authz.current_tenant_id() reads the token's tenant claim again. A
      // session whose token carries none, as hosted sessions do not, reads a
      // donor's saved feed preferences as the chain before the migration
      // answers them: no row, so the route answers defaults. The rollback's
      // own statements for the helper and the three feed-preference policies
      // run here alone; the whole file runs in the fingerprint proof.
      it("after it, a token with no tenant claim and a valid donor assignment reads no saved feed preference, as before the migration; with the claim it reads", () =>
        tx(async () => {
          await db.query(
            `insert into public.donor_feed_preferences (tenant_id, donor_id, show_org_posts, show_missionary_posts)
             values (${q("TA")}, ${q("dDON")}, false, false)`,
          );

          const read =
            "select show_org_posts, show_missionary_posts from public.donor_feed_preferences";

          const saved = [
            { show_org_posts: false, show_missionary_posts: false },
          ];

          const claimless = () =>
            as("authenticated", { sub: "UDON", headers: under("mDon") }, read);

          const before = await claimless();
          expect(before.code, before.message).toBeNull();
          expect(before.rows).toEqual(saved);

          const helper = body.slice(
            body.indexOf(
              "CREATE OR REPLACE FUNCTION authz.current_tenant_id()",
            ),
            body.indexOf("COMMENT ON FUNCTION authz.current_tenant_id() IS"),
          );

          expect(helper).toMatch(/app_metadata/);

          const policies = [
            ...body.matchAll(
              /^(?:DROP POLICY \S+ ON public\.donor_feed_preferences;|CREATE POLICY \S+ ON public\.donor_feed_preferences\n[\s\S]*?;)$/gm,
            ),
          ].map((m) => m[0]);

          expect(policies).toHaveLength(6);

          const [donorsPolicy] =
            /^ALTER POLICY "donors owner or staff select"[\s\S]*?;$/m.exec(
              readFileSync(REOPEN_DIRECT_READS, "utf-8"),
            ) ?? [];

          assert.isDefined(donorsPolicy);
          await expect(
            run([donorsPolicy, helper, ...policies].join("\n")),
          ).resolves.toBeNull();

          const after = await claimless();
          expect(after.code, after.message).toBeNull();
          expect(after.rows).toEqual([]);
          // The restored policy keys on the claim: with it, the row reads.
          await db.query("savepoint claim_case");

          try {
            await db.query("set local role authenticated");
            await db.query(
              `select set_config('request.jwt.claims', $1, true),
                      set_config('request.jwt.claim.sub', '', true),
                      set_config('request.headers', $2, true)`,
              [
                JSON.stringify({
                  sub: id.UDON,
                  role: "authenticated",
                  app_metadata: { tenant_id: id.TA },
                }),
                JSON.stringify(under("mDon")),
              ],
            );
            expect((await db.query(read)).rows).toEqual(saved);
          } finally {
            await db.query("rollback to savepoint claim_case");
          }
        }));

      it("restores the claim-reading helper with its comment, and ends with the schema reload", () => {
        const helper = body.slice(
          body.indexOf("CREATE OR REPLACE FUNCTION authz.current_tenant_id()"),
        );

        const definition = helper.slice(0, helper.indexOf("$function$;"));
        expect(definition).toMatch(/app_metadata|jwt/);

        // The statement right after the definition restores the comment of the
        // claim-reading helper, not that of the lookup that reads no claim.
        const next = helper
          .slice(helper.indexOf("$function$;") + "$function$;".length)
          .trimStart();

        expect(next).toMatch(
          /^COMMENT ON FUNCTION authz\.current_tenant_id\(\) IS /,
        );
        expect(next.slice(0, next.indexOf(";\n"))).not.toMatch(
          /reads no token claim/i,
        );
        expect(body.trimEnd()).toMatch(
          /SELECT pg_notify\('pgrst', 'reload schema'\);$/,
        );
      });
    });

    // Fixcheck F4: the catalog gate reads every policy a Data API caller can
    // reach, TO PUBLIC or to any role that authenticated or anon holds by
    // membership; and each request-tenant helper fixes an empty search path,
    // so a call it makes without a schema resolves in pg_catalog only, where
    // the gate's reading of its text already looks. Each plant runs in a
    // transaction that is rolled back.
    describe("the catalog gate", () => {
      const json = (file: string) =>
        readRow(JSON.parse(readFileSync(file, "utf-8")));

      async function judge(sql: string) {
        await db.query("begin");

        try {
          await db.query(sql);
          const r: unknown = await queryTenantRlsCatalog(db);
          const { rows: catalogRows } = readRow(r);

          if (!Array.isArray(catalogRows)) {
            throw new TypeError("Expected catalog rows");
          }

          const snapshot: unknown = JSON.parse(
            readText(Object.values(readRow(catalogRows[0]))[0]),
          );

          const { failures } = evaluateTenantRlsCatalog(
            snapshot,
            json(TENANT_RLS_EXCEPTIONS_PATH),
            json(ANON_DEFINER_ALLOWLIST_PATH),
            json(TENANT_POLICY_EXCEPTIONS_PATH),
            undefined,
            undefined,
            undefined,
            undefined,
            json(SESSION_CLAIM_REVIEW_PATH),
          );

          return readRows(failures).map(
            (f) => `${readText(f.code)} ${readText(f.function ?? f.table)}`,
          );
        } finally {
          await db.query("rollback");
        }
      }

      it("passes the migrated catalog", async () => {
        await expect(judge("select 1")).resolves.toEqual([]);
      });

      it("fails a policy on a tenant table addressed to anon alone", async () => {
        await expect(
          judge(
            "create policy acc2675_anon_read on public.donors for select to anon using (true)",
          ),
        ).resolves.toEqual([
          "TENANT_CONDITION_MISSING donors",
          "DIRECT_READ_WIDENED donors",
        ]);
      });

      it("fails a policy on a tenant table addressed to a role that authenticated is a member of", async () => {
        await expect(
          judge(
            `create role acc2675_reader nologin;
             grant acc2675_reader to authenticated;
             create policy acc2675_member_read on public.donors for select to acc2675_reader using (true)`,
          ),
        ).resolves.toEqual([
          "TENANT_CONDITION_MISSING donors",
          "DIRECT_READ_WIDENED donors",
        ]);
      });

      it("fails a request-tenant helper without its empty search path", async () => {
        await expect(
          judge("alter function authz.request_tenant_id() reset search_path"),
        ).resolves.toEqual([
          "TENANT_HELPER_SEARCH_PATH authz.request_tenant_id()",
        ]);
      });
    });

    describe("reads that carry no tenant header still work", () => {
      it("the caller's assignments and own profile row", () =>
        tx(async () => {
          const assignments = await as(
            "authenticated",
            { sub: "UP" },
            "select id from public.current_user_assignments()",
          );

          expect(sorted(ids(assignments))).toEqual(sorted(["mPA", "mPB"]));

          const own = await as(
            "authenticated",
            { sub: "UP" },
            `select id from public.profiles where id = ${q("UP")}`,
          );

          expect(ids(own)).toEqual(["UP"]);

          const organizations = await rows(
            "select to_regprocedure('public.current_user_organizations()') is not null present",
          );

          if (!readBoolean(readRow(organizations[0]).present)) {
            return;
          }

          const orgs = await as(
            "authenticated",
            { sub: "UP" },
            "select tenant_id from public.current_user_organizations()",
          );

          expect(sorted(orgs.rows.map((r) => r.tenant_id))).toEqual(
            sorted([id.TA, id.TB]),
          );
        }));

      it("no location for a caller with no resolved row, since WP7 part 4b (AL-2680) closed locations to every signed-in reader (42501), and, since WP7 pull request 1 (AL-2680) made the post tables' signed-in reads tenant-bound, no comment of a public post for that caller (D-18, AL-2677 WP4b Wave 3: locations reopen to a staff read of the request's tenant, so that caller now reads no row instead of 42501, while a staff member of the tenant reads it and one of another tenant does not)", () =>
        tx(async () => {
          const loc = randomUUID();
          const post = randomUUID();
          await db.query("set local session_replication_role = replica");
          await insertRow("locations", {
            id: `'${loc}'`,
            tenant_id: q("TA"),
            status: "'published'",
          });
          await insertRow("posts", {
            id: `'${post}'`,
            tenant_id: q("TA"),
            status: "'published'",
            visibility: "'public'",
          });
          await insertRow("post_comments", {
            tenant_id: q("TA"),
            post_id: `'${post}'`,
            user_id: q("UADM"),
            content: "'hello'",
          });
          await db.query("set local session_replication_role = origin");

          const locations = await as(
            "authenticated",
            { sub: "UX" },
            `select id from public.locations where id = '${loc}'`,
          );

          expect(locations.code, locations.message).toBeNull();
          expect(locations.rows).toEqual([]);

          const staff = await as(
            "authenticated",
            { sub: "UADM", headers: under("mAdm") },
            `select id from public.locations where id = '${loc}'`,
          );

          expect(staff.code, staff.message).toBeNull();
          expect(staff.rows).toEqual([{ id: loc }]);

          const foreign = await as(
            "authenticated",
            { sub: "UB", headers: under("mB") },
            `select id from public.locations where id = '${loc}'`,
          );

          expect(foreign.code, foreign.message).toBeNull();
          expect(foreign.rows).toEqual([]);

          const comments = await as(
            "authenticated",
            { sub: "UX" },
            `select content from public.post_comments where post_id = '${post}'`,
          );

          expect(comments.code, comments.message).toBeNull();
          expect(comments.rows).toEqual([]);
        }));
    });
  },
);
